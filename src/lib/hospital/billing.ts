/**
 * 본인부담 계산 — 카탈로그 항목 묶음에서 세부산정내역 줄(VisitItem)을 만든다. 순수 함수.
 *
 * ※ 단순화한 모의 규칙이다. 실제 건강보험 본인부담은 산정특례·차상위·선별급여·식대(50%)·
 *   상급종합병원 진찰료 전액 부담·본인부담상한제 등 예외가 많지만 여기서는 다루지 않는다.
 *   쓰는 규칙(SPEC 5절, 국민건강보험법 시행령 별표2를 기억에 기대어 줄인 것):
 *     외래  의원 30% · 병원 40% · 종합병원 50% · 상급종합병원 60%
 *     입원  20%          약국  30%
 *     65세 이상 의원 외래(노인외래정액제)  총진료비 15,000원 이하 1,500원 / 20,000원 이하 10% / 25,000원 이하 20% / 초과 30%
 *     65세 이상 약국                      총약제비 10,000원 이하 1,000원 / 12,000원 이하 20% / 초과 30%
 *
 * 본인부담은 줄마다가 아니라 한 번의 방문(수납) 단위로 정해진다(정액제가 그렇고, 정률도 합계에서 끝수를 버린다).
 * 그래서 방문 단위로 셈한 뒤 줄에 비례 배분하고, 끝수는 한 줄에 몰아 합이 정확히 맞게 한다.
 * 줄마다 본인부담금 + 공단부담금 + 전액본인부담 + 비급여 = 총액 이 언제나 성립한다.
 */
import type { HospitalType, VisitItem, VisitKind } from "../types";
import type { CatalogItem } from "./catalog";

/** 외래 급여 본인부담률(%) — 종별 */
export const OUTPATIENT_PCT: Record<HospitalType, number> = { clinic: 30, hospital: 40, general: 50, tertiary: 60, pharmacy: 30 };
export const INPATIENT_PCT = 20;
/** 노인외래정액제 적용 나이 */
export const SENIOR_AGE = 65;

export interface BillContext {
  hospitalType: HospitalType;
  kind: VisitKind;
  /** 진료일의 만 나이 */
  age: number;
}

export interface BillLine {
  item: CatalogItem;
  /** 시행 일자 */
  date: string;
  qty?: number;
  days?: number;
}

export type BilledItem = Omit<VisitItem, "visitId">;

export interface Bill {
  items: BilledItem[];
  coveredSelf: number;
  coveredInsurer: number;
  fullSelf: number;
  noncovered: number;
  /** 진료비 총액 = 네 금액의 합 */
  total: number;
  /** 환자부담 총액 = 본인부담금 + 전액본인부담 + 비급여 */
  patientTotal: number;
  /** 적용한 본인부담 규칙 (화면 설명용) */
  rule: string;
}

const floorTo = (n: number, unit: number) => Math.floor(n / unit) * unit;

/**
 * 급여(일부본인부담) 총액에서 환자가 낼 몫.
 * 외래·약국은 100원 미만을, 입원은 10원 미만을 버린다(모의 규칙).
 */
export function coveredCopay(ctx: BillContext, coveredTotal: number): { amount: number; rule: string } {
  if (coveredTotal <= 0) return { amount: 0, rule: "급여 항목 없음" };
  const pct = (p: number, unit: number, rule: string) =>
    ({ amount: Math.min(coveredTotal, floorTo((coveredTotal * p) / 100, unit)), rule });
  const flat = (won: number, rule: string) => ({ amount: Math.min(coveredTotal, won), rule });

  if (ctx.kind === "inpatient") return pct(INPATIENT_PCT, 10, `입원 ${INPATIENT_PCT}%`);

  const senior = ctx.age >= SENIOR_AGE;
  if (ctx.kind === "pharmacy" || ctx.hospitalType === "pharmacy") {
    if (senior) {
      if (coveredTotal <= 10000) return flat(1000, "65세 이상 약국 정액 1,000원");
      if (coveredTotal <= 12000) return pct(20, 100, "65세 이상 약국 20%");
    }
    return pct(OUTPATIENT_PCT.pharmacy, 100, "약국 30%");
  }
  if (senior && ctx.hospitalType === "clinic") {
    if (coveredTotal <= 15000) return flat(1500, "65세 이상 의원 외래 정액 1,500원");
    if (coveredTotal <= 20000) return pct(10, 100, "65세 이상 의원 외래 10%");
    if (coveredTotal <= 25000) return pct(20, 100, "65세 이상 의원 외래 20%");
  }
  const p = OUTPATIENT_PCT[ctx.hospitalType];
  const label = { clinic: "의원", hospital: "병원", general: "종합병원", tertiary: "상급종합병원", pharmacy: "약국" }[ctx.hospitalType];
  return pct(p, 100, `${label} 외래 ${p}%`);
}

/**
 * 방문 단위 금액 amount 를 줄 총액에 비례해 나눈다.
 * 줄마다 10원 단위로 내림하고, 남은 끝수는 여유가 있는 가장 큰 줄부터 채운다. 합은 정확히 amount.
 */
export function allocate(amount: number, totals: number[]): number[] {
  const sum = totals.reduce((s, t) => s + t, 0);
  if (amount <= 0 || sum <= 0) return totals.map(() => 0);
  const target = Math.min(amount, sum);
  const shares = totals.map((t) => floorTo((target * t) / sum, 10));
  let rest = target - shares.reduce((s, x) => s + x, 0);
  const bySize = totals.map((_, i) => i).sort((a, b) => totals[b] - totals[a] || a - b);
  for (const i of bySize) {
    if (rest <= 0) break;
    const add = Math.min(rest, totals[i] - shares[i]);
    shares[i] += add;
    rest -= add;
  }
  return shares;
}

/** 한 번의 수납을 계산한다 */
export function bill(ctx: BillContext, lines: BillLine[]): Bill {
  const rows = lines.map((l) => {
    const qty = l.qty ?? 1;
    const days = l.days ?? 1;
    return { ...l, qty, days, total: l.item.unitPrice * qty * days };
  });
  const coveredIdx = rows.map((r, i) => (r.item.coverage === "covered" ? i : -1)).filter((i) => i >= 0);
  const coveredTotal = coveredIdx.reduce((s, i) => s + rows[i].total, 0);
  const copay = coveredCopay(ctx, coveredTotal);
  const shares = allocate(copay.amount, coveredIdx.map((i) => rows[i].total));
  const selfOf = new Map(coveredIdx.map((i, k) => [i, shares[k]]));

  const items: BilledItem[] = rows.map((r, i) => {
    const self = selfOf.get(i) ?? 0;
    return {
      seq: i + 1,
      date: r.date,
      category: r.item.category,
      code: r.item.code,
      name: r.item.name,
      unitPrice: r.item.unitPrice,
      qty: r.qty,
      days: r.days,
      total: r.total,
      coveredSelf: r.item.coverage === "covered" ? self : 0,
      coveredInsurer: r.item.coverage === "covered" ? r.total - self : 0,
      fullSelf: r.item.coverage === "full_self" ? r.total : 0,
      noncovered: r.item.coverage === "noncovered" ? r.total : 0,
      tag: r.item.tag,
    };
  });

  const sum = (k: "coveredSelf" | "coveredInsurer" | "fullSelf" | "noncovered") => items.reduce((s, x) => s + x[k], 0);
  const coveredSelf = sum("coveredSelf");
  const coveredInsurer = sum("coveredInsurer");
  const fullSelf = sum("fullSelf");
  const noncovered = sum("noncovered");
  return {
    items, coveredSelf, coveredInsurer, fullSelf, noncovered,
    total: coveredSelf + coveredInsurer + fullSelf + noncovered,
    patientTotal: coveredSelf + fullSelf + noncovered,
    rule: copay.rule,
  };
}
