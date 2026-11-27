/**
 * 미청구(청구공백) 탐지와 예상 보험금 계산 — 순수 함수.
 *
 * 주의: 여기의 자기부담률·공제금액은 실손의료보험 세대별 구조를 단순화한
 * "모의 산식"입니다. 실제 지급액은 약관과 심사 결과에 따라 달라집니다.
 */
import type { Claim, Gen, HospitalType, Policy, Treatment } from "./types";

export interface Plan {
  label: string;
  /** 급여 자기부담률 */
  rc: number;
  /** 비급여 자기부담률 */
  rn: number;
  /** 통원 1회당 최소 공제금액 */
  outDeduct: Record<HospitalType, number>;
  /** 입원 1건당 공제금액 */
  inDeduct: number;
}

export const PLANS: Record<Gen, Plan> = {
  gen1: {
    label: "1세대 (2009년 9월 이전 가입)",
    rc: 0,
    rn: 0,
    outDeduct: { clinic: 5000, hospital: 5000, tertiary: 5000, pharmacy: 5000 },
    inDeduct: 0,
  },
  gen2: {
    label: "2세대 표준화 (2009년 10월~2017년 3월 가입)",
    rc: 0.1,
    rn: 0.1,
    outDeduct: { clinic: 10000, hospital: 15000, tertiary: 20000, pharmacy: 8000 },
    inDeduct: 0,
  },
  gen3: {
    label: "3세대 착한실손 (2017년 4월~2021년 6월 가입)",
    rc: 0.1,
    rn: 0.2,
    outDeduct: { clinic: 10000, hospital: 15000, tertiary: 20000, pharmacy: 8000 },
    inDeduct: 0,
  },
  gen4: {
    label: "4세대 (2021년 7월 이후 가입)",
    rc: 0.2,
    rn: 0.3,
    outDeduct: { clinic: 10000, hospital: 10000, tertiary: 20000, pharmacy: 10000 },
    inDeduct: 0,
  },
  senior: {
    label: "노후실손",
    rc: 0.2,
    rn: 0.3,
    outDeduct: { clinic: 30000, hospital: 30000, tertiary: 30000, pharmacy: 30000 },
    inDeduct: 300000,
  },
};

/** 보험금 청구권 소멸시효(상법 제662조): 3년 */
export const LIMITATION_DAYS = 365 * 3;
/** 이 일수 이하로 남으면 '기한 임박' */
export const URGENT_DAYS = 90;

export interface Estimate {
  amount: number;
  paidByPatient: number;
  selfPay: number;
}

export function estimatePayout(t: Treatment, gen: Gen): Estimate {
  const plan = PLANS[gen];
  const paidByPatient = t.covered + t.noncovered;
  const coinsurance = t.covered * plan.rc + t.noncovered * plan.rn;
  const selfPay =
    t.kind === "inpatient"
      ? coinsurance + plan.inDeduct
      : Math.max(plan.outDeduct[t.hospitalType], coinsurance);
  const amount = Math.max(0, Math.floor((paidByPatient - selfPay) / 100) * 100);
  return { amount, paidByPatient, selfPay: Math.round(selfPay) };
}

export function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.parse(fromIso.slice(0, 10) + "T00:00:00Z");
  const b = Date.parse(toIso.slice(0, 10) + "T00:00:00Z");
  return Math.round((b - a) / 86400000);
}

export function addDays(iso: string, days: number): string {
  const d = new Date(iso.slice(0, 10) + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface Gap {
  treatment: Treatment;
  policy: Policy;
  estimate: Estimate;
  deadline: string;
  daysLeft: number;
  urgent: boolean;
}

export type SkipReason = "claimed" | "expired" | "no_policy" | "below_deductible";

export interface Detection {
  gaps: Gap[];
  skipped: { treatment: Treatment; reason: SkipReason }[];
  total: number;
  urgentCount: number;
}

export function detectGaps(
  treatments: Treatment[],
  claims: Pick<Claim, "treatmentId">[],
  policies: Policy[],
  today: string,
): Detection {
  const claimed = new Set(claims.map((c) => c.treatmentId));
  const gaps: Gap[] = [];
  const skipped: Detection["skipped"] = [];

  for (const t of treatments) {
    if (claimed.has(t.id)) {
      skipped.push({ treatment: t, reason: "claimed" });
      continue;
    }
    const deadline = addDays(t.date, LIMITATION_DAYS);
    const daysLeft = daysBetween(today, deadline);
    if (daysLeft < 0) {
      skipped.push({ treatment: t, reason: "expired" });
      continue;
    }
    const policy = policies.find((p) => p.status === "active" && p.startDate <= t.date);
    if (!policy) {
      skipped.push({ treatment: t, reason: "no_policy" });
      continue;
    }
    const estimate = estimatePayout(t, policy.gen);
    if (estimate.amount <= 0) {
      skipped.push({ treatment: t, reason: "below_deductible" });
      continue;
    }
    gaps.push({ treatment: t, policy, estimate, deadline, daysLeft, urgent: daysLeft <= URGENT_DAYS });
  }

  // 기한이 가까운 것부터, 같으면 금액이 큰 것부터
  gaps.sort((a, b) => a.daysLeft - b.daysLeft || b.estimate.amount - a.estimate.amount);
  return {
    gaps,
    skipped,
    total: gaps.reduce((s, g) => s + g.estimate.amount, 0),
    urgentCount: gaps.filter((g) => g.urgent).length,
  };
}
