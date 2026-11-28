/**
 * 4세대 실손 비급여 보험료 차등제 안내 — 순수 함수.
 *
 * 2024-07-01 이후 갱신 계약부터, 직전 1년 동안 받은 '비급여' 보험금에 따라 비급여 특약 보험료가 달라진다
 * (금융위 보도자료 '24.7.1일부터 4세대 실손 비급여 보험료 할인·할증'):
 *   1단계 0원            할인 (5% 안팎, 회사·해마다 다름)
 *   2단계 100만원 미만     그대로
 *   3단계 100만원 이상     100% 할증
 *   4단계 150만원 이상     200% 할증
 *   5단계 300만원 이상     300% 할증
 * 오르는 것은 전체 보험료가 아니라 비급여 특약 보험료이고, 등급은 해마다 다시 정한다.
 * 산정특례 대상 질환과 장기요양 1·2등급의 의료비는 셈에서 빠지는데, 여기서는 그 구분을 하지 않는다(모의 규칙).
 *
 * 청구하지 말라는 뜻이 아니다 — 받을 돈과 오를 보험료를 견줘 볼 수 있게 미리 알려 주려는 것이다.
 */
import type { PlanKey } from "../types";

export interface PremiumTier {
  /** 1~5 */
  tier: number;
  /** 이 금액 이상이면 이 단계 */
  from: number;
  /** 비급여 특약 보험료 할증률(%). 할인 단계는 0 */
  surchargePct: number;
  label: string;
}

export const PREMIUM_TIERS: readonly PremiumTier[] = [
  { tier: 1, from: 0, surchargePct: 0, label: "할인 (비급여 보험금을 받지 않음)" },
  { tier: 2, from: 1, surchargePct: 0, label: "그대로 (100만원 미만)" },
  { tier: 3, from: 1_000_000, surchargePct: 100, label: "100% 할증 (100만원 이상)" },
  { tier: 4, from: 1_500_000, surchargePct: 200, label: "200% 할증 (150만원 이상)" },
  { tier: 5, from: 3_000_000, surchargePct: 300, label: "300% 할증 (300만원 이상)" },
];

/** 다음 단계가 이만큼 안으로 다가오면 미리 알린다 (시연용으로 정한 값) */
export const PREMIUM_NEAR = 200_000;

const tierOf = (received: number): PremiumTier =>
  [...PREMIUM_TIERS].reverse().find((t) => received >= t.from) ?? PREMIUM_TIERS[0];

export interface PremiumNotice {
  /** 차등제가 걸리는 계약인가 (4세대만) */
  applies: boolean;
  /** 지금까지의 단계와 이번 청구를 더한 뒤의 단계 */
  before: PremiumTier;
  after: PremiumTier;
  /** 이번 청구를 더한 직전 1년 비급여 보험금 누계 */
  total: number;
  /** 이번 청구로 100만·150만·300만원 구간을 넘어 할증 단계가 올라가는가 */
  crosses: boolean;
  /** 다음 할증 구간까지 남은 금액. 더 올라갈 단계가 없으면 null */
  toNext: number | null;
  /** 알릴 말이 있으면 문장, 없으면 null */
  message: string | null;
}

/**
 * received: 직전 1년 동안 이미 받은 비급여 보험금 / adding: 이번에 청구하려는 비급여 예상 보험금
 * (GroupEstimate.noncoveredPay 의 합).
 */
export function premiumTier(input: { plan: PlanKey; received: number; adding?: number }): PremiumNotice {
  const received = Math.max(0, input.received);
  const adding = Math.max(0, input.adding ?? 0);
  const total = received + adding;
  const before = tierOf(received);
  const after = tierOf(total);
  const next = PREMIUM_TIERS.find((t) => t.from > total && t.tier >= 3) ?? null;
  const toNext = next ? next.from - total : null;
  const base = { before, after, total, toNext };
  if (input.plan !== "gen4") return { applies: false, ...base, crosses: false, message: null };

  const man = (n: number) => `${Math.round(n / 10_000).toLocaleString("ko-KR")}만원`;
  const crosses = after.tier > before.tier && after.tier >= 3;
  let message: string | null = null;
  if (crosses) {
    message = `이번 청구까지 더하면 최근 1년 비급여 보험금이 ${man(after.from)}을 넘어요. `
      + `다음 갱신 때 비급여 특약 보험료가 ${after.surchargePct}% 오를 수 있어요.`;
  } else if (after.tier >= 3) {
    message = `최근 1년 비급여 보험금이 이미 ${man(after.from)}을 넘어, 다음 갱신 때 비급여 특약 보험료가 ${after.surchargePct}% 오르는 구간이에요.`;
    if (next && toNext != null && toNext <= PREMIUM_NEAR) message += ` ${man(toNext)}쯤 더 받으면 ${next.surchargePct}% 구간이 돼요.`;
  } else if (next && toNext != null && toNext <= PREMIUM_NEAR && adding > 0) {
    message = `최근 1년 비급여 보험금이 ${man(next.from)}에 가까워요. ${man(toNext)}쯤 더 받으면 비급여 특약 보험료가 ${next.surchargePct}% 오를 수 있어요.`;
  } else if (before.tier === 1 && after.tier === 2) {
    message = "비급여 보험금을 받으면 다음 갱신 때 '비급여 보험금을 받지 않은 가입자 할인'은 받지 못해요.";
  }
  return { applies: true, ...base, crosses, message };
}
