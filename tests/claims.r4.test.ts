/**
 * 청구이음 — v3 4차 검토 회귀 테스트 (LOGIC4).
 *   R4-1 읽는 중에 보험사 담당자 확인으로 넘어가면 기다리는 것은 'staff' (2차 R2-2 — 3차에서 순서가 뒤집혔다). 읽는 중이면 그 사실을 덧붙인다
 *   R4-3 어림의 작은 쪽이 0원이면 서버 문구도 '많게는 X원까지' (format.rangeText 한 곳)
 *   R4-4 실손24 로 받은 영수증에는 '까닭 고르기'를 내놓지 않는다 (reasonAllowed false)
 *   R4-5 본인 확인을 기다리는 동안의 단계 이름 '서류 확인 대기', retryReview 409 문구
 *   R4-6 담당자 확인으로 넘길 '고친 금액'은 확정 예상액이 아니다 (어림 이유 held, 카드 결제액 기준 범위)
 *   R4-7 등록되지 않은 기관의 이름은 그대로 믿지 않는다 (hospitalName review)
 * 판독(readDocument)은 대역이다: 병원이 그린 서류 이미지의 지문 → 정답(truth)을 그대로 읽은 결과(perfect).
 */
import { createHash } from "node:crypto";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ocr = vi.hoisted(() => ({
  mode: "perfect" as "perfect" | "hold",
  table: new Map<string, unknown>(),
  held: [] as (() => void)[],
  fallback: null as unknown,
}));
vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  const { createHash: hash } = await import("node:crypto");
  return {
    ...real,
    readDocument: async (image: Buffer) => {
      if (ocr.mode === "hold") await new Promise<void>((r) => ocr.held.push(r));
      const p = ocr.table.get(hash("sha256").update(image).digest("hex")) ?? ocr.fallback;
      if (!p) throw new Error("대역이 모르는 이미지");
      return JSON.parse(JSON.stringify(p));
    },
  };
});


import {
  casesOf, caseView, claimView, claimsOf, confirmDoc, draftClaim, estimateNoteText, findGaps, flushJobs, retryReview, sendClaim, summaryFor, summaryText, uploadDoc, type CaseView,
} from "@/lib/claims";
import { judge } from "@/lib/claims/upload";
import { decideDelegation, getUser, notificationsFor, requestDelegation, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { rangeIs, rangeText } from "@/lib/format";
import { buildDoc, docTypesOf, findHospitalByName, visitsOfPatient } from "@/lib/hospital";
import { PAID_AFTER_SEC, confirmByStaff, getClaim as insurerClaim } from "@/lib/insurer";
import type { DocModel, DocType, FieldKey, OcrField, ParsedDoc, User } from "@/lib/types";
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const KEYS: FieldKey[] = ["hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"];
function perfect(m: DocModel): ParsedDoc {
  const t = m.truth as unknown as Record<string, string | number | null>;
  const fields: Partial<Record<FieldKey, OcrField<string | number>>> = {};
  for (const k of KEYS) if (t[k] !== null && t[k] !== undefined) fields[k] = { value: t[k]!, confidence: 95, bbox: { x0: 1, y0: 1, x1: 9, y1: 9 }, raw: String(t[k]), origin: "ocr" };
  const money = m.truth.totalAmount !== null;
  return {
    docType: m.docType, typeConfidence: 95, kind: m.truth.kind, fields,
    rows: (m.truth.rows ?? []).map((r) => ({ ...r, confidence: 92 })), drugs: (m.truth.drugs ?? []).map((d) => ({ ...d })),
    checks: [
      { id: "quality", label: "사진 품질", ok: true, detail: "" },
      ...(money ? [{ id: "sum_total", label: "진료비 총액", ok: true, detail: "" }] : []),
      ...(money && m.docType !== "detail" ? [{ id: "sum_patient", label: "환자부담 총액", ok: true, detail: "" }] : []),
      ...(m.docType === "detail" ? [{ id: "rows_sum", label: "줄의 합", ok: true, detail: "" }, { id: "row_split", label: "줄 검산", ok: true, detail: "" }] : []),
    ],
    confidence: 91, width: 1654, height: 2339, angle: 0, lines: [], ms: 3,
  } as ParsedDoc;
}
/** 병원 기록 한 건의 모든 서류를 대역이 알게 한다 (tweak 으로 읽은 값을 바꿀 수 있다) */
function teachVisit(visitId: string, tweak?: (t: DocType, p: ParsedDoc) => void): Map<DocType, Buffer> {
  const out = new Map<DocType, Buffer>();
  for (const t of docTypesOf(visitId)) {
    const m = buildDoc(visitId, t);
    if (!m) continue;
    const img = renderDoc(m);
    const p = perfect(m);
    tweak?.(t, p);
    ocr.table.set(sha(img), p);
    out.set(t, img);
  }
  return out;
}
const visitOf = (uid: string, hospitalId: string, date: string) => visitsOfPatient(getUser(uid)!).find((v) => v.hospitalId === hospitalId && v.date === date)!;
const at = (uid: string, hospital: string, date: string, extra?: (c: CaseView) => boolean) =>
  casesOf(uid).filter((c) => c.hospitalName === hospital && c.date === date && (!extra || extra(c)));
const tick = () => new Promise((r) => setTimeout(r, 15));
/** 시계를 앞으로 돌려 보험사의 '심사 중'·'지급' 단계를 본다 */
const later = (sec: number) => new Date(Date.now() + sec * 1000);
const PAID = PAID_AFTER_SEC + 5;
/** 청구이음 쪽 시계(claimView 의 '지금')까지 앞으로 돌린다 */
const clockAhead = (sec: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + sec * 1000);
};

beforeEach(() => {
  resetDemo();
  ocr.mode = "perfect";
  ocr.table.clear();
  ocr.held.length = 0;
  ocr.fallback = null;
});
afterEach(async () => {
  vi.useRealTimers();
  ocr.mode = "perfect";
  while (ocr.held.length) ocr.held.shift()!();
  await flushJobs();
});

/** 한옥분 수성튼튼정형외과의원 2026-06-02 (실손24, 어림 0~57,520) — 받은 영수증의 비급여를 흐리게 잘못 읽어 검산이 틀림 (tests/claims.r3 f5 와 같다) */
async function f5() {
  const han = self("u_han");
  findGaps(han);
  const c = at("u_han", "수성튼튼정형외과의원", "2026-06-02")[0];
  expect(c.route).toBe("s24");
  const truth: Record<string, number> = {};
  teachVisit(c.visitId!, (t, p) => {
    if (t === "receipt" || t === "simple_receipt") {
      for (const k of ["coveredSelf", "fullSelf", "noncovered", "totalAmount", "patientTotal"] as const) truth[k] = Number(p.fields[k]?.value ?? 0);
      p.fields.noncovered = { ...p.fields.noncovered!, value: 8000, confidence: 50 };
      p.checks.find((x) => x.id === "sum_total")!.ok = false;
      p.checks.find((x) => x.id === "sum_patient")!.ok = false;
    }
  });
  const d = draftClaim(han, [c.id]);
  const s = await sendClaim(han, d.id);
  if (!s.sent) throw new Error("보내지 못했다");
  await flushJobs();
  return { han, c, d, s, truth };
}

// ───────────────────────── R4-1 ─────────────────────────

describe("R4-1 — 읽는 중에 담당자 확인으로 넘어가면 기다리는 것은 'staff' (e2e J-02)", () => {
  /** 김영자 달구벌대학교병원 2026-04-16 (실손24) 을 보내고, 받은 서류를 읽는 도중에 멈춰 둔다 */
  async function sendKimHeld() {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at("u_kim", "달구벌대학교병원", "2026-04-16")[0];
    teachVisit(c.visitId!);
    ocr.mode = "hold";
    const d = draftClaim(kim, [c.id]);
    const s = await sendClaim(kim, d.id);
    if (!s.sent) throw new Error(s.reason);
    for (let i = 0; i < 200 && ocr.held.length < 1; i++) await tick();
    expect(ocr.held.length).toBeGreaterThan(0);
    return { kim, d, s };
  }

  it("접수 10분이 지나 담당자 확인이면 상태 줄과 기다림 글이 같은 것(담당자 확인)을 말하고, 아직 읽는다는 사실을 덧붙인다", async () => {
    const { kim, d } = await sendKimHeld();
    // 읽는 중(10분 전)에는 '읽는 중'
    const early = claimView(kim, d.id);
    expect(early.waitingForReview?.what).toBe("reading");
    clockAhead(700);
    const v = claimView(kim, d.id);
    expect(v.staffCheck).toBe("needed");
    // 3차에서는 'reading' 이었다 — 상태 줄 '보험사 담당자 확인 중' 아래에 '서류를 읽는 중이라 지급을 기다려요'
    expect(v.waitingForReview?.what).toBe("staff");
    expect(v.statusLabel).toBe("보험사 담당자 확인 중");
    expect(v.waitingForReview!.text).toContain("보험사 담당자가 원본을 확인해요(모의)");
    expect(v.waitingForReview!.text).toContain("서류도 아직 읽고 있어요 — 다 읽으면 담당자 확인 없이 바로 심사가 이어질 수 있어요");
    expect(v.waitingForReview!.text).not.toContain("서류를 읽는 중이라 지급을 기다려요");
    expect(v.waitingForReview!.canRetry).toBe(false);
    // 청구 내역 목록도 같다
    expect(claimsOf("u_kim").find((x) => x.id === d.id)).toMatchObject({ statusLabel: "보험사 담당자 확인 중", waitingForReview: { what: "staff" } });
  });

  it("읽기가 끝나 검토 결과가 정리되면 담당자 확인 없이 지급으로 이어진다 (덧붙인 말이 사실이다)", async () => {
    const { kim, d, s } = await sendKimHeld();
    while (ocr.held.length) ocr.held.shift()!();
    await flushJobs();
    expect(insurerClaim(s.receiptNo, later(700))).toMatchObject({ status: "paid", staffCheck: null });
    clockAhead(700);
    expect(claimView(kim, d.id)).toMatchObject({ status: "paid", waitingForReview: null, staffCheck: null });
  });
});

// ───────────────────────── R4-5 ─────────────────────────

describe("R4-5 — 본인 확인을 기다리는 동안은 '서류 확인 대기', 다시 읽기 409 는 확인 경로를 알린다", () => {
  it("what 'confirm' 이면 상태 줄도 '서류 확인 대기' (전에는 '보험사 담당자 확인 중')", async () => {
    const { han, d, s } = await f5();
    expect(insurerClaim(s.receiptNo, later(30))!.staffCheck).toBe("needed");
    clockAhead(30);
    const v = claimView(han, d.id);
    expect(v.waitingForReview?.what).toBe("confirm");
    expect(v.statusLabel).toBe("서류 확인 대기");
    expect(v.statusLabel).not.toContain("담당자");
    expect(claimsOf("u_han").find((x) => x.id === d.id)!.statusLabel).toBe("서류 확인 대기");
  });

  it("retryReview 409: '받은 서류의 확인할 곳을 확인해 주세요' (전에는 '우체국보험 심사에서 사람이 확인해요')", async () => {
    const { han, d } = await f5();
    let msg = "";
    try { retryReview(han, d.id); } catch (e) { msg = (e as Error).message; }
    expect(msg).toContain("받은 서류의 확인할 곳을 확인해 주세요");
    expect(msg).not.toContain("우체국보험 심사에서 사람이 확인해요");
  });
});

// ───────────────────────── R4-4 ─────────────────────────

describe("R4-4 — 실손24 로 받은 영수증에는 '까닭 고르기'를 내놓지 않는다", () => {
  it("받은 영수증의 금액을 고쳐 찾은 금액과 다르면: reasonAllowed false, '실손24 진료 기록의 금액 … 서류의 숫자를 다시 확인해 주세요', 까닭을 보내면 400", async () => {
    const { han, d, truth } = await f5();
    const docId = claimView(han, d.id).waitingForReview!.confirmDocs[0].docId;
    const add = 10000;
    const r = confirmDoc(han, docId, { noncovered: truth.noncovered + add, totalAmount: truth.totalAmount + add, patientTotal: truth.patientTotal + add });
    expect(r.doc.status).toBe("review");
    expect(r.doc.paidMismatch).toMatchObject({ receipt: truth.patientTotal + add, found: truth.patientTotal, reasonAllowed: false, how: "실손24 진료 기록의 금액" });
    const issue = r.doc.issues.find((x) => x.startsWith("영수증의 환자부담 총액"))!;
    expect(issue).toContain(`실손24 진료 기록의 금액(${truth.patientTotal.toLocaleString("ko-KR")}원)과 달라요 — 서류의 숫자를 다시 확인해 주세요`);
    expect(issue).not.toContain("까닭");
    expect(r.message).not.toContain("까닭");
    // 까닭을 보내면 아무 효과 없이 같은 글로 남던 것(3차) 대신 400 으로 알린다
    expect(() => confirmDoc(han, docId, {}, { paidReason: "split_payment" })).toThrow(/까닭을 고를 수 없어요/);
    // 숫자를 바르게 고치면 통과하고 자동 지급으로 돌아간다
    const ok = confirmDoc(han, docId, { noncovered: truth.noncovered, totalAmount: truth.totalAmount, patientTotal: truth.patientTotal });
    expect(ok.doc.status).toBe("ok");
    expect(ok.doc.paidMismatch).toBeNull();
  });

  it("사진으로 올린 영수증은 그대로 까닭을 고를 수 있다 (reasonAllowed true)", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = casesOf("u_kim").find((x) => x.open && x.route === "paper" && x.hospitalName === "범어든든내과의원" && x.paid === 10300)!;
    const v = visitOf("u_kim", findHospitalByName(c.hospitalName)!.id, c.date);
    const imgs = teachVisit(v.id, (t, p) => {
      if (t === "simple_receipt") for (const k of ["coveredSelf", "totalAmount", "patientTotal"] as const) p.fields[k] = { ...p.fields[k]!, value: Number(p.fields[k]!.value) + 5000 };
    });
    const up = await uploadDoc(kim, imgs.get("simple_receipt")!, "photo", { caseId: c.id });
    expect(up.doc.paidMismatch).toMatchObject({ receipt: 15300, found: 10300, reasonAllowed: true, how: "카드로 결제한 금액" });
  });
});

// ───────────────────────── R4-6 ─────────────────────────

describe("R4-6 — 담당자 확인으로 넘길 '고친 금액'은 확정 예상액이 아니다", () => {
  const MONEY = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"] as const;
  it("10배로 고친 영수증(held): 건은 어림(held, 카드 결제액 기준 범위), 설명은 고친 금액·카드 결제액, 청구서는 금액 없이 범위로 접수", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = casesOf("u_kim").find((x) => x.open && x.route === "paper" && x.hospitalName === "범어든든내과의원" && x.paid === 10300)!;
    const rough = { low: c.estimate.low, high: c.estimate.high };
    expect(c.estimate.exact).toBe(false);
    const v = visitOf("u_kim", findHospitalByName(c.hospitalName)!.id, c.date);
    const imgs = teachVisit(v.id, (t, p) => { if (t === "simple_receipt") p.fields.patientName = { ...p.fields.patientName!, confidence: 50 }; });
    const truth = buildDoc(v.id, "simple_receipt")!.truth as unknown as Record<string, number>;
    const up = await uploadDoc(kim, imgs.get("simple_receipt")!, "photo", { caseId: c.id });
    const corr: Record<string, number> = {};
    for (const k of MONEY) if (truth[k] != null) corr[k] = truth[k] * 10;
    confirmDoc(kim, up.doc.id, corr);
    const held = confirmDoc(kim, up.doc.id, {}, { paidReason: "split_payment" });
    expect(held.doc.amountHold?.held).toBe(true);
    for (const t of ["prescription", "visit_cert"] as const) await uploadDoc(kim, imgs.get(t)!, "photo", { caseId: c.id });
    const cv = caseView(kim, c.id);
    // 3차에서는 exact true · 약 93,000원 같은 '확정' 금액이었다 (담당자는 병원 기록으로 300원 지급)
    expect(cv.estimate.exact).toBe(false);
    expect(cv.estimate.roughReason).toBe("held");
    expect({ low: cv.estimate.low, high: cv.estimate.high }).toEqual(rough);
    expect(cv.stage).toBe("ready");
    expect(cv.explain).not.toContain("서류 확인이 끝났어요. 예상 보험금은");
    expect(cv.explain).toContain(`고친 영수증 금액(${(truth.patientTotal * 10).toLocaleString("ko-KR")}원)이 카드 결제액(10,300원)과 달라`);
    expect(cv.explain).toContain("보험사 담당자가 확인한 뒤 지급해요(모의)");
    expect(cv.explain).toContain("병원 기록으로 산정해요");
    expect(cv.explain).toContain(`카드 결제액 기준으로는 ${rangeIs(rough.low, rough.high)}`);
    // 화면의 '낸 돈'과 계산 줄은 어림에 쓴 카드 결제액을 쓴다 — 고친 금액은 따로 (4차 재검증: '낸 돈 103,000원 − 내가 내는 몫 102,700원')
    expect(cv.paid).toBe(10300);
    expect(cv.heldPaid).toBe(truth.patientTotal * 10);
    // 받을 돈 합계의 덧말도 '서류를 읽기 전의 어림'으로 세지 않는다
    const sum = summaryFor("u_kim")!;
    expect(sum.held).toBe(1);
    expect(estimateNoteText(sum)).toContain("1건은 고친 금액이라 보험사 담당자가 정할 때까지 찾을 때의 낸 돈으로 어림한 금액");
    const d = draftClaim(kim, [c.id]);
    expect(d.estExact).toBe(false);
    expect({ low: d.estLow, high: d.estHigh }).toEqual(rough);
    const s = await sendClaim(kim, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    const ins = insurerClaim(s.receiptNo, later(30))!;
    expect(ins.estAmount).toBeNull();
    expect(ins.estRange).toEqual(rough);
    expect(ins.cases[0].estimate).toBeNull();
    expect(ins.review!.holds!.map((x) => x.reason)).toEqual(["amount_changed"]);
    expect(claimView(kim, d.id).estExact).toBe(false);
    expect(claimView(kim, d.id).cases.map((x) => [x.paid, x.heldPaid])).toEqual([[10300, truth.patientTotal * 10]]);
    expect(caseView(kim, c.id).paid).toBe(10300);
    expect(confirmByStaff(s.receiptNo, later(120)).paidAmount).toBe(300);
  });
});

// ───────────────────────── R4-3 ─────────────────────────

describe("R4-3 — 하한이 0원인 범위는 서버 문구도 '많게는 X원까지' (format.rangeText)", () => {
  it("공용 함수", () => {
    expect(rangeText(0, 57520)).toBe("많게는 57,520원까지");
    expect(rangeIs(0, 57520)).toBe("많게는 57,520원까지예요");
    expect(rangeText(1150, 1320)).toBe("1,150원~1,320원");
    expect(rangeIs(1150, 1320)).toBe("1,150원~1,320원이에요");
    expect(rangeText(5000, 5000)).toBe("약 5,000원");
    expect(rangeIs(5000, 5000)).toBe("약 5,000원이에요");
    expect(rangeText(0, 0)).toBe("약 0원");
    expect(summaryText({ open: 1, low: 0, high: 57520, urgent: 0 })).toBe("청구할 수 있는 진료가 1건, 모두 받으면 많게는 57,520원까지예요.");
  });

  it("가족이 준비한 청구서 알림 · 본인이 보냈다는 가족 알림에 '0원~'이 없다 (fix3/verify/dev/r38fam3)", async () => {
    const han = getUser("u_han")!;
    const park = getUser("u_park")!;
    decideDelegation(han, requestDelegation(park, han.phone, "아들", "claim"), "approve");
    const fam: Ctx = { me: park, subject: han, delegation: null, canDraft: true, canSend: false };
    findGaps(fam);
    const c = at("u_han", "수성튼튼정형외과의원", "2026-06-02")[0];
    expect(c.estimate).toMatchObject({ low: 0, exact: false });
    teachVisit(c.visitId!);
    const d = draftClaim(fam, [c.id]);
    const toHan = notificationsFor("u_han").find((n) => n.title.includes("청구서를 준비했어요"))!;
    expect(toHan.body).toContain(`예상 금액은 많게는 ${c.estimate.high.toLocaleString("ko-KR")}원까지예요`);
    expect(toHan.body).not.toContain("0원~");
    const s = await sendClaim(self("u_han"), d.id);
    expect(s.sent).toBe(true);
    const toPark = notificationsFor("u_park").find((n) => n.title.includes("청구서를 보냈어요"))!;
    expect(toPark.body).toContain("많게는");
    expect(toPark.body).not.toContain("0원~");
  });
});

// ───────────────────────── R4-7 ─────────────────────────

describe("R4-7 — 등록 기관으로 정해지지 않은 서류의 기관 이름은 사람이 확인한다", () => {
  /** 이순돌의 영수증 한 장을 정답대로 읽은 결과에서 기관을 '등록되지 않은 이름'으로 바꾼다 (번호 두 칸은 읽지 못함) */
  function unlisted(name: string, origin: "ocr" | "user" = "ocr") {
    const v = visitsOfPatient(getUser("u_lee")!).find((x) => docTypesOf(x.id).includes("receipt"))!;
    const p = perfect(buildDoc(v.id, "receipt")!);
    delete p.fields.bizNo;
    delete p.fields.hospitalCode;
    p.fields.hospitalName = { ...p.fields.hospitalName!, value: name, raw: name, confidence: 99, origin };
    return { p, subject: getUser("u_lee")! as User };
  }

  it("판독은 ok(확신도 99)여도 등록된 기관에서 찾지 못한 이름이면 review — '등록된 병원·약국 목록에서 찾지 못했어요'", () => {
    const { p, subject } = unlisted("가상한빚병원");
    const j = judge(subject, "receipt", p, { status: "ok", issues: [], reviewFields: [] }, []);
    // 3차에서는 ok — '등록된 기관에서 찾지 못해 서류에 적힌 이름을 그대로 써요'
    expect(j.status).toBe("review");
    expect(j.issues).toContain("등록된 병원·약국 목록에서 찾지 못했어요 — 서류의 병원 이름이 맞는지 확인해 주세요");
    expect(j.reviewFields).toContain("hospitalName");
    expect(j.checks.find((x) => x.id === "hospital")).toMatchObject({ ok: false });
  });

  it("사람이 확인한 이름(origin user)이면 그 이름을 쓴다", () => {
    const { p, subject } = unlisted("가상한빛병원", "user");
    const j = judge(subject, "receipt", p, { status: "ok", issues: [], reviewFields: [] }, []);
    expect(j.status).toBe("ok");
    expect(j.hospitalName).toBe("가상한빛병원");
    expect(j.hospital).toBeNull();
    expect(j.checks.find((x) => x.id === "hospital")).toMatchObject({ ok: true });
    expect(j.checks.find((x) => x.id === "hospital")!.detail).toContain("확인한 이름");
  });

  it("올리기 → review, 그대로 맞다고 확인 → ok 이고 건의 기관 이름은 그 이름", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const v = visitsOfPatient(lee.subject).find((x) => docTypesOf(x.id).includes("receipt"))!;
    const m = buildDoc(v.id, "receipt")!;
    const img = renderDoc(m);
    const { p } = unlisted("가상한빛병원");
    ocr.table.set(sha(img), p);
    const up = await uploadDoc(lee, img, "photo");
    expect(up.doc.status).toBe("review");
    expect(up.doc.issues).toContain("등록된 병원·약국 목록에서 찾지 못했어요 — 서류의 병원 이름이 맞는지 확인해 주세요");
    expect(up.doc.reviewFields).toContain("hospitalName");
    const ok = confirmDoc(lee, up.doc.id, {});
    expect(ok.doc.issues.some((x) => x.startsWith("등록된 병원·약국 목록에서 찾지 못했어요"))).toBe(false);
    expect(ok.doc.hospitalName).toBe("가상한빛병원");
  });

  it("등록 기관(사업자등록번호·요양기관기호·이름)으로 찾은 서류는 그대로 ok", () => {
    const v = visitsOfPatient(getUser("u_lee")!).find((x) => docTypesOf(x.id).includes("receipt"))!;
    const p = perfect(buildDoc(v.id, "receipt")!);
    const j = judge(getUser("u_lee")!, "receipt", p, { status: "ok", issues: [], reviewFields: [] }, []);
    expect(j.status).toBe("ok");
    expect(j.hospital).not.toBeNull();
  });
});
