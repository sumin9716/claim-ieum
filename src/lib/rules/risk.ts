/**
 * 위험도 — "이 진료 건이 끝내 청구되지 않을 위험"을 0~100 으로 매긴다. 순수 함수.
 *
 * ※ 가중치는 실증값이 아니라 설계 가정이다. 청구 포기 설문(소액이라서·서류 때문에 다시 병원에 갈 시간이 없어서·
 *   귀찮아서가 주된 사유, 포기 건 대부분이 30만원 이하 — research_gap.md, 원문 미검증)의 순서를 흉내 내어
 *   점수를 나눈 것일 뿐, 이 점수가 실제 미청구 확률을 뜻하지는 않는다.
 *
 * 구성 (합 100):
 *   A. 기한 임박        최대 35 — 남은 날 30일 이하 35 / 90일 이하 28 / 180일 이하 18 / 365일 이하 8
 *   B. 포기 가능성      최대 40 — 소액(3만원 미만 10 / 10만원 미만 7 / 30만원 미만 4)
 *                              + 종이 서류를 받아 와야 함 10 + 영수증 말고 서류가 더 필요함 5 + 돈 내고 떼는 서류 3
 *                              + 만 75세 이상 6(65~74세 3) + 연결된 가족 없음 4 + 청구해 본 적 없음 2
 *   C. 손실 크기        최대 25 — 예상 보험금 30만원 이상 25 / 10만원 이상 18 / 3만원 이상 10 / 그 미만 4
 *
 * 소액일수록 포기하기 쉽고(B) 클수록 잃는 돈이 크다(C). 두 효과가 반대라, 금액 구간의 경계를 맞춰
 * 다른 조건이 같을 때 금액이 커지면 점수가 줄지 않게 했다(3만원 미만 14 → 10만원 미만 17 → 30만원 미만 22 → 25).
 */

export interface RiskInput {
  /** 청구 기한까지 남은 날 (deadline.daysLeft) */
  daysLeft: number;
  /** 예상 보험금. 범위만 알면 Estimate.amount(작은 쪽) */
  amount: number;
  /** 실손24 로 보낼 수 없어 병원에서 종이 서류를 받아 사진으로 올려야 하는 건 (route === "paper") */
  paperRoute: boolean;
  /** 영수증 말고 처방전·진단명 확인 서류 등이 더 필요함 */
  extraDocs: boolean;
  /** 발급 수수료가 드는 서류(통원확인서·입퇴원확인서)가 필요함 */
  paidDoc?: boolean;
  /** 계약자의 만 나이 */
  age: number;
  /** 연결돼 청구를 도울 가족이 있음 */
  hasFamily: boolean;
  /** 이 서비스로 청구해 본 적이 있음 (모르면 생략 — 감점도 가점도 하지 않는다) */
  everClaimed?: boolean;
}

export type RiskGrade = "high" | "medium" | "low";

export interface Risk {
  /** 0~100 */
  score: number;
  /** high 70 이상 / medium 40~69 / low 39 이하 */
  grade: RiskGrade;
  /** 점수가 붙은 까닭 — 큰 것부터 */
  reasons: string[];
  parts: { deadline: number; abandon: number; loss: number };
}

export const RISK_HIGH = 70;
export const RISK_MEDIUM = 40;

export const riskGrade = (score: number): RiskGrade => (score >= RISK_HIGH ? "high" : score >= RISK_MEDIUM ? "medium" : "low");

export const RISK_GRADE_LABEL: Record<RiskGrade, string> = { high: "높음", medium: "보통", low: "낮음" };

export function riskScore(input: RiskInput): Risk {
  const hits: { points: number; text: string }[] = [];
  const add = (points: number, text: string) => { hits.push({ points, text }); return points; };
  const amount = Math.max(0, input.amount);
  // 기한이 이미 지난 건은 청구 대상이 아니지만, 넘어오면 '오늘이 마지막 날'과 같게 본다
  const days = Math.max(0, input.daysLeft);

  // A. 기한 임박
  let deadline = 0;
  if (days <= 30) deadline = add(35, days === 0 ? "오늘이 청구할 수 있는 마지막 날이에요." : `청구 기한이 ${days}일밖에 남지 않았어요.`);
  else if (days <= 90) deadline = add(28, `청구 기한이 ${days}일 남았어요. 석 달 안에 끝나요.`);
  else if (days <= 180) deadline = add(18, "청구 기한이 반년 안에 끝나요.");
  else if (days <= 365) deadline = add(8, "청구 기한이 1년 안에 끝나요.");

  // B. 포기 가능성
  let abandon = 0;
  if (amount < 30_000) abandon += add(10, "금액이 적어서 그냥 넘기기 쉬워요.");
  else if (amount < 100_000) abandon += add(7, "금액이 크지 않아 미루기 쉬워요.");
  // 설계 가정을 사실처럼 말하지 않는다 — 근거로 삼은 설문은 원문을 확인하지 못했다 (v3 검토 fidelity-7)
  else if (amount < 300_000) abandon += add(4, "금액이 아주 크지는 않아 미루기 쉬워요.");
  if (input.paperRoute) abandon += add(10, "병원에서 종이 서류를 받아 사진으로 올려야 해요.");
  if (input.extraDocs) abandon += add(5, "영수증 말고도 서류가 더 필요해요.");
  if (input.paidDoc) abandon += add(3, "돈을 내고 떼야 하는 서류가 있어요.");
  if (input.age >= 75) abandon += add(6, "만 75세 이상이라 혼자 청구하기 어려울 수 있어요.");
  else if (input.age >= 65) abandon += add(3, "만 65세 이상이라 앱으로 청구하기 번거로울 수 있어요.");
  if (!input.hasFamily) abandon += add(4, "청구를 도와줄 가족이 연결돼 있지 않아요.");
  if (input.everClaimed === false) abandon += add(2, "아직 청구해 본 적이 없어요.");
  abandon = Math.min(40, abandon);

  // C. 손실 크기
  let loss: number;
  if (amount >= 300_000) loss = add(25, "받을 수 있는 돈이 30만원이 넘어요.");
  else if (amount >= 100_000) loss = add(18, "받을 수 있는 돈이 10만원이 넘어요.");
  else if (amount >= 30_000) loss = add(10, "받을 수 있는 돈이 3만원이 넘어요.");
  else loss = 4;

  const score = Math.max(0, Math.min(100, deadline + abandon + loss));
  return {
    score,
    grade: riskGrade(score),
    reasons: hits.sort((a, b) => b.points - a.points).map((h) => h.text),
    parts: { deadline, abandon, loss },
  };
}
