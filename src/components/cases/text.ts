/**
 * 받을 돈 화면들이 함께 쓰는 말과 작은 표시용 계산.
 * 서버·클라이언트 양쪽에서 쓰므로 서버 전용 모듈은 타입으로만 가져온다.
 */
import type { CaseView } from "@/lib/claims";
import { daysLeftText, won } from "@/lib/format";
import type { DocType, FieldKey, S24Block, SkipReason, VisitKind } from "@/lib/types";

export const KIND_LABEL: Record<VisitKind, string> = { outpatient: "외래", inpatient: "입원", pharmacy: "약국" };
export const KIND_ICON: Record<VisitKind, string> = { outpatient: "🏥", inpatient: "🛏️", pharmacy: "💊" };

/** 좁은 칸에서 범위가 숫자 가운데가 아니라 물결표 뒤에서 줄이 바뀌게 하는, 보이지 않는 줄바꿈 자리 */
const BREAK = "\u200b";

/** 금액 범위를 말로: 같으면 "약 12,000원", 다르면 "약 8,000~12,000원" */
export function rangeWon(low: number, high: number): string {
  if (high === 0) return "0원";
  return low === high ? `약 ${won(low)}` : `약 ${low.toLocaleString("ko-KR")}~${BREAK}${won(high)}`;
}

/**
 * 큰 글씨로 보여 줄 때의 짧은 범위: "약 57만~66만원". 1만원이 안 되거나 확정된 금액은 그대로 쓴다.
 * 정확한 범위는 옆에 rangeWon 으로 함께 보여 준다.
 */
export function rangeShort(low: number, high: number): string {
  if (low === high || low < 10_000) return rangeWon(low, high);
  const man = (n: number) => `${Math.round(n / 10_000).toLocaleString("ko-KR")}만`;
  return man(low) === man(high) ? `약 ${man(low)}원` : `약 ${man(low)}~${man(high)}원`;
}

/** 예상 보험금을 말로. 서류로 확정된 금액도 심사 전이라 '약'을 붙인다 */
export const estimateText = (e: { low: number; high: number }) => rangeWon(e.low, e.high);

/** 내가 내는 몫(낸 돈 − 예상 보험금)을 말로 — 계산식 한 줄에 쓴다 */
export function selfShareText(paid: number, e: { low: number; high: number }): string {
  const a = Math.max(0, paid - e.high), b = Math.max(0, paid - e.low);
  return a === b ? won(a) : `${a.toLocaleString("ko-KR")}~${BREAK}${won(b)}`;
}

/** "D-46" 꼴. 지났으면 "기한 지남" */
export function ddayLabel(daysLeft: number): string {
  if (daysLeft < 0) return "기한 지남";
  return daysLeft === 0 ? "D-day" : `D-${daysLeft}`;
}
export const ddayWords = (daysLeft: number) => (daysLeft < 0 ? "청구할 수 있는 기한이 지났어요" : daysLeftText(daysLeft));

/** 실손24 로 바로 보낼 수 없는 까닭을 짧게 */
export const BLOCK_SHORT: Record<S24Block, string> = {
  NOT_LINKED: "실손24에 연결되지 않은 병원이에요",
  LINK_IN_PROGRESS: "병원이 실손24 연결을 준비하고 있어요",
  BEFORE_LAUNCH: "전산 청구가 시작되기 전의 진료예요",
  BEFORE_LINK: "병원이 실손24에 연결되기 전의 진료예요",
  HOSPITAL_OFFLINE: "지금은 병원이 응답하지 않아요",
};

export interface RouteInfo {
  /** send 바로 보낼 수 있음 / wait 병원이 응답하지 않아 기다려야 함 / paper 서류 사진이 필요함 */
  tone: "send" | "wait" | "paper";
  icon: string;
  label: string;
  why: string;
}

type RouteInput = Pick<CaseView, "route" | "blocked" | "s24Now" | "nextAction" | "stage"> & { missingCount: number };

/** 이 건의 서류를 어떻게 구하는지 — 목록과 상세에서 같은 말을 쓴다 */
export function routeInfo(c: RouteInput): RouteInfo {
  if (c.route === "s24") {
    if (c.s24Now === "HOSPITAL_OFFLINE") {
      return { tone: "wait", icon: "⏳", label: "병원이 지금 응답하지 않아요", why: "병원 운영시간에 다시 하면 바로 보낼 수 있어요." };
    }
    if (c.s24Now) return { tone: "paper", icon: "📷", label: "서류 사진이 필요해요", why: `${BLOCK_SHORT[c.s24Now]}.` };
    if (c.missingCount > 0) {
      return { tone: "paper", icon: "📷", label: "추가 서류 사진이 필요해요", why: "영수증은 병원이 보내 주지만, 병원에서 따로 받아야 하는 서류가 있어요." };
    }
    return { tone: "send", icon: "⚡", label: "바로 보낼 수 있어요", why: "병원이 실손24로 서류를 직접 보내 줘요." };
  }
  if (c.stage === "ready" && c.missingCount === 0) {
    return { tone: "send", icon: "✅", label: "서류 준비가 끝났어요", why: "올린 서류로 바로 청구서를 만들 수 있어요." };
  }
  return {
    tone: "paper", icon: "📷", label: "서류 사진이 필요해요",
    why: c.blocked ? `${BLOCK_SHORT[c.blocked]}.` : "실손24로 조회되지 않은 진료예요.",
  };
}

/** 청구 대상이 아닌 까닭 — 목록의 접힌 구역 제목 */
export const SKIP_TITLE: Record<SkipReason, string> = {
  claimed: "이미 청구했어요",
  expired: "청구할 수 있는 기한이 지났어요",
  no_policy: "가입 전(또는 해지 뒤)의 진료예요",
  below_deductible: "내가 내는 몫보다 적어요",
  excluded_item: "보상하지 않는 항목이에요",
  rider_missing: "가입하지 않은 특약의 항목이에요",
  over_limit: "올해 한도를 다 썼어요",
  pharmacy_not_covered: "약값을 보장하지 않는 보험이에요",
};

/** 서류의 항목 이름 — 서식의 말과 쉬운 말을 함께 */
export const FIELD_LABEL: Record<FieldKey, string> = {
  patientName: "환자 이름",
  hospitalName: "병원(약국) 이름",
  periodStart: "진료 시작일",
  periodEnd: "진료 끝난 날",
  dept: "진료과",
  receiptNo: "영수증 번호",
  coveredSelf: "건강보험 진료 중 내가 낸 돈 (본인부담금)",
  coveredInsurer: "건강보험공단이 낸 돈 (공단부담금)",
  fullSelf: "전부 내가 낸 건강보험 진료 (전액본인부담)",
  noncovered: "건강보험이 안 되는 진료 (비급여)",
  totalAmount: "진료비 총액",
  patientTotal: "내가 낸 돈 합계 (환자부담 총액)",
  kcd: "병의 분류기호 (질병분류기호)",
  diagnosis: "병명",
  rxNo: "처방전 번호",
  hospitalCode: "병원 기호 (요양기관기호)",
  bizNo: "사업자등록번호",
  chartNo: "환자 등록번호",
};
/** 짧은 이름 — 그림 위 네모의 이름표처럼 자리가 좁은 곳에 */
export const FIELD_SHORT: Record<FieldKey, string> = {
  patientName: "환자", hospitalName: "병원", periodStart: "시작일", periodEnd: "끝난 날", dept: "진료과", receiptNo: "영수증 번호",
  coveredSelf: "본인부담금", coveredInsurer: "공단부담금", fullSelf: "전액본인부담", noncovered: "비급여", totalAmount: "진료비 총액",
  patientTotal: "낸 돈 합계", kcd: "분류기호", diagnosis: "병명", rxNo: "처방전 번호", hospitalCode: "병원 기호", bizNo: "사업자번호", chartNo: "등록번호",
};

export const MONEY_FIELDS: readonly FieldKey[] = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"];
export const DATE_FIELDS: readonly FieldKey[] = ["periodStart", "periodEnd"];
/** 읽은 값을 보여 주는 순서: 누구 · 어디 · 언제 · 얼마 · 그 밖의 번호 */
export const FIELD_ORDER: readonly FieldKey[] = [
  "patientName", "hospitalName", "periodStart", "periodEnd", "dept", "kcd", "diagnosis",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal",
  "receiptNo", "rxNo", "hospitalCode", "bizNo", "chartNo",
];

/** 서류를 어디서 받는지 */
export const DOC_WHERE: Record<DocType, string> = {
  receipt: "병원 원무과(수납 창구)에서 받아요. 진료받은 날이 지났어도 다시 떼 줘요.",
  simple_receipt: "의원 수납 창구에서 받아요.",
  pharmacy_receipt: "약을 지은 약국에서 받아요.",
  detail: "병원 원무과에서 '진료비 세부내역서'를 달라고 하면 돼요. 보통 무료예요.",
  prescription: "진료받은 날 받은 처방전(환자보관용)이에요. 없으면 병원에서 다시 받을 수 있어요.",
  admission_cert: "병원 원무과에서 받아요. 발급 수수료(보통 3,000원 안팎)가 들 수 있어요.",
  visit_cert: "병원 원무과에서 받아요. 발급 수수료(보통 3,000원 안팎)가 들 수 있어요.",
  card_slip: "카드 전표는 청구에 쓸 수 없어요.",
};

export const SOURCE_LABEL: Record<"s24" | "app" | "photo", string> = { s24: "실손24 전송", app: "병원 앱", photo: "찍은 사진" };

/**
 * 본체가 만든 문장의 "서류은(는)" · "서류이(가)" 같은 조사를 앞말의 받침에 맞춰 고른다 (표시용 다듬기).
 * 괄호 같은 기호는 건너뛰고 바로 앞의 한글을 본다.
 */
export function fixJosa(text: string): string {
  return text.replace(/(은\(는\)|이\(가\)|을\(를\)|과\(와\)|으로\(로\))/g, (m: string, _g: string, at: number) => {
    let i = at - 1;
    while (i >= 0 && !/[가-힣]/.test(text[i])) i--;
    if (i < 0) return m;
    const jong = (text.charCodeAt(i) - 0xac00) % 28;
    const has = jong !== 0;
    switch (m) {
      case "은(는)": return has ? "은" : "는";
      case "이(가)": return has ? "이" : "가";
      case "을(를)": return has ? "을" : "를";
      case "과(와)": return has ? "과" : "와";
      default: return has && jong !== 8 ? "으로" : "로";
    }
  });
}

/** 쓸 수 없는 서류의 사유를 보고 '이렇게 하세요'를 덧붙인다 */
export function nextStepFor(issue: string): string {
  if (issue.includes("다른 분의 서류")) return "본인 이름이 적힌 서류를 올려 주세요. 가족의 서류는 그 가족의 화면에서 올려야 해요.";
  if (issue.includes("이미 올린 서류") || issue.includes("다시 올리지 않아도")) return "다시 올리지 않아도 돼요. '받을 돈' 목록에서 그 진료를 확인해 보세요.";
  if (issue.includes("카드 전표")) return "병원 수납 창구에서 '진료비 계산서·영수증'을 달라고 하세요. 전화로 미리 말해 두면 빨라요.";
  if (issue.includes("이미 청구")) return "'청구 내역'에서 진행 상황을 볼 수 있어요.";
  if (issue.includes("기한")) return "아쉽지만 이 진료는 청구할 수 없어요. 다른 진료를 확인해 보세요.";
  if (issue.includes("지운 서류") || issue.includes("새로 올린 서류")) return "";
  return "밝은 곳에서 서류 전체가 화면에 들어오게, 글자가 또렷하게 다시 찍어 주세요. 구겨진 곳은 펴 주세요.";
}

/** 검산·확인 결과를 쉬운 말로. 모르는 검사는 본체가 준 이름을 그대로 쓴다 */
export function checkText(c: { id: string; label: string; ok: boolean; detail: string }): string {
  const ok: Record<string, string> = {
    sum_total: "금액 네 가지를 더하면 진료비 총액과 같아요",
    sum_patient: "내가 낸 돈 세 가지를 더하면 낸 돈 합계와 같아요",
    rows_sum: "세부내역 줄을 모두 더하면 아래 합계와 같아요",
    row_split: "세부내역의 줄마다 금액이 맞아요",
    period_order: "진료 날짜의 앞뒤가 맞아요",
    identity: "서류의 환자 이름이 본인과 같아요",
    hospital: "어느 병원의 서류인지 찾았어요",
    quality: "사진이 또렷해요",
    repair: "잘못 읽힌 숫자를 합계로 바로잡았어요",
  };
  const bad: Record<string, string> = {
    sum_total: "금액 네 가지를 더한 값이 진료비 총액과 달라요",
    sum_patient: "내가 낸 돈을 더한 값이 낸 돈 합계와 달라요",
    rows_sum: "세부내역 줄을 더한 값이 아래 합계와 달라요",
    row_split: "세부내역에 금액이 맞지 않는 줄이 있어요",
    period_order: "진료 날짜의 앞뒤가 맞지 않아요",
    identity: "환자 이름을 확인해야 해요",
    hospital: "어느 병원의 서류인지 찾지 못했어요",
    quality: "사진이 또렷하지 않아요",
    totals_row: "금액 표의 합계 줄을 찾지 못했어요",
    columns: "금액이 어느 칸인지 확실하지 않아요",
    table: "세부내역 표를 찾지 못했어요",
    kind: "외래인지 입원인지 확실하지 않아요",
    drugs: "처방한 약의 표를 읽지 못했어요",
  };
  return (c.ok ? ok[c.id] : bad[c.id]) ?? c.label;
}

/** 목록의 카드 한 장에 필요한 것만 추린 모양 (클라이언트로 넘기는 양을 줄인다) */
export interface CardData {
  id: string;
  hospitalName: string;
  date: string;
  endDate: string;
  kind: VisitKind;
  dept: string | null;
  paid: number;
  low: number;
  high: number;
  exact: boolean;
  deadline: string;
  daysLeft: number;
  urgent: boolean;
  riskGrade: "high" | "medium" | "low";
  route: RouteInfo;
  nextAction: CaseView["nextAction"];
  stage: CaseView["stage"];
  missing: string[];
  groupKey: string;
  claimId: string | null;
}

export function toCard(c: CaseView): CardData {
  return {
    id: c.id, hospitalName: c.hospitalName, date: c.date, endDate: c.endDate, kind: c.kind, dept: c.dept, paid: c.paid,
    low: c.estimate.low, high: c.estimate.high, exact: c.estimate.exact,
    deadline: c.deadline, daysLeft: c.daysLeft, urgent: c.urgent, riskGrade: c.risk.grade,
    route: routeInfo({ ...c, missingCount: c.missing.length }),
    nextAction: c.nextAction, stage: c.stage, missing: [...new Set(c.missing.map((m) => m.label))],
    groupKey: c.groupKey, claimId: c.claimId,
  };
}

/** 진료 기간을 말로: 하루면 그날, 입원이면 "…부터 …까지" */
export function periodText(date: string, endDate: string, fmt: (iso: string) => string): string {
  return endDate && endDate !== date ? `${fmt(date)} ~ ${fmt(endDate)}` : fmt(date);
}
