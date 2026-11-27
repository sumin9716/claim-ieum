import { describe, expect, it } from "vitest";
import { addDays, detectGaps, estimatePayout } from "@/lib/rules";
import type { Policy, Treatment } from "@/lib/types";

const TODAY = "2026-11-27";
const policy: Policy = { id: "p", userId: "u", insurer: "", product: "", gen: "gen2", startDate: "2012-03-05", status: "active" };
const t = (o: Partial<Treatment>): Treatment => ({
  id: "t1", userId: "u", date: addDays(TODAY, -30), hospital: "의원", hospitalType: "clinic", kind: "outpatient",
  dept: "", diagnosis: "", covered: 20000, noncovered: 0, linked: 1, receiptNo: "", docId: "", confidence: 95, ...o,
});

describe("estimatePayout", () => {
  it("통원: 공제금액과 자기부담률 중 큰 쪽을 뺀다", () => {
    expect(estimatePayout(t({ covered: 18400, noncovered: 85000 }), "gen2").amount).toBe(93000); // 103,400 - max(10,000, 10,340)
    expect(estimatePayout(t({ covered: 20000 }), "gen2").amount).toBe(10000); // 공제 10,000
  });
  it("공제금액보다 적게 냈으면 0", () => {
    expect(estimatePayout(t({ covered: 9800 }), "gen2").amount).toBe(0);
  });
  it("입원: 자기부담률만큼 빼고, 노후실손은 입원 공제 30만 원을 더 뺀다", () => {
    const inpatient = t({ kind: "inpatient", hospitalType: "tertiary", covered: 312000, noncovered: 540000 });
    expect(estimatePayout(inpatient, "gen2").amount).toBe(766800);
    expect(estimatePayout(t({ kind: "inpatient", covered: 480000, noncovered: 260000 }), "senior").amount).toBe(266000);
  });
});

describe("detectGaps", () => {
  it("청구한 건, 기한 지난 건, 가입 전 진료, 실익 없는 건을 사유와 함께 제외한다", () => {
    const d = detectGaps(
      [
        t({ id: "gap" }),
        t({ id: "claimed" }),
        t({ id: "expired", date: addDays(TODAY, -1096) }),
        t({ id: "before", date: "2011-01-01" }),
        t({ id: "small", covered: 5000 }),
      ],
      [{ treatmentId: "claimed" }],
      [policy],
      TODAY,
    );
    expect(d.gaps.map((g) => g.treatment.id)).toEqual(["gap"]);
    expect(Object.fromEntries(d.skipped.map((s) => [s.treatment.id, s.reason]))).toEqual({
      claimed: "claimed", expired: "expired", before: "expired", small: "below_deductible",
    });
  });
  it("소멸시효 3년 마지막 날까지는 청구 대상이고, 90일 이내면 임박으로 표시한다", () => {
    const d = detectGaps([t({ id: "last", date: addDays(TODAY, -1095) }), t({ id: "far" })], [], [policy], TODAY);
    expect(d.gaps[0]).toMatchObject({ daysLeft: 0, urgent: true });
    expect(d.gaps[0].treatment.id).toBe("last");
    expect(d.gaps[1].urgent).toBe(false);
    expect(d.urgentCount).toBe(1);
    expect(d.total).toBe(20000);
  });
  it("해지된 계약만 있으면 대상이 아니다", () => {
    const d = detectGaps([t({})], [], [{ ...policy, status: "lapsed" }], TODAY);
    expect(d.skipped[0].reason).toBe("no_policy");
  });
});
