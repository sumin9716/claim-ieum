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
  HOSPITAL_TYPE_LABEL, NOTE_LIMIT_COMBO, RIDER_KEYS, RIDER_LABEL, ROUND_UNIT, planSpec,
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

/**
 * 서류를 확인한 뒤의 확정 계산. group 은 groupCases() 가 만든 묶음(또는 같은 묶음의 건 목록)이고,
 * usage 는 이 진료일이 속한 계약 연도에 이미 쓴 한도다(모르면 생략 — 한도를 하나도 쓰지 않았다고 본다).
 */
export function estimateGroup(
  group: CaseGroup<RuleCase> | readonly RuleCase[], policy: Policy, usage: Usage = emptyUsage(),
): GroupEstimate {
  const members: readonly RuleCase[] = "members" in group ? group.members : group;
  const groupKey = "members" in group ? group.key : (members[0]?.groupKey || `solo:${members[0]?.id ?? ""}`);
  const spec = planSpec(policy);
  const ctx: Ctx = { spec, parts: members.map((c) => partOf(c, spec, policy)), usage, used: emptyUsage(), notes: new Set() };
  const { parts } = ctx;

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
}

export interface RoughEstimate extends Estimate {
  /** 두 가정 모두 0 원일 때의 사유 (high 가 0 보다 크면 null — amount 가 0 이어도 건너뛰지 않는다) */
  skipReason: SkipReason | null;
}

/**
 * 급여·비급여 구성을 모를 때의 범위. "낸 돈이 모두 급여"와 "모두 비급여" 두 가정으로 계산해
 * low(작은 쪽)~high(큰 쪽)를 내고, amount 는 기대를 부풀리지 않으려고 작은 쪽을 쓴다.
 * 보상 제외 항목·특약·연간 한도는 서류를 읽기 전에는 알 수 없어 반영하지 않는다.
 */
export function roughEstimate(input: RoughInput, policy: Policy): RoughEstimate {
  return roughEstimateGroup([{ id: "rough", ...input }], policy).total;
}

/**
 * 같은 날 묶음의 대략 계산. 4세대·노후실손처럼 외래와 약국을 합쳐 공제하는 판에서는
 * 약값만 따로 보면 공제 미만이어도 묶으면 받을 돈이 생기므로, 묶음 단위로 보고 건별로 나눠 준다.
 */
export function roughEstimateGroup(
  members: readonly (RoughInput & { id: string })[], policy: Policy,
): { total: RoughEstimate; cases: { id: string; estimate: RoughEstimate }[] } {
  const base = (m: RoughInput & { id: string }, allCovered: boolean): RuleCase => ({
    id: m.id, kind: m.kind, hospitalType: m.hospitalType, date: "", endDate: "", kcd: null, groupKey: "rough",
    coveredSelf: allCovered ? pos(m.paid) : 0, fullSelf: 0, noncovered: allCovered ? 0 : pos(m.paid),
    excluded: 0, manual: 0, injection: 0, mri: 0,
  });
  const a = estimateGroup(members.map((m) => base(m, true)), policy);
  const b = estimateGroup(members.map((m) => base(m, false)), policy);
  const spec = planSpec(policy);
  const notes = [
    ...spec.caveats,
    "영수증을 읽기 전이라 낸 돈만으로 어림한 범위예요. 서류를 확인하면 금액이 정해져요.",
    "보상하지 않는 항목이 들어 있으면 이보다 적을 수 있어요.",
    DISCLAIMER,
  ];
  const make = (paid: number, x: number, y: number, reasonA: SkipReason | null): RoughEstimate => {
    const low = Math.min(x, y);
    const high = Math.max(x, y);
    return {
      amount: low, low, high, exact: false, notes,
      lines: [
        { label: "낸 돈", amount: paid },
        { label: "모두 급여 진료였다고 보면", amount: x },
        { label: "모두 비급여 진료였다고 보면", amount: y },
        { label: low === high ? "예상 보험금" : "예상 보험금 (적은 쪽 기준)", amount: low },
      ],
      skipReason: high > 0 ? null : (reasonA ?? "below_deductible"),
    };
  };
  return {
    total: make(members.reduce((s, m) => s + pos(m.paid), 0), a.estimate.amount, b.estimate.amount, a.skipReason),
    cases: members.map((m, i) => ({
      id: m.id,
      estimate: make(pos(m.paid), a.cases[i].estimate.amount, b.cases[i].estimate.amount, a.cases[i].skipReason),
    })),
  };
}
