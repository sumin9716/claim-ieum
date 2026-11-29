/**
 * 어림 범위의 불변식: low ≤ 확정 ≤ high.
 *
 * '확정'은 서류를 읽었을 때의 산식 결과(estimateCases)다 — 여기서는 병원 기록의 세부 항목(tagAmounts)으로 계산한다.
 * 어림(roughEstimateGroup)은 낸 돈이 급여·일반 비급여·가입한 3대 비급여 특약 항목 가운데 어떻게 섞였든
 * 확정 금액을 덮어야 한다(v3 검토 money-1·2·3). 덮지 않는 경우는 서류를 읽어야만 알 수 있는 것
 * (보상 제외 항목, 가입하지 않은 특약 항목, 이미 쓴 연간 한도)뿐이고,
 * (2차 검토 R2-8 부터는 한 진료에 3대 비급여가 여러 가지 섞인 것도 범위 안에 들어야 한다 — 탐색이 항목마다 칸을 따로 둔다)
 * 그때는 확정이 high 를 넘지 않으며 어림의 주의 문구가 그 사정을 말해야 한다.
 */
import { describe, expect, it } from "vitest";
import { getUser, policiesOf } from "@/lib/core";
import { getHospital, itemsOf, visitsOfPatient } from "@/lib/hospital";
import {
  RIDER_KEYS, assignGroupKeys, estimateCases, estimateGroup, planSpec, roughEstimate, roughEstimateGroup, tagAmounts,
  type RoughEstimate, type RuleCase,
} from "@/lib/rules";
import { Rng } from "@/lib/prng";
import { quickPay } from "@/lib/rules/estimate";
import { patientTotal, type HospitalType, type PlanKey, type Policy, type VisitKind } from "@/lib/types";

const SENIORS = ["u_kim", "u_lee", "u_jung", "u_han", "u_parkms"];

const pol = (plan: PlanKey, extra: Partial<Policy> = {}): Policy => ({
  id: `p_${plan}`, userId: "u", insurer: "우체국보험(가상)", product: "모의 실손", plan, variant: null,
  riderManual: 0, riderInjection: 0, riderMri: 0, startDate: "2012-03-05", status: "active", endDate: null, ...extra,
});
const rc = (id: string, kind: VisitKind, hospitalType: HospitalType, a: Partial<RuleCase>): RuleCase => ({
  id, kind, hospitalType, date: "2026-10-05", endDate: "2026-10-05", kcd: null, groupKey: "g",
  coveredSelf: 0, fullSelf: 0, noncovered: 0, excluded: 0, manual: 0, injection: 0, mri: 0, ...a,
});
const hasNote = (e: RoughEstimate, text: string) => e.notes.some((n) => n.includes(text));

describe("가상 인물 5명의 전체 이력: low ≤ 확정 ≤ high", () => {
  it("모든 진료 건에서 성립하고, 벗어나는 건은 서류로만 알 수 있는 사정이며 주의 문구가 그것을 말한다", () => {
    let strict = 0;
    let loose = 0;
    const problems: string[] = [];
    for (const uid of SENIORS) {
      const u = getUser(uid)!;
      const policies = policiesOf(uid);
      const visits = visitsOfPatient(u);
      expect(visits.length, uid).toBeGreaterThan(0);
      const keys = assignGroupKeys(visits.map((v) => ({ id: v.id, kind: v.kind, date: v.date, kcd: v.kcd, rxNo: v.rxNo })));
      const cases: RuleCase[] = visits.map((v) => {
        const t = tagAmounts(itemsOf(v.id).map((x) => ({ tag: x.tag, noncovered: x.noncovered, coveredSelf: x.coveredSelf, fullSelf: x.fullSelf, days: x.days })));
        return {
          id: v.id, kind: v.kind, hospitalType: getHospital(v.hospitalId)!.type, date: v.date, endDate: v.endDate, kcd: v.kcd,
          groupKey: keys.get(v.id)!, coveredSelf: v.coveredSelf, fullSelf: v.fullSelf, noncovered: v.noncovered,
          excluded: t.excluded, manual: t.manual, injection: t.injection, mri: t.mri, rxNo: v.rxNo,
        };
      });
      const exact = new Map(estimateCases(cases, policies).map((e) => [e.id, e]));
      const groups = new Map<string, RuleCase[]>();
      for (const c of cases) groups.set(c.groupKey, [...(groups.get(c.groupKey) ?? []), c]);
      for (const members of groups.values()) {
        const policyId = exact.get(members[0].id)!.policyId;
        if (!policyId) continue;
        const policy = policies.find((p) => p.id === policyId)!;
        const spec = planSpec(policy);
        const flag = { manual: policy.riderManual, injection: policy.riderInjection, mri: policy.riderMri };
        const rough = roughEstimateGroup(members.map((m) => ({
          id: m.id, kind: m.kind, hospitalType: m.hospitalType, paid: m.coveredSelf + m.fullSelf + m.noncovered,
        })), policy);
        let gExact = 0;
        let gStrict = true;
        for (const m of members) {
          const e = exact.get(m.id)!;
          const r = rough.cases.find((x) => x.id === m.id)!.estimate;
          gExact += e.estimate.amount;
          const tag = `${uid} ${policy.plan} ${m.id} ${m.kind} paid=${m.coveredSelf + m.fullSelf + m.noncovered} exact=${e.estimate.amount} rough=${r.low}~${r.high}`;
          // 서류로만 알 수 있는 사정
          const riderKinds = RIDER_KEYS.filter((k) => m[k] > 0);
          const riderMissing = riderKinds.some((k) => spec.rider.mode !== "basic" && !(spec.rider.mode === "rider" && flag[k]));
          const yearlyCut = e.estimate.lines.some((l) => l.amount < 0 && l.label.includes("연간"));
          const outside = m.excluded > 0 || riderMissing || yearlyCut;
          if (e.estimate.amount > r.high) problems.push(`ABOVE_HIGH ${tag}`);
          if (!outside) {
            strict++;
            if (e.estimate.amount < r.low) problems.push(`BELOW_LOW ${tag}`);
          } else {
            loose++;
            gStrict = false;
            if (m.excluded > 0 && !hasNote(r, "보상하지 않는 항목")) problems.push(`NO_NOTE excluded ${tag}`);
            if (riderMissing && !hasNote(r, spec.rider.mode === "rider" ? "가입하지 않은 특약" : "보상하지 않는 항목")) problems.push(`NO_NOTE rider ${tag}`);
            if (yearlyCut && !hasNote(r, "연간 한도")) problems.push(`NO_NOTE yearly ${tag}`);
          }
        }
        if (gExact > rough.total.high) problems.push(`G_ABOVE_HIGH ${uid} ${members.map((m) => m.id)} exact=${gExact} rough=${rough.total.low}~${rough.total.high}`);
        if (gStrict && gExact < rough.total.low) problems.push(`G_BELOW_LOW ${uid} ${members.map((m) => m.id)} exact=${gExact} rough=${rough.total.low}~${rough.total.high}`);
      }
    }
    expect(problems).toEqual([]);
    // 엄격하게 따진 건이 대부분이어야 이 시험이 뜻이 있다
    expect(strict).toBeGreaterThan(150);
    expect(loose).toBeLessThan(strict);
  });
});

describe("어떤 구성에도 low ≤ 확정 ≤ high (무작위 구성)", () => {
  const plans: PlanKey[] = ["gen2a", "gen2b", "gen2c", "gen3", "gen4", "senior", "simple"];
  const types: HospitalType[] = ["clinic", "hospital", "general", "tertiary"];

  it("한 건 묶음: 급여·비급여·특약 항목 한 가지를 아무렇게나 섞어도 범위 안에 든다", () => {
    const rng = new Rng("rough-invariant-1");
    for (let i = 0; i < 2500; i++) {
      const policy = pol(rng.pick(plans), {
        variant: rng.pick(["standard", "select", null] as const),
        riderManual: rng.int(0, 1), riderInjection: rng.int(0, 1), riderMri: rng.int(0, 1),
      });
      const kind = rng.pick(["outpatient", "outpatient", "outpatient", "inpatient"] as const);
      const paid = rng.chance(0.15) ? rng.amount(0, 4_000_000, 10) : rng.amount(0, 400_000, 10);
      const flag = { manual: policy.riderManual, injection: policy.riderInjection, mri: policy.riderMri };
      const subscribed = RIDER_KEYS.filter((k) => flag[k]);
      const riderOk = planSpec(policy).rider.mode === "rider" && subscribed.length > 0;
      const C = rng.amount(0, paid, 10);
      const R = riderOk && rng.chance(0.5) ? rng.amount(0, paid - C, 10) : 0;
      const N = paid - C - R;
      const key = riderOk ? rng.pick(subscribed) : "manual";
      const fullSelf = rng.chance(0.3) ? rng.amount(0, C, 10) : 0;
      const ht = rng.pick(types);
      const c = rc("x", kind, ht, { coveredSelf: C - fullSelf, fullSelf, noncovered: N + R, [key]: R });
      const exact = estimateGroup([c], policy).estimate.amount;
      const rough = roughEstimate({ paid, kind, hospitalType: ht }, policy);
      const tag = `${policy.plan}/${policy.variant}/${subscribed} ${kind} ${ht} C=${C} N=${N} R(${key})=${R} exact=${exact} rough=${rough.low}~${rough.high}`;
      expect(rough.low, tag).toBeLessThanOrEqual(exact);
      expect(rough.high, tag).toBeGreaterThanOrEqual(exact);
    }
  });

  it("외래 + 약국 묶음: 건마다, 묶음 합계로도 범위 안에 든다", () => {
    const rng = new Rng("rough-invariant-2");
    for (let i = 0; i < 1200; i++) {
      const policy = pol(rng.pick(plans), {
        variant: rng.pick(["standard", "select", null] as const),
        riderManual: rng.int(0, 1), riderInjection: rng.int(0, 1), riderMri: rng.int(0, 1),
      });
      const flag = { manual: policy.riderManual, injection: policy.riderInjection, mri: policy.riderMri };
      const subscribed = RIDER_KEYS.filter((k) => flag[k]);
      const riderOk = planSpec(policy).rider.mode === "rider" && subscribed.length > 0;
      const paidO = rng.amount(0, 300_000, 10);
      const paidP = rng.amount(0, 60_000, 10);
      const C = rng.amount(0, paidO, 10);
      const R = riderOk && rng.chance(0.5) ? rng.amount(0, paidO - C, 10) : 0;
      const key = riderOk ? rng.pick(subscribed) : "manual";
      const pharmAllCovered = rng.chance(0.8);
      const ht = rng.pick(types);
      const o = rc("o", "outpatient", ht, { coveredSelf: C, noncovered: paidO - C, [key]: R });
      const p = rc("p", "pharmacy", "pharmacy", pharmAllCovered ? { coveredSelf: paidP } : { noncovered: paidP });
      const exact = estimateGroup([o, p], policy);
      const rough = roughEstimateGroup([
        { id: "o", paid: paidO, kind: "outpatient", hospitalType: ht },
        { id: "p", paid: paidP, kind: "pharmacy", hospitalType: "pharmacy" },
      ], policy);
      const tag = `${policy.plan}/${policy.variant}/${subscribed} ${ht} o:C=${C},N=${paidO - C - R},R=${R} p:${pharmAllCovered ? "C" : "N"}=${paidP}`;
      for (const [i2, id] of ["o", "p"].entries()) {
        const ex = exact.cases[i2].estimate.amount;
        const r = rough.cases[i2].estimate;
        expect(r.low, `${tag} ${id} exact=${ex} rough=${r.low}~${r.high}`).toBeLessThanOrEqual(ex);
        expect(r.high, `${tag} ${id} exact=${ex} rough=${r.low}~${r.high}`).toBeGreaterThanOrEqual(ex);
      }
      expect(rough.total.low, tag).toBeLessThanOrEqual(exact.estimate.amount);
      expect(rough.total.high, tag).toBeGreaterThanOrEqual(exact.estimate.amount);
    }
  });
});

describe("검토에서 나온 예 (money-1·2·3)", () => {
  it("money-1 4세대: 급여·비급여가 섞이면 공제가 두 번 빠지므로 low 가 그만큼 내려간다", () => {
    const gen4 = pol("gen4");
    // C=25,000 · N=25,000 → 급여 15,000 + 비급여 0 = 15,000
    expect(estimateGroup([rc("x", "outpatient", "clinic", { coveredSelf: 25_000, noncovered: 25_000 })], gen4).estimate.amount).toBe(15_000);
    const r50 = roughEstimate({ paid: 50_000, kind: "outpatient", hospitalType: "clinic" }, gen4);
    expect(r50.low).toBeLessThanOrEqual(15_000);
    expect(r50.high).toBe(40_000);
    expect(hasNote(r50, "급여와 비급여에서 공제를 따로")).toBe(true);
    // C=10,000 · N=30,000 → 둘 다 공제 미만이라 0
    expect(roughEstimate({ paid: 40_000, kind: "outpatient", hospitalType: "clinic" }, gen4).low).toBe(0);
    // 한옥분 2026-08-29 대구시민종합병원 외래 C=18,200 · N=90,000 → 확정 60,000
    const ex = estimateGroup([rc("x", "outpatient", "general", { coveredSelf: 18_200, noncovered: 90_000 })], gen4).estimate.amount;
    expect(ex).toBe(60_000);
    expect(roughEstimate({ paid: 108_200, kind: "outpatient", hospitalType: "general" }, gen4).low).toBeLessThanOrEqual(ex);
  });

  it("money-2 3세대 특약: 도수치료의 특약 자기부담 max(2만원, 30%)가 low 에 들어간다", () => {
    const gen3 = pol("gen3", { variant: "select", riderManual: 1, riderMri: 1 });
    // 도수 100,000 → 100,000 − 30,000 = 70,000
    expect(estimateGroup([rc("x", "outpatient", "clinic", { noncovered: 100_000, manual: 100_000 })], gen3).estimate.amount).toBe(70_000);
    const r = roughEstimate({ paid: 100_000, kind: "outpatient", hospitalType: "clinic" }, gen3);
    expect(r.low).toBeLessThanOrEqual(70_000);
    expect(hasNote(r, "특약 자기부담")).toBe(true);
    // 정만복 수성튼튼정형외과: 진찰료 1,900 + 도수 90,000 → 63,000
    const ex = estimateGroup([rc("x", "outpatient", "clinic", { coveredSelf: 1_900, noncovered: 90_000, manual: 90_000 })], gen3).estimate.amount;
    expect(ex).toBe(63_000);
    expect(roughEstimate({ paid: 91_900, kind: "outpatient", hospitalType: "clinic" }, gen3).low).toBeLessThanOrEqual(ex);
    // 비급여 주사 특약은 없으므로 그 사실을 알린다
    expect(hasNote(r, "가입하지 않은 특약의 항목(비급여 주사)")).toBe(true);
  });

  it("money-3 high: 특약 항목은 통원 1회 한도가 없고, 4세대 급여·비급여는 한도를 따로 받는다", () => {
    const gen3 = pol("gen3", { variant: "select", riderManual: 1, riderMri: 1 });
    const mri = estimateGroup([rc("x", "outpatient", "general", { noncovered: 535_500, mri: 535_500 })], gen3).estimate.amount;
    expect(mri).toBe(374_850);
    const r = roughEstimate({ paid: 535_500, kind: "outpatient", hospitalType: "general" }, gen3);
    expect(r.high).toBeGreaterThanOrEqual(374_850);
    expect(r.low).toBeLessThan(r.high); // 한 숫자로 보이지 않는다
    const gen4 = pol("gen4");
    expect(estimateGroup([rc("x", "outpatient", "clinic", { coveredSelf: 300_000, noncovered: 300_000 })], gen4).estimate.amount).toBe(400_000);
    expect(roughEstimate({ paid: 600_000, kind: "outpatient", hospitalType: "clinic" }, gen4).high).toBeGreaterThanOrEqual(400_000);
  });

  it("특약이 없는 판에서는 특약 문구를 붙이지 않는다", () => {
    const r = roughEstimate({ paid: 50_000, kind: "outpatient", hospitalType: "clinic" }, pol("gen2a"));
    expect(hasNote(r, "특약")).toBe(false);
    expect(r).toMatchObject({ low: 40_000, high: 40_000 });
  });
});

describe("money-13 4세대 3대 비급여 자기부담은 '약관 확인 필요'로 드러난다", () => {
  const gen4 = pol("gen4", { riderManual: 1, riderInjection: 1, riderMri: 1 });
  it("특약 항목을 계산한 확정 금액과 특약에 가입한 4세대 어림에 문구가 붙는다", () => {
    const withRider = estimateGroup([rc("x", "outpatient", "clinic", { coveredSelf: 1_900, noncovered: 80_000, injection: 80_000 })], gen4);
    expect(withRider.estimate.lines.some((l) => l.label.includes("비급여 주사 자기부담"))).toBe(true);
    expect(withRider.estimate.notes.some((n) => n.startsWith("약관 확인 필요") && n.includes("4세대"))).toBe(true);
    expect(hasNote(roughEstimate({ paid: 81_900, kind: "outpatient", hospitalType: "clinic" }, gen4), "약관 확인 필요")).toBe(true);
    expect(planSpec(gen4).notes.some((n) => n.includes("약관 확인 필요"))).toBe(true);
  });
  it("특약 항목이 없는 4세대 확정 금액에는 붙이지 않는다 (확인된 급여·비급여 공제만 쓴 계산)", () => {
    const plain = estimateGroup([rc("x", "outpatient", "clinic", { coveredSelf: 30_000, noncovered: 50_000 })], gen4);
    expect(plain.estimate.notes.some((n) => n.includes("약관 확인 필요"))).toBe(false);
  });
});

describe("R2-8 특약 항목 여러 가지가 섞여도 low ≤ 확정 ≤ high (무작위 성질, 고정 시드)", () => {
  // 특약이 있는 판(3·4세대)을 두 번씩 넣어 여러 항목이 섞인 경우를 넉넉히 만든다
  const plans: PlanKey[] = ["gen2a", "gen2b", "gen2c", "gen3", "gen3", "gen4", "gen4", "senior", "simple"];
  const types: HospitalType[] = ["clinic", "hospital", "general", "tertiary"];
  /** 낸 돈 P 를 급여·전액본인부담·일반 비급여·도수·주사·MRI 로 아무렇게나 나눈다 (10원 단위) */
  const splitPaid = (rng: Rng, P: number, keys: readonly ("manual" | "injection" | "mri")[]) => {
    const cuts = Array.from({ length: 2 + keys.length }, () => rng.amount(0, P, 10)).sort((x, y) => x - y);
    const parts = [...cuts, P].map((c, i, arr) => c - (i ? arr[i - 1] : 0));
    const [C, N, ...R] = parts;
    const rider = { manual: 0, injection: 0, mri: 0 };
    keys.forEach((k, i) => { rider[k] = R[i]; });
    // 남은 끝수는 일반 비급여로
    return { C, N: N + R.slice(keys.length).reduce((a, b) => a + b, 0), rider };
  };

  it("한 건: 세대(2세대 초기~4세대·노후·유병력자)·낸 돈·급여/비급여·특약 항목 조합 4000건", () => {
    const rng = new Rng("r2-8-multi-rider");
    let multi = 0;
    for (let i = 0; i < 4000; i++) {
      const policy = pol(rng.pick(plans), {
        variant: rng.pick(["standard", "select", null] as const),
        riderManual: rng.int(0, 1), riderInjection: rng.int(0, 1), riderMri: rng.int(0, 1),
      });
      const kind = rng.pick(["outpatient", "outpatient", "outpatient", "inpatient", "pharmacy"] as const);
      const ht: HospitalType = kind === "pharmacy" ? "pharmacy" : rng.pick(types);
      const paid = rng.chance(0.1) ? rng.amount(0, 4_000_000, 10) : rng.amount(0, 400_000, 10);
      const flag = { manual: policy.riderManual, injection: policy.riderInjection, mri: policy.riderMri };
      const spec = planSpec(policy);
      // 가입한 특약 항목만 섞는다 (가입하지 않은 항목은 서류로만 알 수 있어 범위 밖일 수 있다 — 그건 주의 문구로 알린다)
      const keys = kind === "pharmacy" || spec.rider.mode !== "rider" ? [] : RIDER_KEYS.filter((k) => flag[k] && rng.chance(0.7));
      const { C, N, rider } = splitPaid(rng, paid, keys);
      if (keys.filter((k) => rider[k] > 0).length > 1) multi++;
      const fullSelf = rng.chance(0.3) ? rng.amount(0, C, 10) : 0;
      const c = rc("x", kind, ht, {
        coveredSelf: C - fullSelf, fullSelf, noncovered: N + rider.manual + rider.injection + rider.mri, ...rider,
      });
      const exact = estimateGroup([c], policy).estimate.amount;
      expect(quickPay([c], policy).total).toBe(exact);
      const rough = roughEstimate({ paid, kind, hospitalType: ht }, policy);
      const tag = `${policy.plan}/${policy.variant}/${RIDER_KEYS.filter((k) => flag[k])} ${kind} ${ht} C=${C} N=${N} R=${JSON.stringify(rider)} exact=${exact} rough=${rough.low}~${rough.high}`;
      expect(rough.low, tag).toBeLessThanOrEqual(exact);
      expect(rough.high, tag).toBeGreaterThanOrEqual(exact);
      // 급여·비급여 나눔을 알면 범위가 좁아지되(넓어지지 않고) 여전히 확정액을 덮는다
      const known = roughEstimate({ paid, kind, hospitalType: ht, source: "s24", split: { covered: C, noncovered: paid - C } }, policy);
      expect(known.basis.source, tag).toBe("split");
      expect(known.low, `split ${tag} known=${known.low}~${known.high}`).toBeLessThanOrEqual(exact);
      expect(known.high, `split ${tag} known=${known.low}~${known.high}`).toBeGreaterThanOrEqual(exact);
      expect(known.low, tag).toBeGreaterThanOrEqual(rough.low);
      expect(known.high, tag).toBeLessThanOrEqual(rough.high);
    }
    // 여러 특약 항목이 섞인 경우가 충분히 들어 있어야 이 시험이 뜻이 있다
    expect(multi).toBeGreaterThan(300);
  });

  it("외래(특약 항목 여러 가지) + 약국(급여·비급여 섞임) 묶음 1500건: 건마다, 묶음 합계로도", () => {
    const rng = new Rng("r2-8-multi-rider-group");
    for (let i = 0; i < 1500; i++) {
      const policy = pol(rng.pick(plans), {
        variant: rng.pick(["standard", "select", null] as const),
        riderManual: rng.int(0, 1), riderInjection: rng.int(0, 1), riderMri: rng.int(0, 1),
      });
      const flag = { manual: policy.riderManual, injection: policy.riderInjection, mri: policy.riderMri };
      const keys = planSpec(policy).rider.mode !== "rider" ? [] : RIDER_KEYS.filter((k) => flag[k] && rng.chance(0.7));
      const paidO = rng.amount(0, 300_000, 10);
      const paidP = rng.amount(0, 60_000, 10);
      const o = splitPaid(rng, paidO, keys);
      const pC = rng.amount(0, paidP, 10);
      const ht = rng.pick(types);
      const oc = rc("o", "outpatient", ht, { coveredSelf: o.C, noncovered: paidO - o.C, ...o.rider });
      const pc = rc("p", "pharmacy", "pharmacy", { coveredSelf: pC, noncovered: paidP - pC });
      const exact = estimateGroup([oc, pc], policy);
      const q = quickPay([oc, pc], policy);
      expect(q.total).toBe(exact.estimate.amount);
      expect(q.cases).toEqual(exact.cases.map((c) => c.estimate.amount));
      const rough = roughEstimateGroup([
        { id: "o", paid: paidO, kind: "outpatient", hospitalType: ht },
        { id: "p", paid: paidP, kind: "pharmacy", hospitalType: "pharmacy" },
      ], policy);
      const tag = `${policy.plan}/${policy.variant}/${RIDER_KEYS.filter((k) => flag[k])} ${ht} o:C=${o.C},N=${o.N},R=${JSON.stringify(o.rider)} p:C=${pC},N=${paidP - pC}`;
      for (const [i2, id] of ["o", "p"].entries()) {
        const ex = exact.cases[i2].estimate.amount;
        const r = rough.cases[i2].estimate;
        expect(r.low, `${tag} ${id} exact=${ex} rough=${r.low}~${r.high}`).toBeLessThanOrEqual(ex);
        expect(r.high, `${tag} ${id} exact=${ex} rough=${r.low}~${r.high}`).toBeGreaterThanOrEqual(ex);
      }
      expect(rough.total.low, `${tag} total exact=${exact.estimate.amount} rough=${rough.total.low}~${rough.total.high}`).toBeLessThanOrEqual(exact.estimate.amount);
      expect(rough.total.high, tag).toBeGreaterThanOrEqual(exact.estimate.amount);
    }
  });

  it("검토의 예: 3세대 도수 50,000 + 주사 50,000 (낸 돈 100,000) → 확정 60,000 이 범위 안", () => {
    const gen3 = pol("gen3", { riderManual: 1, riderInjection: 1, riderMri: 1 });
    const c = rc("x", "outpatient", "clinic", { noncovered: 100_000, manual: 50_000, injection: 50_000 });
    expect(estimateGroup([c], gen3).estimate.amount).toBe(60_000);
    const r = roughEstimate({ paid: 100_000, kind: "outpatient", hospitalType: "clinic" }, gen3);
    expect(r.low).toBeLessThanOrEqual(60_000);
    expect(r.high).toBeGreaterThanOrEqual(60_000);
    // 문구는 '두 가지 넘게'가 아니라, 여러 가지 섞인 경우까지 센 범위라고 말한다
    expect(r.notes.some((n) => n.includes("두 가지 넘게"))).toBe(false);
    expect(hasNote(r, "두 가지 이상")).toBe(true);
    expect(hasNote(r, "그 경우까지 센")).toBe(true);
  });

  it("빠르기: 특약 셋에 가입한 4세대 어림 한 번이 30ms 를 넘지 않는다 (찾기 화면이 건마다 부른다)", () => {
    const gen4 = pol("gen4", { riderManual: 1, riderInjection: 1, riderMri: 1 });
    const t = performance.now();
    for (let i = 0; i < 20; i++) roughEstimate({ paid: 171_900 + i * 10, kind: "outpatient", hospitalType: "clinic" }, gen4);
    expect((performance.now() - t) / 20).toBeLessThan(30);
  });
});

describe("R2-11 범위의 근거 (가진 정보로만 좁힌다)", () => {
  const gen4 = pol("gen4");
  it("근거를 결과에 담는다: 출처를 모르면 카드 결제(가장 넓게), 실손24 조회는 진료 종류를 앎, 나눔을 알면 split", () => {
    const card = roughEstimate({ paid: 71_900, kind: "outpatient", hospitalType: "clinic" }, gen4);
    expect(card.basis.source).toBe("card");
    expect(card.basis.text).toContain("카드 결제");
    const s24 = roughEstimate({ paid: 71_900, kind: "outpatient", hospitalType: "clinic", source: "s24" }, gen4);
    expect(s24.basis.source).toBe("s24");
    expect(s24.basis.text).toContain("실손24");
    // 진료 종류만 더 안다고 금액 범위가 바뀌지는 않는다 (근거 없는 '보통은' 값을 쓰지 않는다)
    expect([s24.low, s24.high]).toEqual([card.low, card.high]);
    const split = roughEstimate({ paid: 71_900, kind: "outpatient", hospitalType: "clinic", source: "s24", split: { covered: 11_900, noncovered: 60_000 } }, gen4);
    expect(split.basis.source).toBe("split");
    // 4세대 급여 11,900 → 1,900 · 비급여 60,000 → 30,000 : 특약이 없으니 한 숫자
    expect([split.low, split.high]).toEqual([31_900, 31_900]);
    expect(split.notes.some((n) => n.startsWith("영수증을 읽기 전이라 낸 돈만으로"))).toBe(false);
  });

  it("합이 낸 돈과 맞지 않는 나눔은 믿지 않는다", () => {
    const bad = roughEstimate({ paid: 71_900, kind: "outpatient", hospitalType: "clinic", split: { covered: 1, noncovered: 2 } }, gen4);
    expect(bad.basis.source).toBe("card");
  });

  it("묶음의 근거는 가장 적게 아는 건을 따른다", () => {
    const g = roughEstimateGroup([
      { id: "o", paid: 30_000, kind: "outpatient", hospitalType: "clinic", source: "s24" },
      { id: "p", paid: 8_000, kind: "pharmacy", hospitalType: "pharmacy" },
    ], gen4);
    expect(g.total.basis.source).toBe("card");
    expect(g.cases.map((c) => c.estimate.basis.source)).toEqual(["s24", "card"]);
  });
});
