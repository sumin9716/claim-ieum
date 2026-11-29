/**
 * 보장 산식 — 약관 판마다 손으로 계산한 예와 견준다.
 * 금액 단위는 원. 주석의 식이 기대값의 근거다 (모의 산식 — src/lib/rules/plans.ts 머리말 참고).
 */
import { describe, expect, it } from "vitest";
import {
  PLAN_LABEL, ROUND_UNIT, allocate, emptyUsage, estimateCase, estimateGroup, planKeyByStartDate, planSpec, policyOn,
  roughEstimate, roughEstimateGroup, type RuleCase, type Usage,
} from "@/lib/rules";
import { Rng } from "@/lib/prng";
import type { Estimate, HospitalType, PlanKey, Policy, VisitKind } from "@/lib/types";

const pol = (plan: PlanKey, extra: Partial<Policy> = {}): Policy => ({
  id: `p_${plan}`, userId: "u", insurer: "우체국보험(가상)", product: "모의 실손", plan, variant: null,
  riderManual: 0, riderInjection: 0, riderMri: 0, startDate: "2012-03-05", status: "active", endDate: null, ...extra,
});
const RIDERS_ON = { riderManual: 1, riderInjection: 1, riderMri: 1 };

let seq = 0;
const rc = (kind: VisitKind, hospitalType: HospitalType | null, amounts: Partial<RuleCase> = {}): RuleCase => ({
  id: `c${++seq}`, kind, hospitalType, date: "2026-10-05", endDate: "2026-10-05", kcd: null, groupKey: "",
  coveredSelf: 0, fullSelf: 0, noncovered: 0, excluded: 0, manual: 0, injection: 0, mri: 0, ...amounts,
});
const usage = (u: Partial<Usage>): Usage => ({ ...emptyUsage(), ...u });

/** 줄의 등식: '예상 보험금' 줄을 뺀 나머지의 합 = 예상 보험금, 첫 줄은 낸 돈 */
function expectLinesAddUp(e: Estimate) {
  const last = e.lines[e.lines.length - 1];
  expect(last.label).toBe("예상 보험금");
  expect(last.amount).toBe(e.amount);
  expect(e.lines[0].label).toBe("낸 돈");
  expect(e.lines.slice(0, -1).reduce((s, l) => s + l.amount, 0)).toBe(e.amount);
}

describe("약관 판 규격 (plans)", () => {
  it("모든 판에 이름·확신도·주의 문구가 있고, 판 구분이 필요한 판은 표준형/선택형으로 갈린다", () => {
    const plans: PlanKey[] = ["gen2a", "gen2b", "gen2c", "gen3", "gen4", "senior", "simple"];
    for (const plan of plans) {
      const spec = planSpec({ plan, variant: null });
      expect(spec.label.startsWith(PLAN_LABEL[plan]), plan).toBe(true);
      expect(["high", "medium", "low"]).toContain(spec.confidence);
      expect(spec.selfPay.length).toBeGreaterThan(0);
      // caveats 는 notes 의 부분집합이다
      for (const c of spec.caveats) expect(spec.notes).toContain(c);
    }
    expect(planSpec({ plan: "gen3", variant: "select" }).label).toContain("선택형");
    expect(planSpec({ plan: "gen3", variant: "standard" }).label).toContain("표준형");
    expect(planSpec({ plan: "gen4", variant: "standard" }).variant).toBeNull();
  });

  it("2013~2015년 판(gen2b)은 2차 자료 기준이라 확신도가 낮고 '약관 확인 필요'를 붙인다", () => {
    const spec = planSpec({ plan: "gen2b", variant: "standard" });
    expect(spec.confidence).toBe("low");
    expect(spec.caveats.some((n) => n.includes("약관 확인 필요"))).toBe(true);
    const e = estimateCase(rc("outpatient", "clinic", { coveredSelf: 60_000 }), pol("gen2b", { variant: "standard" }));
    expect(e.estimate.notes.some((n) => n.includes("약관 확인 필요"))).toBe(true);
  });

  it("표준형/선택형을 모르면 자기부담이 큰 표준형으로 계산하고 그 사실을 알린다", () => {
    const unknown = planSpec({ plan: "gen2c", variant: null });
    expect(unknown.variant).toBe("standard");
    expect(unknown.outpatient.pctCovered).toBe(20);
    expect(unknown.caveats.some((n) => n.includes("표준형"))).toBe(true);
    expect(planSpec({ plan: "gen2c", variant: "select" }).outpatient.pctCovered).toBe(10);
  });

  it("종합병원은 2·3세대에서 병원 칸(1만5천원), 4세대에서 상급종합 칸(2만원)에 들어간다", () => {
    expect(planSpec({ plan: "gen2a", variant: null }).outpatient.flat).toMatchObject({ clinic: 10_000, hospital: 15_000, general: 15_000, tertiary: 20_000 });
    expect(planSpec({ plan: "gen4", variant: null }).outpatient.flat).toMatchObject({ clinic: 10_000, hospital: 10_000, general: 20_000, tertiary: 20_000 });
  });

  it("3대 비급여 특약 한도: 도수 350만원·50회 / 주사 250만원·50회 / MRI 300만원(횟수 제한 없음)", () => {
    for (const plan of ["gen3", "gen4"] as const) {
      const r = planSpec({ plan, variant: "select" }).rider;
      expect(r.mode).toBe("rider");
      expect(r.limits).toEqual({
        manual: { amount: 3_500_000, count: 50 }, injection: { amount: 2_500_000, count: 50 }, mri: { amount: 3_000_000, count: null },
      });
    }
    expect(planSpec({ plan: "gen3", variant: "select" }).rider).toMatchObject({ flat: 20_000, pct: 30 });
    expect(planSpec({ plan: "gen2a", variant: null }).rider.mode).toBe("basic");
    expect(planSpec({ plan: "simple", variant: null }).rider.mode).toBe("none");
  });

  it("가입일로 약관 판을 가른다 (경계일 포함)", () => {
    expect(planKeyByStartDate("2009-09-30")).toBeNull(); // 1세대는 다루지 않는다
    expect(planKeyByStartDate("2009-10-01")).toBe("gen2a");
    expect(planKeyByStartDate("2013-03-31")).toBe("gen2a");
    expect(planKeyByStartDate("2013-04-01")).toBe("gen2b");
    expect(planKeyByStartDate("2015-08-31")).toBe("gen2b");
    expect(planKeyByStartDate("2015-09-01")).toBe("gen2c");
    expect(planKeyByStartDate("2017-03-31")).toBe("gen2c");
    expect(planKeyByStartDate("2017-04-01")).toBe("gen3");
    expect(planKeyByStartDate("2021-06-30")).toBe("gen3");
    expect(planKeyByStartDate("2021-07-01")).toBe("gen4");
  });
});

describe("gen2a (2009.10~2013.3) — 통원은 정액만 공제, 입원 90%", () => {
  const p = pol("gen2a");

  it("의원 외래: 급여 4,500 + 비급여 30,000 − 1만원 = 24,500", () => {
    const e = estimateCase(rc("outpatient", "clinic", { coveredSelf: 4_500, noncovered: 30_000 }), p);
    expect(e.estimate.amount).toBe(24_500);
    expect(e.estimate).toMatchObject({ low: 24_500, high: 24_500, exact: true });
    expect(e.skipReason).toBeNull();
    // 낸 돈 34,500 → 통원 공제 −10,000 → 예상 보험금 24,500
    expect(e.estimate.lines.map((l) => l.amount)).toEqual([34_500, -10_000, 24_500]);
    expectLinesAddUp(e.estimate);
  });

  it("종별 공제: 병원·종합병원 1만5천원, 상급종합 2만원", () => {
    expect(estimateCase(rc("outpatient", "hospital", { coveredSelf: 40_000 }), p).estimate.amount).toBe(25_000);
    expect(estimateCase(rc("outpatient", "general", { coveredSelf: 40_000 }), p).estimate.amount).toBe(25_000);
    expect(estimateCase(rc("outpatient", "tertiary", { coveredSelf: 50_000 }), p).estimate.amount).toBe(30_000);
  });

  it("공제금액 미만이면 0원 (노인 외래 정액 1,500원)", () => {
    const e = estimateCase(rc("outpatient", "clinic", { coveredSelf: 1_500 }), p);
    expect(e.estimate.amount).toBe(0);
    expect(e.skipReason).toBe("below_deductible");
    expectLinesAddUp(e.estimate);
    // 딱 공제금액과 같아도 받을 돈은 없다
    expect(estimateCase(rc("outpatient", "clinic", { coveredSelf: 10_000 }), p).skipReason).toBe("below_deductible");
    expect(estimateCase(rc("outpatient", "clinic", { coveredSelf: 10_010 }), p).estimate.amount).toBe(10);
  });

  it("약국 처방조제: 12,000 − 8천원 = 4,000 / 5,000원은 공제 미만", () => {
    expect(estimateCase(rc("pharmacy", "pharmacy", { coveredSelf: 12_000 }), p).estimate.amount).toBe(4_000);
    const small = estimateCase(rc("pharmacy", "pharmacy", { coveredSelf: 5_000 }), p);
    expect(small.estimate.amount).toBe(0);
    expect(small.skipReason).toBe("below_deductible");
  });

  it("회당 한도: 외래 25만원, 처방 5만원에서 자른다", () => {
    // 비급여 300,000 − 10,000 = 290,000 → 한도 250,000
    const out = estimateCase(rc("outpatient", "clinic", { noncovered: 300_000 }), p);
    expect(out.estimate.amount).toBe(250_000);
    expect(out.estimate.lines.map((l) => l.amount)).toEqual([300_000, -10_000, -40_000, 250_000]);
    expect(out.estimate.lines[2].label).toContain("한도");
    expectLinesAddUp(out.estimate);
    // 약값 100,000 − 8,000 = 92,000 → 한도 50,000
    const rx = estimateCase(rc("pharmacy", "pharmacy", { coveredSelf: 100_000 }), p);
    expect(rx.estimate.amount).toBe(50_000);
    expect(rx.estimate.notes.some((n) => n.includes("흔한 조합"))).toBe(true);
  });

  it("입원: (급여 600,000 + 비급여 400,000) × 90% = 900,000", () => {
    const e = estimateCase(rc("inpatient", "general", { coveredSelf: 600_000, noncovered: 400_000, endDate: "2026-10-09" }), p);
    expect(e.estimate.amount).toBe(900_000);
    expect(e.estimate.lines.map((l) => l.amount)).toEqual([1_000_000, -100_000, 900_000]);
  });

  it("입원 자기부담 연 200만원 상한: 3,000만원 → 자기부담 300만원 가운데 100만원은 보상", () => {
    const big = rc("inpatient", "tertiary", { coveredSelf: 20_000_000, noncovered: 10_000_000 });
    const r = estimateGroup([big], p);
    expect(r.estimate.amount).toBe(28_000_000); // 3,000만 − 200만
    expect(r.used.inpatientSelfPay).toBe(2_000_000);
    expect(r.estimate.notes.some((n) => n.includes("넘는 금액은 보상"))).toBe(true);
    // 줄: 낸 돈 3,000만 → 입원 자기부담 −200만(상한이 걸렸다고 밝힌다) → 2,800만
    expect(r.estimate.lines.map((l) => l.amount)).toEqual([30_000_000, -2_000_000, 28_000_000]);
    expect(r.estimate.lines[1].label).toContain("상한");
    // 상한에 닿지 않으면 줄 이름에 상한 이야기가 없다
    expect(estimateGroup([rc("inpatient", "general", { coveredSelf: 1_000_000 })], p).estimate.lines[1].label).not.toContain("상한");
    // 그 해에 이미 150만원을 부담했다면 이번에는 50만원만 부담한다: 1,000,000 − min(100,000, 500,000) = 900,000
    expect(estimateGroup([rc("inpatient", "general", { coveredSelf: 1_000_000 })], p, usage({ inpatientSelfPay: 1_500_000 })).estimate.amount).toBe(900_000);
    // 이미 상한을 다 채웠으면 전액
    expect(estimateGroup([rc("inpatient", "general", { coveredSelf: 1_000_000 })], p, usage({ inpatientSelfPay: 2_000_000 })).estimate.amount).toBe(1_000_000);
  });

  it("3대 비급여 특약이 없던 때라 도수치료도 일반 비급여로 계산한다: 5,000 + 80,000 − 10,000 = 75,000", () => {
    const e = estimateCase(rc("outpatient", "clinic", { coveredSelf: 5_000, noncovered: 80_000, manual: 80_000 }), p);
    expect(e.estimate.amount).toBe(75_000);
    expect(e.skipReason).toBeNull();
  });

  it("전액본인부담도 보상 대상 급여에 넣는다: 3,000 + 12,000 − 10,000 = 5,000", () => {
    expect(estimateCase(rc("outpatient", "clinic", { coveredSelf: 3_000, fullSelf: 12_000 }), p).estimate.amount).toBe(5_000);
  });
});

describe("gen2b (2013.4~2015.8) — 표준형 20% / 선택형 10%", () => {
  it("표준형 통원: 60,000 − max(1만, 20%=12,000) = 48,000 / 30,000 − max(1만, 6,000) = 20,000", () => {
    const p = pol("gen2b", { variant: "standard" });
    expect(estimateCase(rc("outpatient", "clinic", { coveredSelf: 60_000 }), p).estimate.amount).toBe(48_000);
    expect(estimateCase(rc("outpatient", "clinic", { coveredSelf: 30_000 }), p).estimate.amount).toBe(20_000);
  });

  it("선택형 통원은 정액만: 60,000 − 1만 = 50,000", () => {
    expect(estimateCase(rc("outpatient", "clinic", { coveredSelf: 60_000 }), pol("gen2b", { variant: "select" })).estimate.amount).toBe(50_000);
  });

  it("처방조제: 표준형 50,000 − max(8천, 20%=10,000) = 40,000 / 선택형 50,000 − 8천 = 42,000", () => {
    expect(estimateCase(rc("pharmacy", "pharmacy", { coveredSelf: 50_000 }), pol("gen2b", { variant: "standard" })).estimate.amount).toBe(40_000);
    expect(estimateCase(rc("pharmacy", "pharmacy", { coveredSelf: 50_000 }), pol("gen2b", { variant: "select" })).estimate.amount).toBe(42_000);
  });

  it("입원: 표준형 80%, 선택형 90%", () => {
    const stay = () => rc("inpatient", "hospital", { coveredSelf: 700_000, noncovered: 300_000 });
    expect(estimateCase(stay(), pol("gen2b", { variant: "standard" })).estimate.amount).toBe(800_000);
    expect(estimateCase(stay(), pol("gen2b", { variant: "select" })).estimate.amount).toBe(900_000);
  });
});

describe("gen2c (2015.9~2017.3) — max(정액, 공제기준금액)", () => {
  const visit = () => rc("outpatient", "hospital", { coveredSelf: 40_000, noncovered: 100_000 });

  it("선택형: 140,000 − max(1만5천, 급여 10%=4,000 + 비급여 20%=20,000) = 116,000", () => {
    const e = estimateCase(visit(), pol("gen2c", { variant: "select" }));
    expect(e.estimate.amount).toBe(116_000);
    expectLinesAddUp(e.estimate);
  });

  it("표준형: 140,000 − max(1만5천, 합계 20%=28,000) = 112,000", () => {
    expect(estimateCase(visit(), pol("gen2c", { variant: "standard" })).estimate.amount).toBe(112_000);
  });

  it("비율보다 정액이 크면 정액: 병원 급여 30,000 − max(1만5천, 3,000) = 15,000", () => {
    expect(estimateCase(rc("outpatient", "hospital", { coveredSelf: 30_000 }), pol("gen2c", { variant: "select" })).estimate.amount).toBe(15_000);
  });

  it("처방조제: 선택형 급여 60,000 − max(8천, 6,000) = 52,000 → 건당 한도 5만원", () => {
    const e = estimateCase(rc("pharmacy", "pharmacy", { coveredSelf: 60_000 }), pol("gen2c", { variant: "select" }));
    expect(e.estimate.amount).toBe(50_000);
    expect(e.estimate.lines.map((l) => l.amount)).toEqual([60_000, -8_000, -2_000, 50_000]);
  });

  it("입원: 선택형 급여 90% + 비급여 80% = 860,000 / 표준형 80% = 800,000", () => {
    const stay = () => rc("inpatient", "general", { coveredSelf: 600_000, noncovered: 400_000 });
    expect(estimateCase(stay(), pol("gen2c", { variant: "select" })).estimate.amount).toBe(860_000);
    expect(estimateCase(stay(), pol("gen2c", { variant: "standard" })).estimate.amount).toBe(800_000);
  });
});

describe("gen3 (2017.4~2021.6) — 기본형 + 3대 비급여 특약", () => {
  const select = (riders: Partial<Policy> = {}) => pol("gen3", { variant: "select", startDate: "2018-06-11", ...riders });

  it("기본형 통원은 gen2c 와 같다: 의원 급여 20,000 + 비급여 50,000 − max(1만, 2,000+10,000) = 58,000", () => {
    expect(estimateCase(rc("outpatient", "clinic", { coveredSelf: 20_000, noncovered: 50_000 }), select()).estimate.amount).toBe(58_000);
  });

  it("10원 미만은 버린다: 표준형 의원 급여 91,230 − 20%(18,246) = 72,984 → 72,980", () => {
    expect(ROUND_UNIT).toBe(10);
    const e = estimateCase(rc("outpatient", "clinic", { coveredSelf: 91_230 }), pol("gen3", { variant: "standard" }));
    expect(e.estimate.amount).toBe(72_980);
    expectLinesAddUp(e.estimate);
  });

  it("도수치료 특약 가입: 급여 5,200 은 공제 미만, 도수 80,000 − max(2만, 30%=24,000) = 56,000", () => {
    const e = estimateCase(rc("outpatient", "clinic", { coveredSelf: 5_200, noncovered: 80_000, manual: 80_000 }), select({ riderManual: 1 }));
    expect(e.estimate.amount).toBe(56_000);
    expect(e.skipReason).toBeNull();
    // 낸 돈 85,200 → 통원 공제 −5,200(급여 전부) → 도수 자기부담 −24,000 → 56,000
    expect(e.estimate.lines.map((l) => l.amount)).toEqual([85_200, -5_200, -24_000, 56_000]);
    expectLinesAddUp(e.estimate);
  });

  it("특약 자기부담은 최소 2만원: 도수 50,000 − max(2만, 15,000) = 30,000", () => {
    expect(estimateCase(rc("outpatient", "clinic", { noncovered: 50_000, manual: 50_000 }), select({ riderManual: 1 })).estimate.amount).toBe(30_000);
  });

  it("특약 미가입이면 그 금액은 보상 제외 → rider_missing", () => {
    const e = estimateCase(rc("outpatient", "clinic", { coveredSelf: 5_200, noncovered: 80_000, manual: 80_000 }), select());
    expect(e.estimate.amount).toBe(0);
    expect(e.skipReason).toBe("rider_missing");
    expect(e.estimate.lines.some((l) => l.label.includes("특약 미가입") && l.amount === -80_000)).toBe(true);
    expect(e.estimate.notes.some((n) => n.includes("가입하지 않은 특약"))).toBe(true);
    expectLinesAddUp(e.estimate);
  });

  it("가입한 특약만 보상: 도수·MRI 가입, 주사 미가입 (정만복 님 계약)", () => {
    const p = select({ riderManual: 1, riderMri: 1 });
    // 급여 30,000 + 비급여 주사 40,000(미가입) + 도수 100,000
    //   기본형: 30,000 − max(1만, 3,000) = 20,000 / 도수: 100,000 − 30,000 = 70,000 / 주사: 제외
    const e = estimateCase(rc("outpatient", "clinic", { coveredSelf: 30_000, noncovered: 140_000, manual: 100_000, injection: 40_000 }), p);
    expect(e.estimate.amount).toBe(90_000);
    expect(e.skipReason).toBeNull();
    expect(e.estimate.lines.find((l) => l.label.includes("특약 미가입"))?.amount).toBe(-40_000);
    expectLinesAddUp(e.estimate);
  });

  it("도수 특약 연간 한도 350만원: 남은 한도만큼만 주고, 다 썼으면 over_limit", () => {
    const p = select({ riderManual: 1 });
    const visit = () => rc("outpatient", "clinic", { noncovered: 80_000, manual: 80_000 });
    // 이미 3,480,000원을 받았다 → 남은 20,000원만
    const part = estimateGroup([visit()], p, usage({ manualPaid: 3_480_000, manualCount: 30 }));
    expect(part.estimate.amount).toBe(20_000);
    expect(part.estimate.lines.map((l) => l.amount)).toEqual([80_000, -24_000, -36_000, 20_000]);
    expect(part.estimate.lines[2].label).toContain("연간 한도");
    expect(part.used).toMatchObject({ manualPaid: 20_000, manualCount: 1 });
    // 한도를 다 썼다
    const none = estimateGroup([visit()], p, usage({ manualPaid: 3_500_000, manualCount: 44 }));
    expect(none.estimate.amount).toBe(0);
    expect(none.skipReason).toBe("over_limit");
    expect(none.used.manualCount).toBe(0);
    expectLinesAddUp(none.estimate);
  });

  it("도수 특약 연 50회: 50번 받았으면 금액 한도가 남아도 over_limit", () => {
    const r = estimateGroup([rc("outpatient", "clinic", { noncovered: 80_000, manual: 80_000 })], select({ riderManual: 1 }), usage({ manualPaid: 1_000_000, manualCount: 50 }));
    expect(r.estimate.amount).toBe(0);
    expect(r.skipReason).toBe("over_limit");
    // 49번까지는 받는다
    expect(estimateGroup([rc("outpatient", "clinic", { noncovered: 80_000, manual: 80_000 })], select({ riderManual: 1 }), usage({ manualCount: 49 })).estimate.amount).toBe(56_000);
  });

  it("MRI 특약: 400,000 − max(2만, 30%=120,000) = 280,000, 횟수 제한 없이 연 300만원까지", () => {
    const p = select({ riderMri: 1 });
    const mri = () => rc("outpatient", "hospital", { noncovered: 400_000, mri: 400_000 });
    const r = estimateGroup([mri()], p);
    expect(r.estimate.amount).toBe(280_000); // 통원 회당 한도 25만원은 기본형에만 걸리고 특약에는 연간 한도만 건다
    expect(r.used.mriPaid).toBe(280_000);
    expect(estimateGroup([mri()], p, usage({ mriPaid: 2_900_000 })).estimate.amount).toBe(100_000);
  });

  it("주사 특약 250만원 한도", () => {
    const p = select({ riderInjection: 1 });
    // 비급여 주사 100,000 − 30,000 = 70,000, 남은 한도 50,000
    expect(estimateGroup([rc("outpatient", "clinic", { noncovered: 100_000, injection: 100_000 })], p, usage({ injectionPaid: 2_450_000 })).estimate.amount).toBe(50_000);
  });

  it("입원 중 비급여 MRI 도 특약으로 따로 계산한다", () => {
    // 급여 500,000 × 90% = 450,000 / 일반 비급여 100,000 × 80% = 80,000 / MRI 300,000 − 90,000 = 210,000
    const e = estimateCase(rc("inpatient", "general", { coveredSelf: 500_000, noncovered: 400_000, mri: 300_000 }), select({ riderMri: 1 }));
    expect(e.estimate.amount).toBe(740_000);
    expectLinesAddUp(e.estimate);
  });
});

describe("gen4 (2021.7~) — 급여와 비급여를 따로", () => {
  const p = pol("gen4", { startDate: "2022-02-14", ...RIDERS_ON });

  it("급여 통원: 의원 15,000 − max(1만, 3,000) = 5,000 / 상급종합 150,000 − max(2만, 30,000) = 120,000", () => {
    expect(estimateCase(rc("outpatient", "clinic", { coveredSelf: 15_000 }), p).estimate.amount).toBe(5_000);
    expect(estimateCase(rc("outpatient", "tertiary", { coveredSelf: 150_000 }), p).estimate.amount).toBe(120_000);
  });

  it("종합병원은 2만원 칸: 30,000 − max(2만, 6,000) = 10,000 (3세대 표준형이면 15,000)", () => {
    expect(estimateCase(rc("outpatient", "general", { coveredSelf: 30_000 }), p).estimate.amount).toBe(10_000);
    expect(estimateCase(rc("outpatient", "general", { coveredSelf: 30_000 }), pol("gen3", { variant: "standard" })).estimate.amount).toBe(15_000);
  });

  it("급여 = 본인부담금 + 전액본인부담: 10,000 + 20,000 − max(1만, 6,000) = 20,000", () => {
    expect(estimateCase(rc("outpatient", "clinic", { coveredSelf: 10_000, fullSelf: 20_000 }), p).estimate.amount).toBe(20_000);
  });

  it("급여와 비급여를 따로: 급여 8,000 은 0, 비급여 100,000 − max(3만, 30,000) = 70,000", () => {
    const r = estimateGroup([rc("outpatient", "clinic", { coveredSelf: 8_000, noncovered: 100_000 })], p);
    expect(r.estimate.amount).toBe(70_000);
    expect(r.noncoveredPay).toBe(70_000);
    // 낸 돈 108,000 → 급여 공제 −8,000 → 비급여 공제 −30,000 → 70,000
    expect(r.estimate.lines.map((l) => l.amount)).toEqual([108_000, -8_000, -30_000, 70_000]);
    expectLinesAddUp(r.estimate);
  });

  it("비급여가 3만원 이하면 비급여 쪽은 0: 급여 25,000 → 15,000, 비급여 30,000 → 0", () => {
    const r = estimateGroup([rc("outpatient", "clinic", { coveredSelf: 25_000, noncovered: 30_000 })], p);
    expect(r.estimate.amount).toBe(15_000);
    expect(r.noncoveredPay).toBe(0);
  });

  it("통원 회당 한도는 급여·비급여 각 20만원", () => {
    // 급여 400,000 − max(2만, 80,000) = 320,000 → 200,000 / 비급여 500,000 − 150,000 = 350,000 → 200,000
    const r = estimateGroup([rc("outpatient", "tertiary", { coveredSelf: 400_000, noncovered: 500_000 })], p);
    expect(r.estimate.amount).toBe(400_000);
    expect(r.estimate.lines.filter((l) => l.label.includes("한도")).map((l) => l.amount)).toEqual([-120_000, -150_000]);
    expectLinesAddUp(r.estimate);
  });

  it("3대 비급여는 특약으로: 도수 100,000 − max(3만, 30,000) = 70,000, 미가입이면 rider_missing", () => {
    const visit = () => rc("outpatient", "clinic", { noncovered: 100_000, manual: 100_000 });
    const on = estimateGroup([visit()], p);
    expect(on.estimate.amount).toBe(70_000);
    expect(on.noncoveredPay).toBe(70_000);
    expect(on.used).toMatchObject({ manualPaid: 70_000, manualCount: 1 });
    const off = estimateGroup([visit()], pol("gen4"));
    expect(off.estimate.amount).toBe(0);
    expect(off.skipReason).toBe("rider_missing");
  });

  it("특약 한도·횟수 소진 → over_limit", () => {
    const visit = () => rc("outpatient", "clinic", { noncovered: 100_000, injection: 100_000 });
    expect(estimateGroup([visit()], p, usage({ injectionPaid: 2_500_000 })).skipReason).toBe("over_limit");
    expect(estimateGroup([visit()], p, usage({ injectionCount: 50 })).skipReason).toBe("over_limit");
    expect(estimateGroup([visit()], p, usage({ injectionPaid: 2_480_000, injectionCount: 49 })).estimate.amount).toBe(20_000);
  });

  it("비급여 통원 연 100회를 다 쓰면 비급여는 0, 급여는 그대로", () => {
    const r = estimateGroup([rc("outpatient", "clinic", { coveredSelf: 30_000, noncovered: 100_000 })], p, usage({ noncoveredOutpatientCount: 100 }));
    expect(r.estimate.amount).toBe(20_000); // 급여 30,000 − 10,000
    expect(r.noncoveredPay).toBe(0);
    expect(r.estimate.lines.some((l) => l.label.includes("횟수 한도") && l.amount === -70_000)).toBe(true);
    // 비급여만 있는 통원이면 over_limit
    expect(estimateGroup([rc("outpatient", "clinic", { noncovered: 100_000 })], p, usage({ noncoveredOutpatientCount: 100 })).skipReason).toBe("over_limit");
  });

  it("입원: 급여 1,000,000 × 80% + 비급여 500,000 × 70% = 1,150,000 — 급여와 비급여를 따로 적는다", () => {
    const r = estimateGroup([rc("inpatient", "general", { coveredSelf: 1_000_000, noncovered: 500_000 })], p);
    expect(r.estimate.amount).toBe(1_150_000);
    expect(r.estimate.lines.map((l) => l.amount)).toEqual([1_500_000, -200_000, -150_000, 1_150_000]);
    // 비급여로 받는 350,000원은 차등제 누계에 들어간다
    expect(r.noncoveredPay).toBe(350_000);
    expect(r.used).toMatchObject({ inpatientPaid: 800_000, inpatientNoncoveredPaid: 350_000, inpatientSelfPay: 200_000 });
    expectLinesAddUp(r.estimate);
  });

  it("입원 자기부담 200만원 상한은 급여에만: 급여 1,500만 → 1,300만 / 비급여 1,000만 → 700만(상한 없음)", () => {
    expect(estimateCase(rc("inpatient", "tertiary", { coveredSelf: 15_000_000 }), p).estimate.amount).toBe(13_000_000);
    expect(estimateCase(rc("inpatient", "tertiary", { noncovered: 10_000_000 }), p).estimate.amount).toBe(7_000_000);
  });

  it("입원 연간 한도 5천만원에서 자른다 — 급여와 비급여 한도는 따로", () => {
    const r = estimateGroup([rc("inpatient", "tertiary", { coveredSelf: 5_000_000 })], p, usage({ inpatientPaid: 49_000_000 }));
    expect(r.estimate.amount).toBe(1_000_000);
    expect(r.estimate.lines.some((l) => l.label.includes("연간 입원 한도"))).toBe(true);
    expect(estimateGroup([rc("inpatient", "tertiary", { coveredSelf: 5_000_000 })], p, usage({ inpatientPaid: 50_000_000 })).skipReason).toBe("over_limit");
    // 급여 한도를 다 써도 비급여는 받는다: 비급여 1,000,000 × 70% = 700,000
    const mixed = estimateGroup([rc("inpatient", "tertiary", { coveredSelf: 5_000_000, noncovered: 1_000_000 })], p, usage({ inpatientPaid: 50_000_000 }));
    expect(mixed.estimate.amount).toBe(700_000);
    expect(mixed.noncoveredPay).toBe(700_000);
    expectLinesAddUp(mixed.estimate);
  });
});

describe("senior (노후실손) — 먼저 빼고 남은 금액에 비율", () => {
  const p = pol("senior", { startDate: "2016-05-20" });

  it("통원: 급여 20,000 + 비급여 50,000 → 3만원을 급여에서 먼저(2만) 빼고 비급여에서 1만 → 40,000 × 70% = 28,000", () => {
    const e = estimateCase(rc("outpatient", "clinic", { coveredSelf: 20_000, noncovered: 50_000 }), p);
    expect(e.estimate.amount).toBe(28_000);
    expect(e.estimate.notes.some((n) => n.includes("약관 확인 필요"))).toBe(true);
    expectLinesAddUp(e.estimate);
  });

  it("통원 급여만: (50,000 − 30,000) × 80% = 16,000 — max 방식(50,000 − 30,000 = 20,000)이 아니다", () => {
    expect(estimateCase(rc("outpatient", "hospital", { coveredSelf: 50_000 }), p).estimate.amount).toBe(16_000);
  });

  it("3만원 이하 통원은 0원", () => {
    const e = estimateCase(rc("outpatient", "clinic", { coveredSelf: 12_000, noncovered: 18_000 }), p);
    expect(e.estimate.amount).toBe(0);
    expect(e.skipReason).toBe("below_deductible");
  });

  it("입원: (급여 1,000,000 − 30만) × 80% + 비급여 500,000 × 70% = 910,000", () => {
    const e = estimateCase(rc("inpatient", "general", { coveredSelf: 1_000_000, noncovered: 500_000 }), p);
    expect(e.estimate.amount).toBe(910_000);
    expectLinesAddUp(e.estimate);
  });

  it("입원 급여가 30만원보다 적으면 남은 공제를 비급여에서: 급여 200,000 + 비급여 500,000 → (500,000 − 100,000) × 70% = 280,000", () => {
    expect(estimateCase(rc("inpatient", "hospital", { coveredSelf: 200_000, noncovered: 500_000 }), p).estimate.amount).toBe(280_000);
  });

  it("입원 자기부담 연 500만원 상한: 급여 3,000만 → (3,000만 − 30만) × 80% = 2,376만, 자기부담 624만 가운데 124만은 보상 → 2,500만", () => {
    const r = estimateGroup([rc("inpatient", "tertiary", { coveredSelf: 30_000_000 })], p);
    expect(r.estimate.amount).toBe(25_000_000);
    expect(r.used.inpatientSelfPay).toBe(5_000_000);
    expectLinesAddUp(r.estimate);
  });

  it("통원 회당 한도 100만원: 비급여 MRI 2,000,000 → (2,000,000 − 30,000) × 70% = 1,379,000 → 1,000,000", () => {
    const e = estimateCase(rc("outpatient", "general", { noncovered: 2_000_000, mri: 2_000_000 }), p);
    expect(e.estimate.amount).toBe(1_000_000);
    expect(e.estimate.lines.map((l) => l.amount)).toEqual([2_000_000, -621_000, -379_000, 1_000_000]);
  });
});

describe("simple (유병력자 간편실손) — 자기부담 30%, 약국 미보장", () => {
  const p = pol("simple", { startDate: "2019-09-30" });

  it("통원: 50,000 − max(2만, 15,000) = 30,000 / 100,000 − max(2만, 30,000) = 70,000", () => {
    expect(estimateCase(rc("outpatient", "clinic", { coveredSelf: 50_000 }), p).estimate.amount).toBe(30_000);
    expect(estimateCase(rc("outpatient", "tertiary", { coveredSelf: 60_000, noncovered: 40_000 }), p).estimate.amount).toBe(70_000);
  });

  it("통원 회당 한도 20만원: 500,000 − 150,000 = 350,000 → 200,000", () => {
    expect(estimateCase(rc("outpatient", "general", { noncovered: 500_000 }), p).estimate.amount).toBe(200_000);
  });

  it("입원: 300,000 − max(10만, 90,000) = 200,000 (금융위 보도자료의 예) / 1,000,000 − 300,000 = 700,000", () => {
    expect(estimateCase(rc("inpatient", "hospital", { coveredSelf: 300_000 }), p).estimate.amount).toBe(200_000);
    expect(estimateCase(rc("inpatient", "hospital", { coveredSelf: 700_000, noncovered: 300_000 }), p).estimate.amount).toBe(700_000);
  });

  it("입원 자기부담 상한은 두지 않았다 (확인하지 못함): 2,000만 − 600만 = 1,400만", () => {
    expect(estimateCase(rc("inpatient", "tertiary", { coveredSelf: 20_000_000 }), p).estimate.amount).toBe(14_000_000);
  });

  it("약국 처방조제는 보장하지 않는다 → pharmacy_not_covered", () => {
    const e = estimateCase(rc("pharmacy", "pharmacy", { coveredSelf: 45_000 }), p);
    expect(e.estimate.amount).toBe(0);
    expect(e.skipReason).toBe("pharmacy_not_covered");
    expect(e.estimate.lines.map((l) => l.amount)).toEqual([45_000, -45_000, 0]);
    expect(e.estimate.notes.some((n) => n.includes("약값"))).toBe(true);
  });

  it("3대 비급여는 상품에 보장이 없다 → 가입할 특약이 없으므로 excluded_item", () => {
    const e = estimateCase(rc("outpatient", "clinic", { coveredSelf: 5_000, noncovered: 80_000, manual: 80_000 }), p);
    expect(e.estimate.amount).toBe(0);
    expect(e.skipReason).toBe("excluded_item");
    expect(e.estimate.lines.some((l) => l.label.includes("보장하지 않는 항목") && l.amount === -80_000)).toBe(true);
  });
});

describe("보상 제외 항목", () => {
  it("제외 금액은 대상에서 빼고 줄로 남긴다: 급여 5,000 + 비급여 60,000(영양주사 50,000) → 15,000 − 1만 = 5,000", () => {
    const e = estimateCase(rc("outpatient", "clinic", { coveredSelf: 5_000, noncovered: 60_000, excluded: 50_000 }), pol("gen2a"));
    expect(e.estimate.amount).toBe(5_000);
    expect(e.estimate.lines.map((l) => l.amount)).toEqual([65_000, -50_000, -10_000, 5_000]);
    expect(e.estimate.lines[1].label).toContain("보상 제외");
    expect(e.estimate.notes.some((n) => n.includes("치료 목적"))).toBe(true);
  });

  it("전부 제외 항목이면 excluded_item (예방접종 40,000)", () => {
    const e = estimateCase(rc("outpatient", "clinic", { noncovered: 40_000, excluded: 40_000 }), pol("gen4", RIDERS_ON));
    expect(e.estimate.amount).toBe(0);
    expect(e.skipReason).toBe("excluded_item");
    expectLinesAddUp(e.estimate);
  });

  it("제외하고 남은 소액이 공제 미만이어도 사유는 excluded_item (치과: 급여 6,000 + 보철 300,000)", () => {
    const e = estimateCase(rc("outpatient", "clinic", { coveredSelf: 6_000, noncovered: 300_000, excluded: 300_000 }), pol("gen2a"));
    expect(e.skipReason).toBe("excluded_item");
  });

  it("제외 금액이 비급여보다 크면 나머지는 급여에서 뺀다 (제증명료처럼 잘못 들어온 값에도 음수가 나오지 않는다)", () => {
    // 급여 30,000 + 비급여 10,000, 제외 15,000 → 대상 급여 25,000 → 25,000 − 10,000 = 15,000
    const e = estimateCase(rc("outpatient", "clinic", { coveredSelf: 30_000, noncovered: 10_000, excluded: 15_000 }), pol("gen2a"));
    expect(e.estimate.amount).toBe(15_000);
    // 제외가 낸 돈보다 커도 낸 돈까지만
    const over = estimateCase(rc("outpatient", "clinic", { coveredSelf: 3_000, excluded: 9_000 }), pol("gen2a"));
    expect(over.estimate.lines.map((l) => l.amount)).toEqual([3_000, -3_000, 0]);
  });
});

describe("policyOn — 진료일에 유효한 계약", () => {
  const active = pol("gen2a", { id: "a", startDate: "2012-03-05" });
  const lapsed = pol("gen3", { id: "b", startDate: "2018-01-10", status: "lapsed", endDate: "2024-01-10" });

  it("가입일 이후, 해지 전의 계약만", () => {
    expect(policyOn([active], "2012-03-04")).toBeNull();
    expect(policyOn([active], "2012-03-05")?.id).toBe("a");
    expect(policyOn([lapsed], "2024-01-09")?.id).toBe("b");
    expect(policyOn([lapsed], "2024-01-10")).toBeNull(); // 해지일 당일은 보장하지 않는다 (모의 규칙)
    expect(policyOn([lapsed], "2017-12-31")).toBeNull();
    expect(policyOn([], "2026-01-01")).toBeNull();
  });

  it("해지됐는데 해지일을 모르면 유효하지 않다고 본다", () => {
    expect(policyOn([pol("gen3", { status: "lapsed", endDate: null })], "2020-01-01")).toBeNull();
  });

  it("유효한 계약이 여럿이면 먼저 가입한 것", () => {
    expect(policyOn([lapsed, active], "2020-05-05")?.id).toBe("a");
    expect(policyOn([lapsed, pol("gen4", { id: "c", startDate: "2022-01-01" })], "2023-06-01")?.id).toBe("b");
  });
});

describe("roughEstimate — 서류 확인 전의 범위", () => {
  // v3 검토 money-1: 예전 기대(20,000~40,000)는 두 끝점만 본 것이라 틀렸다. 4세대는 급여·비급여 공제를 따로 빼므로
  // 급여 10,000 + 비급여 40,000 이면 0 + 10,000 = 10,000 으로 두 끝점보다 적다 → low 는 10,000
  it("4세대: 낸 돈 50,000 → 모두 급여면 40,000, 모두 비급여면 20,000, 섞이면 10,000까지 → 10,000~40,000, 금액은 적은 쪽", () => {
    const e = roughEstimate({ paid: 50_000, kind: "outpatient", hospitalType: "clinic" }, pol("gen4"));
    expect(e).toMatchObject({ low: 10_000, high: 40_000, amount: 10_000, exact: false, skipReason: null });
    expect(e.lines.map((l) => l.amount)).toEqual([50_000, 40_000, 20_000, 10_000, 10_000]);
    expect(e.lines[1].label).toContain("급여");
    expect(e.lines[2].label).toContain("비급여");
    expect(e.lines[3].label).toContain("섞여");
    expect(e.notes.some((n) => n.includes("어림"))).toBe(true);
  });

  it("급여·비급여를 가리지 않는 판은 범위가 한 점이지만 확정은 아니다 (gen2a: 50,000 − 1만)", () => {
    const e = roughEstimate({ paid: 50_000, kind: "outpatient", hospitalType: "clinic" }, pol("gen2a"));
    expect(e).toMatchObject({ low: 40_000, high: 40_000, amount: 40_000, exact: false });
  });

  it("한쪽 가정에서만 받을 돈이 있으면 금액은 0 이어도 건너뛰지 않는다 (4세대 25,000: 급여면 15,000, 비급여면 0)", () => {
    const e = roughEstimate({ paid: 25_000, kind: "outpatient", hospitalType: "clinic" }, pol("gen4"));
    expect(e).toMatchObject({ low: 0, high: 15_000, amount: 0, skipReason: null });
  });

  it("두 가정 모두 0 이면 사유를 알려 준다", () => {
    expect(roughEstimate({ paid: 5_000, kind: "outpatient", hospitalType: "clinic" }, pol("gen2a")).skipReason).toBe("below_deductible");
    expect(roughEstimate({ paid: 45_000, kind: "pharmacy", hospitalType: "pharmacy" }, pol("simple")).skipReason).toBe("pharmacy_not_covered");
  });

  it("입원 범위: 4세대 1,000,000 → 비급여 70% 700,000 ~ 급여 80% 800,000", () => {
    expect(roughEstimate({ paid: 1_000_000, kind: "inpatient", hospitalType: "general" }, pol("gen4"))).toMatchObject({ low: 700_000, high: 800_000, amount: 700_000 });
  });

  it("병원 종류를 모르면 의원 기준으로 계산하고 알린다", () => {
    const e = estimateCase(rc("outpatient", null, { coveredSelf: 30_000 }), pol("gen2a"));
    expect(e.estimate.amount).toBe(20_000);
    expect(e.estimate.notes.some((n) => n.includes("병원 종류"))).toBe(true);
  });

  it("어떤 입력에도 0 ≤ low ≤ amount ≤ high ≤ 낸 돈", () => {
    const rng = new Rng("rules-rough");
    const plans: PlanKey[] = ["gen2a", "gen2b", "gen2c", "gen3", "gen4", "senior", "simple"];
    const types: HospitalType[] = ["clinic", "hospital", "general", "tertiary", "pharmacy"];
    const kinds: VisitKind[] = ["outpatient", "inpatient", "pharmacy"];
    for (let i = 0; i < 400; i++) {
      const policy = pol(rng.pick(plans), { variant: rng.pick(["standard", "select", null] as const) });
      const paid = rng.chance(0.2) ? rng.amount(0, 5_000_000, 100) : rng.amount(0, 200_000, 10);
      const e = roughEstimate({ paid, kind: rng.pick(kinds), hospitalType: rng.pick(types) }, policy);
      expect(e.low).toBeGreaterThanOrEqual(0);
      expect(e.low).toBeLessThanOrEqual(e.amount);
      expect(e.amount).toBeLessThanOrEqual(e.high);
      expect(e.high).toBeLessThanOrEqual(paid);
      expect(e.exact).toBe(false);
      expect(e.low % ROUND_UNIT).toBe(0);
      expect(e.high % ROUND_UNIT).toBe(0);
    }
  });

  it("묶음으로 보면 4세대 합산 공제가 반영된다: 의원 9,000 + 약국 6,000", () => {
    const members = [
      { id: "o", paid: 9_000, kind: "outpatient" as const, hospitalType: "clinic" as const },
      { id: "p", paid: 6_000, kind: "pharmacy" as const, hospitalType: "pharmacy" as const },
    ];
    // 따로 보면 둘 다 공제 미만이지만, 합치면 급여 가정에서 15,000 − 10,000 = 5,000
    expect(roughEstimate(members[0], pol("gen4")).high).toBe(0);
    expect(roughEstimate(members[1], pol("gen4")).high).toBe(0);
    const g = roughEstimateGroup(members, pol("gen4"));
    expect(g.total).toMatchObject({ low: 0, high: 5_000, skipReason: null });
    expect(g.cases.map((c) => c.estimate.high)).toEqual([3_000, 2_000]);
  });
});

describe("계산의 일반 성질", () => {
  it("allocate: 합이 정확히 맞고, 가중치가 0 인 건에는 주지 않는다", () => {
    expect(allocate(5_000, [9_000, 6_000])).toEqual([3_000, 2_000]);
    expect(allocate(100, [1, 1, 1]).reduce((s, n) => s + n, 0)).toBe(100);
    expect(allocate(100, [1, 1, 1]).sort()).toEqual([30, 30, 40]);
    expect(allocate(70, [0, 50_000, 0])).toEqual([0, 70, 0]);
    expect(allocate(0, [10, 20])).toEqual([0, 0]);
    expect(allocate(500, [0, 0])).toEqual([0, 0]);
  });

  it("어떤 입력에도 0 ≤ 보험금 ≤ 낸 돈이고, 줄을 더하면 예상 보험금이 된다", () => {
    const rng = new Rng("rules-exact");
    const plans: PlanKey[] = ["gen2a", "gen2b", "gen2c", "gen3", "gen4", "senior", "simple"];
    const types: (HospitalType | null)[] = ["clinic", "hospital", "general", "tertiary", null];
    for (let i = 0; i < 600; i++) {
      const policy = pol(rng.pick(plans), {
        variant: rng.pick(["standard", "select", null] as const),
        riderManual: rng.int(0, 1), riderInjection: rng.int(0, 1), riderMri: rng.int(0, 1),
      });
      const kind = rng.pick(["outpatient", "outpatient", "inpatient", "pharmacy"] as const);
      const noncovered = rng.chance(0.6) ? rng.amount(0, 600_000, 10) : 0;
      const manual = rng.chance(0.3) ? Math.min(noncovered, rng.amount(0, 200_000, 10)) : 0;
      const mri = rng.chance(0.2) ? Math.min(noncovered - manual, rng.amount(0, 400_000, 10)) : 0;
      const c = rc(kind, kind === "pharmacy" ? "pharmacy" : rng.pick(types), {
        coveredSelf: rng.amount(0, 300_000, 10), fullSelf: rng.chance(0.2) ? rng.amount(0, 50_000, 10) : 0,
        noncovered, manual, mri, excluded: rng.chance(0.3) ? rng.amount(0, 100_000, 10) : 0,
      });
      const u = rng.chance(0.3)
        ? usage({ manualPaid: rng.amount(0, 3_500_000, 10), manualCount: rng.int(0, 50), mriPaid: rng.amount(0, 3_000_000, 10), noncoveredOutpatientCount: rng.int(98, 100) })
        : emptyUsage();
      const r = estimateGroup([c], policy, u);
      const paid = c.coveredSelf + c.fullSelf + c.noncovered;
      expect(r.estimate.amount).toBeGreaterThanOrEqual(0);
      expect(r.estimate.amount).toBeLessThanOrEqual(paid);
      expect(r.estimate.amount % ROUND_UNIT).toBe(0);
      expect(r.estimate.exact).toBe(true);
      expect(r.estimate.low).toBe(r.estimate.amount);
      expect(r.estimate.high).toBe(r.estimate.amount);
      expectLinesAddUp(r.estimate);
      expect(r.skipReason === null).toBe(r.estimate.amount > 0);
      expect(r.cases).toHaveLength(1);
      expect(r.cases[0].estimate.amount).toBe(r.estimate.amount);
      // 빼는 줄은 모두 음수다
      for (const l of r.estimate.lines.slice(1, -1)) expect(l.amount).toBeLessThan(0);
    }
  });

  it("순수 함수다: 넘겨받은 누계(usage)와 진료 건을 바꾸지 않고, 같은 입력이면 같은 결과", () => {
    const u = usage({ manualPaid: 3_480_000, manualCount: 3 });
    const frozen = JSON.stringify(u);
    const c = rc("outpatient", "clinic", { coveredSelf: 30_000, noncovered: 80_000, manual: 80_000 });
    const before = JSON.stringify(c);
    const policy = pol("gen3", { variant: "select", riderManual: 1 });
    const a = estimateGroup([c], policy, u);
    const b = estimateGroup([c], policy, u);
    expect(JSON.stringify(u)).toBe(frozen);
    expect(JSON.stringify(c)).toBe(before);
    expect(b).toEqual(a);
    expect(a.used).toMatchObject({ manualPaid: 20_000, manualCount: 1, outpatientCount: 1 });
  });

  it("낸 돈이 늘면 보험금이 줄지 않는다 (급여만, 판마다)", () => {
    const plans: PlanKey[] = ["gen2a", "gen2b", "gen2c", "gen3", "gen4", "senior", "simple"];
    for (const plan of plans) {
      for (const kind of ["outpatient", "inpatient"] as const) {
        let prev = 0;
        for (let paid = 0; paid <= 400_000; paid += 2_500) {
          const amount = estimateCase(rc(kind, "hospital", { coveredSelf: paid }), pol(plan, { variant: "standard" })).estimate.amount;
          expect(amount, `${plan} ${kind} ${paid}`).toBeGreaterThanOrEqual(prev);
          prev = amount;
        }
      }
    }
  });
});
