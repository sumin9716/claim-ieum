/**
 * S3 보관(BLOB_STORE=s3)이 고장 났을 때 (검증 VDB-2 · VDB-3) — 에뮬레이터 없이 기본 실행에서 돈다:
 *   닫힌 포트(연결 거부)와 연결만 받고 답하지 않는 서버를 S3_ENDPOINT 로 준다.
 *
 *   VDB-2 사진을 쓰지 못하면 올리기는 '사진을 보관하지 못했어요 — 다시 올려 주세요'로 끝난다(거부). 판정은 저장되지 않는다:
 *         건은 그대로(서류가 붙지 않음), '확인 필요'로 남아 있던 옛 서류를 새 서류로 바꾸지 않는다(옛 사진도 그대로).
 *         이미지 API 는 '지웠거나 쓸 수 없는 서류'가 아니라 실제 까닭을 말한다. S3 가 답하지 않아도 오래(60초) 기다리지 않는다.
 *   VDB-3 시연 되돌리기(resetDemo)는 S3 를 기다리지 않는다(주 스레드를 멈추지 않는다) — DB 되돌리기는 성공하고,
 *         객체 비우기의 실패는 기록하고 /api/health 의 blob.cleanup 으로 따로 알린다.
 * 판독(readDocument)은 대역이다 (tests/blob.flow.test.ts 와 같다). 정상 동작(에뮬레이터)은 tests/blob.flow.test.ts.
 */
import { createHash } from "node:crypto";
import net from "node:net";
import { crc32 } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ocr = vi.hoisted(() => ({ table: new Map<string, unknown>(), next: [] as unknown[] }));
vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  const { createHash: hash } = await import("node:crypto");
  return {
    ...real,
    readDocument: async (image: Buffer) => {
      const p = ocr.next.length ? ocr.next.shift() : ocr.table.get(hash("sha256").update(image).digest("hex"));
      if (!p) throw new Error("대역이 모르는 이미지");
      return JSON.parse(JSON.stringify(p));
    },
  };
});

import { GET as healthGet } from "@/app/api/health/route";
import { blobHealth, closeBlob, flushBlobJobs, forgetBlobHealth } from "@/lib/blob";
import { casesOf, docImage, docImageAsync, findGaps, flushJobs, startUpload, uploadDoc, type CaseView } from "@/lib/claims";
import { docsOfUser } from "@/lib/claims/store";
import { getUser, type Ctx } from "@/lib/core";
import { all, get, resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc, docTypesOf } from "@/lib/hospital";
import type { DocModel, DocType, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const KEYS: FieldKey[] = [
  "hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal",
];
function perfect(m: DocModel): ParsedDoc {
  const t = m.truth as unknown as Record<string, string | number | null>;
  const fields: Partial<Record<FieldKey, OcrField<string | number>>> = {};
  for (const k of KEYS) if (t[k] !== null && t[k] !== undefined) fields[k] = { value: t[k], confidence: 95, bbox: { x0: 100, y0: 100, x1: 400, y1: 140 }, raw: String(t[k]), origin: "ocr" };
  const money = m.truth.totalAmount !== null;
  return {
    docType: m.docType, typeConfidence: 95, kind: m.truth.kind, fields,
    rows: (m.truth.rows ?? []).map((r) => ({ ...r, confidence: 92 })),
    drugs: (m.truth.drugs ?? []).map((d) => ({ ...d })),
    checks: [
      { id: "quality", label: "사진 품질", ok: true, detail: "" },
      ...(money ? [{ id: "sum_total", label: "진료비 총액", ok: true, detail: "" }] : []),
      ...(money && m.docType !== "detail" ? [{ id: "sum_patient", label: "환자부담 총액", ok: true, detail: "" }] : []),
      ...(m.docType === "detail" ? [{ id: "rows_sum", label: "줄의 합", ok: true, detail: "" }, { id: "row_split", label: "줄 검산", ok: true, detail: "" }] : []),
    ],
    confidence: 91, width: 1654, height: 2339, angle: 0, lines: [], ms: 3,
  };
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
function teachVisit(visitId: string): Map<DocType, { img: Buffer; parsed: ParsedDoc }> {
  const out = new Map<DocType, { img: Buffer; parsed: ParsedDoc }>();
  for (const t of docTypesOf(visitId)) {
    const m = buildDoc(visitId, t);
    if (!m) continue;
    const img = renderDoc(m);
    const parsed = perfect(m);
    ocr.table.set(sha(img), parsed);
    out.set(t, { img, parsed });
  }
  return out;
}
/** 같은 그림에 글 조각(tEXt)을 덧붙인다 — 올린 파일의 지문은 달라지고, 판독은 덧붙임을 지운 같은 그림을 읽는다 */
function withTextChunk(png: Buffer, text: string): Buffer {
  const data = Buffer.from(`Comment\0${text}`, "latin1");
  const type = Buffer.from("tEXt", "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
  const at = 8 + 25; // 서명 뒤 IHDR 조각 뒤
  return Buffer.concat([png.subarray(0, at), len, type, data, crc, png.subarray(at)]);
}
const needDocs = (uid: string, not: string[] = []) =>
  casesOf(uid).find((c) => c.nextAction === "need_docs" && c.visitId && !not.includes(c.id) && docTypesOf(c.visitId).includes("receipt")) as CaseView;
const caseState = (uid: string, id: string) => {
  const c = casesOf(uid).find((x) => x.id === id)!;
  return { nextAction: c.nextAction, stage: c.stage, docs: docsOfUser(uid).filter((d) => d.caseId === id).map((d) => `${d.id}:${d.status}`).sort() };
};
const row = (id: string) => get<{ status: string; readState: string; n: number }>("SELECT status, readState, length(image) AS n FROM ci_docs WHERE id = ?", id)!;

/** 비어 있는 포트(연결 거부) */
async function closedPort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

const S3_ENV = {
  BLOB_STORE: "s3", S3_BUCKET: "fault-bucket", S3_PREFIX: "docs/", AWS_REGION: "ap-northeast-2",
  AWS_ACCESS_KEY_ID: "test", AWS_SECRET_ACCESS_KEY: "test",
};

describe("S3 보관이 고장 났을 때 (VDB-2 · VDB-3)", () => {
  let hang: net.Server;
  const held: net.Socket[] = [];
  let HANG = "";
  let CLOSED = "";

  beforeAll(async () => {
    // 연결은 받고 아무 답도 하지 않는 서버
    hang = net.createServer((sock) => { held.push(sock); sock.on("error", () => {}); });
    await new Promise<void>((r) => hang.listen(0, "127.0.0.1", r));
    HANG = `http://127.0.0.1:${(hang.address() as net.AddressInfo).port}`;
    CLOSED = `http://127.0.0.1:${await closedPort()}`;
  });
  afterAll(async () => {
    closeBlob();
    for (const s of held) s.destroy();
    await new Promise<void>((r) => hang.close(() => r()));
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    vi.unstubAllEnvs();
    // S3 시험 설정(vitest.s3.config.mts)으로 돌 때도 이 파일은 db 보관에서 시작한다
    vi.stubEnv("BLOB_STORE", "db");
    closeBlob();
    resetDemo(); // db 보관으로 처음 상태
    ocr.table.clear();
    ocr.next.length = 0;
  });
  afterEach(async () => {
    // 뒤에 남은 객체 지우기(쓰지 못한 사진의 키)는 닫힌·답 없는 S3 로 가므로 실패로 끝난다 — 기록만 하고 기다리지 않게 먼저 닫고 설정을 거둔다
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    closeBlob();
    vi.unstubAllEnvs();
    await flushJobs();
    await flushBlobJobs();
    err.mockRestore();
    forgetBlobHealth();
  });
  const useS3 = (endpoint: string) => {
    for (const [k, v] of Object.entries({ ...S3_ENV, S3_ENDPOINT: endpoint })) vi.stubEnv(k, v);
    closeBlob();
    forgetBlobHealth();
  };

  it("VDB-2 ① 사진을 쓰지 못하면(연결 거부) 올리기는 '사진을 보관하지 못했어요'로 끝나고, 건은 그대로다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = needDocs("u_kim");
    const imgs = teachVisit(c.visitId!);
    const before = caseState("u_kim", c.id);
    useS3(CLOSED);
    const t0 = Date.now();
    const up = await uploadDoc(kim, imgs.get("receipt")!.img, "photo", { caseId: c.id });
    expect(Date.now() - t0).toBeLessThan(8_000);
    expect(up.doc).toMatchObject({ status: "rejected", readState: "done" });
    expect(up.doc.issues[0]).toContain("사진을 보관하지 못했어요");
    expect(up.message).toContain("다시 올려");
    expect(up.message).not.toContain("병원이 서류를 바로 보내 줄 수 있어요");
    // 반쯤 저장된 행이 없다: 거부, 판독 결과·이미지 없음
    expect(row(up.doc.id)).toEqual({ status: "rejected", readState: "done", n: 0 });
    expect(get<{ p: string | null }>("SELECT parsed AS p FROM ci_docs WHERE id = ?", up.doc.id)!.p).toBeNull();
    // 이미지 API 는 실제 까닭을 말한다 (사용자는 지운 적이 없다)
    await expect(docImageAsync(kim, up.doc.id)).rejects.toThrow("사진을 보관하지 못했어요");
    expect(() => docImage(kim, up.doc.id)).toThrow("사진을 보관하지 못했어요");
    // 건은 올리기 전 그대로 (이 서류로 청구가 진행되지 않는다) — 올리려던 건에서 사유는 볼 수 있다
    const after = caseState("u_kim", c.id);
    expect(after.nextAction).toBe(before.nextAction);
    expect(after.stage).toBe(before.stage);
    expect(after.docs).toEqual([...before.docs, `${up.doc.id}:rejected`].sort());
    // 같은 사진을 다시 올릴 수 있다 (거부된 서류는 '같은 사진' 중복으로 치지 않는다) — S3 가 돌아오면 정상으로 받는다는 뜻
    useS3(CLOSED);
    const again = await uploadDoc(kim, imgs.get("receipt")!.img, "photo", { caseId: c.id });
    expect(again.doc.issues[0]).toContain("사진을 보관하지 못했어요");
  }, 30_000);

  it("VDB-2 ② 사진을 쓰지 못하면 '확인 필요'로 남은 옛 서류를 새 서류로 바꾸지 않는다 (옛 사진도 그대로)", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = needDocs("u_kim");
    const imgs = teachVisit(c.visitId!);
    const { img, parsed } = imgs.get("receipt")!;
    // db 보관으로 먼저 흐린 영수증(합계 검산이 맞지 않음 → 확인 필요)을 올린다
    const blurry = JSON.parse(JSON.stringify(parsed)) as ParsedDoc;
    blurry.checks = blurry.checks.map((x) => (x.id === "sum_total" ? { ...x, ok: false, detail: "합계가 맞지 않아요" } : x));
    ocr.next.push(blurry);
    const first = await uploadDoc(kim, img, "photo", { caseId: c.id });
    expect(first.doc.status).toBe("review");
    expect(row(first.doc.id).n).toBeGreaterThan(1000);
    const before = caseState("u_kim", c.id);
    // S3 보관으로 바꾸고, 같은 영수증을 다시 찍어(파일 지문이 다름) 올린다 — 쓰지 못한다
    useS3(CLOSED);
    ocr.next.push(parsed);
    const second = await uploadDoc(kim, withTextChunk(img, "again"), "photo", { caseId: c.id });
    expect(second.doc.status).toBe("rejected");
    expect(second.doc.issues[0]).toContain("사진을 보관하지 못했어요");
    // 옛 서류는 그대로 '확인 필요'이고 사진도 남아 있다
    expect(row(first.doc.id)).toMatchObject({ status: "review", readState: "done" });
    expect(row(first.doc.id).n).toBeGreaterThan(1000);
    expect(docImage(kim, first.doc.id).image.equals(img)).toBe(true);
    const after = caseState("u_kim", c.id);
    expect(after.nextAction).toBe(before.nextAction);
    expect(after.docs).toEqual([...before.docs, `${second.doc.id}:rejected`].sort());
  }, 30_000);

  it("VDB-2 ③ S3 가 답하지 않으면 오래 기다리지 않고(쓰기 제한 10초) '사진을 보관하지 못했어요'로 끝난다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = needDocs("u_kim");
    const imgs = teachVisit(c.visitId!);
    const before = caseState("u_kim", c.id);
    useS3(HANG);
    const t0 = Date.now();
    const st = await startUpload(kim, imgs.get("receipt")!.img, "photo", { caseId: c.id });
    expect("queued" in st).toBe(true);
    if (!("queued" in st)) return;
    const res = await st.wait();
    const ms = Date.now() - t0;
    expect(ms).toBeLessThan(20_000);
    expect(ms).toBeGreaterThanOrEqual(9_000);
    expect(res.doc).toMatchObject({ status: "rejected", readState: "done" });
    expect(res.doc.issues[0]).toContain("사진을 보관하지 못했어요");
    expect(caseState("u_kim", c.id).nextAction).toBe(before.nextAction);
  }, 40_000);

  it("VDB-3 ① S3 에 닿지 않아도 되돌리기(resetDemo)는 성공한다 — 객체 비우기 실패는 따로 알린다(health blob.cleanup)", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    expect(all<{ n: number }>("SELECT COUNT(*) AS n FROM ci_cases")[0].n).toBeGreaterThan(0);
    useS3(CLOSED);
    expect(() => resetDemo()).not.toThrow();
    expect(all<{ n: number }>("SELECT COUNT(*) AS n FROM ci_cases")[0].n).toBe(0);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await flushBlobJobs();
    expect(err.mock.calls.map((a) => String(a[0])).join("\n")).toContain("blob:sweep");
    err.mockRestore();
    const h = await blobHealth();
    expect(h).toMatchObject({ driver: "s3", ok: false, cleanup: "failed" });
    const res = await healthGet(new Request("http://localhost:3000/api/health"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, status: "degraded", blob: { driver: "s3", cleanup: "failed" } });
  }, 30_000);

  it("VDB-3 ② S3 가 답하지 않아도 되돌리기는 주 스레드를 멈추지 않는다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    useS3(HANG);
    const t0 = Date.now();
    resetDemo();
    expect(Date.now() - t0).toBeLessThan(3_000);
    expect(all<{ n: number }>("SELECT COUNT(*) AS n FROM ci_cases")[0].n).toBe(0);
    // 미뤄 둔 비우기는 닫으면 실패로 끝난다(기록만)
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    closeBlob();
    await flushBlobJobs();
    err.mockRestore();
  }, 30_000);
});
