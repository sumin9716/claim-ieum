/**
 * 우체국보험(가상) — v3 3차 검토 회귀 테스트 (LOGIC3).
 *   R3-1·R3-2 검토 결과에 '확인이 필요한 것'(확인 필요 서류·확정하지 못한 건·담당자 확인 표시)이 있으면 자동 지급하지 않고 담당자 확인으로
 *   R3-3 사진 서류만 낸 어림 청구는 금액 없이(null) 범위로 받는다 — 검토 결과나 담당자 확인으로만 지급
 *   R3-5 담당자 확인 줄과 검토 줄의 말: 통원·입원·약국, 지급 뒤에는 '지급액 합계'·그 전에는 '지급 예정액 합계'
 */
import { beforeEach, describe, expect, it } from "vitest";
import { AppError, getUser, policiesOf } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { getHospital, visitsOfPatient } from "@/lib/hospital";
import {
  PAID_AFTER_SEC, attachReview, confirmByStaff, getClaim, getReview, receiveClaim, reviewSettled, type ClaimReview, type ClaimSubmission,
} from "@/lib/insurer";
import { blockReason, transmit } from "@/lib/silson24";
import { patientTotal, type Visit } from "@/lib/types";

const T0 = new Date("2026-11-27T01:00:00.000Z");
const later = (sec: number) => new Date(T0.getTime() + sec * 1000);
const catchApp = (fn: () => unknown): AppError => {
  try { fn(); } catch (e) { if (e instanceof AppError) return e; throw e; }
  throw new Error("AppError 가 나지 않았다");
};

async function sentClaim(claimId: string): Promise<{ s: ClaimSubmission; visit: Visit }> {
  const kim = getUser("u_kim")!;
  const visit = visitsOfPatient(kim).find((v) => v.kind === "outpatient" && v.endDate >= "2025-11-27" && blockReason(getHospital(v.hospitalId)!, v.date) === null)!;
  const { transmission, docs } = await transmit(kim, kim, [visit.id]);
  const policy = policiesOf("u_kim")[0];
  const h = getHospital(visit.hospitalId)!;
  return {
    visit,
    s: {
      claimId, userId: kim.id, insuredName: kim.name, policyId: policy.id, product: policy.product, account: kim.account,
      estAmount: null, estRange: { low: 0, high: 30_000 }, transmissionNo: transmission.id,
      cases: [{ hospitalName: h.name, date: visit.date, kind: visit.kind, paid: patientTotal(visit), estimate: null, estimateRange: { low: 0, high: 30_000 }, visitId: visit.id }],
      docs: docs.map((d) => ({ docType: d.docType, source: "s24", sha256: d.sha256 })),
      draftedByName: null,
    },
  };
}
const okReview = (payable: number, over: Partial<ClaimReview> = {}): ClaimReview => ({
  payable, lines: [{ label: "가 통원 · 예상 보험금", amount: payable }, { label: "지급 예정액 합계", amount: payable }], flags: [],
  docs: [{ docType: "receipt", status: "ok", issues: [] }], state: "complete", ...over,
});

beforeEach(() => resetDemo());

describe("R3-5 담당자 확인 줄과 검토 줄의 말을 맞춘다", () => {
  it("담당자 확인 줄은 '통원'(외래가 아니다), 합계는 '지급액 합계'", async () => {
    const { s, visit } = await sentClaim("c_r35a");
    const { receiptNo } = receiveClaim(s, T0);
    attachReview(receiptNo, { payable: 0, lines: [], flags: [], docs: [{ docType: "receipt", status: "failed", issues: [] }], state: "unreadable" }, later(5));
    const row = confirmByStaff(receiptNo, later(120));
    const labels = row.staff!.lines.map((l) => l.label);
    expect(labels.some((l) => l.includes(`${visit.date} 통원`))).toBe(true);
    expect(labels.some((l) => l.includes("외래"))).toBe(false);
    expect(labels.at(-1)).toBe("지급액 합계");
  });

  it("검토 결과의 합계 줄은 지급 전에는 '지급 예정액 합계', 지급 뒤에는 '지급액 합계' (저장된 검토 결과는 그대로)", async () => {
    const { s } = await sentClaim("c_r35b");
    const { receiptNo } = receiveClaim(s, T0);
    attachReview(receiptNo, okReview(12_340), later(5));
    expect(getClaim(receiptNo, later(30))!.review!.lines.at(-1)!.label).toBe("지급 예정액 합계");
    const paid = getClaim(receiptNo, later(PAID_AFTER_SEC + 1))!;
    expect(paid.status).toBe("paid");
    expect(paid.review!.lines.at(-1)).toEqual({ label: "지급액 합계", amount: 12_340 });
    expect(getReview(receiptNo)!.lines.at(-1)!.label).toBe("지급 예정액 합계");
  });
});

describe("R3-1·R3-2 검토 결과에 사람이 확인할 것이 있으면 자동 지급하지 않는다", () => {
  it("reviewSettled: 확인 필요 서류 · '확정하지 못함' 줄 · holds 가 하나라도 있으면 false", () => {
    expect(reviewSettled(okReview(1))).toBe(true);
    expect(reviewSettled(okReview(1, { docs: [{ docType: "receipt", status: "review", issues: [] }] }))).toBe(false);
    expect(reviewSettled(okReview(1, { lines: [{ label: "가 통원 — 서류로 금액을 확정하지 못함 (낸 돈 1원 기준 어림)", amount: 0 }] }))).toBe(false);
    expect(reviewSettled(okReview(1, { holds: [{ reason: "amount_changed", hospitalName: "가", date: "2026-01-01", text: "고친 금액" }] }))).toBe(false);
    expect(reviewSettled(null)).toBe(false);
  });

  it("실손24 청구: 확인 필요 서류가 있는 검토 결과면 어림이 0원이어도 지급하지 않고 담당자 확인 — 다시 붙인 결과가 깨끗하면 자동 지급", async () => {
    const { s } = await sentClaim("c_r32");
    const { receiptNo } = receiveClaim(s, T0);
    attachReview(receiptNo, okReview(0, { docs: [{ docType: "receipt", status: "review", issues: ["검산이 맞지 않아요"] }, { docType: "detail", status: "ok", issues: [] }] }), later(5));
    expect(getClaim(receiptNo, later(5))!.staffCheck).toBeNull();
    expect(getClaim(receiptNo, later(30))).toMatchObject({ status: "reviewing", staffCheck: "needed" });
    expect(getClaim(receiptNo, later(3600))).toMatchObject({ status: "reviewing", staffCheck: "needed", paidAmount: null });
    attachReview(receiptNo, okReview(40_000), later(3601));
    expect(getClaim(receiptNo, later(3602))).toMatchObject({ status: "paid", paidAmount: 40_000, staffCheck: null });
  });

  it("사진 청구: holds(고친 금액)가 있는 검토 결과면 청구서 금액으로 지급하지 않는다. 담당자는 병원 기록으로 산정한다", async () => {
    const { s, visit } = await sentClaim("c_r31");
    const photo = { ...s, transmissionNo: null, estAmount: 999_999, estRange: null, cases: [{ ...s.cases[0], estimate: 999_999, estimateRange: null, visitId: null }],
      docs: [{ docType: "receipt" as const, source: "photo", sha256: "b".repeat(64) }] };
    const { receiptNo } = receiveClaim(photo, T0);
    const h = getHospital(visit.hospitalId)!;
    attachReview(receiptNo, okReview(999_999, {
      holds: [{ reason: "amount_changed", hospitalName: h.name, date: visit.date, text: "고친 금액이 카드 결제액과 달라요 — 보험사 담당자가 확인해요(모의)" }],
    }), later(1));
    expect(getClaim(receiptNo, later(PAID_AFTER_SEC + 1))).toMatchObject({ status: "reviewing", staffCheck: "needed", paidAmount: null });
    const paid = confirmByStaff(receiptNo, later(120));
    expect(paid.paidAmount).not.toBe(999_999);
    expect(paid.staff!.flags.some((f) => f.includes("병원에 진료비 내역을 확인"))).toBe(true);
  });

  it("R3-3 사진 청구도 어림이면 금액 없이(null) 범위로 받는다 — 검토 결과가 붙기 전에는 지급하지 않는다", async () => {
    const { s } = await sentClaim("c_r33");
    const photo = { ...s, transmissionNo: null, estAmount: null, estRange: { low: 1_150, high: 1_320 }, docs: [{ docType: "receipt" as const, source: "photo", sha256: "c".repeat(64) }] };
    const { receiptNo } = receiveClaim(photo, T0);
    expect(getClaim(receiptNo, later(PAID_AFTER_SEC + 1))).toMatchObject({ status: "reviewing", paidAmount: null, waitingForReview: true });
    attachReview(receiptNo, okReview(1_320), later(70));
    expect(getClaim(receiptNo, later(71))).toMatchObject({ status: "paid", paidAmount: 1_320 });
  });
});
