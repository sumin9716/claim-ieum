/**
 * 재검증의 재현(fix/verify/flow/stuck.test.ts)을 회귀 시험으로: 실손24 로 받은 서류를 OCR 이 끝내 읽지 못하면
 * 예전에는 한 시간이 지나도, 다시 읽어도 '심사 중'이었다 (v3 2차 검토 R2-2).
 * 이제는 우체국보험 쪽이 '담당자 확인 필요'(모의)가 되고, 담당자 확인 뒤 지급액은 병원 기록으로 산정한 금액과 같다.
 */
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  return { ...real, readDocument: async () => { throw new Error("대역: 읽지 않음"); } };
});
import { casesOf, claimsOf, draftClaim, findGaps, flushJobs, retryReview, sendClaim } from "@/lib/claims";
import { getUser, policiesOf, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { getHospital, getVisit, itemsOf } from "@/lib/hospital";
import { confirmByStaff, getClaim } from "@/lib/insurer";
import { estimateCase, tagAmounts } from "@/lib/rules";

const self = (id: string): Ctx => { const u = getUser(id)!; return { me: u, subject: u, delegation: null, canDraft: true, canSend: true }; };
afterEach(async () => { vi.useRealTimers(); await flushJobs(); });

it("OCR 가 늘 실패해도 영원히 '심사 중'이 아니다: 담당자 확인 → 병원 기록 산정액으로 지급", async () => {
  resetDemo();
  const kim = self("u_kim");
  findGaps(kim);
  const c = casesOf("u_kim").find((x) => x.open && x.route === "s24" && x.nextAction === "send")!;
  expect(c).toBeDefined();
  const d = draftClaim(kim, [c.id]);
  const s = await sendClaim(kim, d.id);
  expect(s.sent).toBe(true);
  if (!s.sent) return;
  await flushJobs();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 3600_000);
  try { retryReview(kim, d.id); await flushJobs(); } catch { /* 다시 읽기 규칙은 청구이음 쪽 몫 — 여기서는 결과만 본다 */ }
  const before = getClaim(s.receiptNo)!;
  expect(before).toMatchObject({ status: "reviewing", staffCheck: "needed", paidAmount: null });

  const after = confirmByStaff(s.receiptNo);
  const visitId = casesOf("u_kim").find((x) => x.id === c.id)!.visitId!;
  const v = getVisit(visitId)!;
  const t = tagAmounts(itemsOf(v.id).map((x) => ({ tag: x.tag, noncovered: x.noncovered, coveredSelf: x.coveredSelf, fullSelf: x.fullSelf, days: x.days })));
  const policy = policiesOf("u_kim").find((p) => p.id === before.policyId)!;
  const expected = estimateCase({
    id: v.id, kind: v.kind, hospitalType: getHospital(v.hospitalId)!.type, date: v.date, endDate: v.endDate, kcd: v.kcd, groupKey: "",
    coveredSelf: v.coveredSelf, fullSelf: v.fullSelf, noncovered: v.noncovered, ...t,
  }, policy).estimate.amount;
  expect(after).toMatchObject({ status: "paid", staffCheck: "done", paidAmount: expected });
  // 청구이음 쪽 청구 내역도 그 금액으로 '지급 완료'
  expect(claimsOf("u_kim")[0]).toMatchObject({ status: "paid", paidAmount: expected });
});
