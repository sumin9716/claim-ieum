/**
 * 통원 1회 묶기와, 묶음 단위 계산 · 연간 한도 누적.
 * 같은 날 외래+약국이 2·3세대(따로 공제)와 4세대(합쳐 한 번 공제)에서 다르게 계산되는 것을 손계산과 견준다.
 */
import { describe, expect, it } from "vitest";
import {
  assignGroupKeys, contractYear, deductionUnits, emptyUsage, estimateCases, estimateGroup, groupCases, kcdGroup,
  premiumTier, ruleCaseOf, usageKey, withGroupKeys, type GroupSeed, type RuleCase,
} from "@/lib/rules";
import { addDays } from "@/lib/dates";
import { Rng } from "@/lib/prng";
import type { Estimate, GapCase, HospitalType, PlanKey, Policy, VisitKind } from "@/lib/types";

const pol = (plan: PlanKey, extra: Partial<Policy> = {}): Policy => ({
  id: `p_${plan}`, userId: "u", insurer: "우체국보험(가상)", product: "모의 실손", plan, variant: null,
  riderManual: 0, riderInjection: 0, riderMri: 0, startDate: "2012-03-05", status: "active", endDate: null, ...extra,
});

const rc = (id: string, kind: VisitKind, hospitalType: HospitalType | null, amounts: Partial<RuleCase> = {}): RuleCase => ({
  id, kind, hospitalType, date: "2026-10-05", endDate: "2026-10-05", kcd: null, groupKey: "g1",
  coveredSelf: 0, fullSelf: 0, noncovered: 0, excluded: 0, manual: 0, injection: 0, mri: 0, ...amounts,
});

const seed = (id: string, kind: VisitKind, date: string, kcd: string | null = null, rxNo: string | null = null): GroupSeed =>
  ({ id, kind, date, kcd, rxNo });

function expectLinesAddUp(e: Estimate) {
  expect(e.lines[e.lines.length - 1]).toEqual({ label: "예상 보험금", amount: e.amount });
  expect(e.lines.slice(0, -1).reduce((s, l) => s + l.amount, 0)).toBe(e.amount);
}

describe("묶음 번호 정하기 (assignGroupKeys)", () => {
  it("질병분류기호는 앞 3자리로 견준다", () => {
    expect(kcdGroup("M17.1")).toBe("M17");
    expect(kcdGroup("m170")).toBe("M17");
    expect(kcdGroup(" I10 ")).toBe("I10");
    expect(kcdGroup("")).toBeNull();
    expect(kcdGroup(null)).toBeNull();
    expect(kcdGroup("J0")).toBeNull();
  });

  it("같은 날 + 같은 질병인 외래·약국은 한 묶음", () => {
    const keys = assignGroupKeys([
      seed("o1", "outpatient", "2026-10-05", "I10"),
      seed("p1", "pharmacy", "2026-10-05", "I10.0"),
      seed("o2", "outpatient", "2026-10-05", "M17.1"),
      seed("o3", "outpatient", "2026-10-06", "I10"),
    ]);
    expect(keys.get("o1")).toBe("2026-10-05:I10");
    expect(keys.get("p1")).toBe(keys.get("o1"));
    expect(keys.get("o2")).toBe("2026-10-05:M17"); // 같은 날이어도 질병이 다르면 따로
    expect(keys.get("o3")).toBe("2026-10-06:I10"); // 같은 질병이어도 날이 다르면 따로
  });

  it("질병을 모르면 같은 처방전(교부번호)으로 묶는다 — 조제일이 달라도 처방일의 외래와 한 묶음", () => {
    const keys = assignGroupKeys([
      seed("p1", "pharmacy", "2026-10-06", null, "RX-77"),
      seed("o1", "outpatient", "2026-10-05", null, "RX-77"),
    ]);
    expect(keys.get("o1")).toBe("2026-10-05:rx:RX-77");
    expect(keys.get("p1")).toBe("2026-10-05:rx:RX-77");
  });

  it("한쪽만 질병을 알아도 처방전이 같으면 한 묶음이고, 번호는 질병으로 붙인다", () => {
    const keys = assignGroupKeys([
      seed("o1", "outpatient", "2026-10-05", "E11.9", "RX-1"),
      seed("p1", "pharmacy", "2026-10-05", null, "RX-1"),
    ]);
    expect(keys.get("o1")).toBe("2026-10-05:E11");
    expect(keys.get("p1")).toBe("2026-10-05:E11");
  });

  it("질병도 처방전도 모르는 약국 건은 같은 날 외래 하나와 짝짓는다 (추정)", () => {
    const keys = assignGroupKeys([
      seed("o1", "outpatient", "2026-10-05"),
      seed("p1", "pharmacy", "2026-10-05"),
      seed("p2", "pharmacy", "2026-10-05"),
      seed("p3", "pharmacy", "2026-10-07"),
    ]);
    expect(keys.get("p1")).toBe(keys.get("o1"));
    expect(keys.get("o1")).toBe("2026-10-05:o1");
    // 외래 하나에 약국은 하나만 짝짓는다. 남은 약국과 다른 날의 약국은 혼자다
    expect(keys.get("p2")).toBe("2026-10-05:p2");
    expect(keys.get("p3")).toBe("2026-10-07:p3");
  });

  it("짝지을 외래가 여럿이면 처방전을 낸 외래를 먼저 고른다", () => {
    const keys = assignGroupKeys([
      seed("o1", "outpatient", "2026-10-05"),
      seed("o2", "outpatient", "2026-10-05", null, "RX-9"),
      seed("p1", "pharmacy", "2026-10-05"),
    ]);
    expect(keys.get("p1")).toBe(keys.get("o2"));
    expect(keys.get("o1")).not.toBe(keys.get("o2"));
  });

  it("입원은 건마다 따로", () => {
    const keys = assignGroupKeys([
      seed("i1", "inpatient", "2026-10-05", "J18"),
      seed("o1", "outpatient", "2026-10-05", "J18"),
    ]);
    expect(keys.get("i1")).toBe("in:i1");
    expect(keys.get("o1")).toBe("2026-10-05:J18");
  });

  it("입력 순서가 달라도 결과가 같다", () => {
    const list = [
      seed("o1", "outpatient", "2026-10-05", "I10", "RX-1"), seed("p1", "pharmacy", "2026-10-05", null, "RX-1"),
      seed("o2", "outpatient", "2026-10-05"), seed("p2", "pharmacy", "2026-10-05"),
      seed("o3", "outpatient", "2026-09-01", "M54"), seed("o4", "outpatient", "2026-09-01", "M54.5"),
      seed("i1", "inpatient", "2026-08-01"),
    ];
    const a = assignGroupKeys(list);
    const b = assignGroupKeys([...list].reverse());
    for (const c of list) expect(b.get(c.id), c.id).toBe(a.get(c.id));
    expect(a.get("o3")).toBe(a.get("o4"));
    expect(a.get("p2")).toBe(a.get("o2"));
    expect(withGroupKeys(list).map((c) => c.groupKey)).toEqual(list.map((c) => a.get(c.id)));
  });
});

describe("묶음 만들기 · 공제 단위", () => {
  it("groupCases: 묶음 번호가 같은 건끼리, 번호가 비면 혼자, 날짜순", () => {
    const groups = groupCases([
      rc("b", "pharmacy", "pharmacy", { groupKey: "k", date: "2026-10-06", endDate: "2026-10-06" }),
      rc("a", "outpatient", "clinic", { groupKey: "k" }),
      rc("s", "outpatient", "clinic", { groupKey: "", date: "2026-09-01", endDate: "2026-09-01" }),
      rc("i", "inpatient", "general", { groupKey: "in:i", date: "2026-09-10", endDate: "2026-09-15" }),
    ]);
    expect(groups.map((g) => g.key)).toEqual(["solo:s", "in:i", "k"]);
    expect(groups[2].members.map((m) => m.id)).toEqual(["a", "b"]);
    expect(groups[2]).toMatchObject({ date: "2026-10-05", endDate: "2026-10-06", kind: "visit" });
    expect(groups[1]).toMatchObject({ kind: "inpatient", endDate: "2026-09-15" });
  });

  it("deductionUnits: 2·3세대는 외래와 처방을 따로, 4세대는 합쳐서, 유병력자는 약국을 보장 밖으로", () => {
    const members = [{ kind: "outpatient" as const }, { kind: "pharmacy" as const }];
    expect(deductionUnits(members, "separate").map((u) => u.type)).toEqual(["outpatient", "pharmacy"]);
    expect(deductionUnits(members, "merged").map((u) => u.type)).toEqual(["visit"]);
    expect(deductionUnits(members, "merged")[0].members).toHaveLength(2);
    expect(deductionUnits(members, "none").map((u) => u.type)).toEqual(["outpatient", "uncovered"]);
    expect(deductionUnits([{ kind: "inpatient" as const }], "merged").map((u) => u.type)).toEqual(["inpatient"]);
  });

  it("ruleCaseOf: 급여·비급여를 아직 모르는 건은 null", () => {
    const gap: GapCase = {
      id: "c1", userId: "u", visitId: "v1", hospitalId: "h", hospitalName: "가상의원", hospitalType: "clinic",
      date: "2026-10-05", endDate: "2026-10-05", kind: "outpatient", dept: "내과", foundBy: "card", route: "paper",
      blocked: "NOT_LINKED", stage: "found", skipReason: null, paid: 34_500, coveredSelf: null, fullSelf: null, noncovered: null,
      excluded: 0, manual: 0, injection: 0, mri: 0, kcd: null, groupKey: "2026-10-05:c1", createdAt: "2026-11-27",
    };
    expect(ruleCaseOf(gap)).toBeNull();
    const read = ruleCaseOf({ ...gap, coveredSelf: 4_500, fullSelf: 0, noncovered: 30_000 }, "RX-1");
    expect(read).toMatchObject({ id: "c1", kind: "outpatient", hospitalType: "clinic", coveredSelf: 4_500, noncovered: 30_000, groupKey: "2026-10-05:c1", rxNo: "RX-1" });
  });
});

describe("같은 날 외래 + 약국 — 판마다 다른 공제", () => {
  const pair = (out: number, rx: number) => [
    rc("o", "outpatient", "clinic", { coveredSelf: out }),
    rc("p", "pharmacy", "pharmacy", { coveredSelf: rx }),
  ];

  it("2세대: 외래 30,000 − 1만 = 20,000, 처방 20,000 − 8천 = 12,000 → 32,000", () => {
    const r = estimateGroup(pair(30_000, 20_000), pol("gen2a"));
    expect(r.estimate.amount).toBe(32_000);
    expect(r.cases.map((c) => c.estimate.amount)).toEqual([20_000, 12_000]);
    expect(r.estimate.lines.map((l) => l.amount)).toEqual([50_000, -10_000, -8_000, 32_000]);
    expect(r.used).toMatchObject({ outpatientCount: 1, pharmacyCount: 1 });
    for (const c of r.cases) expectLinesAddUp(c.estimate);
  });

  it("4세대: 합쳐서 한 번 — 50,000 − max(1만, 20%=10,000) = 40,000, 건별로는 24,000 / 16,000", () => {
    const r = estimateGroup(pair(30_000, 20_000), pol("gen4"));
    expect(r.estimate.amount).toBe(40_000);
    expect(r.cases.map((c) => c.estimate.amount)).toEqual([24_000, 16_000]);
    expect(r.estimate.lines.map((l) => l.amount)).toEqual([50_000, -10_000, 40_000]);
    expect(r.estimate.notes.some((n) => n.includes("통원 1회로 묶어"))).toBe(true);
    expect(r.cases[1].estimate.lines[1].label).toContain("묶음에서 이 건의 몫");
    for (const c of r.cases) expectLinesAddUp(c.estimate);
  });

  it("소액이면 결과가 갈린다: 의원 9,000 + 약국 6,000 → 3세대는 둘 다 공제 미만(0), 4세대는 15,000 − 1만 = 5,000", () => {
    const g3 = estimateGroup(pair(9_000, 6_000), pol("gen3", { variant: "standard" }));
    expect(g3.estimate.amount).toBe(0);
    expect(g3.skipReason).toBe("below_deductible");
    expect(g3.cases.map((c) => c.skipReason)).toEqual(["below_deductible", "below_deductible"]);
    const g4 = estimateGroup(pair(9_000, 6_000), pol("gen4"));
    expect(g4.estimate.amount).toBe(5_000);
    expect(g4.cases.map((c) => c.estimate.amount)).toEqual([3_000, 2_000]);
    expect(g4.cases.map((c) => c.skipReason)).toEqual([null, null]);
  });

  it("2세대에서 한쪽만 공제 미만이면 그 건만 0", () => {
    const r = estimateGroup(pair(30_000, 5_000), pol("gen2a"));
    expect(r.estimate.amount).toBe(20_000);
    expect(r.skipReason).toBeNull();
    expect(r.cases.map((c) => c.skipReason)).toEqual([null, "below_deductible"]);
  });

  it("3세대 선택형 처방조제는 max(8천, 급여 10%): 외래 60,000 − 1만 = 50,000, 약값 90,000 − 9,000 = 81,000 → 한도 5만", () => {
    const r = estimateGroup(pair(60_000, 90_000), pol("gen3", { variant: "select" }));
    expect(r.cases.map((c) => c.estimate.amount)).toEqual([50_000, 50_000]);
    expect(r.estimate.amount).toBe(100_000);
    expectLinesAddUp(r.estimate);
  });

  it("4세대 급여·비급여가 섞인 묶음: 급여 8,000+4,000 − 1만 = 2,000, 비급여 100,000 − 3만 = 70,000", () => {
    const r = estimateGroup([
      rc("o", "outpatient", "clinic", { coveredSelf: 8_000, noncovered: 100_000 }),
      rc("p", "pharmacy", "pharmacy", { coveredSelf: 4_000 }),
    ], pol("gen4"));
    expect(r.estimate.amount).toBe(72_000);
    // 급여 2,000원은 8,000:4,000 으로 나눈다 → 1,330 / 670 (10원 단위, 끝수는 큰 쪽으로)
    expect(r.cases.map((c) => c.estimate.amount)).toEqual([71_330, 670]);
    expect(r.cases.map((c) => c.noncoveredPay)).toEqual([70_000, 0]);
    expect(r.noncoveredPay).toBe(70_000);
    for (const c of r.cases) expectLinesAddUp(c.estimate);
  });

  it("4세대 여러 기관: 가장 높은 공제금액을 한 번만 — 의원 12,000 + 상급종합 30,000 − max(2만, 8,400) = 22,000", () => {
    const r = estimateGroup([
      rc("a", "outpatient", "clinic", { coveredSelf: 12_000 }),
      rc("b", "outpatient", "tertiary", { coveredSelf: 30_000 }),
    ], pol("gen4"));
    expect(r.estimate.amount).toBe(22_000);
    expect(r.estimate.lines[1].label).toContain("상급종합병원");
    expect(r.used.outpatientCount).toBe(1);
  });

  it("2세대도 같은 날 같은 질병의 외래 두 번은 1회로 본다: 의원 8,000 + 병원 12,000 − 1만5천 = 5,000", () => {
    const r = estimateGroup([
      rc("a", "outpatient", "clinic", { coveredSelf: 8_000 }),
      rc("b", "outpatient", "hospital", { coveredSelf: 12_000 }),
    ], pol("gen2a"));
    expect(r.estimate.amount).toBe(5_000);
    expect(r.cases.map((c) => c.estimate.amount)).toEqual([2_000, 3_000]);
    expect(r.estimate.notes.some((n) => n.includes("1회로 묶어"))).toBe(true);
  });

  it("노후실손: 외래 25,000 + 약국 15,000 을 합쳐 3만원을 한 번만 뺀다 → 10,000 × 80% = 8,000", () => {
    const r = estimateGroup(pair(25_000, 15_000), pol("senior"));
    expect(r.estimate.amount).toBe(8_000);
    expect(r.cases.map((c) => c.estimate.amount)).toEqual([5_000, 3_000]);
  });

  it("유병력자: 외래만 계산하고 약값은 보장 밖 — 50,000 − max(2만, 15,000) = 30,000", () => {
    const r = estimateGroup(pair(50_000, 20_000), pol("simple"));
    expect(r.estimate.amount).toBe(30_000);
    expect(r.skipReason).toBeNull();
    expect(r.cases.map((c) => c.estimate.amount)).toEqual([30_000, 0]);
    expect(r.cases.map((c) => c.skipReason)).toEqual([null, "pharmacy_not_covered"]);
    expect(r.estimate.lines.map((l) => l.amount)).toEqual([70_000, -20_000, -20_000, 30_000]);
    expectLinesAddUp(r.estimate);
  });

  it("건별 예상 보험금의 합 = 묶음의 예상 보험금 (끝수가 생겨도)", () => {
    for (const plan of ["gen2a", "gen2c", "gen3", "gen4", "senior", "simple"] as const) {
      const r = estimateGroup([
        rc("a", "outpatient", "clinic", { coveredSelf: 7_770, noncovered: 33_330 }),
        rc("b", "outpatient", "hospital", { coveredSelf: 11_110, noncovered: 10 }),
        rc("p", "pharmacy", "pharmacy", { coveredSelf: 9_990 }),
      ], pol(plan, { variant: "select" }));
      expect(r.cases.reduce((s, c) => s + c.estimate.amount, 0), plan).toBe(r.estimate.amount);
      expectLinesAddUp(r.estimate);
      for (const c of r.cases) expectLinesAddUp(c.estimate);
    }
  });
});

describe("묶음 계산의 일반 성질", () => {
  it("무작위 묶음: 건별 합 = 묶음 금액, 건마다 0 ≤ 보험금 ≤ 낸 돈, 줄을 더하면 예상 보험금", () => {
    const rng = new Rng("rules-groups");
    const plans: PlanKey[] = ["gen2a", "gen2b", "gen2c", "gen3", "gen4", "senior", "simple"];
    const types: HospitalType[] = ["clinic", "hospital", "general", "tertiary"];
    for (let i = 0; i < 500; i++) {
      const policy = pol(rng.pick(plans), {
        variant: rng.pick(["standard", "select"] as const),
        riderManual: rng.int(0, 1), riderInjection: rng.int(0, 1), riderMri: rng.int(0, 1),
      });
      const members: RuleCase[] = [];
      const n = rng.int(1, 4);
      for (let k = 0; k < n; k++) {
        const kind = rng.chance(0.4) ? "pharmacy" : "outpatient";
        const noncovered = kind === "outpatient" && rng.chance(0.6) ? rng.amount(0, 400_000, 10) : 0;
        const manual = rng.chance(0.4) ? Math.min(noncovered, rng.amount(0, 150_000, 10)) : 0;
        const injection = rng.chance(0.3) ? Math.min(noncovered - manual, rng.amount(0, 80_000, 10)) : 0;
        members.push(rc(`m${k}`, kind, kind === "pharmacy" ? "pharmacy" : rng.pick(types), {
          coveredSelf: rng.amount(0, 120_000, 10), fullSelf: rng.chance(0.15) ? rng.amount(0, 30_000, 10) : 0,
          noncovered, manual, injection, excluded: rng.chance(0.25) ? rng.amount(0, 60_000, 10) : 0,
        }));
      }
      const u = rng.chance(0.3)
        ? { ...emptyUsage(), manualPaid: rng.amount(3_300_000, 3_500_000, 10), injectionCount: rng.int(49, 50), noncoveredOutpatientCount: rng.int(99, 100), outpatientCount: rng.int(178, 180) }
        : emptyUsage();
      const r = estimateGroup(members, policy, u);
      const label = `${i} ${policy.plan}`;
      expect(r.cases.map((c) => c.id), label).toEqual(members.map((m) => m.id));
      expect(r.cases.reduce((s, c) => s + c.estimate.amount, 0), label).toBe(r.estimate.amount);
      expect(r.cases.reduce((s, c) => s + c.noncoveredPay, 0), label).toBe(r.noncoveredPay);
      expect(r.noncoveredPay, label).toBeLessThanOrEqual(r.estimate.amount);
      expect(r.skipReason === null, label).toBe(r.estimate.amount > 0);
      expectLinesAddUp(r.estimate);
      r.cases.forEach((c, k) => {
        const paid = members[k].coveredSelf + members[k].fullSelf + members[k].noncovered;
        expect(c.estimate.amount, label).toBeGreaterThanOrEqual(0);
        expect(c.estimate.amount, label).toBeLessThanOrEqual(paid);
        expect(c.estimate.amount % 10, label).toBe(0);
        expect(c.skipReason === null, label).toBe(c.estimate.amount > 0);
        expect(c.estimate.lines[0], label).toEqual({ label: "낸 돈", amount: paid });
        expectLinesAddUp(c.estimate);
      });
    }
  });
});

describe("여러 건 한꺼번에 (estimateCases) — 계약 판정과 연간 한도 누적", () => {
  const gen3 = pol("gen3", { id: "p3", variant: "select", riderManual: 1, startDate: "2018-06-11" });

  it("계약 연도: 계약해당일(가입일과 같은 월·일)부터 1년", () => {
    expect(contractYear("2018-06-11", "2026-06-10")).toEqual({ index: 7, from: "2025-06-11", to: "2026-06-10" });
    expect(contractYear("2018-06-11", "2026-06-11")).toEqual({ index: 8, from: "2026-06-11", to: "2027-06-10" });
    expect(contractYear("2018-06-11", "2018-06-11").index).toBe(0);
    expect(contractYear("2018-06-11", "2018-06-10").index).toBe(-1);
    expect(usageKey(gen3, "2026-06-10")).toBe("p3:7");
  });

  it("도수치료 연 50회: 51번째는 over_limit, 계약 연도가 바뀌면 다시 받는다", () => {
    // 2025-06-11 부터 매일 한 번씩 51번: 80,000 − 24,000 = 56,000
    const cases: RuleCase[] = [];
    for (let i = 0; i < 51; i++) {
      const date = addDays("2025-06-11", i);
      cases.push(rc(`m${i}`, "outpatient", "clinic", { date, endDate: date, groupKey: `${date}:M54`, noncovered: 80_000, manual: 80_000 }));
    }
    cases.push(rc("next", "outpatient", "clinic", { date: "2026-06-11", endDate: "2026-06-11", groupKey: "2026-06-11:M54", noncovered: 80_000, manual: 80_000 }));
    const out = estimateCases(cases, [gen3]);
    expect(out.slice(0, 50).every((r) => r.estimate.amount === 56_000 && r.skipReason === null)).toBe(true);
    expect(out[50].estimate.amount).toBe(0);
    expect(out[50].skipReason).toBe("over_limit");
    expect(out[51].estimate.amount).toBe(56_000);
    expect(out[51].policyId).toBe("p3");
  });

  it("도수치료 연 350만원: 250,000 − 75,000 = 175,000 씩 20번이면 다 쓴다", () => {
    const cases: RuleCase[] = [];
    for (let i = 0; i < 21; i++) {
      const date = addDays("2025-07-01", i * 7);
      cases.push(rc(`m${i}`, "outpatient", "hospital", { date, endDate: date, groupKey: `${date}:M54`, noncovered: 250_000, manual: 250_000 }));
    }
    // 순서를 뒤집어 넘겨도 날짜순으로 한도를 쌓고, 결과는 넘긴 순서대로 돌려준다
    const out = estimateCases([...cases].reverse(), [gen3]);
    expect(out.map((r) => r.id)).toEqual([...cases].reverse().map((c) => c.id));
    const byId = new Map(out.map((r) => [r.id, r]));
    for (let i = 0; i < 20; i++) expect(byId.get(`m${i}`)!.estimate.amount).toBe(175_000);
    expect(byId.get("m20")!.skipReason).toBe("over_limit");
  });

  it("이미 쓴 한도를 넘겨받을 수 있다 (initial)", () => {
    const c = rc("m", "outpatient", "clinic", { date: "2026-03-02", endDate: "2026-03-02", noncovered: 80_000, manual: 80_000 });
    const key = usageKey(gen3, c.date);
    const out = estimateCases([c], [gen3], { [key]: { ...emptyUsage(), manualPaid: 3_470_000, manualCount: 12 } });
    expect(out[0].estimate.amount).toBe(30_000);
    // 다른 계약 연도의 누계는 영향을 주지 않는다
    expect(estimateCases([c], [gen3], { "p3:0": { ...emptyUsage(), manualPaid: 3_500_000 } })[0].estimate.amount).toBe(56_000);
  });

  it("진료일에 유효한 계약이 없으면 no_policy", () => {
    const before = rc("old", "outpatient", "clinic", { date: "2018-06-10", endDate: "2018-06-10", groupKey: "", coveredSelf: 50_000 });
    const after = rc("new", "outpatient", "clinic", { date: "2018-06-11", endDate: "2018-06-11", groupKey: "", coveredSelf: 50_000 });
    const out = estimateCases([before, after], [gen3]);
    expect(out[0]).toMatchObject({ skipReason: "no_policy", policyId: null });
    expect(out[0].estimate.amount).toBe(0);
    expectLinesAddUp(out[0].estimate);
    expect(out[1]).toMatchObject({ skipReason: null, policyId: "p3" });
    expect(out[1].estimate.amount).toBe(40_000); // 50,000 − max(1만, 5,000)
  });

  it("묶음은 groupKey 로: 같은 날 외래+약국을 4세대로 계산하면 건마다 묶음 금액이 함께 온다", () => {
    const gen4 = pol("gen4", { id: "p4", startDate: "2022-02-14" });
    const out = estimateCases([
      rc("p", "pharmacy", "pharmacy", { coveredSelf: 6_000, groupKey: "2026-10-05:J00" }),
      rc("o", "outpatient", "clinic", { coveredSelf: 9_000, groupKey: "2026-10-05:J00" }),
      rc("x", "outpatient", "clinic", { coveredSelf: 9_000, groupKey: "2026-10-05:M17" }),
    ], [gen4]);
    expect(out.map((r) => r.estimate.amount)).toEqual([2_000, 3_000, 0]);
    expect(out.map((r) => r.groupAmount)).toEqual([5_000, 5_000, 0]);
    expect(out[2].skipReason).toBe("below_deductible");
  });

  it("4세대 비급여 보험금 누계를 차등제 안내로 넘길 수 있다", () => {
    const gen4 = pol("gen4", { id: "p4", startDate: "2022-02-14", riderManual: 1 });
    const cases: RuleCase[] = [];
    for (let i = 0; i < 12; i++) {
      const date = addDays("2026-03-02", i * 7);
      // 도수 150,000 − max(3만, 45,000) = 105,000
      cases.push(rc(`m${i}`, "outpatient", "clinic", { date, endDate: date, groupKey: `${date}:M54`, coveredSelf: 12_000, noncovered: 150_000, manual: 150_000 }));
    }
    const out = estimateCases(cases, [gen4]);
    expect(out.every((r) => r.estimate.amount === 107_000 && r.noncoveredPay === 105_000)).toBe(true);
    const adding = out.reduce((s, r) => s + r.noncoveredPay, 0); // 1,260,000
    const notice = premiumTier({ plan: "gen4", received: 0, adding });
    expect(notice.after.tier).toBe(3);
    expect(notice.crosses).toBe(true);
    // 4세대가 아닌 판은 비급여 보험금을 세지 않는다
    expect(estimateCases(cases, [pol("gen3", { id: "p3", variant: "select", riderManual: 1, startDate: "2018-06-11" })]).every((r) => r.noncoveredPay === 0)).toBe(true);
  });
});
