/**
 * 청구이음 — 서류 올리기 경로 (6차 A05 · 엔지니어링 검토 ENG-02 · ENG-04).
 *
 * 재현(ENG-02, 원자료 eng/queue.json): 한옥분이 사진 23장을 한꺼번에 올리자 판독이 HTTP 요청 안에서 돌아 응답이 중앙 28.7초(p95 51.5초)였고,
 * 1.5초 뒤 박말순의 한 장은 13ms 만에 503 '지금 읽을 서류가 많이 밀려 있어요'를 받았다 — 한 사람이 대기열을 다 차지했다.
 * 재현(ENG-04): '지운' 서류의 이미지·판독 결과가 그대로 남아 이미지 API 로 내려받아졌고(250,642B), 같은 사진 20번이 20장 모두 저장됐다.
 *
 * 이제:
 *   - 판독 전에 알 수 있는 거부(같은 사진·크기·형식·사람별 대기 상한)는 즉시 응답한다.
 *   - 판독은 202 { ticket, docId, queued } 로 바로 돌려주고, 결과는 GET /api/docs/progress?ticket= 가 돌려준다 (요청 머리 Prefer: respond-async).
 *     머리가 없으면 지금 화면과 같게 판독을 기다려 200 과 결과를 준다(화면이 202 를 쓰게 바뀔 때까지의 호환 길).
 *   - 한 사람이 동시에 기다릴 수 있는 장수는 3장(모의 규칙) — 넘으면 429 와 한국어 안내. 다른 사람은 막히지 않는다.
 *   - 지운·거부·중복 서류의 이미지와 판독 결과는 지우고, 이미지 GET 은 404.
 */
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));
vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  return { ...real, readDocument: vi.fn() };
});

import { MAX_PER_PERSON, removeDoc, settleDueClaims, uploadDoc, uploadProgress, docImage } from "@/lib/claims";
import { readGateStats } from "@/lib/claims/gate";
import { AppError, getUser, type Ctx } from "@/lib/core";
import { all, resetDemo } from "@/lib/db";
import { readDocument } from "@/lib/ocr";
import { buildDoc, docTypesOf, visitsOfPatient } from "@/lib/hospital";
import type { DocModel, FieldKey, OcrField, ParsedDoc } from "@/lib/types";
import { POST as docsPost } from "@/app/api/docs/route";
import { GET as progressGet } from "@/app/api/docs/progress/route";
import { GET as imageGet } from "@/app/api/docs/[id]/image/route";
import { DELETE as docDelete } from "@/app/api/docs/[id]/route";

const login = (id: string) => { jar.cookies.clear(); jar.cookies.set("sid", id); };
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
/** 판독 결과: 종류를 모르는 서류 (판정은 '쓸 수 없음') */
const unknownDoc = (): ParsedDoc => ({
  docType: "unknown", typeConfidence: 0, kind: null, fields: {}, rows: [], drugs: [], checks: [], confidence: 10,
  width: 400, height: 400, angle: 0, lines: [], ms: 1,
});
const KEYS: FieldKey[] = [
  "hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal",
];
/** 서류의 정답을 판독 결과 모양으로 (tests/claims.jobs.test.ts 와 같은 대역) */
function perfect(m: DocModel): ParsedDoc {
  const t = m.truth as unknown as Record<string, string | number | null>;
  const fields: Partial<Record<FieldKey, OcrField<string | number>>> = {};
  for (const k of KEYS) if (t[k] !== null && t[k] !== undefined) fields[k] = { value: t[k], confidence: 95, bbox: { x0: 1, y0: 1, x1: 9, y1: 9 }, raw: String(t[k]), origin: "ocr" };
  return {
    docType: m.docType, typeConfidence: 95, kind: m.truth.kind, fields, rows: (m.truth.rows ?? []).map((r) => ({ ...r, confidence: 92 })),
    drugs: (m.truth.drugs ?? []).map((d) => ({ ...d })),
    checks: [{ id: "quality", label: "사진 품질", ok: true, detail: "" }, { id: "sum_total", label: "진료비 총액", ok: true, detail: "" }, { id: "sum_patient", label: "환자부담 총액", ok: true, detail: "" }],
    confidence: 91, width: 1654, height: 2339, angle: 0, lines: [], ms: 3,
  };
}
/** 김영자의 병원 기록에서 영수증 한 장을 완벽하게 읽은 결과 — 쓸 수 있는 서류(거부되지 않음) */
function kimReceipt(): ParsedDoc {
  const v = visitsOfPatient(getUser("u_kim")!).find((x) => docTypesOf(x.id).includes("receipt"))!;
  return perfect(buildDoc(v.id, "receipt")!);
}
let seq = 0;
const photo = () => {
  const n = ++seq;
  return sharp({ create: { width: 400, height: 400, channels: 3, background: { r: (n * 37) % 256, g: (n * 11) % 256, b: (n * 3) % 256 } } }).png().toBuffer();
};
const tick = () => new Promise((r) => setTimeout(r, 5));
async function until(cond: () => boolean | Promise<boolean>, what = "기다리던 일") {
  for (let i = 0; i < 800; i++) { if (await cond()) return; await tick(); }
  throw new Error(`${what}이(가) 일어나지 않았다`);
}
/** 판독기를 '풀어 줄 때까지 끝나지 않는' 가짜로 */
function holdReads() {
  const pending: (() => void)[] = [];
  vi.mocked(readDocument).mockImplementation(async () => {
    await new Promise<void>((r) => pending.push(r));
    return unknownDoc();
  });
  return { get pending() { return pending.length; }, releaseAll() { while (pending.length) pending.shift()!(); } };
}

function form(img: Buffer, ticket?: string) {
  const f = new FormData();
  f.append("image", new Blob([new Uint8Array(img)], { type: "image/png" }), "p.png");
  f.append("source", "photo");
  if (ticket) f.append("ticket", ticket);
  return f;
}
/** 화면이 202 를 쓰는 올리기 (Prefer: respond-async) */
const postAsync = (img: Buffer, ticket?: string) =>
  docsPost(new Request("http://localhost/api/docs", { method: "POST", body: form(img, ticket), headers: { prefer: "respond-async" } }));
/** 지금 화면이 부르는 그대로의 올리기 (머리 없음) */
const postPlain = (img: Buffer, ticket?: string) => docsPost(new Request("http://localhost/api/docs", { method: "POST", body: form(img, ticket) }));
const progress = async (ticket: string, doc?: string) =>
  (await progressGet(new Request(`http://localhost/api/docs/progress?ticket=${ticket}${doc ? `&doc=${doc}` : ""}`))).json();
const image = (id: string) => imageGet(new Request(`http://localhost/api/docs/${id}/image`), { params: Promise.resolve({ id }) });
/** 이 표의 판독이 끝나 결과가 나올 때까지 진행을 묻는다 (화면이 할 일과 같은 도우미) */
async function resultOf(ticket: string) {
  let last: { progress: { phase: string; result?: unknown } | null } = { progress: null };
  await until(async () => { last = await progress(ticket); return last.progress?.phase === "done" && !!last.progress.result; }, `표 ${ticket} 의 결과`);
  return last.progress!.result as { doc: { id: string; status: string; issues: string[] } };
}
const imageBytes = (where: string) => all<{ n: number | null }>(`SELECT SUM(length(image)) AS n FROM ci_docs WHERE ${where}`)[0].n ?? 0;

beforeEach(() => {
  resetDemo();
  vi.mocked(readDocument).mockReset();
  vi.mocked(readDocument).mockResolvedValue(unknownDoc());
  login("u_kim");
});
afterEach(async () => {
  vi.useRealTimers();
  // 남은 판독을 풀어 다음 테스트로 넘기지 않는다
  vi.mocked(readDocument).mockResolvedValue(unknownDoc());
  await until(() => readGateStats().active === 0 && readGateStats().waiting === 0, "판독 대기열 비우기").catch(() => {});
});

describe("A05 — 판독은 202 와 진행표, 판독 전 거부는 즉시", () => {
  it("Prefer: respond-async 면 판독을 기다리지 않고 202 {ticket, docId, queued}, 결과는 진행표로", async () => {
    const reads = holdReads();
    const res = await postAsync(await photo(), "a05-ticket-first-01");
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body).toEqual({ ticket: "a05-ticket-first-01", docId: expect.stringMatching(/^doc_/), queued: 0 });
    await until(() => reads.pending === 1, "판독 시작");
    expect((await progress("a05-ticket-first-01")).progress).toMatchObject({ phase: "reading", docId: body.docId });
    // 표를 보내지 않으면 서버가 만들어 준다
    const second = await (await postAsync(await photo())).json();
    expect(second.ticket).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    reads.releaseAll();
    const r = await resultOf("a05-ticket-first-01");
    // 결과는 예전 올리기 응답(UploadResult)과 같은 모양 — 남의 서류·종류 틀림처럼 판독해야 아는 거부도 여기로 온다
    expect(r.doc).toMatchObject({ id: body.docId, status: "rejected" });
    expect(r).toHaveProperty("message");
    expect(r).toHaveProperty("case");
    await resultOf(second.ticket);
    // 다른 사람은 남의 표를 볼 수 없다
    login("u_lee");
    expect((await progress("a05-ticket-first-01")).progress).toBeNull();
  });

  it("머리가 없으면(지금 화면) 예전처럼 판독을 기다려 200 과 결과 — 화면 호환", async () => {
    const res = await postPlain(await photo(), "a05-plain-ticket-01");
    expect(res.status).toBe(200);
    const r = await res.json();
    expect(r.doc).toMatchObject({ status: "rejected" });
    expect((await progress("a05-plain-ticket-01")).progress).toMatchObject({ phase: "done" });
  });

  it("같은 사진은 판독 없이 즉시 '이미 올린 서류'(200) — 이미지는 저장하지 않는다. 20번 올려도 이미지는 1장", async () => {
    const img = await photo();
    const first = await postPlain(img);
    expect(first.status).toBe(200);
    vi.mocked(readDocument).mockClear();
    // 첫 장은 판독 결과 '쓸 수 없음'이라 거부돼 이미지가 없다 — 같은 사진 중복을 보려고 읽히는 서류로 다시 시작한다
    resetDemo();
    vi.mocked(readDocument).mockResolvedValue(kimReceipt());
    const ok = await (await postPlain(img)).json();
    expect(ok.doc.status).not.toBe("rejected");
    for (let i = 0; i < 20; i++) {
      const t0 = Date.now();
      const r = await postAsync(img);
      expect(r.status).toBe(200);
      expect(Date.now() - t0).toBeLessThan(500);
      const j = await r.json();
      expect(j.doc).toMatchObject({ status: "rejected", issues: [expect.stringContaining("같은 사진")] });
    }
    expect(vi.mocked(readDocument)).toHaveBeenCalledTimes(1);
    const rows = all<{ n: number; stored: number }>("SELECT COUNT(*) AS n, SUM(length(image) > 0) AS stored FROM ci_docs WHERE userId = 'u_kim'")[0];
    expect(rows).toEqual({ n: 21, stored: 1 });
    expect(imageBytes("status = 'rejected'")).toBe(0);
  });

  it(`한 사람이 동시에 기다릴 수 있는 장수는 ${3}장 — 넘으면 429 와 한국어 안내, 다른 사람은 막히지 않는다 (23장 동시)`, async () => {
    expect(MAX_PER_PERSON).toBe(3);
    const reads = holdReads();
    login("u_han");
    const imgs = await Promise.all(Array.from({ length: 23 }, () => photo()));
    const started = Date.now();
    const times: number[] = [];
    const res = await Promise.all(imgs.map(async (img) => {
      const t0 = Date.now();
      const r = await postAsync(img);
      times.push(Date.now() - t0);
      return r;
    }));
    const codes = res.map((r) => r.status);
    expect(codes.filter((c) => c === 202)).toHaveLength(3);
    expect(codes.filter((c) => c === 429)).toHaveLength(20);
    expect(codes.filter((c) => c === 503)).toHaveLength(0);
    expect(Math.max(...times)).toBeLessThan(500);
    const tooMany = await res.find((r) => r.status === 429)!.json();
    expect(tooMany.error).toContain("3장");
    expect(tooMany.error).toMatch(/다 읽은 뒤|잠시 뒤/);
    // 거부된 20장은 보관함에 남지 않는다
    expect(all<{ n: number }>("SELECT COUNT(*) AS n FROM ci_docs WHERE userId = 'u_han'")[0].n).toBe(3);
    // 1.5초 뒤 박말순의 한 장 — 503 이 아니라 대기열에 들어간다
    login("u_parkms");
    const pm = await postAsync(await photo(), "a05-parkms-ticket-1");
    expect(pm.status).toBe(202);
    expect((await pm.json()).queued).toBeGreaterThanOrEqual(1);
    expect((await progress("a05-parkms-ticket-1")).progress).toMatchObject({ phase: "waiting", label: expect.stringContaining("차례를 기다려요") });
    expect(Date.now() - started).toBeLessThan(5000);
    reads.releaseAll();
    await until(() => { reads.releaseAll(); return readGateStats().active === 0 && readGateStats().waiting === 0; }, "대기열 비우기");
    // 다 읽은 뒤에는 한옥분도 다시 올릴 수 있다
    login("u_han");
    vi.mocked(readDocument).mockResolvedValue(unknownDoc());
    expect((await postAsync(await photo())).status).toBe(202);
  });

  it("판독 함수(uploadDoc)도 같은 상한을 지킨다 — 4번째 장은 429", async () => {
    const reads = holdReads();
    const kim = self("u_kim");
    const imgs = await Promise.all([1, 2, 3, 4].map(() => photo()));
    const first = imgs.slice(0, 3).map((img) => uploadDoc(kim, img, "photo"));
    await until(() => readGateStats().active + readGateStats().waiting === 3, "세 장 받음");
    let err: unknown = null;
    try { await uploadDoc(kim, imgs[3], "photo"); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).status).toBe(429);
    while (readGateStats().active + readGateStats().waiting > 0) { reads.releaseAll(); await tick(); }
    expect(await Promise.all(first)).toHaveLength(3);
  });
});

describe("A05 — 지운·거부·중복 서류의 이미지는 지운다", () => {
  it("지운 서류: 이미지 GET 404, 이미지·판독 결과 0바이트", async () => {
    vi.mocked(readDocument).mockResolvedValue(kimReceipt());
    const kim = self("u_kim");
    const up = await uploadDoc(kim, await photo(), "photo");
    expect(up.doc.status).not.toBe("rejected");
    expect((await image(up.doc.id)).status).toBe(200);
    expect(docImage(kim, up.doc.id).image.length).toBeGreaterThan(0);
    const del = await docDelete(new Request(`http://localhost/api/docs/${up.doc.id}`, { method: "DELETE" }), { params: Promise.resolve({ id: up.doc.id }) });
    expect(del.status).toBe(200);
    const res = await image(up.doc.id);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toContain("보관하지 않았어요");
    expect(() => docImage(kim, up.doc.id)).toThrow(AppError);
    const row = all<{ bytes: number; parsed: string | null }>("SELECT length(image) AS bytes, parsed FROM ci_docs WHERE id = ?", up.doc.id)[0];
    expect(row).toEqual({ bytes: 0, parsed: null });
    // removeDoc 함수를 바로 불러도 같다
    const again = await uploadDoc(kim, await photo(), "photo");
    removeDoc(kim, again.doc.id);
    expect(imageBytes(`id = '${again.doc.id}'`)).toBe(0);
  });

  it("판독 뒤에 거부된 서류(종류 모름 등)의 이미지도 남기지 않는다 — SUM(length(image)) 이 거부 서류에서 0", async () => {
    const kim = self("u_kim");
    for (let i = 0; i < 3; i++) expect((await uploadDoc(kim, await photo(), "photo")).doc.status).toBe("rejected");
    expect(all<{ n: number }>("SELECT COUNT(*) AS n FROM ci_docs WHERE status = 'rejected'")[0].n).toBe(3);
    expect(imageBytes("status = 'rejected'")).toBe(0);
  });

  it("판독 중에 프로세스가 멈춰 리스가 끝난 올리기는 tick 이 '다시 올려 주세요'로 끝낸다", async () => {
    const reads = holdReads();
    const res = await postAsync(await photo(), "a05-stuck-ticket-01");
    const { docId } = await res.json();
    await until(() => reads.pending === 1, "판독 시작");
    // 이 프로세스가 멈췄다고 친다: 리스가 끝날 만큼 시간이 흐르고, 다른 프로세스가 tick 을 부른다
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 5 * 60_000);
    const G = globalThis as unknown as { __claimIeumProcess?: unknown };
    const mine = G.__claimIeumProcess;
    G.__claimIeumProcess = undefined;
    try { settleDueClaims(); } finally { G.__claimIeumProcess = mine; }
    const row = all<{ status: string; readState: string; issues: string; bytes: number }>(
      "SELECT status, readState, issues, length(image) AS bytes FROM ci_docs WHERE id = ?", docId,
    )[0];
    expect(row).toMatchObject({ status: "rejected", readState: "done", bytes: 0 });
    expect(row.issues).toContain("다시 올려 주세요");
    // 멈췄던 판독이 뒤늦게 끝나도 결과를 덮어쓰지 않는다
    vi.mocked(readDocument).mockResolvedValue(kimReceipt());
    reads.releaseAll();
    await until(() => readGateStats().active === 0, "멈춘 판독 끝");
    expect(all<{ status: string }>("SELECT status FROM ci_docs WHERE id = ?", docId)[0].status).toBe("rejected");
    // 진행표는 그 사정을 말한다
    expect((await progress("a05-stuck-ticket-01")).progress).toMatchObject({ phase: "done" });
    expect(uploadProgress(self("u_kim"), "a05-stuck-ticket-01")).toMatchObject({ phase: "done" });
  });
});
