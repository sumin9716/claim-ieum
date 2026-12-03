/**
 * S3 보관(BLOB_STORE=s3)에서 시연 되돌리기(resetDemo)의 뒤에서 도는 객체 비우기와 청구 보내기가 겹칠 때.
 *
 * 보내기는 받은 서류의 이미지를 S3 에 먼저 쓰고(keepImage) 그다음에 서류 행을 넣는다. 되돌리기의 비우기는 기다리지 않고 뒤에서
 * 접두사 아래를 나열해 '행이 없는 객체'를 지운다. 나열이 '쓴 뒤 · 행을 넣기 전'에 오면 방금 쓴 객체를 고아로 보고 지웠다 —
 * 그 서류는 판독 없이 '이미지가 없어요'로 끝나 자동 다시 읽기도 돌지 않았다(tests/claims.send.stuck.test.ts 가 PostgreSQL + S3 에서
 * 가끔 'expected 2 to be 4' 로 실패한 원인). 다시 읽기를 눌러도 객체가 없어 되살릴 수 없다.
 *
 * 이 시험은 그 순서를 강제한다: 비우기의 나열을 막아 두었다가 보내기의 첫 객체 쓰기가 끝난 바로 그때 풀고, 비우기가 끝난 뒤에야
 * 쓰기를 돌려준다. S3 에뮬레이터가 있으면(vitest.s3.config.mts) 실제 S3 다리를 감싸고, 없으면(기본·test:pg) 메모리 S3 를 쓴다.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ocr = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  return {
    ...real,
    readDocument: async () => {
      ocr.calls++;
      throw new Error("대역: 읽지 못함");
    },
  };
});

import { flushBlobJobs, keyOfRef, s3Config } from "@/lib/blob";
import { S3Bridge, type S3Config, type S3Item } from "@/lib/blob/s3";
import { casesOf, draftClaim, findGaps, flushJobs, sendClaim } from "@/lib/claims";
import { docsOfClaim, getClaimRow } from "@/lib/claims/store";
import { getUser, type Ctx } from "@/lib/core";
import { get, resetDemo } from "@/lib/db";
import { getReview } from "@/lib/insurer";

type Msg = Parameters<S3Bridge["callAsync"]>[0];
type Reply = Awaited<ReturnType<S3Bridge["callAsync"]>>;

/** 메모리 S3 (에뮬레이터가 없을 때) — 다리(S3Bridge)와 같은 요청·답 모양 */
class MemoryS3 {
  closed = false;
  private objects = new Map<string, { body: Uint8Array; at: number }>();
  constructor(readonly config: S3Config) {}
  private handle(m: Msg): Reply {
    switch (m.op) {
      case "put": this.objects.set(m.key, { body: new Uint8Array(m.body), at: Date.now() }); return { id: 0, ok: true };
      case "get": { const o = this.objects.get(m.key); return o ? { id: 0, found: true, body: o.body } : { id: 0, found: false }; }
      case "del": this.objects.delete(m.key); return { id: 0, ok: true };
      case "list": {
        const items: S3Item[] = [...this.objects].filter(([k]) => k.startsWith(m.prefix)).sort(([a], [b]) => a.localeCompare(b))
          .map(([key, o]) => ({ key, size: o.body.byteLength, lastModified: o.at }));
        return { id: 0, items, next: null };
      }
      case "delMany": { let n = 0; for (const k of m.keys) if (this.objects.delete(k)) n++; return { id: 0, deleted: n }; }
      case "clear": { let n = 0; for (const k of [...this.objects.keys()]) if (k.startsWith(m.prefix) && this.objects.delete(k)) n++; return { id: 0, deleted: n }; }
      case "ping": return { id: 0, ok: true };
    }
  }
  callSync(m: Msg): Reply { return this.handle(m); }
  async callAsync(m: Msg): Promise<Reply> { await new Promise((r) => setImmediate(r)); return this.handle(m); }
  close() { this.closed = true; }
}

type Inner = Pick<S3Bridge, "config" | "closed" | "callAsync" | "callSync" | "close">;

/**
 * 순서를 강제하는 다리: arm() 뒤의 첫 나열(되돌리기의 비우기)을 막아 두고, 그다음 첫 객체 쓰기가 끝나면 나열을 풀어
 * 비우기(미뤄 둔 보관 일)가 다 끝난 뒤에야 쓰기를 돌려준다 — '쓴 뒤 · 행을 넣기 전'에 비우기가 도는 순서.
 */
class OrderedS3 {
  private gate: { release: () => void; listed: Promise<void> } | null = null;
  forced = 0;
  constructor(readonly inner: Inner) {}
  get config() { return this.inner.config; }
  get closed() { return this.inner.closed; }
  arm() {
    let release!: () => void;
    const listed = new Promise<void>((r) => { release = r; });
    this.gate = { release, listed };
  }
  callSync(m: Msg, t?: number): Reply { return this.inner.callSync(m, t); }
  async callAsync(m: Msg, t?: number): Promise<Reply> {
    const gate = this.gate;
    if (gate && m.op === "list") {
      await gate.listed;
      return this.inner.callAsync(m, t);
    }
    const r = await this.inner.callAsync(m, t);
    if (gate && m.op === "put") {
      this.gate = null;
      this.forced++;
      gate.release();
      // 비우기가 나열하고, 고르고, 지우기까지 마친 뒤에 쓰기를 돌려준다
      await flushBlobJobs();
    }
    return r;
  }
  close() { this.inner.close(); }
}

const real = process.env.BLOB_STORE === "s3" && !!process.env.S3_ENDPOINT;
const g = globalThis as unknown as { __claimIeumS3?: unknown };
let s3: OrderedS3;

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const kimCase = () => casesOf("u_kim").find((c) => c.hospitalName === "달구벌대학교병원" && c.date === "2026-04-16")!;
const objectOf = async (docId: string): Promise<Buffer | null> => {
  const row = get<{ image: Uint8Array }>("SELECT image FROM ci_docs WHERE id = ?", docId)!;
  const key = keyOfRef(new Uint8Array(row.image))!;
  const r = await s3.inner.callAsync({ op: "get", key });
  return r.found && r.body ? Buffer.from(r.body) : null;
};

beforeAll(() => {
  if (!real) {
    vi.stubEnv("BLOB_STORE", "s3");
    vi.stubEnv("S3_BUCKET", "order-test");
    vi.stubEnv("S3_PREFIX", "t/order/");
  }
  const inner: Inner = real ? new S3Bridge(s3Config()) : (new MemoryS3(s3Config()) as unknown as Inner);
  s3 = new OrderedS3(inner);
  (g.__claimIeumS3 as Inner | undefined)?.close();
  // 보관 계층은 설정이 같으면 이 다리를 그대로 쓴다 (src/lib/blob bridge())
  g.__claimIeumS3 = s3;
});
afterAll(async () => {
  await flushBlobJobs();
  await s3.inner.callAsync({ op: "clear", prefix: s3Config().prefix }, 60_000);
  s3.close();
  g.__claimIeumS3 = undefined;
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  resetDemo();
  await flushBlobJobs();
  ocr.calls = 0;
});
afterEach(async () => {
  await flushJobs();
});

describe("되돌리기의 객체 비우기가 보내기와 겹치면", () => {
  it("방금 쓴 받은 서류의 객체를 지우지 않는다 — 두 장 모두 처음 + 자동 다시 읽기로 읽고 '읽지 못함'으로 끝난다", async () => {
    const kim = self("u_kim");
    // 되돌리기 바로 뒤(비우기가 아직 나열하기 전)에 보낸다
    s3.arm();
    resetDemo();
    findGaps(kim);
    const d2 = draftClaim(kim, [kimCase().id]);
    const s = await sendClaim(kim, d2.id);
    if (!s.sent) throw new Error(s.reason);
    await flushJobs();
    expect(s3.forced).toBe(1);

    const docs = docsOfClaim(d2.id);
    expect(docs).toHaveLength(2);
    for (const doc of docs) {
      expect(await objectOf(doc.id), `${doc.id} 의 객체`).not.toBeNull();
      // 이미지가 없어서가 아니라 판독이 실패해서 '읽지 못함'이다
      expect(doc.readState).toBe("failed");
      expect(doc.issues.join(" ")).not.toContain("이미지가 없어요");
    }
    // 서류 2장 × (처음 + 자동 다시 읽기 1번)
    expect(ocr.calls).toBe(4);
    expect(getReview(s.receiptNo)).toMatchObject({ state: "unreadable" });
    expect(getClaimRow(d2.id)!.reviewState).toBe("partial");
  });

  it("되돌리기 전에 행에 붙은 객체와 행이 없는 객체는 그대로 지운다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const d = draftClaim(kim, [kimCase().id]);
    const s = await sendClaim(kim, d.id);
    if (!s.sent) throw new Error(s.reason);
    await flushJobs();
    const keys = docsOfClaim(d.id).map((x) => keyOfRef(new Uint8Array(get<{ image: Uint8Array }>("SELECT image FROM ci_docs WHERE id = ?", x.id)!.image))!);
    expect(keys).toHaveLength(2);
    const stray = `${s3Config().prefix}u_kim/doc_00000000000bad`;
    await s3.inner.callAsync({ op: "put", key: stray, body: new Uint8Array([1]), contentType: "image/png" });

    resetDemo();
    await flushBlobJobs();
    const left = (await s3.inner.callAsync({ op: "list", prefix: s3Config().prefix })).items!.map((o) => o.key);
    expect(left).toEqual([]);
  });
});
