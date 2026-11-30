/**
 * 청구이음 — 동시 판독 제한 (v3 2차 검토 R2-16).
 * 판독(readDocument)을 '끝내라고 할 때까지 끝나지 않는' 가짜로 바꿔, 몇 장이 동시에 읽히는지 센다.
 *
 * (6차 A05) 한 사람이 동시에 기다릴 수 있는 장수가 3장(MAX_PER_PERSON, 모의 규칙)이 되어, 여러 장을 한꺼번에 올리는 시험은
 * 여러 사람이 나눠 올리게 바꿨다 — 기대(동시에 두 장, 나머지는 차례, 대기열 한도 503)는 그대로다. 한 사람의 상한은 tests/claims.upload.async.test.ts.
 */
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  return { ...real, readDocument: vi.fn() };
});

import { MAX_PER_PERSON, READ_CONCURRENCY, READ_QUEUE_MAX, uploadDoc, uploadProgress } from "@/lib/claims";
import { readGateStats, resetReadGatePeak } from "@/lib/claims/gate";
import { AppError, getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { readDocument } from "@/lib/ocr";
import type { ParsedDoc } from "@/lib/types";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
/** 가상 인물 여덟 명 — 한 사람이 MAX_PER_PERSON 장까지만 기다릴 수 있으니 여러 장은 나눠 올린다 */
const PEOPLE = ["u_kim", "u_lee", "u_jung", "u_han", "u_parkms", "u_park", "u_choi", "u_yoon"];
/** i 번째 장을 올릴 사람: 한 사람에 MAX_PER_PERSON 장씩 차례로 */
const who = (i: number) => self(PEOPLE[Math.floor(i / MAX_PER_PERSON)]);
/** 읽을 수 없는 서류(종류 모름) — 판정은 '쓸 수 없음'이지만 판독 단계는 다 지난다 */
const unknownDoc = (): ParsedDoc => ({
  docType: "unknown", typeConfidence: 0, kind: null, fields: {}, rows: [], drugs: [], checks: [], confidence: 10,
  width: 400, height: 400, angle: 0, lines: [], ms: 1,
});
let seq = 0;
const photo = () => {
  const n = ++seq;
  return sharp({ create: { width: 400, height: 400, channels: 3, background: { r: (n * 31) % 256, g: (n * 17) % 256, b: (n * 5) % 256 } } }).png().toBuffer();
};
const tick = () => new Promise((r) => setTimeout(r, 20));
async function until(cond: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("기다리는 조건이 오지 않았다");
    await tick();
  }
}

/** 판독기를 바꾼다: 부를 때마다 동시에 읽는 수를 세고, release() 를 부를 때까지 끝나지 않는다 */
function holdReads() {
  let now = 0;
  let max = 0;
  const pending: (() => void)[] = [];
  vi.mocked(readDocument).mockImplementation(async () => {
    now++;
    max = Math.max(max, now);
    await new Promise<void>((r) => pending.push(r));
    now--;
    return unknownDoc();
  });
  return {
    get reading() { return now; },
    get max() { return max; },
    get pending() { return pending.length; },
    releaseOne() { pending.shift()?.(); },
    releaseAll() { while (pending.length) pending.shift()!(); },
  };
}

beforeEach(() => {
  resetDemo();
  vi.mocked(readDocument).mockReset();
  resetReadGatePeak();
});

describe("R2-16 — 동시에 읽는 사진 수를 제한한다", () => {
  it("다섯 장을 한꺼번에 올려도 동시에 읽는 것은 두 장, 나머지는 '차례를 기다려요'", async () => {
    expect(READ_CONCURRENCY).toBe(2);
    const reads = holdReads();
    // 김영자 3장 + 이순돌 2장 (한 사람의 대기 상한 3장 — 6차 A05)
    const ctxOf = (i: number) => who(i);
    const ctx = self("u_kim");
    const images = await Promise.all([1, 2, 3, 4, 5].map(() => photo()));
    const tickets = images.map((_, i) => `ticket-gate-${i}-abcdef`);
    const all = images.map((img, i) => uploadDoc(ctxOf(i), img, "photo", { ticket: tickets[i] }));

    await until(() => reads.reading === 2 && readGateStats().waiting === 3);
    expect(reads.reading).toBe(2);
    const phases = tickets.map((t, i) => uploadProgress(ctxOf(i), t));
    expect(phases.filter((p) => p?.phase === "reading")).toHaveLength(2);
    const waiting = phases.filter((p) => p?.phase === "waiting");
    expect(waiting).toHaveLength(3);
    expect(waiting.every((p) => p!.label.startsWith("차례를 기다려요"))).toBe(true);
    // 앞에 기다리는 수: 0, 1, 2
    expect(waiting.map((p) => p!.ahead).sort()).toEqual([0, 1, 2]);
    // 다른 가입자는 남의 표를 볼 수 없다
    expect(uploadProgress(self("u_lee"), tickets[0])).toBeNull();
    expect(uploadProgress(ctx, tickets[4])).toBeNull();
    // 모르는 표·모양이 틀린 표
    expect(uploadProgress(ctx, "ticket-none-000000")).toBeNull();
    expect(uploadProgress(ctx, "x")).toBeNull();

    // 한 장이 끝나면 기다리던 한 장이 들어온다 — 여전히 두 장
    reads.releaseOne();
    await until(() => readGateStats().waiting === 2 && reads.reading === 2);
    expect(reads.reading).toBe(2);

    // 끝날 때까지 하나씩 풀어 준다
    while ((await Promise.race([Promise.all(all).then(() => true), tick().then(() => false)])) === false) reads.releaseAll();
    const results = await Promise.all(all);
    expect(results).toHaveLength(5);
    expect(results.every((r) => r.doc.status === "rejected")).toBe(true);
    expect(reads.max).toBe(2);
    expect(readGateStats()).toMatchObject({ active: 0, waiting: 0, peak: 2 });
    expect(tickets.map((t, i) => uploadProgress(ctxOf(i), t)?.phase)).toEqual(["done", "done", "done", "done", "done"]);
  });

  it("판독이 실패해도 자리를 돌려준다 (다음 사진이 막히지 않는다)", async () => {
    vi.mocked(readDocument).mockRejectedValueOnce(new Error("깨진 사진")).mockRejectedValueOnce(new Error("깨진 사진"));
    vi.mocked(readDocument).mockResolvedValue(unknownDoc());
    const ctx = self("u_kim");
    const [a, b, c] = await Promise.all([photo(), photo(), photo()]);
    const out = await Promise.all([uploadDoc(ctx, a, "photo"), uploadDoc(ctx, b, "photo"), uploadDoc(ctx, c, "photo")]);
    expect(out.map((r) => r.doc.status)).toEqual(["rejected", "rejected", "rejected"]);
    expect(out.filter((r) => r.doc.issues[0].includes("읽는 중에 문제가 생겼어요"))).toHaveLength(2);
    expect(readGateStats()).toMatchObject({ active: 0, waiting: 0 });
  });

  it(`기다리는 사진이 ${READ_QUEUE_MAX}장을 넘으면 더 받지 않고 503 — 보관함에 남기지 않는다`, async () => {
    const reads = holdReads();
    const n = READ_CONCURRENCY + READ_QUEUE_MAX;
    // 여러 사람이 나눠 올린다 (한 사람 3장까지 — 6차 A05). 23번째 장을 올리는 사람은 아직 한 장만 기다린다(상한이 아니라 대기열 한도에 걸린다)
    expect(PEOPLE.length * MAX_PER_PERSON).toBeGreaterThan(n);
    const images = await Promise.all(Array.from({ length: n + 1 }, () => photo()));
    const first = images.slice(0, n).map((img, i) => uploadDoc(who(i), img, "photo"));
    await until(() => reads.reading === READ_CONCURRENCY && readGateStats().waiting === READ_QUEUE_MAX, 10_000);
    const last = who(n);
    const docsBefore = (await import("@/lib/db")).all<{ n: number }>("SELECT COUNT(*) AS n FROM ci_docs")[0].n;
    let err: unknown = null;
    try { await uploadDoc(last, images[n], "photo"); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).status).toBe(503);
    expect((err as AppError).message).toContain("잠시 뒤에 다시");
    expect((await import("@/lib/db")).all<{ n: number }>("SELECT COUNT(*) AS n FROM ci_docs")[0].n).toBe(docsBefore);
    while ((await Promise.race([Promise.all(first).then(() => true), tick().then(() => false)])) === false) reads.releaseAll();
    expect((await Promise.all(first))).toHaveLength(n);
    expect(reads.max).toBe(READ_CONCURRENCY);
  }, 30_000);
});
