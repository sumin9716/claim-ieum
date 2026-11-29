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

import {
  casesOf, caseView, claimView, claimsOf, draftClaim, findGaps, flushJobs, removeFromDraft, retryReview, sendClaim, summaryFor, uploadDoc,
  type CaseView,
} from "@/lib/claims";
import { docsOfClaim, updateClaim, updateDoc } from "@/lib/claims/store";
import { AppError, activeDelegation, decideDelegation, getUser, notificationsFor, requestDelegation, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc, docTypesOf, findHospitalByName, setLinkStatus, setOnline, visitsOfPatient } from "@/lib/hospital";
import { claimsOf as insurerClaimsOf, getClaim as insurerClaim, getReview } from "@/lib/insurer";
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
async function sendThree(tweak?: (c: CaseView, docType: DocType, p: ParsedDoc) => void) {
  const kim = self("u_kim");
  findGaps(kim);
  const cases = [at("달구벌대학교병원", "2026-04-16"), at("범어든든내과의원", "2026-07-30"), at("범어든든내과의원", "2026-05-15")];
  const shas = cases.map((c) => teach(c, tweak && ((t, p) => tweak(c, t, p))));
  const draft = draftClaim(kim, cases.map((c) => c.id));
  const sent = await sendClaim(kim, draft.id);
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
    const { kim, cases, draft, sent } = await sendThree();
    // 보내기는 판독을 기다리지 않고 돌아온다: 접수는 끝났고, 금액은 아직 범위다
    expect(sent.docsToRead).toBe(7);
    expect(sent.claim).toMatchObject({ state: "sent", status: "received", estExact: false });
    expect(sent.claim.review).toMatchObject({ state: "queued", total: 7, done: 0, result: null });
    // 서류를 읽기 전의 어림이라 금액(어림의 작은 쪽) 대신 범위를 보낸다 (v3 2차 검토 R2-11 — 전에는 estAmount: draft.estAmount 를 기대했다)
    expect(insurerClaim(sent.receiptNo)).toMatchObject({ estAmount: null, estRange: { low: draft.estLow, high: draft.estHigh }, review: null });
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
    const { kim, cases, sent } = await sendThree((c, docType, p) => {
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
    const { kim, cases } = await sendThree((c, docType, p) => {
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
    const { kim, cases, draft, sent } = await sendThree();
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
    const { kim, draft, sent } = await sendThree();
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
    const { kim, draft } = await sendThree();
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

// ───────────────────────── v3 검토 회귀 (CLAIMS-B) ─────────────────────────

const statusOf = async (fn: () => unknown): Promise<number> => {
  try {
    await fn();
  } catch (e) {
    if (e instanceof AppError) return e.status;
    throw e;
  }
  return 0;
};
const errorOf = async (fn: () => unknown): Promise<AppError> => {
  try {
    await fn();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("AppError 가 나지 않았다");
};
const DALGU = "달구벌대학교병원";
const dalgu = () => findHospitalByName(DALGU)!;
/** 병원 기록의 그 진료 (건에 visitId 가 없어도 찾는다) */
const visitOf = (userId: string, hospital: string, date: string) => {
  const u = getUser(userId)!;
  const h = findHospitalByName(hospital)!;
  return visitsOfPatient(u).find((v) => v.hospitalId === h.id && v.date === date)!;
};
/** 그 진료의 서류를 병원에서 받아 사진으로 올린 것처럼 올린다 (대역이 완벽하게 읽는다) */
async function uploadPaper(ctx: Ctx, c: CaseView, hospital: string, types: DocType[], tweak?: (t: DocType, p: ParsedDoc) => void) {
  const v = visitOf(ctx.subject.id, hospital, c.date);
  const have = docTypesOf(v.id);
  for (const t of types) {
    if (!have.includes(t)) throw new Error(`${hospital} ${c.date} 에 ${t} 이(가) 없다 (${have.join(",")})`);
    const model = buildDoc(v.id, t)!;
    const png = renderDoc(model);
    const p = perfect(model);
    tweak?.(t, p);
    ocr.table.set(sha(png), p);
    const r = await uploadDoc(ctx, png, "photo", { caseId: c.id });
    if (r.doc.status === "rejected") throw new Error(`올리기 거부: ${r.doc.issues.join(" / ")}`);
  }
  return caseView(ctx, c.id);
}
/** 종이 경로로 낼 때 필요한 서류 (영수증 · 비급여면 세부내역서 · 질병분류기호 서류) */
const paperSet = (visitId: string): DocType[] => {
  const have = docTypesOf(visitId);
  const receipt = (["receipt", "simple_receipt", "pharmacy_receipt"] as DocType[]).find((t) => have.includes(t))!;
  return [receipt, ...(["detail", "visit_cert"] as DocType[]).filter((t) => have.includes(t))];
};

describe("flow-1 — 청구서에 담긴 종이 건이 있을 때 다시 찾아도 같은 진료가 두 건이 되지 않는다", () => {
  it("병원이 응답하지 않아 종이 건으로 청구서를 만든 뒤, 병원이 돌아와 다시 찾으면 그 건과 병원 기록만 잇는다 — 접수는 한 번", async () => {
    const kim = self("u_kim");
    setOnline(dalgu().id, false);
    const first = findGaps(kim);
    expect(first.unreachable.map((u) => u.hospitalName)).toContain(DALGU);
    // 조회하지 못한 병원은 찾기 뒤에도 요약에서 읽을 수 있다 (TODO unreachable)
    expect(summaryFor("u_kim")!.unreachable).toEqual([expect.objectContaining({ hospitalName: DALGU, reason: "HOSPITAL_OFFLINE", at: expect.any(String) })]);
    const paper = at(DALGU, "2026-04-16");
    expect(paper).toMatchObject({ route: "paper", blocked: "HOSPITAL_OFFLINE", visitId: null });
    const v = visitOf("u_kim", DALGU, "2026-04-16");
    const ready = await uploadPaper(kim, paper, DALGU, paperSet(v.id));
    expect(ready).toMatchObject({ stage: "ready", nextAction: "send" });
    const draft = draftClaim(kim, [paper.id]);

    setOnline(dalgu().id, true);
    const again = findGaps(kim);
    expect(again).toMatchObject({ created: 0, found: 0 });
    expect(summaryFor("u_kim")!.unreachable).toEqual([]);
    const same = casesOf("u_kim").filter((c) => c.hospitalName === DALGU && c.endDate === "2026-04-16");
    expect(same).toHaveLength(1);
    // 병원 기록과는 이었지만 경로·단계·청구서는 그대로다
    expect(same[0]).toMatchObject({ id: paper.id, visitId: v.id, route: "paper", stage: "drafted", claimId: draft.id });
    expect(notificationsFor("u_kim").filter((n) => n.title.includes("받지 못한 보험금")).length).toBe(1);

    const sent = await sendClaim(kim, draft.id);
    expect(sent).toMatchObject({ sent: true, transmissionNo: null });
    await flushJobs();
    const receipts = insurerClaimsOf("u_kim").filter((x) => x.cases.some((c) => c.hospitalName === DALGU && c.date === "2026-04-16"));
    expect(receipts).toHaveLength(1);
  });

  it("같은 진료를 가리키는 다른 건이 이미 청구서에 담겨 있으면 청구서를 만들지 않는다 (409)", async () => {
    const kim = self("u_kim");
    setOnline(dalgu().id, false);
    findGaps(kim);
    const paper = at(DALGU, "2026-04-16");
    await uploadPaper(kim, paper, DALGU, paperSet(visitOf("u_kim", DALGU, "2026-04-16").id));
    draftClaim(kim, [paper.id]);
    // 예전 버그처럼 같은 진료의 실손24 건이 하나 더 생겼다고 하자
    const { insertCase } = await import("@/lib/claims/store");
    const v = visitOf("u_kim", DALGU, "2026-04-16");
    const twin = insertCase({
      userId: "u_kim", visitId: v.id, hospitalId: dalgu().id, hospitalName: DALGU, hospitalType: dalgu().type, date: v.date, endDate: v.endDate,
      kind: "outpatient", dept: null, foundBy: "s24", route: "s24", blocked: null, stage: "found", skipReason: null, paid: paper.paid,
      cardPaymentId: null, s24DocTypes: ["receipt", "detail"], note: null,
    });
    const e = await errorOf(() => draftClaim(kim, [twin.id]));
    expect(e.status).toBe(409);
    expect(e.message).toContain("같은 진료는 한 번만");
  });
});

describe("flow-3 · flow-4 — 실손24 로 보낼 수 없게 된 실손24 건은 올린 사진으로 낸다", () => {
  it("병원 연계가 '준비 중'으로 바뀌면 종이 경로의 서류를 달라고 하고, 다 올리면 사진으로 보낸다 (전송번호 없음)", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at(DALGU, "2026-04-16");
    expect(c).toMatchObject({ route: "s24", nextAction: "send" });
    setLinkStatus(dalgu().id, "in_progress");
    const blocked = caseView(kim, c.id);
    expect(blocked.s24Now).toBe("LINK_IN_PROGRESS");
    expect(blocked.nextAction).toBe("need_docs");
    expect(blocked.missing.map((m) => m.id)).toContain("receipt");
    expect(summaryFor("u_kim")!.sendable).toBe(casesOf("u_kim").filter((x) => x.open && x.nextAction === "send").length);
    // 영수증 없이 청구서를 만들면 모자란 서류를 알려 준다
    expect(await statusOf(() => draftClaim(kim, [c.id]))).toBe(409);

    const ready = await uploadPaper(kim, c, DALGU, paperSet(c.visitId!));
    expect(ready).toMatchObject({ stage: "ready", nextAction: "send", missing: [] });
    expect(ready.explain).toContain("사진으로");
    const draft = draftClaim(kim, [c.id]);
    expect(draft.paperCases).toBe(1);
    const sent = await sendClaim(kim, draft.id);
    expect(sent).toMatchObject({ sent: true, transmissionNo: null });
    expect(caseView(kim, c.id)).toMatchObject({ route: "paper", blocked: "LINK_IN_PROGRESS", stage: "claimed" });
  });

  it("병원이 응답하지 않는 동안 안내대로 사진을 올리면 그 사진으로 보낸다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at(DALGU, "2026-04-16");
    setOnline(dalgu().id, false);
    expect(caseView(kim, c.id).explain).toContain("사진으로 올려도 돼요");
    await uploadPaper(kim, c, DALGU, paperSet(c.visitId!));
    const draft = draftClaim(kim, [c.id]);
    const sent = await sendClaim(kim, draft.id);
    expect(sent).toMatchObject({ sent: true, transmissionNo: null });
    expect(caseView(kim, c.id).route).toBe("paper");
  });

  it("청구서를 만든 뒤 연계가 풀려 사진이 없으면 보내지 못하고, 청구서를 지우고 사진을 올리라고 안내한다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at(DALGU, "2026-04-16");
    const draft = draftClaim(kim, [c.id]);
    setLinkStatus(dalgu().id, "unlinked");
    const v = caseView(kim, c.id);
    expect(v.nextAction).toBe("need_docs");
    expect(v.explain).toContain("청구서를 지우고");
    const r = await sendClaim(kim, draft.id);
    expect(r.sent).toBe(false);
    if (!r.sent) expect(r.reason).toContain("사진을 올린 뒤");
  });
});

describe("flow-5 · flow-6 — 청구서에 담긴 건도 기한이 흐른다", () => {
  const saved = process.env.DEMO_TODAY;
  afterEach(() => { process.env.DEMO_TODAY = saved; });

  it("보내기를 기다리는 청구서의 건도 기한 임박으로 세고, 기한이 지나면 보내기를 막는다 (실손24 로 보내지 않는다)", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at("범어든든내과의원", "2026-07-30");
    const draft = draftClaim(kim, [c.id]);
    expect(caseView(kim, c.id)).toMatchObject({ stage: "drafted", urgent: false });

    process.env.DEMO_TODAY = "2029-06-15"; // 기한 2029-07-30 까지 45일
    const near = caseView(kim, c.id);
    expect(near).toMatchObject({ stage: "drafted", urgent: true, daysLeft: 45 });
    const sum = summaryFor("u_kim")!;
    expect(sum.urgent).toBeGreaterThanOrEqual(1);
    expect(sum.urgentDrafted).toBe(1);
    expect(sum.nearestDeadline).toBe("2029-07-30");

    process.env.DEMO_TODAY = "2029-08-01"; // 기한 이틀 지남
    const late = caseView(kim, c.id);
    expect(late).toMatchObject({ stage: "drafted", nextAction: "none", urgent: false });
    expect(late.explain).toContain("기한");
    expect(late.explain).toContain("청구서를 지워");
    const e = await errorOf(() => sendClaim(kim, draft.id));
    expect(e.status).toBe(409);
    expect(e.message).toContain("기한");
    expect(insurerClaimsOf("u_kim")).toEqual([]);
    expect(claimView(kim, draft.id).state).toBe("draft");
  });
});

describe("flow-7 — 다 읽었지만 확인할 곳이 남은 '일부만 확정'은 다시 읽기로 알림만 쌓이지 않는다", () => {
  it("읽지 못한 서류가 없으면 다시 읽기는 409 이고, 알림 수가 그대로다", async () => {
    const { kim, draft } = await sendThree((c, docType, p) => {
      if (c.date === "2026-05-15" && docType === "simple_receipt") {
        p.fields.noncovered = { ...p.fields.noncovered!, value: 8000, confidence: 50 };
        p.checks.find((x) => x.id === "sum_total")!.ok = false;
        p.checks.find((x) => x.id === "sum_patient")!.ok = false;
      }
    });
    await flushJobs();
    expect(claimView(kim, draft.id).review).toMatchObject({ state: "partial", done: 7, total: 7 });
    const before = notificationsFor("u_kim").filter((n) => n.kind === "ocr").length;
    for (let i = 0; i < 3; i++) {
      const e = await errorOf(() => retryReview(kim, draft.id));
      expect(e.status).toBe(409);
      expect(e.message).toContain("다시 읽을 서류가 없어요");
    }
    await flushJobs();
    expect(notificationsFor("u_kim").filter((n) => n.kind === "ocr")).toHaveLength(before);
    expect(claimView(kim, draft.id).review.state).toBe("partial");
  });
});

describe("money-4 · flow-2 — 지급 알림은 서류 검토 결과가 붙은 뒤, 그 지급액으로 한 번만", () => {
  it("검토가 60초를 넘겨도 어림 금액으로 '들어왔어요'를 보내지 않는다", async () => {
    ocr.gated = true;
    const { sent } = await sendThree();
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start + 61_000);
    const early = claimsOf("u_kim")[0];
    expect(early.status).not.toBe("paid");
    expect(notificationsFor("u_kim").filter((n) => n.kind === "paid")).toHaveLength(0);

    ocr.gated = false;
    release(ocr.waiting.length);
    await flushJobs();
    vi.setSystemTime(start + 122_000);
    const paid = claimsOf("u_kim")[0];
    claimsOf("u_kim");
    expect(paid.status).toBe("paid");
    const review = getReview(sent.receiptNo)!;
    expect(paid.paidAmount).toBe(review.payable);
    const notes = notificationsFor("u_kim").filter((n) => n.kind === "paid");
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe(`보험금 ${review.payable.toLocaleString("ko-KR")}원이 들어왔어요`);
    expect(notes[0].body).toContain("모의");
  });
});

describe("money-11 — 9건 이상 청구서의 검토 결과 줄 이름", () => {
  it("건마다 한 줄로 줄일 때 금액 칸이 예상 보험금이라고 이름에 밝힌다", async () => {
    const jung = self("u_jung");
    findGaps(jung);
    const picks = casesOf("u_jung").filter((c) => c.open && c.route === "s24" && c.nextAction === "send").slice(0, 9);
    expect(picks.length).toBe(9);
    for (const c of picks) teach(c);
    const draft = draftClaim(jung, picks.map((c) => c.id));
    const sent = await sendClaim(jung, draft.id);
    if (!sent.sent) throw new Error(sent.reason);
    await flushJobs();
    const lines = getReview(sent.receiptNo)!.lines.filter((l) => l.label !== "지급 예정액 합계");
    expect(lines.length).toBeGreaterThanOrEqual(9);
    for (const l of lines.filter((x) => x.label.includes("낸 돈"))) expect(l.label).toContain("예상 보험금 (낸 돈");
  });
});

describe("TODO removeFromDraft — 청구서에서 몇 건만 빼기", () => {
  it("가족이 준비한 청구서를 본인이 고쳐도 청구서와 작성한 사람은 그대로이고, '지워졌어요'가 아니라 '뺐어요'를 알린다", () => {
    const yoon = getUser("u_yoon")!, han = getUser("u_han")!;
    decideDelegation(han, requestDelegation(yoon, han.phone, "손녀", "claim"), "approve");
    const helper = { me: yoon, subject: han, delegation: activeDelegation("u_han", "u_yoon")!, canDraft: true, canSend: false };
    findGaps(helper);
    const picks = casesOf("u_han").filter((c) => c.open && c.nextAction === "send").slice(0, 2);
    expect(picks).toHaveLength(2);
    const draft = draftClaim(helper, picks.map((c) => c.id));
    const owner = self("u_han");
    const after = removeFromDraft(owner, draft.id, [picks[1].id]);
    expect(after).toMatchObject({ id: draft.id, caseIds: [picks[0].id], draftedBy: "u_yoon", state: "draft" });
    expect(after.estAmount).toBe(draft.cases[0].estimate.amount);
    expect(caseView(owner, picks[1].id)).toMatchObject({ claimId: null, open: true });
    expect(caseView(owner, picks[0].id)).toMatchObject({ claimId: draft.id, stage: "drafted" });
    const toYoon = notificationsFor("u_yoon").map((n) => n.title);
    expect(toYoon).toContain("한옥분 님이 청구서에서 1건을 뺐어요");
    expect(toYoon).not.toContain("준비해 둔 청구서가 지워졌어요");
  });

  it("다 빼거나, 없는 건을 빼거나, 보낸 청구서를 고치면 막는다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at("범어든든내과의원", "2026-07-30");
    const draft = draftClaim(kim, [c.id]);
    expect(await statusOf(() => removeFromDraft(kim, draft.id, [c.id]))).toBe(409);
    expect(await statusOf(() => removeFromDraft(kim, draft.id, ["gc_없음"]))).toBe(400);
    expect(await statusOf(() => removeFromDraft(kim, "cl_없음", [c.id]))).toBe(404);
  });
});

describe("두 번 누름 — 같은 청구서를 동시에 보내도 한 번만 접수된다", () => {
  it("겹친 두 번째 요청은 409, 접수는 하나", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at(DALGU, "2026-04-16");
    teach(c);
    const draft = draftClaim(kim, [c.id]);
    const [a, b] = await Promise.allSettled([sendClaim(kim, draft.id), sendClaim(kim, draft.id)]);
    const ok = [a, b].filter((x) => x.status === "fulfilled");
    const no = [a, b].filter((x) => x.status === "rejected") as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(no).toHaveLength(1);
    expect((no[0].reason as AppError).status).toBe(409);
    expect(insurerClaimsOf("u_kim")).toHaveLength(1);
    // 끝난 뒤 다시 누르면 같은 접수를 돌려준다
    const again = await sendClaim(kim, draft.id);
    expect(again).toMatchObject({ sent: true });
  });
});

describe("ux-4 — 서류로 0원이 확정된 건은 확인할 서류가 남아도 청구 대상으로 세지 않는다", () => {
  it("예방접종(보상 제외)으로 0원인 건에 '확인 필요' 서류가 붙어도 받을 돈·서류 요청에서 빠진다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at("범어든든내과의원", "2025-10-23");
    expect(c).toMatchObject({ route: "paper", open: true });
    const v = visitOf("u_kim", "범어든든내과의원", "2025-10-23");
    const have = docTypesOf(v.id);
    const receipt = (["receipt", "simple_receipt"] as DocType[]).find((t) => have.includes(t))!;
    await uploadPaper(kim, c, "범어든든내과의원", [receipt, "detail"]);
    const zero = caseView(kim, c.id);
    expect(zero).toMatchObject({ stage: "skipped", zeroReason: "excluded_item" });
    const openBefore = summaryFor("u_kim")!.open;
    // 확인서의 질병분류기호를 흐리게 읽었다 → 그 서류는 '확인 필요'
    const certType = (["visit_cert", "prescription"] as DocType[]).find((t) => have.includes(t))!;
    const after = await uploadPaper(kim, c, "범어든든내과의원", [certType], (_t, p) => {
      for (const f of Object.values(p.fields)) if (f) f.confidence = 30;
    });
    expect(after.docs.some((d) => d.status === "review")).toBe(true);
    expect(after).toMatchObject({ open: false, stage: "skipped", nextAction: "none", missing: [], zeroReason: "excluded_item" });
    expect(after.explain).toContain("받을 보험금이 없어요");
    expect(summaryFor("u_kim")!.open).toBe(openBefore);
  });
});
