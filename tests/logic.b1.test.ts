/**
 * 6차 LOGIC-b 1단계 회귀 테스트 (FINAL-PLAN 2절 A02 · 5절 계약).
 *   W   5차 남은 한계 — 혼자 보내면 0원인데 같은 날 짝 건을 지금 함께 담을 수 없는 건은 CaseView.waitMate(까닭)로 표시하고
 *       Summary.sendable('바로 보낼 수 있어요')에서 빼서 Summary.waitMate('같은 날 다른 건과 함께')로 센다
 *   A02 '받지 못할 수도 있어요' 신호(CaseView.mayNotPay) · 합계 두 겹(Summary.sure·maybe) · 창구에서 처음부터 달라고 할 서류(counterDocs)
 *       · 서류 이름 '진료비 세부내역서' 하나 · 서류값과 받을 돈 견주기
 *   A08 목록 순서 = 청구공백 점수 v2(@/lib/ai/priority — byPriority), CaseView.priority · batchKey
 * 판독(readDocument)은 대역이다: 병원이 그린 서류 이미지의 지문 → 정답(truth)을 그대로 읽은 결과(perfect).
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ocr = vi.hoisted(() => ({ table: new Map<string, unknown>() }));
vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  const { createHash: hash } = await import("node:crypto");
  return {
    ...real,
    readDocument: async (image: Buffer) => {
      const p = ocr.table.get(hash("sha256").update(image).digest("hex"));
      if (!p) throw new Error("대역이 모르는 이미지");
      return JSON.parse(JSON.stringify(p));
    },
  };
});

import { byPriority } from "@/lib/ai/priority";
import { casesOf, caseView, draftClaim, findGaps, flushJobs, removeFromDraft, summaryFor, uploadDoc, type CaseView } from "@/lib/claims";
import { getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc, docTypesOf, findHospitalByName, visitsOfPatient } from "@/lib/hospital";
import { CERT_FEE_MAX, certFeeNote, requiredDocs } from "@/lib/rules";
import { DOC_LABEL, type DocModel, type DocType, type FieldKey, type OcrField, type ParsedDoc } from "@/lib/types";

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
/** 병원 기록 한 건의 모든 서류를 대역이 알게 한다 */
function teachVisit(visitId: string): Map<DocType, Buffer> {
  const out = new Map<DocType, Buffer>();
  for (const t of docTypesOf(visitId)) {
    const m = buildDoc(visitId, t);
    if (!m) continue;
    const img = renderDoc(m);
    ocr.table.set(sha(img), perfect(m));
    out.set(t, img);
  }
  return out;
}
const visitOf = (uid: string, hospitalId: string, date: string) => visitsOfPatient(getUser(uid)!).find((v) => v.hospitalId === hospitalId && v.date === date)!;
/** 건의 병원 기록으로 서류를 올린다 (only: 올릴 종류) */
async function uploadFor(ctx: Ctx, c: CaseView, only?: readonly DocType[]) {
  const v = c.visitId ? { id: c.visitId } : visitOf(ctx.subject.id, findHospitalByName(c.hospitalName)!.id, c.date);
  for (const [t, img] of teachVisit(v.id)) if (!only || only.includes(t)) await uploadDoc(ctx, img, "photo", { caseId: c.id });
}
const one = (uid: string, hospital: string, date: string) => casesOf(uid).find((c) => c.hospitalName === hospital && c.date === date)!;
const PERSONAS = ["u_kim", "u_lee", "u_jung", "u_han", "u_parkms"] as const;
const findAll = () => { for (const id of PERSONAS) findGaps(self(id)); };

beforeEach(() => {
  resetDemo();
  ocr.table.clear();
});
afterEach(async () => {
  await flushJobs();
});

// ───────────────────────── W: 혼자 0원 + 짝을 함께 담을 수 없음 ─────────────────────────

describe("W — 혼자 보내면 0원이고 같은 날 짝 건을 지금 함께 담을 수 없는 건은 '바로 보낼 수 있어요'에서 빠진다 (v3 5차 남은 한계)", () => {
  it("이순돌 내당내과의원 2024-03-11(서류를 다 올림) + 내당약국(서류 없음): waitMate 에 까닭, sendable 에서 빠지고 waitMate 로 센다. 약국 서류를 갖추면 풀린다", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const before = summaryFor("u_lee")!;
    // 찾은 직후: 혼자 0원인 짝(실손24 2026-02-23 내과·약국)은 둘 다 청구서에 바로 담을 수 있어 waitMate 가 아니다.
    // 실손24 내당약국 2026-06-30 은 짝(평리비뇨의학과의원 — 종이, 서류 없음)을 담을 수 없어 처음부터 waitMate 다
    const waiting = casesOf("u_lee").filter((c) => c.waitMate !== null);
    expect(waiting.map((c) => `${c.hospitalName} ${c.date}`)).toEqual(["내당약국 2026-06-30"]);
    expect(waiting[0].waitMate).toContain("평리비뇨의학과의원 건에 진료비 계산서·영수증");
    expect(waiting[0].nextAction).toBe("send");
    expect(before.waitMate).toBe(1);

    const c = one("u_lee", "내당내과의원", "2024-03-11");
    const rx = one("u_lee", "내당약국", "2024-03-11");
    await uploadFor(lee, c);
    const cv = caseView(lee, c.id);
    // 이 건 자신의 서류는 다 갖췄다 (nextAction 은 그대로 send — 화면의 '같은 날 다른 건과 함께' 상자가 이것과 waitMate 로 그린다)
    expect(cv).toMatchObject({ open: true, stage: "ready", nextAction: "send", aloneEstimate: { low: 0, high: 0 } });
    expect(cv.waitMate).toContain("내당약국");
    expect(cv.waitMate).toContain("이 건만 보내면 공제를 따로 빼서 0원");
    // 왜 지금 함께 담을 수 없는지: 약국 건의 서류가 모자란다 (그 서류 이름까지)
    expect(cv.waitMate).toContain("약제비 계산서·영수증");
    // 건 설명은 평소 말(함께 담아 보내야 해요 — 이 건만 보내면 0원) 뒤에 짝 건의 사정을 붙인다
    expect(cv.explain).toContain("내당약국 건과 한 청구서에 함께 담아 보내야 해요");
    expect(cv.explain).toContain("내당약국 건에 약제비 계산서·영수증이 더 필요해요");
    // 약국 건은 서류가 필요한 건이라 waitMate 가 아니다
    expect(caseView(lee, rx.id)).toMatchObject({ nextAction: "need_docs", waitMate: null });

    const mid = summaryFor("u_lee")!;
    expect(mid.sendable).toBe(before.sendable);
    expect(mid.waitMate).toBe(before.waitMate + 1);
    expect(mid.needDocs).toBe(before.needDocs - 1);

    await uploadFor(lee, rx);
    expect(caseView(lee, c.id).waitMate).toBeNull();
    expect(caseView(lee, rx.id).waitMate).toBeNull();
    const after = summaryFor("u_lee")!;
    expect(after.waitMate).toBe(before.waitMate);
    expect(after.sendable).toBe(before.sendable + 2);
  });

  it("짝이 작성 중인 다른 청구서에 담겨 있으면(실손24 2026-02-23 약국을 뺌): 약국 건은 waitMate 가 아니다 — 고르면 그 청구서에 더해진다", () => {
    // 2단계(b2 — draftClaim 겹침, 6차 A12)가 그 청구서를 고쳐 함께 담으므로 이 건은 바로 담을 수 있다. 1단계의 기대(waitMate '청구서에 담겨 있어요',
    // Summary.waitMate 2)를 b1 이 적어 둔 대로 바꿨다: waitMate null, Summary.waitMate 1, 고르면 같은 청구서에 두 건
    const lee = self("u_lee");
    findGaps(lee);
    const a = one("u_lee", "내당내과의원", "2026-02-23"), p = one("u_lee", "내당약국", "2026-02-23");
    const d = draftClaim(lee, [a.id]);
    expect(d.cases.map((x) => x.id).sort()).toEqual([a.id, p.id].sort());
    removeFromDraft(lee, d.id, [p.id]);
    const pv = caseView(lee, p.id);
    expect(pv).toMatchObject({ open: true, nextAction: "send", aloneEstimate: { low: 0, high: 0 }, waitMate: null });
    // 찾은 직후의 waitMate(내당약국 2026-06-30) 하나뿐
    expect(summaryFor("u_lee")!.waitMate).toBe(1);
    const again = draftClaim(lee, [p.id]);
    expect(again.id).toBe(d.id);
    expect(again.cases.map((x) => x.id).sort()).toEqual([a.id, p.id].sort());
  });
});

// ───────────────────────── A02 ─────────────────────────

describe("A02 — '받지 못할 수도 있어요' 신호 (모의 규칙)", () => {
  it("시연 인물 다섯: 신호는 건강검진·피부과 진료과(HK·HC1·HC2)와 검진 센터가 있는 병원의 큰 금액(L5)에만 — 받을 돈이 있는 건·치과(K9)에는 없다", () => {
    findAll();
    const flagged = PERSONAS.flatMap((id) => casesOf(id).filter((c) => c.mayNotPay !== null).map((c) => `${id} ${c.hospitalName} ${c.date}`)).sort();
    expect(flagged).toEqual([
      "u_han 대구시민종합병원 2026-02-20",
      "u_han 동성로맑은피부과의원 2026-05-11",
      "u_han 동성로맑은피부과의원 2026-09-12",
      "u_lee 칠곡효사랑병원 2026-01-31",
    ]);
    for (const id of PERSONAS) for (const c of casesOf(id)) if (c.dept === "치과") expect(c.mayNotPay).toBeNull();
  });

  it("한옥분 건강검진(대구시민종합병원 2026-02-20, 실손24): 까닭과 먼저 물어볼 말, 어림의 작은 쪽 0원, 통원확인서는 '먼저 병원에 물어보세요'로 — missing 에서 counterDocs 로", () => {
    findGaps(self("u_han"));
    const c = one("u_han", "대구시민종합병원", "2026-02-20");
    expect(c.mayNotPay!.why).toContain("건강검진");
    expect(c.mayNotPay!.askFirst).toContain("물어보세요");
    expect(c.estimate).toMatchObject({ exact: false, low: 0, amount: 0, high: 333000 });
    // 수수료가 드는 서류를 먼저 떼라고 하지 않는다 — 청구서를 만들 때 필요한 요건(required)은 그대로다
    expect(c.missing).toEqual([]);
    expect(c.required.map((r) => r.id)).toContain("diagnosis");
    expect(c.nextAction).toBe("need_docs");
    expect(c.counterDocs.map((d) => d.label)).toEqual(["통원확인서"]);
    expect(c.counterDocs[0].why).toContain("발급 수수료");
    expect(c.counterDocs[0].why).toContain("먼저 병원에 물어보고");
    expect(c.explain).toContain(c.mayNotPay!.askFirst!);
    expect(c.explain).toContain("창구에서 통원확인서를 한 번에 받아");
  });

  it("한옥분 피부과(동성로맑은피부과의원 2026-09-12, 종이): 창구에서 처음부터 달라고 할 서류 = 영수증·처방전·통원확인서 + 비급여를 몰라 세부내역서", () => {
    findGaps(self("u_han"));
    const c = one("u_han", "동성로맑은피부과의원", "2026-09-12");
    expect(c.mayNotPay!.why).toContain("미용");
    expect(c.missing).toEqual([]);
    expect(c.counterDocs.map((d) => d.label)).toEqual(["진료비 계산서·영수증", "처방전 (없으면 통원확인서)", "통원확인서", "진료비 세부내역서"]);
  });

  it("이순돌 칠곡효사랑병원 2026-01-31(진료과를 모르는 33만원 카드 결제, 검진 센터가 있는 병원): '건강검진이었을 수 있어요'", () => {
    findGaps(self("u_lee"));
    const c = one("u_lee", "칠곡효사랑병원", "2026-01-31");
    expect(c.dept).toBeNull();
    expect(c.mayNotPay!.why).toContain("건강검진");
    expect(c.estimate.low).toBe(0);
  });

  it("같은 병원·과의 지난 판독 꼬리표: 김영자 범어든든내과의원 7/30(영양주사)을 읽어 0원이 되면, 낸 돈이 비슷한 같은 병원 건(K8 55,000원)에 신호 — 1,500원 정기 진료에는 없다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const k8 = one("u_kim", "범어든든내과의원", "2025-10-23");
    expect(k8.mayNotPay).toBeNull();
    const k7 = one("u_kim", "범어든든내과의원", "2026-07-30");
    await uploadFor(kim, k7);
    expect(caseView(kim, k7.id)).toMatchObject({ stage: "skipped", zeroReason: "excluded_item" });
    const after = caseView(kim, k8.id);
    expect(after.mayNotPay).not.toBeNull();
    expect(after.mayNotPay!.why).toContain("2026년 7월 30일");
    expect(after.mayNotPay!.why).toContain("영양제");
    for (const c of casesOf("u_kim").filter((x) => x.open && x.hospitalName === "범어든든내과의원" && x.id !== k8.id)) expect(c.mayNotPay).toBeNull();
  });

  it("합계 두 겹: sure(받지 못할 수도 있는 건을 뺀 작은 쪽 합) + maybe(그 위로 더 받을 수 있는 몫) = 모두 받으면의 범위, 받지 못할 수도 있는 건 수와 그 큰 쪽 합", () => {
    findAll();
    for (const id of PERSONAS) {
      const s = summaryFor(id)!;
      const open = casesOf(id).filter((c) => c.open);
      const flagged = open.filter((c) => c.mayNotPay !== null);
      expect(s.sure).toBe(open.filter((c) => c.mayNotPay === null).reduce((x, c) => x + c.estimate.low, 0));
      expect(s.sure).toBe(s.low);
      expect(s.sure + s.maybe).toBe(s.high);
      expect(s.mayNotPay).toBe(flagged.length);
      expect(s.mayNotPayHigh).toBe(flagged.reduce((x, c) => x + c.estimate.high, 0));
    }
    // 이순돌: 칠곡효사랑병원 건(210,000~240,000원)의 작은 쪽이 0 이 되어 확실한 편에서 빠진다
    expect(summaryFor("u_lee")).toMatchObject({ sure: 458580, mayNotPay: 1, mayNotPayHigh: 240000 });
  });
});

describe("A02 — 창구에서 처음부터 달라고 할 서류(counterDocs) · 서류 이름 · 서류값", () => {
  it("김영자 K1(종이, 비급여 여부 모름): 올리기 전 목록에 세부내역서가 들어 있어, 영수증을 읽은 뒤 새로 요구하는 서류가 그 목록 밖에 없다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const k1 = one("u_kim", "수성튼튼정형외과의원", "2024-01-12");
    expect(k1.mayNotPay).toBeNull();
    expect(k1.missing.map((m) => m.id)).toEqual(["receipt", "kcd"]);
    const before = k1.counterDocs.map((d) => d.label);
    expect(before).toEqual(["진료비 계산서·영수증", "처방전 (없으면 통원확인서)", "진료비 세부내역서"]);
    expect(k1.counterDocs[2].why).toContain("비급여");
    await uploadFor(kim, k1, ["receipt"]);
    const after = caseView(kim, k1.id);
    expect(after.missing.map((m) => m.label)).toContain("진료비 세부내역서");
    for (const m of after.missing) expect(before).toContain(m.label);
  });

  it("실손24 로 보낼 건은 병원이 보내지 않는 서류만 — 김영자 백내장 입원(K3): 입·퇴원확인서와 그 수수료", () => {
    findGaps(self("u_kim"));
    const k3 = casesOf("u_kim").find((c) => c.hospitalName === "달구벌대학교병원" && c.kind === "inpatient")!;
    expect(k3.counterDocs.map((d) => d.label)).toEqual(["입·퇴원확인서"]);
    expect(k3.counterDocs[0].why).toContain("발급 수수료");
    // 바로 보낼 수 있는 건은 창구에서 받을 서류가 없다
    const sendable = casesOf("u_kim").filter((c) => c.open && c.nextAction === "send");
    expect(sendable.length).toBeGreaterThan(0);
    for (const c of sendable) expect(c.counterDocs).toEqual([]);
  });

  it("서류 이름은 '진료비 세부내역서' 하나다 (DOC_LABEL · 서류 요건 · 안내)", () => {
    expect(DOC_LABEL.detail).toBe("진료비 세부내역서");
    const r = requiredDocs({ kind: "inpatient", paid: 300000, noncovered: 1000, dept: null });
    expect(r.required.find((x) => x.id === "detail")!.label).toBe("진료비 세부내역서");
    const o = requiredDocs({ kind: "outpatient", paid: 50000, noncovered: 2000, dept: null });
    expect(o.required.find((x) => x.id === "detail")!.label).toBe("진료비 세부내역서");
    const u = requiredDocs({ kind: "outpatient", paid: 50000, noncovered: null, dept: null });
    expect(u.notes.join(" ")).toContain("진료비 세부내역서");
    expect(JSON.stringify([r, o, u])).not.toContain("세부산정내역");
  });

  it("서류값과 받을 돈 견주기: 확인서 값(상한 3,000원 — 2017 고시, 현행 확인 필요)이 받을 돈의 큰 쪽보다 크면 말한다", () => {
    expect(CERT_FEE_MAX).toBe(3000);
    expect(certFeeNote(1, 2000)).toContain("서류값");
    // (6차 검증 O1) 서류값의 금액(확인서 상한 3,000원 × 2 — 출처 미확인)은 글에 쓰지 않는다(docs/SOURCES.md 4절). 전에는 '6,000원'이 글에 들어 있었다
    expect(certFeeNote(2, 5000)).toContain("확인서 2장의 발급 수수료");
    expect(certFeeNote(2, 5000)).not.toContain("6,000원");
    expect(certFeeNote(1, 50000)).toBeNull();
    expect(certFeeNote(0, 100)).toBeNull();
  });
});

// ───────────────────────── A08 ─────────────────────────

describe("A08 — 받을 돈 목록의 순서는 청구공백 점수 v2 (@/lib/ai/priority — 모의 규칙)", () => {
  it("모든 청구 대상 건에 priority {score, why} 가 있고, 목록은 byPriority 순이다. 청구 대상이 아닌 건은 뒤에", () => {
    findAll();
    for (const id of PERSONAS) {
      const cases = casesOf(id);
      const open = cases.filter((c) => c.open);
      expect(cases.slice(0, open.length).every((c) => c.open)).toBe(true);
      for (const c of open) {
        expect(Number.isFinite(c.priority.score)).toBe(true);
        expect(c.priority.why.length).toBeGreaterThan(5);
      }
      for (let i = 1; i < open.length; i++) expect(byPriority(open[i - 1], open[i]), `${id} ${open[i - 1].id} → ${open[i].id}`).toBeLessThanOrEqual(0);
    }
  });

  it("한옥분 1위는 받지 못할 수도 있는 건이 아니고 위 3건 안에도 1건 이하, 김영자 K1(기한 46일)은 위 3건 안", () => {
    findAll();
    const han = casesOf("u_han").filter((c) => c.open);
    expect(han[0].mayNotPay).toBeNull();
    expect(han.slice(0, 3).filter((c) => c.mayNotPay !== null).length).toBeLessThanOrEqual(1);
    const kim = casesOf("u_kim").filter((c) => c.open);
    expect(kim.findIndex((c) => c.hospitalName === "수성튼튼정형외과의원" && c.date === "2024-01-12")).toBeLessThan(3);
  });

  it("소액 묶음 열쇠: 정만복 범어한마음약국 3,500원 건 가운데 기한이 90일 넘게 남은 것은 같은 열쇠, 80일 남은 것은 null. 청구 대상이 아닌 건은 null", () => {
    findGaps(self("u_jung"));
    const cases = casesOf("u_jung");
    const ph = cases.filter((c) => c.open && c.hospitalName === "범어한마음약국");
    const h = findHospitalByName("범어한마음약국")!;
    for (const c of ph) expect(c.batchKey).toBe(c.daysLeft > 90 ? `small:${h.id}` : null);
    expect(ph.filter((c) => c.batchKey === null).length).toBe(1);
    for (const c of cases.filter((x) => !x.open)) expect(c.batchKey).toBeNull();
  });
});
