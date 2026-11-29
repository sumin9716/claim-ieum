/**
 * 우체국보험(가상) — 받은 서류를 끝내 읽지 못한 청구 (v3 2차 검토 R2-2) 와 어림 금액 없이 받는 청구 (R2-11).
 *
 *  - 검토 결과가 '읽지 못함'이거나 읽지 못한 서류가 있으면, 또는 검토가 오래 붙지 않으면 '담당자 확인 필요'(모의) — 단계는 '심사 중'
 *  - '담당자 확인 완료(모의)'(confirmByStaff)를 누르면 보험사가 받은 원본 기록(실손24 전송 기록 → 병원 진료비 내역)으로 산정해 지급한다.
 *    그 금액은 병원 기록으로 rules 산식을 돌린 금액과 같다. 어림 금액으로는 지급하지 않는다.
 *  - 청구인 어림만 있는 청구는 estAmount 없이(null) 또는 범위로 받는다.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { POST as staffPost } from "@/app/api/insurer/staff-check/route";
import { AppError, getUser, policiesOf } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { getHospital, itemsOf, visitsOfPatient } from "@/lib/hospital";
import {
  PAID_AFTER_SEC, STAFF_AFTER_SEC, attachReview, confirmByStaff, getClaim, receiveClaim, type ClaimReview, type ClaimSubmission,
} from "@/lib/insurer";
import { estimateCase, tagAmounts } from "@/lib/rules";
import { blockReason, transmit } from "@/lib/silson24";
import { patientTotal, type Visit } from "@/lib/types";

const T0 = new Date("2026-11-27T01:00:00.000Z");
const later = (sec: number) => new Date(T0.getTime() + sec * 1000);
const catchApp = (fn: () => unknown): AppError => {
  try { fn(); } catch (e) { if (e instanceof AppError) return e; throw e; }
  throw new Error("AppError 가 나지 않았다");
};

/** 김영자의 실손24 로 보낼 수 있는 외래 한 건을 실제로 전송하고, 그 전송번호로 낸 청구서 */
async function sentClaim(claimId: string, over: Partial<ClaimSubmission> = {}): Promise<{ s: ClaimSubmission; visit: Visit }> {
  const kim = getUser("u_kim")!;
  // 받을 돈이 있는 진료여야 '원본으로 산정한 금액'을 확인할 뜻이 있다
  const visit = visitsOfPatient(kim).find((v) => v.kind === "outpatient" && v.endDate >= "2025-11-27"
    && blockReason(getHospital(v.hospitalId)!, v.date) === null && hospitalRecordAmount(v) > 0)!;
  const { transmission, docs } = await transmit(kim, kim, [visit.id]);
  expect(transmission.status).toBe("sent");
  const policy = policiesOf("u_kim")[0];
  const h = getHospital(visit.hospitalId)!;
  return {
    visit,
    s: {
      claimId, userId: kim.id, insuredName: kim.name, policyId: policy.id, product: policy.product, account: kim.account,
      estAmount: null, estRange: { low: 1_000, high: 30_000 }, transmissionNo: transmission.id,
      cases: [{ hospitalName: h.name, date: visit.date, kind: visit.kind, paid: patientTotal(visit), estimate: null, estimateRange: { low: 1_000, high: 30_000 } }],
      docs: docs.map((d) => ({ docType: d.docType, source: "s24", sha256: d.sha256 })),
      draftedByName: null,
      ...over,
    },
  };
}
/** 병원 기록(세부 항목)으로 rules 산식을 돌린 금액 — 담당자 확인 금액이 이것과 같아야 한다 */
function hospitalRecordAmount(v: Visit): number {
  const t = tagAmounts(itemsOf(v.id).map((x) => ({ tag: x.tag, noncovered: x.noncovered, coveredSelf: x.coveredSelf, fullSelf: x.fullSelf, days: x.days })));
  return estimateCase({
    id: v.id, kind: v.kind, hospitalType: getHospital(v.hospitalId)!.type, date: v.date, endDate: v.endDate, kcd: v.kcd, groupKey: "",
    coveredSelf: v.coveredSelf, fullSelf: v.fullSelf, noncovered: v.noncovered, ...t,
  }, policiesOf("u_kim")[0]).estimate.amount;
}
const unreadable = (state?: ClaimReview["state"]): ClaimReview => ({
  payable: 0, lines: [], flags: ["읽지 못한 서류가 있어요."],
  docs: [{ docType: "receipt", status: "failed", issues: ["서류를 읽는 중에 문제가 생겼어요"] }, { docType: "detail", status: "failed", issues: [] }],
  ...(state ? { state } : {}),
});

beforeEach(() => resetDemo());

describe("R2-11 어림 금액 없이 받는 청구", () => {
  it("실손24 서류가 있는 청구는 estAmount 없이(null) 범위만 보내도 접수한다. 범위는 그대로 남는다", async () => {
    const { s } = await sentClaim("c_null");
    const { receiptNo } = receiveClaim(s, T0);
    const c = getClaim(receiptNo, later(1))!;
    expect(c.estAmount).toBeNull();
    expect(c.estRange).toEqual({ low: 1_000, high: 30_000 });
    expect(c.cases[0]).toMatchObject({ estimate: null, estimateRange: { low: 1_000, high: 30_000 } });
  });

  it("사진 서류만 낸 청구는 금액이나 (어림이면) 범위가 있어야 한다. 범위가 거꾸로거나 1,000만원을 넘을 수 있으면 받지 않는다", async () => {
    const { s } = await sentClaim("c_bad");
    // v3 3차 검토 R3-3: 사진 청구도 어림이면 금액 없이 범위로 보낸다 — 금액도 범위도 없을 때만 받지 않는다
    const photoOnly = { ...s, transmissionNo: null, estRange: null, docs: [{ docType: "receipt" as const, source: "photo", sha256: "a".repeat(64) }] };
    expect(catchApp(() => receiveClaim(photoOnly, T0)).message).toContain("청구 금액이 있어야");
    expect(catchApp(() => receiveClaim({ ...s, estRange: { low: 5, high: 1 } }, T0)).status).toBe(400);
    expect(catchApp(() => receiveClaim({ ...s, estRange: { low: 0, high: 10_000_001 } }, T0)).message).toContain("창구");
  });

  it("검토 결과가 다 읽은 결과로 붙으면 그 금액으로 지급한다 (어림 null 이어도)", async () => {
    const { s } = await sentClaim("c_ok");
    const { receiptNo } = receiveClaim(s, T0);
    attachReview(receiptNo, { payable: 12_340, lines: [], flags: [], docs: [{ docType: "receipt", status: "ok", issues: [] }], state: "complete" }, later(10));
    expect(getClaim(receiptNo, later(PAID_AFTER_SEC + 1))).toMatchObject({ status: "paid", paidAmount: 12_340, staffCheck: null });
  });
});

describe("R2-2 서류를 끝내 읽지 못한 청구 → 담당자 확인(모의)", () => {
  it("읽지 못한 서류가 있는 검토 결과면 심사 단계에서 '담당자 확인 필요'가 되고, 시간이 지나도 저절로 지급되지 않는다", async () => {
    const { s } = await sentClaim("c_stuck");
    const { receiptNo } = receiveClaim(s, T0);
    attachReview(receiptNo, unreadable(), later(5));
    // 접수 단계(20초 전)에는 아직 아니다
    expect(getClaim(receiptNo, later(5))!.staffCheck).toBeNull();
    for (const sec of [30, PAID_AFTER_SEC + 1, 3600]) {
      expect(getClaim(receiptNo, later(sec)), `${sec}s`).toMatchObject({ status: "reviewing", waitingForReview: true, staffCheck: "needed", paidAmount: null });
    }
  });

  it("검토 결과의 state 가 unreadable 이면 서류 목록이 비어 보여도 담당자 확인으로 간다", async () => {
    const { s } = await sentClaim("c_state");
    const { receiptNo } = receiveClaim(s, T0);
    attachReview(receiptNo, { ...unreadable("unreadable"), docs: [] }, later(5));
    expect(getClaim(receiptNo, later(PAID_AFTER_SEC + 1))).toMatchObject({ status: "reviewing", staffCheck: "needed" });
  });

  it("담당자 확인 완료(모의) → 원본 기록으로 산정해 바로 지급. 금액은 병원 기록 산정액과 같고, 근거와 '담당자가 원본 서류로 확인(모의)'이 남는다", async () => {
    const { s, visit } = await sentClaim("c_staff");
    const { receiptNo } = receiveClaim(s, T0);
    attachReview(receiptNo, unreadable(), later(5));
    const expected = hospitalRecordAmount(visit);
    expect(expected).toBeGreaterThan(0);
    const row = confirmByStaff(receiptNo, later(120));
    expect(row).toMatchObject({ status: "paid", staffCheck: "done", paidAmount: expected, waitingForReview: false });
    expect(row.staff!.payable).toBe(expected);
    expect(row.staff!.flags[0]).toContain("담당자가 원본 서류로 확인(모의)");
    expect(row.staff!.lines.at(-1)).toEqual({ label: "지급액 합계", amount: expected });
    expect(row.staff!.at.slice(0, 10)).toBe("2026-11-27");
    // 다시 읽어 붙이려 해도 지급 뒤라 바꾸지 않는다. 두 번 누르면 이미 지급
    expect(catchApp(() => attachReview(receiptNo, { payable: 1, lines: [], flags: [], docs: [] }, later(130))).status).toBe(409);
    expect(catchApp(() => confirmByStaff(receiptNo, later(140))).status).toBe(409);
    expect(getClaim(receiptNo, later(150))!.paidAmount).toBe(expected);
  });

  it("담당자 확인이 필요하지 않은 청구(읽는 중·다 읽음·지급 뒤)에는 단추가 듣지 않는다", async () => {
    const { s } = await sentClaim("c_not");
    const { receiptNo } = receiveClaim(s, T0);
    expect(catchApp(() => confirmByStaff(receiptNo, later(30))).status).toBe(409); // 아직 읽는 중
    attachReview(receiptNo, { payable: 5_000, lines: [], flags: [], docs: [{ docType: "receipt", status: "ok", issues: [] }] }, later(31));
    expect(catchApp(() => confirmByStaff(receiptNo, later(40))).status).toBe(409); // 다 읽음
    expect(catchApp(() => confirmByStaff("EP-00000000-00000", later(40))).status).toBe(404);
  });

  it("검토 결과가 오래(STAFF_AFTER_SEC) 붙지 않아도 담당자 확인으로 넘어간다 — 읽는 작업이 멈춰도 영원히 '심사 중'이 아니다", async () => {
    const { s, visit } = await sentClaim("c_none");
    const { receiptNo } = receiveClaim(s, T0);
    expect(getClaim(receiptNo, later(STAFF_AFTER_SEC - 1))!.staffCheck).toBeNull();
    expect(getClaim(receiptNo, later(STAFF_AFTER_SEC))).toMatchObject({ status: "reviewing", staffCheck: "needed" });
    expect(confirmByStaff(receiptNo, later(STAFF_AFTER_SEC + 1)).paidAmount).toBe(hospitalRecordAmount(visit));
  });

  it("우체국 화면의 API: POST /api/insurer/staff-check { receiptNo }", async () => {
    const { s, visit } = await sentClaim("c_api");
    const { receiptNo } = receiveClaim(s, new Date(Date.now() - 3600_000));
    attachReview(receiptNo, unreadable(), new Date(Date.now() - 3500_000));
    const post = (body: unknown) => staffPost(new Request("http://test/api/insurer/staff-check", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }));
    expect((await post({})).status).toBe(400);
    const r = await post({ receiptNo });
    expect(r.status).toBe(200);
    const j = (await r.json()) as { claim: { paidAmount: number; staffCheck: string } };
    expect(j.claim).toMatchObject({ paidAmount: hospitalRecordAmount(visit), staffCheck: "done" });
    const again = await post({ receiptNo });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toContain("이미 지급");
  });
});
