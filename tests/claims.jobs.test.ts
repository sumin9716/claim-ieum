/**
 * 청구이음 — 접수 뒤 서류 검토(백그라운드 작업)의 진행·실패·재시도.
 *
 * 판독 엔진을 대역으로 바꿔 빠르고 정해진 대로 돌린다: 전송받은 이미지의 지문으로 그 서류의 정답(DocModel.truth)을 찾아
 * 판독 결과 모양으로 돌려준다. 실제 OCR 로 도는 같은 흐름은 tests/claims.flow.test.ts 에 있다.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ocr = vi.hoisted(() => ({
  /** 이미지 지문 → 판독 결과 */
  table: new Map<string, unknown>(),
  /** true 면 판독이 문 앞에서 기다린다 (release 로 하나씩 보낸다) */
  gated: false,
  waiting: [] as (() => void)[],
  /** 이 지문의 이미지는 읽다가 실패한다 */
  fail: new Set<string>(),
  calls: 0,
}));
const insurerSwitch = vi.hoisted(() => ({ breakAttach: false }));

vi.mock("@/lib/ocr", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/ocr")>();
  const { createHash: hash } = await import("node:crypto");
  return {
    ...real,
    readDocument: async (image: Buffer) => {
      ocr.calls++;
      if (ocr.gated) await new Promise<void>((resolve) => ocr.waiting.push(resolve));
      const sha = hash("sha256").update(image).digest("hex");
      if (ocr.fail.has(sha)) throw new Error("인식 워커가 응답하지 않습니다");
      const parsed = ocr.table.get(sha);
      if (!parsed) throw new Error("대역이 모르는 이미지");
      return JSON.parse(JSON.stringify(parsed));
    },
  };
});
vi.mock("@/lib/insurer", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/insurer")>();
  return {
    ...real,
    attachReview: (...args: Parameters<typeof real.attachReview>) => {
      if (insurerSwitch.breakAttach) throw new Error("접수 시스템에 연결하지 못했습니다");
      return real.attachReview(...args);
    },
  };
});

import { casesOf, caseView, claimView, claimsOf, draftClaim, findGaps, flushJobs, retryReview, sendClaim, type CaseView } from "@/lib/claims";
import { docsOfClaim, updateClaim, updateDoc } from "@/lib/claims/store";
import { AppError, getUser, notificationsFor, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc } from "@/lib/hospital";
import { getClaim as insurerClaim, getReview } from "@/lib/insurer";
import { transmittableDocs } from "@/lib/silson24";
import type { DocModel, DocType, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const KEYS: FieldKey[] = [
  "hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal",
];

/** 서류의 정답을 판독 결과 모양으로 (완벽하게 읽은 것처럼) */
function perfect(m: DocModel): ParsedDoc {
  const t = m.truth as unknown as Record<string, string | number | null>;
  const fields: Partial<Record<FieldKey, OcrField<string | number>>> = {};
  for (const k of KEYS) if (t[k] !== null && t[k] !== undefined) fields[k] = { value: t[k], confidence: 95, bbox: { x0: 1, y0: 1, x1: 9, y1: 9 }, raw: String(t[k]), origin: "ocr" };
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

/** 그 건의 서류를 병원이 보낼 그대로 그려, 대역이 알아보게 등록한다. 서류 종류 → 이미지 지문 */
function teach(c: CaseView, tweak?: (docType: DocType, p: ParsedDoc) => void): Map<DocType, string> {
  const out = new Map<DocType, string>();
  for (const docType of transmittableDocs(c.visitId!)) {
    const model = buildDoc(c.visitId!, docType)!;
    const p = perfect(model);
    tweak?.(docType, p);
    const key = sha(renderDoc(model));
    ocr.table.set(key, p);
    out.set(docType, key);
  }
  return out;
}
const at = (hospital: string, date: string) => casesOf("u_kim").find((c) => c.hospitalName === hospital && c.date === date)!;
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!cond()) throw new Error("기다리던 일이 일어나지 않았다");
};
const release = (n: number) => { for (let i = 0; i < n; i++) ocr.waiting.shift()?.(); };

/** 김영자의 실손24 건 세 개(서류 7장)로 청구서를 만들어 보낸다 */
function sendThree(tweak?: (c: CaseView, docType: DocType, p: ParsedDoc) => void) {
  const kim = self("u_kim");
  findGaps(kim);
  const cases = [at("달구벌대학교병원", "2026-04-16"), at("범어든든내과의원", "2026-07-30"), at("범어든든내과의원", "2026-05-15")];
  const shas = cases.map((c) => teach(c, tweak && ((t, p) => tweak(c, t, p))));
  const draft = draftClaim(kim, cases.map((c) => c.id));
  const sent = sendClaim(kim, draft.id);
  if (!sent.sent) throw new Error(sent.reason);
  return { kim, cases, shas, draft, sent };
}

beforeEach(() => {
  resetDemo();
  ocr.table.clear();
  ocr.fail.clear();
  ocr.waiting.length = 0;
  ocr.gated = false;
  ocr.calls = 0;
  insurerSwitch.breakAttach = false;
});
afterEach(async () => {
  ocr.gated = false;
  release(ocr.waiting.length);
  await flushJobs();
});

describe("접수 뒤 서류 검토", () => {
  it("보내는 순간에는 읽지 않고, 접수 뒤에 한 장씩 읽으며 진행 상황(읽은 장수/전체)을 보여 준다", async () => {
    ocr.gated = true;
    const { kim, cases, draft, sent } = sendThree();
    // 보내기는 판독을 기다리지 않고 돌아온다: 접수는 끝났고, 금액은 아직 범위다
    expect(sent.docsToRead).toBe(7);
    expect(sent.claim).toMatchObject({ state: "sent", status: "received", estExact: false });
    expect(sent.claim.review).toMatchObject({ state: "queued", total: 7, done: 0, result: null });
    expect(insurerClaim(sent.receiptNo)).toMatchObject({ estAmount: draft.estAmount, review: null });
    // 받은 서류는 보관함에 들어 있고(아직 읽지 않음) 건에 붙어 보인다
    const pending = caseView(kim, cases[0].id).docs;
    expect(pending.map((d) => [d.source, d.readState, d.status])).toEqual([["s24", "pending", "review"], ["s24", "pending", "review"]]);
    expect(docsOfClaim(draft.id).every((d) => d.transferSha256 && d.transferSha256 !== d.sha256)).toBe(true);

    // 두 장씩 나란히 읽는다
    await until(() => ocr.waiting.length === 2);
    expect(claimsOf("u_kim")[0].review).toMatchObject({ state: "running", done: 0, total: 7 });
    release(2);
    await until(() => claimsOf("u_kim")[0].review.done === 2);
    expect(claimsOf("u_kim")[0].review).toMatchObject({ state: "running", total: 7, result: null });
    await until(() => ocr.waiting.length === 2);
    release(2);
    await until(() => claimsOf("u_kim")[0].review.done === 4);

    ocr.gated = false;
    release(ocr.waiting.length);
    await flushJobs();
    expect(ocr.calls).toBe(7);
    const done = claimsOf("u_kim")[0];
    expect(done.review).toMatchObject({ state: "done", done: 7, total: 7, error: null });
    // 달구벌 63,300 + 영양주사(보상 제외) 0 + 범어든든 300
    expect(done).toMatchObject({ estAmount: 63600, estLow: 63600, estHigh: 63600, estExact: true });
    expect(done.cases.map((c) => c.estimate)).toEqual([
      { amount: 63300, low: 63300, high: 63300, exact: true }, { amount: 0, low: 0, high: 0, exact: true }, { amount: 300, low: 300, high: 300, exact: true },
    ]);
    const review = getReview(sent.receiptNo)!;
    expect(review.payable).toBe(63600);
    expect(review.docs).toHaveLength(7);
    expect(review.docs.every((d) => d.status === "ok")).toBe(true);
    // 보상 제외 사유가 검토 결과와 건에 드러난다
    expect(review.flags.some((f) => f.includes("범어든든내과의원 2026-07-30") && f.includes("영양제") && f.includes("50,000원"))).toBe(true);
    expect(caseView(kim, cases[1].id)).toMatchObject({ stage: "claimed", confirmed: true, excluded: 50000, zeroReason: "excluded_item" });
    expect(caseView(kim, cases[1].id).estimate.amount).toBe(0);
    const note = notificationsFor("u_kim").find((n) => n.kind === "ocr")!;
    expect(note.title).toBe("서류 7장을 읽었어요");
    expect(note.body).toContain("63,600원");
    expect(note.body).toContain("보상되지 않는 항목");
  });

  it("실손24 로 받은 서류는 이름이 흐리게 읽혀도, 금액 검산이 맞고 조회 금액과 같으면 금액을 쓴다. 금액이 어긋나면 쓰지 않는다", async () => {
    const { kim, cases, sent } = sendThree((c, docType, p) => {
      // 달구벌 영수증: 환자 이름의 확신도가 낮다 → 판독은 '확인 필요'지만 금액은 믿을 수 있다
      if (c.date === "2026-04-16" && docType === "receipt") p.fields.patientName!.confidence = 35;
      // 범어든든 5월 영수증: 비급여 칸을 잘못 읽어 검산이 깨졌다
      if (c.date === "2026-05-15" && docType === "simple_receipt") {
        p.fields.noncovered = { ...p.fields.noncovered!, value: 8000, confidence: 50 };
        p.checks.find((x) => x.id === "sum_total")!.ok = false;
        p.checks.find((x) => x.id === "sum_patient")!.ok = false;
      }
    });
    await flushJobs();
    const done = claimsOf("u_kim")[0];
    // 금액을 확정하지 못한 건이 있어 '일부만 확정'
    expect(done.review).toMatchObject({ state: "partial", done: 7, total: 7 });
    expect(done.estExact).toBe(false);
    const blurry = caseView(kim, cases[0].id);
    expect(blurry).toMatchObject({ confirmed: true, coveredSelf: 33300, noncovered: 50000 });
    expect(blurry.docs.find((d) => d.docType === "receipt")).toMatchObject({ status: "review", readState: "done" });
    const broken = caseView(kim, cases[2].id);
    expect(broken).toMatchObject({ confirmed: false, coveredSelf: null, stage: "claimed" });
    expect(broken.estimate.exact).toBe(false);
    const review = getReview(sent.receiptNo)!;
    expect(review.flags.some((f) => f.includes("범어든든내과의원 2026-05-15") && f.includes("확정하지 못했어요"))).toBe(true);
    expect(review.flags.some((f) => f.includes("사람이 확인해야 하는 서류가 2장"))).toBe(true);
    expect(review.docs.filter((d) => d.status === "review")).toHaveLength(2);
    // 확정하지 못한 건은 낸 돈 기준의 어림(300원)으로 넣는다
    expect(review.payable).toBe(63300 + 0 + 300);
    expect(notificationsFor("u_kim").find((n) => n.kind === "ocr")!.body).toContain("확정하지 못한 진료");
  });

  it("병원이 보낸 서류 종류와 읽은 모양이 다르거나 이름이 다르게 읽혀도 버리지 않고 표시한다", async () => {
    const { kim, cases } = sendThree((c, docType, p) => {
      if (c.date === "2026-05-15" && docType === "prescription") p.docType = "visit_cert";
      if (c.date === "2026-05-15" && docType === "detail") p.fields.patientName!.value = "김영지";
    });
    await flushJobs();
    const v = caseView(kim, cases[2].id);
    const rx = v.docs.find((d) => d.docType === "prescription")!;
    expect(rx.status).toBe("review");
    expect(rx.issues[0]).toContain("병원이 보낸 서류는 처방전인데");
    // 실손24 가 본인 확인을 거쳐 보낸 서류라 이름 오독으로 거부하지 않는다
    expect(v.docs.find((d) => d.docType === "detail")).toMatchObject({ status: "ok" });
    expect(v).toMatchObject({ confirmed: true, coveredSelf: 10300 });
  });
});

describe("서류 검토가 실패할 때 — 접수는 유지하고 실패를 드러낸다", () => {
  it("한 장을 읽지 못하면 '일부만 확정'으로 남기고, 다시 읽기로 마저 읽는다", async () => {
    findGaps(self("u_kim"));
    const target = teach(at("범어든든내과의원", "2026-05-15")).get("simple_receipt")!;
    ocr.fail.add(target);
    resetDemo();
    const { kim, cases, draft, sent } = sendThree();
    await flushJobs();

    const partial = claimsOf("u_kim")[0];
    expect(partial).toMatchObject({ state: "sent", receiptNo: sent.receiptNo, status: "received" });
    expect(partial.review).toMatchObject({ state: "partial", done: 7, total: 7 });
    expect(insurerClaim(sent.receiptNo)).toBeDefined();
    const failed = docsOfClaim(draft.id).filter((d) => d.readState === "failed");
    expect(failed).toHaveLength(1);
    expect(failed[0].issues[0]).toContain("인식 워커가 응답하지 않습니다");
    expect(getReview(sent.receiptNo)!.flags.some((f) => f.includes("읽지 못한 서류"))).toBe(true);
    expect(getReview(sent.receiptNo)!.docs.filter((d) => d.status === "failed")).toHaveLength(1);
    expect(caseView(kim, cases[2].id)).toMatchObject({ stage: "claimed", confirmed: false });
    expect(caseView(kim, cases[0].id)).toMatchObject({ confirmed: true });

    // 다시 읽기: 읽지 못한 한 장만 다시 읽는다
    ocr.fail.clear();
    const calls = ocr.calls;
    const queued = retryReview(kim, draft.id);
    expect(queued.review).toMatchObject({ state: "queued", done: 6, total: 7 });
    await flushJobs();
    expect(ocr.calls).toBe(calls + 1);
    const done = claimsOf("u_kim")[0];
    expect(done.review).toMatchObject({ state: "done", done: 7, total: 7 });
    expect(done).toMatchObject({ estAmount: 63600, estExact: true });
    expect(getReview(sent.receiptNo)!.payable).toBe(63600);
    // 다 끝난 검토는 다시 돌릴 수 없다
    let status = 0;
    try { retryReview(kim, draft.id); } catch (e) { status = (e as AppError).status; }
    expect(status).toBe(409);
  });

  it("작업 자체가 실패해도 접수는 그대로이고, 실패가 기록되어 알림과 화면에 나온다", async () => {
    insurerSwitch.breakAttach = true;
    const { kim, draft, sent } = sendThree();
    await flushJobs();
    const broken = claimView(kim, draft.id);
    expect(broken).toMatchObject({ state: "sent", receiptNo: sent.receiptNo, status: "received" });
    expect(broken.review).toMatchObject({ state: "failed", done: 7, total: 7, result: null });
    expect(broken.review.error).toContain("접수 시스템에 연결하지 못했습니다");
    expect(insurerClaim(sent.receiptNo)).toMatchObject({ claimId: draft.id, review: null });
    expect(notificationsFor("u_kim").some((n) => n.title === "받은 서류를 다 읽지 못했어요" && n.body.includes("접수는 그대로"))).toBe(true);
    // 실패한 상태로 두어도 화면을 그릴 때마다 저절로 다시 돌지는 않는다
    claimsOf("u_kim");
    await flushJobs();
    expect(claimView(kim, draft.id).review.state).toBe("failed");

    insurerSwitch.breakAttach = false;
    const calls = ocr.calls;
    retryReview(kim, draft.id);
    await flushJobs();
    // 서류는 이미 읽어 두었으니 다시 읽지 않고 결과만 붙인다
    expect(ocr.calls).toBe(calls);
    expect(claimView(kim, draft.id).review).toMatchObject({ state: "done", error: null });
    expect(getReview(sent.receiptNo)!.payable).toBe(63600);
  });

  it("서버가 다시 떠서 멈춘 검토는 청구 내역을 볼 때 이어서 읽는다", async () => {
    const { kim, draft } = sendThree();
    await flushJobs();
    // 서버가 꺼졌던 것처럼: 읽다 만 상태로 되돌린다 (받은 서류는 보관함에 그대로 있다)
    const docs = docsOfClaim(draft.id);
    for (const d of docs.slice(0, 3)) updateDoc(d.id, { readState: "pending", status: "review", parsed: null, issues: ["받은 서류를 읽는 중이에요"] });
    updateClaim(draft.id, { reviewState: "running", reviewDone: 4 });
    const calls = ocr.calls;

    expect(claimsOf("u_kim")[0].review.state).toMatch(/running|queued/);
    await flushJobs();
    expect(ocr.calls).toBe(calls + 3);
    expect(claimView(kim, draft.id).review).toMatchObject({ state: "done", done: 7, total: 7 });
    expect(claimView(kim, draft.id)).toMatchObject({ estAmount: 63600, estExact: true });
  });
});
