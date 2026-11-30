/**
 * 예상 보험금 계산 — 순수 함수.
 *
 * ※ 모의 산식이다(plans.ts 머리말 참고). 실제 지급액은 약관과 심사 결과에 따라 달라진다.
 *
 * 계산 순서 (묶음 = 같은 날 같은 질병의 통원 1회, 또는 입원 1건):
 *   낸 돈 → 보상 제외 항목을 뺀다 → 가입하지 않은 특약 항목(3대 비급여)을 뺀다
 *        → 약관 판의 공제·자기부담을 뺀다 → 회당·연간 한도로 자른다 → 10원 미만을 버린다 → 예상 보험금
 *
 * Estimate.lines 는 이 순서를 그대로 적은 것이다. 빼는 줄은 음수로 적어서
 * 마지막 줄(예상 보험금)을 뺀 나머지 줄의 합이 예상 보험금과 같다 — 화면에 근거로 그대로 보여 줄 수 있다.
 * (roughEstimate 의 lines 는 가정별 결과를 나란히 적은 것이라 이 등식이 성립하지 않는다.)
 *
 * 다루지 않는 것: 실손 중복 가입의 비례보상, 본인부담상한제 환급분, 산정특례, 재가입에 따른 약관 판 변경,
 * 상급병실료 차액의 절반 보상(넘겨받은 excluded 금액을 그대로 믿는다).
 */
import { addDays, addYears } from "../dates";
import { won } from "../format";
import type { Estimate, EstimateLine, HospitalType, Policy, SkipReason, VisitKind } from "../types";
import { deductionUnits, groupCases, type CaseGroup, type RuleCase } from "./grouping";
import {
  HOSPITAL_TYPE_LABEL, isModeledPlan, NOTE_LIMIT_COMBO, NOTE_NOT_MODELED, RIDER_KEYS, RIDER_LABEL, ROUND_UNIT, planSpec,
  type Confidence, type PlanSpec, type RiderKey, type RiderRule,
} from "./plans";

// ───────────────────────── 계약 판정 · 연간 누적 ─────────────────────────

/**
 * 진료일에 유효한 계약: 가입일 이후이고 해지 전(해지일 당일은 보장하지 않는다고 본다 — 모의 규칙).
 * status 가 lapsed 인데 해지일이 없으면 언제 끝났는지 알 수 없어 유효하지 않다고 본다.
 * 유효한 계약이 여럿이면 가장 먼저 가입한 것을 쓴다(비례보상은 다루지 않는다). 없으면 null → SkipReason "no_policy".
 */
export function policyOn(policies: readonly Policy[], date: string): Policy | null {
  const d = date.slice(0, 10);
  const valid = policies.filter((p) =>
    p.startDate <= d && (p.endDate ? d < p.endDate : p.status === "active"));
  valid.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id));
  return valid[0] ?? null;
}

/**
 * 계약 연도에 이미 쓴 한도. 연간 한도·횟수는 계약해당일(가입일과 같은 월·일)부터 1년 단위로 센다.
 * 금액은 '보상받은 보험금', 횟수는 '보상받은 횟수'다.
 */
export interface Usage {
  /** 3대 비급여 특약: 보상받은 금액과 횟수 */
  manualPaid: number;
  manualCount: number;
  injectionPaid: number;
  injectionCount: number;
  mriPaid: number;
  /** 보상받은 외래(통원) 횟수 · 처방조제 건수 */
  outpatientCount: number;
  pharmacyCount: number;
  /** 4세대: 비급여 통원으로 보상받은 횟수 (연 100회) */
  noncoveredOutpatientCount: number;
  /** 입원: 상한 대상 자기부담 누계 · 보상받은 금액 */
  inpatientSelfPay: number;
  inpatientPaid: number;
  /** 4세대: 입원 비급여로 보상받은 금액 (급여와 한도를 따로 센다. 이때 inpatientPaid 는 급여분만) */
  inpatientNoncoveredPaid: number;
}

export const emptyUsage = (): Usage => ({
  manualPaid: 0, manualCount: 0, injectionPaid: 0, injectionCount: 0, mriPaid: 0,
  outpatientCount: 0, pharmacyCount: 0, noncoveredOutpatientCount: 0, inpatientSelfPay: 0, inpatientPaid: 0,
  inpatientNoncoveredPaid: 0,
});

export function addUsage(a: Usage, b: Usage): Usage {
  const out = emptyUsage();
  for (const k of Object.keys(out) as (keyof Usage)[]) out[k] = a[k] + b[k];
  return out;
}

/** 진료일이 속한 계약 연도 (index 0 = 가입 첫해). 가입 전 날짜면 index 가 음수다 */
export function contractYear(startDate: string, date: string): { index: number; from: string; to: string } {
  const d = date.slice(0, 10);
  let index = Number(d.slice(0, 4)) - Number(startDate.slice(0, 4));
  if (addYears(startDate, index) > d) index -= 1;
  return { index, from: addYears(startDate, index), to: addDays(addYears(startDate, index + 1), -1) };
}

// ───────────────────────── 결과 타입 ─────────────────────────

export interface CaseEstimate {
  id: string;
  estimate: Estimate;
  /** 예상 보험금이 0 이하일 때의 사유. 받을 돈이 있으면 null */
  skipReason: SkipReason | null;
  /** 이 가운데 비급여(3대 비급여 포함)로 받는 보험금 — 4세대 차등제 누계용. 4세대가 아니면 0 */
  noncoveredPay: number;
}

export interface GroupEstimate {
  groupKey: string;
  policyId: string;
  /** 묶음 전체의 예상 보험금과 근거 */
  estimate: Estimate;
  skipReason: SkipReason | null;
  /** 묶음 안의 건별로 나눈 예상 보험금 (합 = estimate.amount) */
  cases: CaseEstimate[];
  /** 이 묶음이 쓴 연간 한도 — 다음 묶음을 계산할 때 addUsage 로 더해 넘긴다 */
  used: Usage;
  noncoveredPay: number;
  /** 적용한 약관 판의 이름과 확신도 */
  planLabel: string;
  confidence: Confidence;
}

// ───────────────────────── 내부 계산 ─────────────────────────

const pos = (n: number | null | undefined) => (n && n > 0 ? Math.round(n) : 0);

/** 100배한 금액(비율 계산을 정수로 하려고)을 원으로 바꾸며 절사 단위 미만을 버린다. 음수는 0 */
const settle = (x100: number) => Math.max(0, Math.floor(x100 / (100 * ROUND_UNIT)) * ROUND_UNIT);

/** 한 건을 계산 재료로 쪼갠 것 */
interface Part {
  c: RuleCase;
  paid: number;
  /** 보상 대상 급여(본인부담금 + 전액본인부담) · 일반 비급여 */
  covered: number;
  noncovered: number;
  excluded: number;
  /** 특약으로 계산할 3대 비급여 */
  rider: Record<RiderKey, number>;
  /** 특약 미가입(또는 상품에 보장이 없음)으로 빠진 3대 비급여 */
  riderMissing: Record<RiderKey, number>;
  /** 보장하지 않는 처방조제비 */
  pharmacyOut: number;
}

function partOf(c: RuleCase, spec: PlanSpec, policy: Policy): Part {
  let covered = pos(c.coveredSelf) + pos(c.fullSelf);
  let noncovered = pos(c.noncovered);
  const paid = covered + noncovered;
  const zero = () => ({ manual: 0, injection: 0, mri: 0 });
  const part: Part = { c, paid, covered: 0, noncovered: 0, excluded: 0, rider: zero(), riderMissing: zero(), pharmacyOut: 0 };

  if (c.kind === "pharmacy" && spec.pharmacy.mode === "none") {
    part.pharmacyOut = paid;
    return part;
  }
  // 보상 제외 금액은 비급여에서 먼저 빼고, 넘치면 급여에서 뺀다 (치과 보철처럼 대부분 비급여다)
  const excluded = Math.min(pos(c.excluded), paid);
  const fromNon = Math.min(excluded, noncovered);
  noncovered -= fromNon;
  covered -= excluded - fromNon;
  part.excluded = excluded;

  // 3대 비급여는 비급여 금액 안에 들어 있다. 남은 비급여를 넘지 않게 차례로 떼어 낸다
  const flag: Record<RiderKey, number> = { manual: policy.riderManual, injection: policy.riderInjection, mri: policy.riderMri };
  for (const k of RIDER_KEYS) {
    const amt = Math.min(pos(c[k]), noncovered);
    if (!amt || spec.rider.mode === "basic") continue;
    noncovered -= amt;
    if (spec.rider.mode === "rider" && flag[k]) part.rider[k] = amt; else part.riderMissing[k] = amt;
  }
  part.covered = covered;
  part.noncovered = noncovered;
  return part;
}

/** 공제를 한 번 적용하는 계산 단위 */
interface Comp {
  id: string;
  /** 건별 대상 금액 (parts 와 같은 순서) */
  weights: number[];
  base: number;
  /** 공제·자기부담을 뺀 뒤 */
  payPre: number;
  /** 한도까지 적용한 뒤 */
  pay: number;
  dedLabel: string;
  cutLabel: string | null;
  /** 4세대 차등제에서 비급여 보험금으로 세는가 */
  noncovered: boolean;
}

/**
 * total 을 weights 비율로 나눈다. 절사 단위로 맞추고, 버린 끝수는 끝수가 큰 건부터 돌려줘 합이 정확히 total 이 되게 한다.
 * 가중치가 0 인 건에는 주지 않고, 되도록 건마다 자기 가중치(대상 금액)를 넘지 않게 한다.
 */
export function allocate(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((s, w) => s + Math.max(0, w), 0);
  const out = weights.map(() => 0);
  if (total <= 0 || sum <= 0) return out;
  const raw = weights.map((w) => (total * Math.max(0, w)) / sum);
  let left = total;
  raw.forEach((r, i) => { out[i] = Math.floor(r / ROUND_UNIT) * ROUND_UNIT; left -= out[i]; });
  const order = raw.map((r, i) => ({ i, rem: r - out[i] })).filter((o) => weights[o.i] > 0)
    .sort((a, b) => b.rem - a.rem || a.i - b.i);
  while (left > 0) {
    const step = Math.min(ROUND_UNIT, left);
    const pick = order.find((o) => out[o.i] + step <= weights[o.i]) ?? order[0];
    out[pick.i] += step;
    left -= step;
    // 방금 받은 건은 맨 뒤로 보내 한 건에 몰리지 않게 한다
    order.push(order.splice(order.indexOf(pick), 1)[0]);
  }
  return out;
}

const pctText = (c: number, n: number) => (c === n ? `${c}%` : `급여 ${c}% · 비급여 ${n}%`);
const typeOf = (c: RuleCase): HospitalType => c.hospitalType ?? "clinic";

interface Ctx {
  spec: PlanSpec;
  parts: Part[];
  usage: Usage;
  used: Usage;
  notes: Set<string>;
}

const sumOf = (ctx: Ctx, idx: number[], key: "covered" | "noncovered") => idx.reduce((s, i) => s + ctx.parts[i][key], 0);
const weightsOf = (ctx: Ctx, idx: number[], f: (p: Part) => number) => ctx.parts.map((p, i) => (idx.includes(i) ? f(p) : 0));

/** 통원(외래, 또는 외래+약국 합산) 한 번 */
function outpatientComps(ctx: Ctx, idx: number[]): Comp[] {
  const { spec, parts, usage, used } = ctx;
  const rule = spec.outpatient;
  const C = sumOf(ctx, idx, "covered");
  const N = sumOf(ctx, idx, "noncovered");
  if (C + N <= 0) return [];

  // 여러 기관을 다녔으면 가장 높은 정액 공제를 한 번만 적용한다. 약국은 외래가 함께 있으면 종별을 따지지 않는다
  const outs = idx.filter((i) => parts[i].c.kind !== "pharmacy");
  const flatOf = (i: number) => rule.flat[typeOf(parts[i].c)];
  const top = (outs.length ? outs : idx).reduce((a, b) => (flatOf(b) > flatOf(a) ? b : a));
  const flat = flatOf(top);
  const flatLabel = `${HOSPITAL_TYPE_LABEL[typeOf(parts[top].c)]} ${won(flat)}`;
  if (outs.some((i) => parts[i].c.hospitalType == null)) ctx.notes.add("병원 종류를 확인하지 못해 의원 기준 공제금액으로 계산했어요.");

  const countUsed = rule.annualCountScope === "all" ? usage.outpatientCount : usage.noncoveredOutpatientCount;
  const countOut = rule.annualCount != null && countUsed >= rule.annualCount;
  const limit = (payPre: number, counted: boolean) => {
    if (counted && countOut) return { pay: 0, cutLabel: `연간 통원 횟수 한도(${rule.annualCount}회)를 다 썼어요` };
    if (payPre > rule.perVisitLimit) {
      if (spec.pharmacy.mode === "separate") ctx.notes.add(NOTE_LIMIT_COMBO);
      return { pay: rule.perVisitLimit, cutLabel: `통원 1회 한도 ${won(rule.perVisitLimit)} 초과` };
    }
    return { pay: payPre, cutLabel: null };
  };
  const comps: Comp[] = [];

  if (rule.method === "split") {
    if (C > 0) {
      const payPre = settle(100 * C - Math.max(100 * flat, rule.pctCovered * C));
      comps.push({
        id: "covered", weights: weightsOf(ctx, idx, (p) => p.covered), base: C, payPre, ...limit(payPre, false),
        dedLabel: `급여 통원 공제 (${flatLabel}과 ${rule.pctCovered}% 가운데 큰 금액)`, noncovered: false,
      });
    }
    if (N > 0) {
      const payPre = settle(100 * N - Math.max(100 * rule.flatNoncovered, rule.pctNoncovered * N));
      comps.push({
        id: "noncovered", weights: weightsOf(ctx, idx, (p) => p.noncovered), base: N, payPre, ...limit(payPre, true),
        dedLabel: `비급여 통원 공제 (${won(rule.flatNoncovered)}과 ${rule.pctNoncovered}% 가운데 큰 금액)`, noncovered: true,
      });
    }
    if (comps.some((c) => c.pay > 0)) used.outpatientCount += 1;
    if (comps.some((c) => c.id === "noncovered" && c.pay > 0)) used.noncoveredOutpatientCount += 1;
    return comps;
  }

  let x100: number;
  let dedLabel: string;
  if (rule.method === "flat") {
    x100 = 100 * (C + N - flat);
    dedLabel = `통원 공제 (${flatLabel})`;
  } else if (rule.method === "max") {
    x100 = 100 * (C + N) - Math.max(100 * flat, rule.pctCovered * C + rule.pctNoncovered * N);
    dedLabel = `통원 공제 (${flatLabel}과 ${pctText(rule.pctCovered, rule.pctNoncovered)} 가운데 큰 금액)`;
  } else {
    // 정액을 급여에서 먼저 빼고 모자라면 비급여에서 뺀다 (노후실손 — 미검증, 모의 규칙)
    const dC = Math.min(C, flat);
    const dN = Math.min(N, flat - dC);
    x100 = (C - dC) * (100 - rule.pctCovered) + (N - dN) * (100 - rule.pctNoncovered);
    dedLabel = `통원 공제 (${won(flat)}을 먼저 빼고, 남은 금액의 ${pctText(rule.pctCovered, rule.pctNoncovered)})`;
  }
  const payPre = settle(x100);
  const comp: Comp = {
    id: "outpatient", weights: weightsOf(ctx, idx, (p) => p.covered + p.noncovered), base: C + N, payPre,
    ...limit(payPre, true), dedLabel, noncovered: false,
  };
  if (comp.pay > 0) used.outpatientCount += 1;
  return [comp];
}

/** 처방조제 1건 (외래와 따로 공제하는 판에서만) */
function pharmacyComps(ctx: Ctx, idx: number[]): Comp[] {
  const { spec, usage, used } = ctx;
  const rule = spec.pharmacy;
  const out = spec.outpatient;
  const C = sumOf(ctx, idx, "covered");
  const N = sumOf(ctx, idx, "noncovered");
  if (C + N <= 0) return [];
  const byRate = out.method === "max";
  const payPre = settle(100 * (C + N) - Math.max(100 * rule.flat, byRate ? out.pctCovered * C + out.pctNoncovered * N : 0));
  let pay = payPre;
  let cutLabel: string | null = null;
  if (rule.annualCount != null && usage.pharmacyCount >= rule.annualCount) {
    pay = 0;
    cutLabel = `연간 처방조제 건수 한도(${rule.annualCount}건)를 다 썼어요`;
  } else if (payPre > rule.perFillLimit) {
    pay = rule.perFillLimit;
    cutLabel = `처방 1건 한도 ${won(rule.perFillLimit)} 초과`;
    ctx.notes.add(NOTE_LIMIT_COMBO);
  }
  if (pay > 0) used.pharmacyCount += 1;
  return [{
    id: "pharmacy", weights: weightsOf(ctx, idx, (p) => p.covered + p.noncovered), base: C + N, payPre, pay, cutLabel,
    dedLabel: byRate
      ? `약국 처방조제 공제 (${won(rule.flat)}과 ${pctText(out.pctCovered, out.pctNoncovered)} 가운데 큰 금액)`
      : `약국 처방조제 공제 (${won(rule.flat)})`,
    noncovered: false,
  }];
}

/** 입원 1건 */
function inpatientComps(ctx: Ctx, idx: number[]): Comp[] {
  const { spec, usage, used } = ctx;
  const rule = spec.inpatient;
  const C = sumOf(ctx, idx, "covered");
  const N = sumOf(ctx, idx, "noncovered");
  const B = C + N;
  if (B <= 0) return [];

  /** 연간 자기부담 상한: 상한을 넘는 자기부담은 보험이 대신 낸다. 돌려주는 값은 더 받는 금액(×100) */
  const capBonus = (self100: number): number => {
    if (!rule.selfPayCap) return 0;
    const room100 = 100 * Math.max(0, rule.selfPayCap.amount - usage.inpatientSelfPay);
    used.inpatientSelfPay += Math.floor(Math.min(self100, room100) / 100);
    if (self100 <= room100) return 0;
    ctx.notes.add(`입원 자기부담이 한 해 ${won(rule.selfPayCap.amount)}을 넘으면 넘는 금액은 보상돼요.`);
    return self100 - room100;
  };
  // 줄에 적힌 비율대로 뺀 금액이 아니므로 상한이 걸렸다는 것을 줄 이름에도 밝힌다
  const capTail = () => ` — 한 해 상한 ${won(rule.selfPayCap!.amount)}까지만`;
  const cutLabel = `연간 입원 한도 ${won(rule.annualLimit)} 초과`;

  if (rule.split) {
    // 4세대: 급여(주계약)와 비급여(특약)를 따로 계산하고 연간 한도도 따로 센다. 자기부담 상한은 급여에만 있다
    const comps: Comp[] = [];
    if (C > 0) {
      const self100 = rule.pctCovered * C;
      const bonus = capBonus(self100);
      const payPre = settle(100 * C - self100 + bonus);
      const pay = Math.min(payPre, Math.max(0, rule.annualLimit - usage.inpatientPaid));
      used.inpatientPaid += pay;
      comps.push({
        id: "inpatient_covered", weights: weightsOf(ctx, idx, (p) => p.covered), base: C, payPre, pay,
        cutLabel: pay < payPre ? `급여 ${cutLabel}` : null,
        dedLabel: `입원 급여 자기부담 (${rule.pctCovered}%)` + (bonus > 0 ? capTail() : ""), noncovered: false,
      });
    }
    if (N > 0) {
      const payPre = settle(N * (100 - rule.pctNoncovered));
      const pay = Math.min(payPre, Math.max(0, rule.annualLimit - usage.inpatientNoncoveredPaid));
      used.inpatientNoncoveredPaid += pay;
      comps.push({
        id: "inpatient_noncovered", weights: weightsOf(ctx, idx, (p) => p.noncovered), base: N, payPre, pay,
        cutLabel: pay < payPre ? `비급여 ${cutLabel}` : null,
        dedLabel: `입원 비급여 자기부담 (${rule.pctNoncovered}%)`, noncovered: true,
      });
    }
    return comps;
  }

  let x100: number;
  let dedLabel: string;
  if (rule.method === "rate") {
    x100 = C * (100 - rule.pctCovered) + N * (100 - rule.pctNoncovered);
    dedLabel = `입원 자기부담 (${pctText(rule.pctCovered, rule.pctNoncovered)})`;
  } else if (rule.method === "max") {
    x100 = 100 * B - Math.max(100 * rule.flat, rule.pctCovered * C + rule.pctNoncovered * N);
    dedLabel = `입원 자기부담 (${won(rule.flat)}과 ${pctText(rule.pctCovered, rule.pctNoncovered)} 가운데 큰 금액)`;
  } else {
    // 정액을 급여에서 먼저 빼고 모자라면 비급여에서 뺀다 (노후실손 — 미검증, 모의 규칙)
    const dC = Math.min(C, rule.flat);
    const dN = Math.min(N, rule.flat - dC);
    x100 = (C - dC) * (100 - rule.pctCovered) + (N - dN) * (100 - rule.pctNoncovered);
    dedLabel = `입원 공제 (${won(rule.flat)}을 먼저 빼고, 남은 금액의 ${pctText(rule.pctCovered, rule.pctNoncovered)})`;
  }
  x100 = Math.max(0, x100);
  const bonus = capBonus(100 * B - x100);
  if (bonus > 0) dedLabel += capTail();

  const payPre = settle(x100 + bonus);
  const pay = Math.min(payPre, Math.max(0, rule.annualLimit - usage.inpatientPaid));
  used.inpatientPaid += pay;
  return [{
    id: "inpatient", weights: weightsOf(ctx, idx, (p) => p.covered + p.noncovered), base: B, payPre, pay,
    cutLabel: pay < payPre ? cutLabel : null, dedLabel, noncovered: false,
  }];
}

const PAID_KEY = { manual: "manualPaid", injection: "injectionPaid", mri: "mriPaid" } as const;
/** MRI·MRA 는 횟수 제한이 없어 횟수를 세지 않는다 */
const COUNT_KEY = { manual: "manualCount", injection: "injectionCount", mri: null } as const;

/** 3대 비급여 특약: 항목군마다 1회 자기부담을 빼고 연간 한도·횟수를 적용한다 */
function riderComps(ctx: Ctx): Comp[] {
  const { spec, parts, usage, used } = ctx;
  const rule = spec.rider;
  const comps: Comp[] = [];
  for (const k of RIDER_KEYS) {
    const A = parts.reduce((s, p) => s + p.rider[k], 0);
    if (A <= 0) continue;
    const { amount, count } = rule.limits[k];
    const paidKey = PAID_KEY[k];
    const countKey = COUNT_KEY[k];
    const payPre = settle(100 * A - Math.max(100 * rule.flat, rule.pct * A));
    const countOut = count != null && countKey != null && usage[countKey] >= count;
    const room = Math.max(0, amount - usage[paidKey]);
    const pay = countOut ? 0 : Math.min(payPre, Math.floor(room / ROUND_UNIT) * ROUND_UNIT);
    if (pay > 0) {
      used[paidKey] += pay;
      if (countKey) used[countKey] += 1;
    }
    const limitText = count != null ? `${won(amount)} · ${count}회` : won(amount);
    comps.push({
      id: k, weights: parts.map((p) => p.rider[k]), base: A, payPre, pay,
      cutLabel: pay < payPre ? `${RIDER_LABEL[k]} 연간 한도(${limitText}) 초과` : null,
      dedLabel: `${RIDER_LABEL[k]} 자기부담 (${won(rule.flat)}과 ${rule.pct}% 가운데 큰 금액)`,
      noncovered: true,
    });
  }
  return comps;
}

/**
 * 예상 보험금이 0 일 때의 사유. 여러 사유가 겹치면 가장 큰 몫을 고른다:
 *  - 보장하지 않는 약값이 전부거나 가장 크면 pharmacy_not_covered
 *  - 보상 제외·특약 미가입으로 빠진 금액이 남은 보상 대상 금액 이상이면 그것이 사유 (남은 소액이 공제 미만인 것은 부차적)
 *      · 특약 미가입이 더 크면 rider_missing, 아니면 excluded_item
 *      · 상품에 3대 비급여 보장이 아예 없으면(유병력자 실손) 가입할 특약이 없으므로 excluded_item 으로 센다
 *  - 공제 뒤에는 받을 돈이 있었는데 연간 한도·횟수 때문에 0 이 됐으면 over_limit
 *  - 나머지는 공제금액 미만(below_deductible)
 */
function reasonOf(v: {
  pay: number; paid: number; excluded: number; riderMissing: number; pharmacyOut: number; cut: number; riderMode: RiderRule["mode"];
}): SkipReason | null {
  if (v.pay > 0) return null;
  const eligible = v.paid - v.excluded - v.riderMissing - v.pharmacyOut;
  if (v.pharmacyOut > 0 && v.pharmacyOut >= Math.max(eligible, v.excluded, v.riderMissing)) return "pharmacy_not_covered";
  const removed = v.excluded + v.riderMissing;
  if (removed > 0 && removed >= eligible) {
    return v.riderMode === "rider" && v.riderMissing > v.excluded ? "rider_missing" : "excluded_item";
  }
  if (v.cut > 0) return "over_limit";
  return "below_deductible";
}

const DISCLAIMER = "모의 산식으로 계산한 예상 금액이에요. 실제 보험금은 약관과 심사 결과에 따라 달라질 수 있어요.";
const sumRider = (r: Record<RiderKey, number>) => r.manual + r.injection + r.mri;

// ───────────────────────── 확정 계산 ─────────────────────────

/** 묶음의 계산 단위(공제를 한 번씩 적용하는 칸)들. estimateGroup 과 어림의 빠른 계산(quickPay)이 같은 것을 쓴다 */
function groupComps(members: readonly RuleCase[], policy: Policy, usage: Usage): { spec: PlanSpec; ctx: Ctx; comps: Comp[] } {
  const spec = planSpec(policy);
  const ctx: Ctx = { spec, parts: members.map((c) => partOf(c, spec, policy)), usage, used: emptyUsage(), notes: new Set() };
  const comps: Comp[] = [];
  const indexOf = (list: readonly RuleCase[]) => list.map((c) => members.indexOf(c));
  for (const unit of deductionUnits(members, spec.pharmacy.mode)) {
    const idx = indexOf(unit.members);
    if (unit.type === "visit" || unit.type === "outpatient") comps.push(...outpatientComps(ctx, idx));
    else if (unit.type === "pharmacy") comps.push(...pharmacyComps(ctx, idx));
    else if (unit.type === "inpatient") comps.push(...inpatientComps(ctx, idx));
    // uncovered: partOf 가 이미 pharmacyOut 으로 빼 두었다
  }
  comps.push(...riderComps(ctx));
  return { spec, ctx, comps };
}

/**
 * estimateGroup 의 금액만 빠르게: 묶음 합계와 건별 몫 (근거 줄·주의 문구를 만들지 않는다).
 * 같은 계산 단위(groupComps)와 같은 나눔(allocate)을 쓰므로 estimateGroup 의 amount 와 언제나 같다 — 어림의 구성 탐색용.
 */
export function quickPay(members: readonly RuleCase[], policy: Policy, usage: Usage = emptyUsage()): { total: number; cases: number[] } {
  const { comps } = groupComps(members, policy, usage);
  const cases = members.map(() => 0);
  let total = 0;
  for (const c of comps) {
    if (c.pay <= 0) continue;
    total += c.pay;
    if (members.length === 1) { cases[0] += c.pay; continue; }
    allocate(c.pay, c.weights).forEach((v, i) => { cases[i] += v; });
  }
  return { total, cases };
}

/**
 * 서류를 확인한 뒤의 확정 계산. group 은 groupCases() 가 만든 묶음(또는 같은 묶음의 건 목록)이고,
 * usage 는 이 진료일이 속한 계약 연도에 이미 쓴 한도다(모르면 생략 — 한도를 하나도 쓰지 않았다고 본다).
 */
export function estimateGroup(
  group: CaseGroup<RuleCase> | readonly RuleCase[], policy: Policy, usage: Usage = emptyUsage(),
): GroupEstimate {
  const members: readonly RuleCase[] = "members" in group ? group.members : group;
  const groupKey = "members" in group ? group.key : (members[0]?.groupKey || `solo:${members[0]?.id ?? ""}`);
  const { spec, ctx, comps } = groupComps(members, policy, usage);
  const { parts } = ctx;

  // 묶음 단위 결과를 건별로 나눈다: 보험금은 대상 금액 비율로, 한도로 깎인 금액은 남은 여유 비율로
  const shares = comps.map((comp) => {
    const pay = allocate(comp.pay, comp.weights);
    const slack = comp.weights.map((w, i) => Math.max(0, w - pay[i]));
    const cut = allocate(comp.payPre - comp.pay, slack);
    return { comp, pay, cut, shared: comp.weights.filter((w) => w > 0).length > 1 };
  });

  // 주의 문구
  const merged = spec.pharmacy.mode === "merged" && members.filter((c) => c.kind !== "inpatient").length > 1;
  const notes = new Set<string>(spec.caveats);
  if (merged) notes.add("같은 날 같은 질병의 진료와 약값을 통원 1회로 묶어 공제를 한 번만 적용했어요.");
  else if (comps.some((c) => (c.id === "outpatient" || c.id === "pharmacy") && c.weights.filter((w) => w > 0).length > 1)) {
    notes.add("같은 날 같은 질병으로 여러 번 진료받은 것은 1회로 묶어 공제를 한 번만 적용했어요.");
  }
  for (const n of ctx.notes) notes.add(n);
  if (parts.some((p) => p.excluded > 0)) notes.add("보상 제외로 본 항목도 치료 목적이었다면 보상받을 수 있어요. 보험사에 확인해 보세요.");
  if (parts.some((p) => sumRider(p.riderMissing) > 0)) {
    notes.add(spec.rider.mode === "none"
      ? "도수치료·비급여 주사·MRI는 이 상품이 보장하지 않아 뺐어요."
      : "가입하지 않은 특약의 항목(도수치료·비급여 주사·MRI)은 뺐어요.");
  }
  if (parts.some((p) => p.pharmacyOut > 0)) notes.add("약국에서 낸 약값은 이 상품이 보장하지 않아요.");
  if (spec.rider.caveat && parts.some((p) => sumRider(p.rider) > 0)) notes.add(spec.rider.caveat);
  notes.add(DISCLAIMER);
  const noteList = [...notes];

  const missLabel = (k: RiderKey) =>
    spec.rider.mode === "none" ? `이 상품이 보장하지 않는 항목 (${RIDER_LABEL[k]})` : `특약 미가입 (${RIDER_LABEL[k]})`;

  /** 줄 만들기: idx 가 null 이면 묶음 전체 */
  const linesFor = (i: number | null): { lines: EstimateLine[]; pay: number; cut: number } => {
    const pick = (f: (p: Part) => number) => (i == null ? parts.reduce((s, p) => s + f(p), 0) : f(parts[i]));
    const lines: EstimateLine[] = [{ label: "낸 돈", amount: pick((p) => p.paid) }];
    const minus = (label: string, amount: number) => { if (amount > 0) lines.push({ label, amount: -amount }); };
    minus("보상 제외로 본 항목", pick((p) => p.excluded));
    for (const k of RIDER_KEYS) minus(missLabel(k), pick((p) => p.riderMissing[k]));
    minus("이 상품이 보장하지 않는 약값", pick((p) => p.pharmacyOut));
    let pay = 0;
    let cut = 0;
    const cuts: EstimateLine[] = [];
    for (const s of shares) {
      const w = i == null ? s.comp.base : s.comp.weights[i];
      if (w <= 0) continue;
      const p = i == null ? s.comp.pay : s.pay[i];
      const c = i == null ? s.comp.payPre - s.comp.pay : s.cut[i];
      const tail = i != null && s.shared ? " — 묶음에서 이 건의 몫" : "";
      minus(s.comp.dedLabel + tail, w - p - c);
      if (c > 0 && s.comp.cutLabel) cuts.push({ label: s.comp.cutLabel + tail, amount: -c });
      pay += p;
      cut += c;
    }
    lines.push(...cuts, { label: "예상 보험금", amount: pay });
    return { lines, pay, cut };
  };
  const toEstimate = (lines: EstimateLine[], amount: number): Estimate =>
    ({ amount, low: amount, high: amount, exact: true, lines, notes: noteList });
  const gen4 = spec.outpatient.method === "split";
  const nonPay = (i: number | null) =>
    !gen4 ? 0 : shares.filter((s) => s.comp.noncovered).reduce((sum, s) => sum + (i == null ? s.comp.pay : s.pay[i]), 0);

  const cases: CaseEstimate[] = parts.map((p, i) => {
    const r = linesFor(i);
    return {
      id: p.c.id,
      estimate: toEstimate(r.lines, r.pay),
      skipReason: reasonOf({
        pay: r.pay, paid: p.paid, excluded: p.excluded, riderMissing: sumRider(p.riderMissing), pharmacyOut: p.pharmacyOut, cut: r.cut,
        riderMode: spec.rider.mode,
      }),
      noncoveredPay: nonPay(i),
    };
  });
  const total = linesFor(null);
  const sum = (f: (p: Part) => number) => parts.reduce((s, p) => s + f(p), 0);
  return {
    groupKey,
    policyId: policy.id,
    estimate: toEstimate(total.lines, total.pay),
    skipReason: reasonOf({
      pay: total.pay, paid: sum((p) => p.paid), excluded: sum((p) => p.excluded),
      riderMissing: sum((p) => sumRider(p.riderMissing)), pharmacyOut: sum((p) => p.pharmacyOut), cut: total.cut,
      riderMode: spec.rider.mode,
    }),
    cases,
    used: ctx.used,
    noncoveredPay: nonPay(null),
    planLabel: spec.label,
    confidence: spec.confidence,
  };
}

/** 한 건만 따로 계산 (묶음이 그 건 하나뿐일 때) */
export function estimateCase(c: RuleCase, policy: Policy, usage: Usage = emptyUsage()): CaseEstimate {
  return estimateGroup([c], policy, usage).cases[0];
}

// ───────────────────────── 여러 건 한꺼번에 ─────────────────────────

export interface CaseResult extends CaseEstimate {
  groupKey: string;
  /** 적용한 계약. 진료일에 유효한 계약이 없으면 null (skipReason "no_policy") */
  policyId: string | null;
  /** 묶음 전체의 예상 보험금 */
  groupAmount: number;
}

/**
 * 여러 진료 건을 묶고(groupKey), 진료일에 유효한 계약을 찾고, 날짜순으로 연간 한도를 쌓아 가며 계산한다.
 * 이미 청구한 건도 같이 넘기면 그 건이 쓴 한도까지 반영된다(결과에서 그 건만 버리면 된다).
 * initial: 계약 연도별로 이미 쓴 한도 — 키는 usageKey(policy, date).
 */
export function estimateCases(
  cases: readonly RuleCase[], policies: readonly Policy[], initial: Readonly<Record<string, Usage>> = {},
): CaseResult[] {
  const usage = new Map<string, Usage>(Object.entries(initial));
  const out = new Map<string, CaseResult>();
  for (const group of groupCases(cases)) {
    const policy = policyOn(policies, group.date);
    if (!policy) {
      for (const c of group.members) {
        const paid = pos(c.coveredSelf) + pos(c.fullSelf) + pos(c.noncovered);
        out.set(c.id, {
          id: c.id, groupKey: group.key, policyId: null, groupAmount: 0, skipReason: "no_policy", noncoveredPay: 0,
          estimate: {
            amount: 0, low: 0, high: 0, exact: true,
            lines: [{ label: "낸 돈", amount: paid }, { label: "진료일에 유효한 실손 계약이 없어요", amount: -paid }, { label: "예상 보험금", amount: 0 }],
            notes: ["진료받은 날에 가입돼 있던 실손보험을 찾지 못했어요."],
          },
        });
      }
      continue;
    }
    if (!isModeledPlan(policy.plan)) {
      // (6차 A18) 청구이음이 아직 계산하지 않는 판(5세대) — 숫자를 지어내지 않고 사유로 건너뛴다
      for (const c of group.members) {
        const paid = pos(c.coveredSelf) + pos(c.fullSelf) + pos(c.noncovered);
        out.set(c.id, {
          id: c.id, groupKey: group.key, policyId: policy.id, groupAmount: 0, skipReason: "plan_not_modeled", noncoveredPay: 0,
          estimate: {
            amount: 0, low: 0, high: 0, exact: true,
            lines: [{ label: "낸 돈", amount: paid }, { label: "예상 보험금 (계산하지 않음)", amount: 0 }],
            notes: [NOTE_NOT_MODELED],
          },
        });
      }
      continue;
    }
    const key = usageKey(policy, group.date);
    const before = usage.get(key) ?? emptyUsage();
    const result = estimateGroup(group, policy, before);
    usage.set(key, addUsage(before, result.used));
    for (const c of result.cases) {
      out.set(c.id, { ...c, groupKey: group.key, policyId: policy.id, groupAmount: result.estimate.amount });
    }
  }
  return cases.map((c) => out.get(c.id)!);
}

/** 연간 한도를 쌓는 칸의 이름: 계약 + 계약 연도 */
export const usageKey = (policy: Pick<Policy, "id" | "startDate">, date: string) =>
  `${policy.id}:${contractYear(policy.startDate, date).index}`;

// ───────────────────────── 대략 계산 (서류 확인 전) ─────────────────────────

export interface RoughInput {
  /** 낸 돈(환자부담 총액) */
  paid: number;
  kind: VisitKind;
  hospitalType: HospitalType | null;
  // ── 아래는 선택 항목 (v3 2차 검토 R2-11 — 가진 정보로만 좁힌다) ──
  /**
   * 낸 돈과 진료 종류를 어디서 알았나.
   *  - "card": 카드 결제(가상 마이데이터)만 — 금액·가맹점·날짜만 알고, 진료 종류는 가맹점 이름으로 짐작한 것이다.
   *  - "s24": 실손24 진료내역 조회 — 병원 시스템이 진료 종류(외래·입원·약국)와 기관 종별을 알려 준다. 금액은 환자부담 총액뿐이다.
   * 생략하면 "card" 로 본다(가장 넓게 — 아는 것을 부풀리지 않으려고).
   */
  source?: "card" | "s24";
  /**
   * 급여·비급여 나눔을 알 때만: covered = 본인부담금 + 전액본인부담, noncovered = 비급여(3대 비급여 포함).
   * 지금의 가상 실손24 조회·카드 결제는 이것을 알려 주지 않는다(실제 실손24 진료내역 조회도 구분·금액만 보여 준다고 조사됨).
   * 조회 규격이 나눔을 준다면 그것을 넣으면 범위가 좁아진다. 합이 paid 와 다르면 믿지 않고 쓰지 않는다.
   */
  split?: { covered: number; noncovered: number } | null;
}

/** 범위를 잡은 근거. 넓을수록 아는 것이 적다: card(카드 결제만) ⊃ s24(진료 종류를 앎) ⊃ split(급여·비급여 나눔까지 앎) */
export type RoughBasisSource = "card" | "s24" | "split";
export interface RoughBasis {
  source: RoughBasisSource;
  /** 화면에 그대로 보일 수 있는 한 줄 */
  text: string;
}

export interface RoughEstimate extends Estimate {
  /** 두 가정 모두 0 원일 때의 사유 (high 가 0 보다 크면 null — amount 가 0 이어도 건너뛰지 않는다) */
  skipReason: SkipReason | null;
  /** 범위의 근거 — 무엇을 알아서(또는 몰라서) 이만큼 넓은가 */
  basis: RoughBasis;
}

/**
 * 급여·비급여 구성을 모를 때의 범위. low ~ high 는 '낸 돈이 어떻게 나뉘어 있었든' 확정 계산(estimateGroup)이
 * 그 안에 들어오도록 잡는다. amount 는 기대를 부풀리지 않으려고 작은 쪽(low)을 쓴다.
 * 서류를 읽기 전에는 보상 제외 항목·가입하지 않은 특약 항목·이미 쓴 연간 한도를 알 수 없어 반영하지 않고, notes 로 알린다.
 */
export function roughEstimate(input: RoughInput, policy: Policy): RoughEstimate {
  return roughEstimateGroup([{ id: "rough", ...input }], policy).total;
}

/**
 * 어림에서 낸 돈을 나눠 보는 칸: 급여(C) · 일반 비급여(N) · 가입한 3대 비급여 특약 항목(도수·주사·MRI 각각).
 * 특약 항목은 항목마다 자기부담을 따로 빼고 한도도 따로라서 칸을 따로 둔다 (v3 2차 검토 R2-8 — 한 칸으로 보면
 * 도수 5만 + 주사 5만처럼 두 가지가 섞인 진료가 범위 밖으로 나갔다).
 */
type Slot = "C" | "N" | RiderKey;
type Mix = Record<Slot, number>;
const ZERO_MIX: Mix = { C: 0, N: 0, manual: 0, injection: 0, mri: 0 };
const ridersIn = (x: Mix) => x.manual + x.injection + x.mri;

/**
 * 공제·한도가 꺾이는 금액(묶음 합계 기준). 산식은 칸마다 이 점들 사이에서 1차식이므로,
 * 최솟값·최댓값은 '한 칸을 뺀 나머지 칸이 모두 꺾이는 점(또는 0·낸 돈)에 있는' 구성 가운데 하나에서 나온다
 * (구간마다 선형계획의 꼭짓점). 쓰이지 않는 점이 더 들어가도 결과는 같고 계산만 늘어나므로, 칸마다 그 칸에 걸리는 규칙의 점만 넣는다.
 */
function roughBreakpoints(spec: PlanSpec, members: readonly RoughInput[]): Record<Slot, number[]> {
  const out: Record<Slot, number[]> = { C: [], N: [], manual: [], injection: [], mri: [] };
  const add = (keys: Slot[], flat: number, pcts: number[], limits: number[]) => {
    for (const k of keys) {
      const list = out[k];
      list.push(flat);
      for (const p of pcts) if (p > 0) list.push((100 * flat) / p);
      for (const L of limits) {
        list.push(L + flat);
        for (const p of pcts) if (p < 100) list.push((100 * L) / (100 - p), flat + (100 * L) / (100 - p));
      }
    }
  };
  const o = spec.outpatient;
  const types = new Set(members.filter((m) => m.kind !== "inpatient").map((m) => (m.kind === "pharmacy" ? "pharmacy" : m.hospitalType ?? "clinic")));
  if (types.size) {
    const flats = [...new Set([...types].map((t) => o.flat[t]))];
    if (o.method === "split") {
      for (const f of flats) add(["C"], f, [o.pctCovered], [o.perVisitLimit]);
      add(["N"], o.flatNoncovered, [o.pctNoncovered], [o.perVisitLimit]);
    } else {
      // 급여·비급여를 한 번에 공제하는 판: 낸 돈이 어느 칸에 있든 같은 점에서 꺾인다
      for (const f of flats) add(["C", "N"], f, [o.pctCovered, o.pctNoncovered], [o.perVisitLimit]);
    }
    // 2·3세대 약국은 외래와 따로 공제한다 (처방 1건 공제·한도)
    if (types.has("pharmacy") && spec.pharmacy.mode === "separate") {
      add(["C", "N"], spec.pharmacy.flat, o.method === "max" ? [o.pctCovered, o.pctNoncovered] : [], [spec.pharmacy.perFillLimit]);
    }
  }
  if (members.some((m) => m.kind === "inpatient")) {
    const ip = spec.inpatient;
    if (ip.split) {
      add(["C"], 0, [ip.pctCovered], [ip.annualLimit]);
      add(["N"], 0, [ip.pctNoncovered], [ip.annualLimit]);
      if (ip.selfPayCap && ip.pctCovered > 0) out.C.push((100 * ip.selfPayCap.amount) / ip.pctCovered);
    } else {
      const pcts = [ip.pctCovered, ip.pctNoncovered];
      add(["C", "N"], ip.flat, pcts, [ip.annualLimit]);
      if (ip.selfPayCap) {
        const caps: number[] = [];
        for (const p of pcts) if (p > 0) caps.push((100 * ip.selfPayCap.amount) / p, ip.flat + (100 * (ip.selfPayCap.amount - ip.flat)) / p);
        out.C.push(...caps);
        out.N.push(...caps);
      }
    }
  }
  const rd = spec.rider;
  if (rd.mode === "rider") for (const k of RIDER_KEYS) add([k], rd.flat, [rd.pct], [rd.limits[k].amount]);
  return out;
}

/** 칸 하나에 넣어 볼 금액들: 0, 남은 돈 전부, 그리고 꺾이는 점(앞선 건들이 이미 그 칸에 넣은 금액 offset 을 뺀 자리) */
function slotValues(rest: number, points: readonly number[], offset: number): number[] {
  const set = new Set<number>([0, rest]);
  for (const b of points) {
    const x = b - offset;
    // 영수증 금액은 10원 단위라 꺾이는 점도 그 단위의 양옆으로 본다
    if (x > 0 && x < rest) { set.add(Math.floor(x / ROUND_UNIT) * ROUND_UNIT); set.add(Math.ceil(x / ROUND_UNIT) * ROUND_UNIT); }
  }
  return [...set].filter((v) => v >= 0 && v <= rest).sort((a, b) => a - b);
}

/**
 * 한 건의 낸 돈 P 를 칸에 나누는 후보: slots 가운데 한 칸만 '나머지'이고 다른 칸은 모두 꺾이는 점에 있다.
 * fixed: 이미 아는 칸 (급여·비급여 나눔을 알면 C).
 * same: 꺾이는 점이 모두 같은 특약 항목들 — 공제식이 같고 이 금액 범위에서 한도에 닿지 않아 산식이 같으므로,
 *       어느 항목에 얼마를 넣었는지는 결과를 바꾸지 않는다. 그래서 큰 금액부터 차례로 넣은 것 하나만 본다(계산을 줄이려고).
 */
function mixesOf(
  P: number, slots: readonly Slot[], fixed: Partial<Mix>, bp: Record<Slot, number[]>, offset: Mix, same: readonly RiderKey[],
  extra: Partial<Record<Slot, number[]>> = {},
): Mix[] {
  const base: Mix = { ...ZERO_MIX, ...fixed };
  const rest = P - (Object.values(fixed) as number[]).reduce((a, b) => a + b, 0);
  if (rest < 0) return [];
  if (!slots.length) return rest === 0 ? [base] : [];
  const values = Object.fromEntries(slots.map((k) => [k,
    [...new Set([...slotValues(rest, bp[k], offset[k] + (fixed[k] ?? 0)), ...slotValues(rest, extra[k] ?? [], 0)])].sort((a, b) => a - b),
  ])) as Record<Slot, number[]>;
  const isSame = (k: Slot) => (same as readonly Slot[]).includes(k);
  const out: Mix[] = [];
  for (const free of slots) {
    // 같은 특약 항목끼리는 바꿔 넣어도 같으므로 '나머지' 칸은 그 가운데 처음 것만 본다
    if (isSame(free) && free !== same[0]) continue;
    const others = slots.filter((k) => k !== free);
    const walk = (i: number, acc: Mix, sum: number, cap: number) => {
      if (sum > rest) return;
      if (i === others.length) { out.push({ ...acc, [free]: acc[free] + (rest - sum) }); return; }
      const k = others[i];
      for (const v of values[k]) {
        if (sum + v > rest) break;
        if (isSame(k) && v > cap) break;
        walk(i + 1, { ...acc, [k]: acc[k] + v }, sum + v, isSame(k) ? v : cap);
      }
    };
    walk(0, base, 0, Infinity);
  }
  return out;
}

/**
 * 급여를 알고(나눔을 앎) 급여·비급여를 한 번에 공제하는 칸에서, 일반 비급여 금액 N 이 꺾이는 점 (묶음 합계 기준).
 * 급여 칸이 고정되면 '공제 = max(정액, 급여%·C + 비급여%·N)' 같은 식의 꺾이는 점이 C 만큼 옮겨 가고, 급여·비급여 비율이 다르면
 * 그냥 옮겨 가는 것도 아니어서 따로 푼다. 특약 칸과 함께 탐색해야 하는 판(3세대: 통원 max · 입원 rate)의 식만 풀고,
 * 그 밖의 판은 특약이 없어 나눔을 알면 구성이 하나로 정해진다(풀 것이 없다). 넣어서 해가 될 것은 없다 — 쓰이지 않는 점은 계산만 는다.
 */
function fixedCoveredKinks(spec: PlanSpec, kind: VisitKind, flat: number, C: number): number[] {
  const out: number[] = [];
  if (kind === "inpatient") {
    const ip = spec.inpatient;
    if (ip.split) return out;
    const { pctCovered: pc, pctNoncovered: pn, annualLimit: AL } = ip;
    if (pn > 0) {
      if (ip.method === "max") out.push((100 * ip.flat - pc * C) / pn);
      if (ip.selfPayCap) out.push((100 * ip.selfPayCap.amount - pc * C) / pn);
    }
    if (pn < 100) out.push((100 * AL - (100 - pc) * C) / (100 - pn));
    out.push(ip.flat - C, AL + ip.flat - C);
    if (ip.selfPayCap) out.push(AL + ip.selfPayCap.amount - C);
    return out;
  }
  const o = spec.outpatient;
  if (o.method === "split") return out;
  const { pctCovered: pc, pctNoncovered: pn, perVisitLimit: L } = o;
  out.push(flat - C, L + flat - C);
  if (pn > 0) out.push((100 * flat - pc * C) / pn);
  if (pn < 100) out.push((100 * L - (100 - pc) * C) / (100 - pn));
  return out;
}

/** 후보가 이보다 많아지면(같은 묶음에 외래가 여럿인 드문 경우) 뒤의 건은 '한 칸에 모두' 구성만 본다 */
const MAX_ROUGH_CANDIDATES = 20000;

const BASIS_RANK: Record<RoughBasisSource, number> = { card: 0, s24: 1, split: 2 };
const NOTE_ROUGH_BEFORE_READ = "영수증을 읽기 전이라 낸 돈만으로 어림한 범위예요. 서류를 확인하면 금액이 정해져요.";
const NOTE_ROUGH_SPLIT = "급여·비급여 나눔은 알지만 세부 항목은 서류를 읽기 전이라 어림한 범위예요. 서류를 확인하면 금액이 정해져요.";

function basisOf(source: RoughBasisSource, riders: boolean): RoughBasis {
  if (source === "split") {
    return {
      source,
      text: riders
        ? "급여·비급여 나눔을 알아 범위를 좁혔어요. 도수치료·주사·MRI 같은 특약 항목이 들었는지는 서류를 읽어야 알아요."
        : "급여·비급여 나눔을 알아 범위를 좁혔어요.",
    };
  }
  if (source === "s24") return { source, text: "실손24 조회로 진료 종류는 알지만, 급여·비급여 나눔은 서류를 읽어야 알 수 있어 범위가 넓어요." };
  return { source, text: "카드 결제 금액만 알아서 범위가 넓어요. 진료 종류도 병원 이름으로 짐작했어요." };
}

/**
 * 어림이 한 값(low === high)으로 나왔을 때의 근거 글 — '약 300원' 바로 아래에서 '범위가 넓어요'라고 하면 어긋난다 (v3 5차 검토 D5-9).
 * 출처(source)는 그대로 두고 범위를 말하는 대목만 뺀다. 한 값이어도 서류를 읽기 전의 어림이라는 사실은 남긴다
 */
function singleBasis(basis: RoughBasis): RoughBasis {
  if (basis.source === "split") return { source: basis.source, text: basis.text.replace("급여·비급여 나눔을 알아 범위를 좁혔어요.", "급여·비급여 나눔을 알고 어림했어요.") };
  if (basis.source === "s24") {
    return { source: basis.source, text: "실손24 조회로 진료 종류는 알지만, 급여·비급여 나눔은 서류를 읽어야 알 수 있어요. 보상하지 않는 항목이 있으면 줄 수 있어요." };
  }
  return { source: basis.source, text: "카드 결제 금액만 알고 어림했어요. 진료 종류도 병원 이름으로 짐작했어요." };
}

/**
 * 같은 날 묶음의 대략 계산. 4세대·노후실손처럼 외래와 약국을 합쳐 공제하는 판에서는
 * 약값만 따로 보면 공제 미만이어도 묶으면 받을 돈이 생기므로, 묶음 단위로 보고 건별로 나눠 준다.
 *
 * 범위를 잡는 방법 (v3 검토 money-1·2·3, 2차 검토 R2-8 — 두 끝점만 보거나 특약 항목을 한 가지로만 보면 확정액이 범위 밖으로 나갔다):
 *  - 외래·입원 건의 낸 돈은 급여·일반 비급여·(가입한) 3대 비급여 특약 항목(도수·주사·MRI 각각)이 어떤 비율로든 섞였을 수 있다고 본다.
 *    4세대는 급여와 비급여에서 공제를 따로 빼고(섞이면 두 번), 특약 항목은 항목마다 자기부담을 따로 빼되 통원 1회 한도를 받지 않으며
 *    4세대 급여·비급여는 1회 한도를 따로 받는다. 그래서 끝점(모두 급여·모두 비급여)만으로는 최솟값·최댓값이 나오지 않는다.
 *  - 약국 건은 3대 비급여가 없다고 보고 급여·비급여의 섞임만 본다.
 *  - 급여·비급여를 한 번에 공제하는 판(4세대가 아닌 판)은 급여·비급여 나눔만 다른 구성끼리는 모두 급여 또는 모두 비급여인 쪽이
 *    가장 적거나 많다(공제가 그 칸 금액의 1차식을 넘지 않는 단조 함수라서). 그래서 그 둘만 보고 특약 칸과 함께 탐색한다.
 *  - 급여·비급여 나눔을 알면(split) 급여 칸을 고정한다. 아는 것이 없으면 넓은 그대로 둔다 — '보통은' 같은 근거 없는 값을 쓰지 않는다.
 * 산식(estimateGroup)은 바꾸지 않았다. 확정 계산은 4세대 급여·비급여 따로 공제, 특약 자기부담처럼 제도에서 온 규칙이고,
 * 틀린 것은 어림이 그 규칙이 만들 수 있는 금액을 다 덮지 못한 쪽이기 때문이다. 후보마다의 금액은 quickPay(확정 계산과 같은 계산 단위)로 낸다.
 */
export function roughEstimateGroup(
  members: readonly (RoughInput & { id: string })[], policy: Policy,
): { total: RoughEstimate; cases: { id: string; estimate: RoughEstimate }[] } {
  // 같은 입력은 같은 결과이므로(순수 함수) 기억해 둔다
  const key = JSON.stringify([policy.plan, policy.variant, policy.riderManual, policy.riderInjection, policy.riderMri,
    members.map((m) => [m.id, m.paid, m.kind, m.hospitalType, m.source ?? null, m.split?.covered ?? null, m.split?.noncovered ?? null])]);
  const hit = roughCache.get(key);
  if (hit) return structuredClone(hit);
  const out = roughCompute(members, policy);
  if (roughCache.size >= 5000) roughCache.clear();
  roughCache.set(key, structuredClone(out));
  return out;
}

type RoughGroup = { total: RoughEstimate; cases: { id: string; estimate: RoughEstimate }[] };
const roughCache = new Map<string, RoughGroup>();

function roughCompute(members: readonly (RoughInput & { id: string })[], policy: Policy): RoughGroup {
  const spec = planSpec(policy);
  const flag: Record<RiderKey, number> = { manual: policy.riderManual, injection: policy.riderInjection, mri: policy.riderMri };
  const riders = spec.rider.mode === "rider" ? RIDER_KEYS.filter((k) => flag[k]) : [];
  const paidAll = members.reduce((s, m) => s + pos(m.paid), 0);
  const bp = roughBreakpoints(spec, members);
  /** 급여·비급여 나눔을 아는 건: 합이 낸 돈과 맞을 때만 믿는다 */
  const splitOf = (m: RoughInput): { covered: number; noncovered: number } | null => {
    const sp = m.split;
    if (!sp || !Number.isFinite(sp.covered) || !Number.isFinite(sp.noncovered) || sp.covered < 0 || sp.noncovered < 0) return null;
    return Math.round(sp.covered) + Math.round(sp.noncovered) === pos(m.paid) ? { covered: Math.round(sp.covered), noncovered: Math.round(sp.noncovered) } : null;
  };
  const sourceOf = (m: RoughInput): RoughBasisSource => (splitOf(m) ? "split" : m.source === "s24" ? "s24" : "card");

  const caseOf = (m: RoughInput & { id: string }, x: Mix): RuleCase => ({
    id: m.id, kind: m.kind, hospitalType: m.hospitalType, date: "", endDate: "", kcd: null, groupKey: "rough",
    coveredSelf: x.C, fullSelf: 0, noncovered: x.N + ridersIn(x), excluded: 0,
    manual: x.manual, injection: x.injection, mri: x.mri,
  });
  /** 모든 건을 한 칸에 넣은 구성 (약국 건에는 특약 항목이 없다고 보아 '모두 특약'이면 급여로 둔다). 나눔을 아는 건은 그대로 */
  const all = (k: Slot) => members.map((m): Mix => {
    const sp = splitOf(m);
    const rider = k !== "C" && k !== "N";
    if (sp) return { ...ZERO_MIX, C: sp.covered, [rider && m.kind !== "pharmacy" ? k : "N"]: sp.noncovered };
    const at = rider && m.kind === "pharmacy" ? "C" : k;
    return { ...ZERO_MIX, [at]: pos(m.paid) };
  });

  /** 급여·비급여를 한 번에 공제하는 칸인가 (이때는 나눔만 다른 구성은 끝점만 보면 된다) */
  const joint = (m: RoughInput) => (m.kind === "inpatient" ? !spec.inpatient.split : spec.outpatient.method !== "split");
  /** 공제를 함께 받는 칸(deductionUnits 와 같은 나눔): 외래·약국 합산 판이면 입원이 아닌 건이 모두 한 칸 */
  const unitOf = (m: RoughInput) => (m.kind === "inpatient" ? "inpatient" : spec.pharmacy.mode === "merged" ? "visit" : m.kind);
  const slotSets = (m: RoughInput): { slots: Slot[]; fixed: Partial<Mix> }[] => {
    const rs: Slot[] = m.kind === "pharmacy" ? [] : riders;
    const sp = splitOf(m);
    if (sp) return [{ slots: m.kind === "pharmacy" ? [] : ["N", ...rs], fixed: m.kind === "pharmacy" ? { C: sp.covered, N: sp.noncovered } : { C: sp.covered } }];
    if (joint(m)) return [{ slots: ["C", ...rs], fixed: {} }, { slots: ["N", ...rs], fixed: {} }];
    return [{ slots: ["C", "N", ...rs], fixed: {} }];
  };

  // 후보 구성 만들기: 약국 건을 먼저 정하고, 외래·입원 건은 앞선 건들의 칸 합계에 맞춰 꺾이는 점을 고른다
  const order = members.map((_, i) => i).sort((a, b) => Number(members[b].kind === "pharmacy") - Number(members[a].kind === "pharmacy"));
  let partial: Mix[][] = [members.map(() => ({ ...ZERO_MIX }))];
  for (const i of order) {
    const m = members[i];
    const P = pos(m.paid);
    const next: Mix[][] = [];
    const tooMany = partial.length * 50 > MAX_ROUGH_CANDIDATES;
    // 앞선 건이 넣은 금액: 급여·비급여는 같은 공제 칸의 건만(2·3세대 약국은 외래와 따로 공제), 특약 항목은 묶음 전체에서 센다
    const mates = members.map((x, j) => j !== i && unitOf(x) === unitOf(m));
    for (const cur of partial) {
      const offset: Mix = { ...ZERO_MIX };
      cur.forEach((x, j) => {
        if (mates[j]) { offset.C += x.C; offset.N += x.N; }
        for (const k of RIDER_KEYS) offset[k] += x[k];
      });
      let opts: Mix[] = [];
      if (tooMany) {
        opts = (["C", "N", ...(m.kind === "pharmacy" ? [] : riders.slice(0, 1))] as Slot[]).map((k) => all(k)[i]);
      } else {
        for (const { slots, fixed } of slotSets(m)) {
          // 꺾이는 점이 모두 같은 특약 항목은 서로 바꿔 넣어도 결과가 같다
          const rs = slots.filter((k): k is RiderKey => k !== "C" && k !== "N");
          const vals = rs.map((k) => slotValues(P, bp[k], offset[k]).join(","));
          const same = rs.length > 1 && vals.every((v) => v === vals[0]) ? rs : [];
          const extra: Partial<Record<Slot, number[]>> = {};
          if (fixed.C != null && slots.includes("N") && rs.length) {
            const flats = m.kind === "inpatient" ? [0] : [spec.outpatient.flat[m.kind === "pharmacy" ? "pharmacy" : m.hospitalType ?? "clinic"]];
            extra.N = flats.flatMap((f) => fixedCoveredKinks(spec, m.kind, f, offset.C + fixed.C!)).map((x) => x - offset.N);
          }
          opts.push(...mixesOf(P, slots, fixed, bp, offset, same, extra));
        }
      }
      for (const o of opts) next.push(cur.map((x, j) => (j === i ? o : x)));
    }
    partial = next;
  }

  const evalMix = (mix: Mix[]) => estimateGroup(members.map((m, i) => caseOf(m, mix[i])), policy);
  const a = evalMix(all("C"));
  const b = evalMix(all("N"));
  const r = riders.length ? evalMix(all(riders[0])) : null;
  const n = members.length;
  const lo = members.map(() => Infinity);
  const hi = members.map(() => -Infinity);
  let tLo = Infinity;
  let tHi = -Infinity;
  const take = (total: number, cases: readonly number[]) => {
    tLo = Math.min(tLo, total);
    tHi = Math.max(tHi, total);
    for (let i = 0; i < n; i++) {
      lo[i] = Math.min(lo[i], cases[i]);
      hi[i] = Math.max(hi[i], cases[i]);
    }
  };
  for (const e of [a, b, r]) if (e) take(e.estimate.amount, e.cases.map((c) => c.estimate.amount));
  const seen = new Set<string>();
  for (const mix of partial) {
    const k = n === 1 ? `${mix[0].C},${mix[0].N},${mix[0].manual},${mix[0].injection},${mix[0].mri}` : JSON.stringify(mix);
    if (seen.has(k)) continue;
    seen.add(k);
    const q = quickPay(members.map((m, i) => caseOf(m, mix[i])), policy);
    take(q.total, q.cases);
  }

  const endLow = Math.min(a.estimate.amount, b.estimate.amount, r?.estimate.amount ?? Infinity);
  const notes = [...spec.caveats, NOTE_ROUGH_BEFORE_READ];
  if (spec.outpatient.method === "split" && tLo < endLow) {
    notes.push("4세대는 급여와 비급여에서 공제를 따로 빼요. 둘이 섞인 진료는 범위의 적은 쪽에 가까울 수 있어요.");
  }
  if (riders.length) {
    notes.push("도수치료·비급여 주사·MRI는 특약 자기부담이 따로 빠지고 통원 1회 한도를 받지 않아, 들어 있으면 범위가 넓어져요.");
    if (spec.rider.caveat) notes.push(spec.rider.caveat);
    if (riders.length > 1) notes.push("도수치료·비급여 주사·MRI가 한 번에 두 가지 이상 들어 있으면 항목마다 자기부담이 따로 빠져요. 범위의 적은 쪽은 그 경우까지 센 금액이에요.");
  }
  if (spec.rider.mode === "rider" && riders.length < RIDER_KEYS.length) {
    const missing = RIDER_KEYS.filter((k) => !flag[k]).map((k) => RIDER_LABEL[k]).join("·");
    notes.push(`가입하지 않은 특약의 항목(${missing})이 들어 있으면 그 금액은 보상받지 못해 이보다 적을 수 있어요.`);
  }
  notes.push("보상하지 않는 항목이 들어 있거나 올해 연간 한도를 이미 많이 썼으면 이보다 적을 수 있어요.", DISCLAIMER);

  const make = (
    paid: number, low: number, high: number, ends: { a: number; b: number; r: number | null }, reasonA: SkipReason | null,
    basis: RoughBasis,
  ): RoughEstimate => {
    const lines: EstimateLine[] = [{ label: "낸 돈", amount: paid }];
    if (basis.source !== "split") {
      lines.push(
        { label: "모두 급여 진료였다고 보면", amount: ends.a },
        { label: "모두 비급여 진료였다고 보면", amount: ends.b },
      );
    }
    if (ends.r != null) {
      lines.push({ label: basis.source === "split" ? "비급여가 모두 도수치료·주사·MRI 같은 특약 항목이었다고 보면" : "모두 도수치료·주사·MRI 같은 특약 항목이었다고 보면", amount: ends.r });
    }
    const endsLow = Math.min(...(basis.source === "split" ? [ends.b] : [ends.a, ends.b]), ends.r ?? Infinity);
    const endsHigh = Math.max(...(basis.source === "split" ? [ends.b] : [ends.a, ends.b]), ends.r ?? -Infinity);
    if (low < endsLow) lines.push({ label: "여러 항목이 섞여 공제가 따로 빠지면 가장 적게", amount: low });
    if (high > endsHigh) lines.push({ label: "한도를 따로 받는 항목이 섞이면 가장 많이", amount: high });
    lines.push({ label: low === high ? "예상 보험금" : "예상 보험금 (적은 쪽 기준)", amount: low });
    return {
      amount: low, low, high, exact: false,
      notes: basis.source === "split" ? notes.map((x) => (x === NOTE_ROUGH_BEFORE_READ ? NOTE_ROUGH_SPLIT : x)) : notes,
      lines, skipReason: high > 0 ? null : (reasonA ?? "below_deductible"), basis: low === high ? singleBasis(basis) : basis,
    };
  };
  const anyRiders = riders.length > 0 && members.some((m) => m.kind !== "pharmacy");
  const groupSource = members.map(sourceOf).reduce<RoughBasisSource>((w, s) => (BASIS_RANK[s] < BASIS_RANK[w] ? s : w), "split");
  return {
    total: make(paidAll, tLo, tHi, { a: a.estimate.amount, b: b.estimate.amount, r: r?.estimate.amount ?? null }, a.skipReason,
      basisOf(members.length ? groupSource : "card", anyRiders)),
    cases: members.map((m, i) => ({
      id: m.id,
      estimate: make(pos(m.paid), lo[i], hi[i], {
        a: a.cases[i].estimate.amount, b: b.cases[i].estimate.amount, r: r ? r.cases[i].estimate.amount : null,
      }, a.cases[i].skipReason, basisOf(sourceOf(m), riders.length > 0 && m.kind !== "pharmacy")),
    })),
  };
}
