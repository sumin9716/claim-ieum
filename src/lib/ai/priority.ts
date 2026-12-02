/**
 * 청구공백 점수 v2 — '받을 돈' 목록의 순서를 정하는 점수와 소액 묶음 열쇠. 순수 함수(DB·시계를 읽지 않는다).
 *
 * 왜 바꿨나: 예전 목록 순서(rules/risk.ts 위험도)는 '안 할 위험'만 봐서 작고 서류가 번거로운 건이 위로 올라왔다
 * (한옥분 1~4위 모두 0원, 정만복 1~4위 3,500원 약국 — NDCG@5 0.549). v2 는 '지금 하면 얼마를 지키는가'로 센다.
 *
 *   점수 = 기한 긴급도 × 보상 가능성 × 기대 금액(어림 가운데값) − 수고(원으로 환산)
 *
 *   기한 긴급도   남은 날 30일 이하 3 · 90일 이하 2 · 180일 이하 1.3 · 365일 이하 1.1 · 그 밖 1
 *   보상 가능성   '받지 못할 수도 있어요'(CaseView.mayNotPay) 신호가 있으면 0.1, 없으면 1
 *   수고          수수료 서류 1장마다 3,000원 · 서류를 받으러 병원에 한 번 더 가면 5,000원 · 종이 서류를 사진으로 올리면 2,000원
 *
 * ※ 모의 규칙 — 설계 가정이다. 가중치(3·2·1.3·1.1, 0.1, 3,000·5,000·2,000원)는 실증값이 아니고, 조정 묶음(시연 인물 다섯)으로만
 *   맞췄다(보류 묶음은 판마다 한 번만 잰다 — tests/eval/gaps/README.md). 실제로는 미청구·포기 이력으로 보정하고 A/B 로 재야 한다.
 *   나이는 쓰지 않는다 — 까닭 문장도 나이 대신 행동 사실(기한·금액·서류·병원 방문)로 말한다.
 */

export interface PriorityInput {
  /** 청구 기한까지 남은 날 (CaseView.daysLeft) */
  daysLeft: number;
  /** 예상 보험금의 어림 범위 (CaseView.estimate.low·high — 확정이면 둘이 같다) */
  estLow: number;
  estHigh: number;
  /** '받지 못할 수도 있어요' 신호가 붙었는가 (CaseView.mayNotPay !== null) */
  mayNotPay: boolean;
  /** 실손24 로 보낼 수 없어 종이 서류를 사진으로 올려야 하는가 (CaseView.route === "paper") */
  paperRoute: boolean;
  /** 아직 없는 서류 가운데 발급 수수료가 드는 것(통원확인서·입퇴원확인서로만 채울 수 있는 요구)의 수 */
  feeDocs: number;
  /** 서류를 받으러 병원에 따로 가야 하는 횟수 — 없는 서류가 있고 병원 앱으로 받을 수 없으면 1, 아니면 0 */
  extraVisits: number;
}

export interface Priority {
  /** 클수록 먼저 (원 단위로 환산한 값을 반올림 — 음수일 수 있다) */
  score: number;
  /** 왜 이 순서인지 한두 문장 (행동 사실로만) */
  why: string;
}

/** 모의 규칙 — 가중치 (설계 가정) */
export const PRIORITY_WEIGHTS = {
  urgency: [
    { days: 30, factor: 3 },
    { days: 90, factor: 2 },
    { days: 180, factor: 1.3 },
    { days: 365, factor: 1.1 },
  ],
  mayNotPayFactor: 0.1,
  feeDocWon: 3_000,
  extraVisitWon: 5_000,
  paperWon: 2_000,
} as const;

/** 모의 규칙 — 소액 묶음: 어림의 큰 쪽이 이 금액보다 적고 기한이 넉넉한(90일 넘게 남은) 건은 같은 병원끼리 한 줄로 묶는다 */
export const SMALL_CLAIM_WON = 5_000;
/** 모의 규칙 — 이보다 적은 종이 경로 건은 '병원 갈 일 있을 때 함께'라고 말한다 */
export const TINY_CLAIM_WON = 1_000;
const BATCH_MIN_DAYS = 90;

export function urgencyOf(daysLeft: number): number {
  const d = Math.max(0, daysLeft);
  for (const u of PRIORITY_WEIGHTS.urgency) if (d <= u.days) return u.factor;
  return 1;
}

export function priorityOf(x: PriorityInput): Priority {
  const low = Math.max(0, x.estLow), high = Math.max(low, x.estHigh);
  const mid = (low + high) / 2;
  const u = urgencyOf(x.daysLeft);
  const p = x.mayNotPay ? PRIORITY_WEIGHTS.mayNotPayFactor : 1;
  const fee = Math.max(0, x.feeDocs), visits = Math.max(0, x.extraVisits);
  const effort = fee * PRIORITY_WEIGHTS.feeDocWon + visits * PRIORITY_WEIGHTS.extraVisitWon + (x.paperRoute ? PRIORITY_WEIGHTS.paperWon : 0);
  const score = Math.round(u * p * mid - effort);

  const why: string[] = [];
  const days = Math.max(0, x.daysLeft);
  if (days <= 90) why.push(days === 0 ? "오늘이 청구할 수 있는 마지막 날이에요." : `청구 기한이 ${days}일 남았어요.`);
  if (x.mayNotPay) why.push("받지 못할 수도 있는 진료라 먼저 확인할 것이 있어요.");
  else if (mid >= 100_000) why.push("받을 돈이 큰 편이에요.");
  if (high < TINY_CLAIM_WON && x.paperRoute) why.push("금액이 아주 작아 병원에 갈 일 있을 때 함께 서류를 받으면 돼요.");
  else if (high < SMALL_CLAIM_WON && days > BATCH_MIN_DAYS) why.push("금액이 작아 같은 병원 건과 한꺼번에 해도 돼요.");
  else if (fee > 0) why.push("돈을 내고 떼는 서류가 필요해요.");
  else if (visits > 0) why.push("서류를 받으러 병원에 가야 해요.");
  if (!why.length) why.push(days <= 365 ? "청구 기한이 1년 안에 끝나요." : "서류만 갖추면 바로 보낼 수 있어요.");
  return { score, why: why.slice(0, 2).join(" ") };
}

/**
 * 소액 묶음 열쇠 — 어림의 큰 쪽이 5,000원보다 적고 기한이 90일 넘게 남은 건은 같은 병원끼리 같은 열쇠('small:<병원>')를 준다.
 * 화면은 같은 열쇠의 건을 '다음에 그 병원 갈 때 한꺼번에' 한 줄로 접어 그린다. 해당 없으면 null.
 * hospitalKey 는 병원 id(없으면 병원 이름).
 */
export function batchKeyOf(x: { hospitalKey: string; estHigh: number; daysLeft: number }): string | null {
  if (!x.hospitalKey) return null;
  if (x.estHigh >= SMALL_CLAIM_WON || x.daysLeft <= BATCH_MIN_DAYS) return null;
  return `small:${x.hospitalKey}`;
}

/** 발급 수수료가 드는 서류 (통원확인서·입퇴원확인서). 처방전으로도 채울 수 있는 요구는 수수료 서류로 세지 않는다 */
const FEE_DOCS: readonly string[] = ["visit_cert", "admission_cert"];

/** CaseView(또는 그 일부)에서 priorityOf 입력을 만든다 — 본체(src/lib/claims/view.ts)와 평가(eval:gaps)가 같은 뜻으로 쓰게 */
export function priorityInputOf(c: {
  daysLeft: number;
  estimate: { low: number; high: number };
  route: string;
  missing: readonly { anyOf: readonly string[]; paperOnly?: boolean }[];
  hospital: { hasApp: boolean } | null;
  mayNotPay?: unknown;
}): PriorityInput {
  const feeDocs = c.missing.filter((m) => m.anyOf.length > 0 && m.anyOf.every((t) => FEE_DOCS.includes(t))).length;
  const needsHospital = c.missing.some((m) => c.route === "paper" || m.paperOnly);
  return {
    daysLeft: c.daysLeft,
    estLow: c.estimate.low,
    estHigh: c.estimate.high,
    mayNotPay: c.mayNotPay !== undefined && c.mayNotPay !== null && c.mayNotPay !== false,
    paperRoute: c.route === "paper",
    feeDocs,
    extraVisits: needsHospital && !c.hospital?.hasApp ? 1 : 0,
  };
}

/** 목록 정렬용 비교 — 점수 큰 순, 같으면 기한이 가까운 순 (src/lib/claims/view.ts 의 order 가 open 건에 쓴다) */
export function byPriority<T extends { priority: { score: number }; deadline: string; id: string }>(a: T, b: T): number {
  return b.priority.score - a.priority.score || a.deadline.localeCompare(b.deadline) || a.id.localeCompare(b.id);
}
