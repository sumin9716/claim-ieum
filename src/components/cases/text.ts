/**
 * 받을 돈 화면들이 함께 쓰는 말과 작은 표시용 계산.
 * 서버·클라이언트 양쪽에서 쓰므로 서버 전용 모듈은 타입으로만 가져온다.
 */
import type { CaseView } from "@/lib/claims";
import { daysLeftText, isUpTo, josa, koDate, upToText, won } from "@/lib/format";
import type { DocType, FieldKey, S24Block, SkipReason, VisitKind } from "@/lib/types";

export const KIND_LABEL: Record<VisitKind, string> = { outpatient: "외래", inpatient: "입원", pharmacy: "약국" };
export const KIND_ICON: Record<VisitKind, string> = { outpatient: "🏥", inpatient: "🛏️", pharmacy: "💊" };

/** 좁은 칸에서 범위가 숫자 가운데가 아니라 물결표 뒤에서 줄이 바뀌게 하는, 보이지 않는 줄바꿈 자리 */
const BREAK = "\u200b";

/**
 * 금액 범위를 말로: 같으면 "약 12,000원", 다르면 "약 8,000~12,000원".
 * 작은 쪽이 0원이면 "많게는 12,000원까지" — '약 0~12,000원'은 0원을 받을 것처럼 읽힌다 (v3 3차 검토 R3-8).
 * 그 말은 서버와 같은 @/lib/format 의 upToText 를 쓴다 (4차 R4-3). 좁은 칸용 줄바꿈 자리와 '약 8,000~12,000원' 꼴만 이 화면의 것이다
 */
export function rangeWon(low: number, high: number): string {
  if (high === 0) return "0원";
  if (isUpTo(low, high)) return upToText(high);
  return low === high ? `약 ${won(low)}` : `약 ${low.toLocaleString("ko-KR")}~${BREAK}${won(high)}`;
}
/** 범위 + '이에요/예요' (문장 끝에 쓴다) */
export const rangeWonIs = (low: number, high: number) => josa(rangeWon(low, high), "이에요/예요");
export { ieyo } from "@/components/flow/text";
export { UPTO_HINT, isUpTo } from "@/lib/format";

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
/** 예상 보험금 + '이에요/예요' */
export const estimateIs = (e: { low: number; high: number }) => rangeWonIs(e.low, e.high);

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
  // (6차 A18) 5세대 계약은 조용히 빠지지 않게 '아직 계산하지 않아요 — 보험사 확인'. 다른 곳 청구는 본인(또는 작성 허락 가족)의 표시
  plan_not_modeled: "5세대 계약은 아직 계산하지 않아요 — 보험사 확인",
  claimed_elsewhere: "이미 다른 곳에서 청구했어요",
};

/**
 * (6차 A06) 실손24 연계율 — docs/SOURCES.md 1절의 확인된 최신 수치만(검색 요약, 원문 대조 전). 다른 수치(누적 청구 건수 등)는 쓰지 않는다
 */
export const S24_LINK_RATE = "실손24에 연결된 병원·약국은 2026년 11월 18일 기준 약 절반(54.2%)이에요(보도 요약).";

/**
 * (6차 A06) 왜 병원 창구에서 서류를 받아야 하는지 한 줄 — 창구 카드 아래에 쓴다.
 * 실손24 로 보내는 건이면 병원이 보내지 않는 추가 서류라서, 종이 경로면 그 까닭(연결 안 됨 · 시행 전 · 연결 전 · 준비 중)
 */
export function counterRouteLine(c: Pick<CaseView, "route" | "blocked" | "s24Now">): string | null {
  if (c.route === "s24" && !c.s24Now) return "이 서류는 병원이 실손24로 보내 주지 않아서 창구에서 직접 받아야 해요.";
  const why = c.route === "s24" ? c.s24Now : c.blocked;
  if (!why || why === "HOSPITAL_OFFLINE") return null;
  if (why === "NOT_LINKED") return `이 병원은 실손24에 연결되지 않아 서류를 창구에서 직접 받아야 해요. ${S24_LINK_RATE}`;
  return `${BLOCK_SHORT[why]} — 그래서 서류를 창구에서 직접 받아야 해요.`;
}

/** (6차 A18) 입원 건의 기한 라벨 — 퇴원일부터 센 것은 모의 규칙이다 (docs/SOURCES.md 3절) */
export const INPATIENT_DEADLINE = "기한은 퇴원한 날로 셌어요 — 모의 규칙, 보험사 확인 필요";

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
  // 발급 수수료 금액은 확인하지 못한 수치라 쓰지 않는다 (docs/SOURCES.md 4절 — 기억 기반·미확인, 6차 A18)
  admission_cert: "병원 원무과에서 받아요. 발급 수수료가 들 수 있어요(병원마다 달라요).",
  visit_cert: "병원 원무과에서 받아요. 발급 수수료가 들 수 있어요(병원마다 달라요).",
  card_slip: "카드 전표는 청구에 쓸 수 없어요.",
};

export const SOURCE_LABEL: Record<"s24" | "app" | "photo", string> = { s24: "실손24 전송", app: "병원 앱", photo: "찍은 사진" };

/**
 * 본체가 만든 문장의 "서류은(는)" · "서류이(가)" 같은 조사를 앞말의 받침에 맞춰 고른다 (표시용 다듬기).
 * 본체(lib/format)의 것과 규칙이 같아 한 벌만 둔다 — lib/format 은 서버 전용 모듈을 끌어오지 않는다.
 */
export { fixJosa } from "@/lib/format";

/** 쓸 수 없는 서류의 사유를 보고 '이렇게 하세요'를 덧붙인다 */
export function nextStepFor(issue: string): string {
  if (issue.includes("다른 분의 서류")) return "본인 이름이 적힌 서류를 올려 주세요. 가족의 서류는 그 가족의 화면에서 올려야 해요.";
  // 먼저 올린 서류가 아직 어느 진료에도 붙지 못했을 수도 있다 — 그 서류는 '받을 돈' 목록에 없다 (v3 5차 검토 D5-1)
  if (issue.includes("이미 올린 서류") || issue.includes("다시 올리지 않아도")) {
    return "다시 올리지 않아도 돼요. '받을 돈' 목록에서 그 진료를 확인해 보세요. 목록에 없으면 '목록에 없는 진료 올리기' 화면의 '확인을 기다리는 서류'에 있어요.";
  }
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
    rows_sum: "세부내역서 줄을 모두 더하면 아래 합계와 같아요",
    row_split: "세부내역서의 줄마다 금액이 맞아요",
    period_order: "진료 날짜의 앞뒤가 맞아요",
    identity: "서류의 환자 이름이 본인과 같아요",
    hospital: "어느 병원의 서류인지 찾았어요",
    quality: "사진이 또렷해요",
    repair: "잘못 읽힌 숫자를 합계로 바로잡았어요",
    paid_match: "찾을 때의 금액과 다른 까닭을 확인했어요",
    confirm_by: "사람이 한 번 눌러 확인했어요",
    id_edit: "사람이 고친 병원 정보가 등록된 병원과 맞아요",
  };
  const bad: Record<string, string> = {
    sum_total: "금액 네 가지를 더한 값이 진료비 총액과 달라요",
    sum_patient: "내가 낸 돈을 더한 값이 낸 돈 합계와 달라요",
    rows_sum: "세부내역서 줄을 더한 값이 아래 합계와 달라요",
    row_split: "세부내역서에 금액이 맞지 않는 줄이 있어요",
    period_order: "진료 날짜의 앞뒤가 맞지 않아요",
    identity: "환자 이름을 확인해야 해요",
    hospital: "어느 병원의 서류인지 찾지 못했어요",
    quality: "사진이 또렷하지 않아요",
    totals_row: "금액 표의 합계 줄을 찾지 못했어요",
    columns: "금액이 어느 칸인지 확실하지 않아요",
    table: "세부내역서 표를 찾지 못했어요",
    kind: "외래인지 입원인지 확실하지 않아요",
    drugs: "처방한 약의 표를 읽지 못했어요",
  };
  return docTerm((c.ok ? ok[c.id] : bad[c.id]) ?? c.label);
}

/**
 * (6차 A06) 서류 이름은 '진료비 세부내역서' 하나로 보인다 — 본체·판독이 준 글('세부산정내역' · '세부내역 줄')도 화면에 그릴 때 이 이름으로 맞춘다.
 * 판독 사유의 원문(lib/ocr)과 그 시험은 그대로 두고 화면 글만 다듬는다 (병원 창구에서 쓰는 말)
 */
export function docTerm(text: string): string {
  return text
    .replace(/진료비\s*세부산정내역서?/g, "진료비 세부내역서")
    .replace(/세부산정내역서?/g, "세부내역서")
    .replace(/세부내역(?!서)/g, "세부내역서");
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
  /** (6차) 혼자 보내면 0원이고 같은 날 짝 건을 지금 함께 담을 수 없는 까닭 — 있으면 '바로 보낼 수 있는 건'에서 뺀다 (CaseView.waitMate) */
  waitMate: string | null;
  /** (6차 A02) 받지 못할 수도 있는 건의 까닭과 먼저 물어볼 말 (CaseView.mayNotPay) */
  mayNotPay: { why: string; askFirst: string | null } | null;
  /** (6차 A08) 목록에서 이 자리에 있는 까닭 (CaseView.priority.why) */
  priorityWhy: string;
  /** (6차 A08) 소액 묶음 열쇠 'small:<병원 id>' (CaseView.batchKey) */
  batchKey: string | null;
  /** (6차 A10) 이상 신호 — 화면은 글자 그대로 보인다 (CaseView.anomaly) */
  anomaly: { why: string; mateId: string | null; inTotal: boolean } | null;
  /** (6차 검증 ADV-01) 사람이 고친 병원 이름(등록 기관에 풀리지 않음) — 이름 옆에 '(직접 고친 이름 — 확인 전)' (CaseView.nameEdited) */
  nameEdited: boolean;
}

/** (6차 검증 ADV-02) 같은 진료로 보이는 짝 가운데 받을 돈에 세지 않는 쪽(중복 의심) — 본체 view.isSuspect 와 같은 판단 */
export const suspectOf = (c: { anomaly?: { inTotal: boolean } | null }) => !!c.anomaly && !c.anomaly.inTotal;

/**
 * '바로 보낼 수 있는 건'인가: 청구서를 만들 수 있고, 같은 날 짝 건을 기다리지 않는다 (6차 — 5차 남은 한계).
 * (6차 검증 ADV-02) 중복 의심 건도 아니다 — 미리 고르기·'모두 고르기'에서 빠지고, '확인해 주세요'를 거쳐 따로 청구한다
 */
export const canSendNow = (c: Pick<CaseView, "nextAction" | "waitMate"> & { anomaly?: { inTotal: boolean } | null }) =>
  c.nextAction === "send" && !c.waitMate && !suspectOf(c);

/** (6차 검증 ADV-01) 사람이 고친 병원 이름 옆에 붙이는 말 — 이름은 글자 그대로(링크로 만들지 않고) 보인다 */
export const EDITED_NAME_TAG = "직접 고친 이름 — 확인 전";
/** 화면·읽어 주기에 쓰는 병원 이름: 사람이 고친 이름이면 '(직접 고친 이름 — 확인 전)'을 붙인다 */
export const shownName = (c: { hospitalName: string; nameEdited?: boolean }) => (c.nameEdited ? `${c.hospitalName} (${EDITED_NAME_TAG})` : c.hospitalName);

export function toCard(c: CaseView): CardData {
  return {
    id: c.id, hospitalName: c.hospitalName, date: c.date, endDate: c.endDate, kind: c.kind, dept: c.dept, paid: c.paid,
    low: c.estimate.low, high: c.estimate.high, exact: c.estimate.exact,
    deadline: c.deadline, daysLeft: c.daysLeft, urgent: c.urgent, riskGrade: c.risk.grade,
    route: routeInfo({ ...c, missingCount: c.missing.length }),
    nextAction: c.nextAction, stage: c.stage, missing: [...new Set(c.missing.map((m) => m.label))],
    groupKey: c.groupKey, claimId: c.claimId,
    waitMate: c.waitMate ?? null,
    mayNotPay: c.mayNotPay ? { why: c.mayNotPay.why, askFirst: c.mayNotPay.askFirst } : null,
    priorityWhy: c.priority?.why ?? "",
    batchKey: c.batchKey ?? null,
    anomaly: c.anomaly ? { why: c.anomaly.why, mateId: c.anomaly.mateId, inTotal: c.anomaly.inTotal } : null,
    nameEdited: !!c.nameEdited,
  };
}

// ───────────────────────── 지금 할 일 하나 (6차 A03) ─────────────────────────

/** 받지 못할 수도 있는 건의 제목 (6차 A02 — 목록에서 숨기지 않는다) */
export const MAY_NOT_PAY_TITLE = "받지 못할 수도 있어요";
/** 받지 못할 수도 있는 건의 한 줄 할 일 */
export const ASK_FIRST_LINE = "서류를 떼기 전에 먼저 병원에 물어보세요";

/**
 * 건 하나의 '지금 할 일'을 한 문장과 단추 하나로 (목록 카드·건 화면·처음 화면이 같은 말을 쓴다).
 *   tone: 단추의 무게 — send(청구서) · docs(서류) · ask(먼저 물어보기) · mate(짝 건) · review(읽은 값 확인) · wait(병원 응답 없음)
 *   doing: 할 일 한 문장 ('다음 할 일: …' 로 읽어 줄 때도 쓴다)
 *   label/href: 단추. canDraft 가 아니면(보기만) 단추 대신 '보기' 글
 */
export interface NextStep {
  tone: "send" | "docs" | "ask" | "mate" | "review" | "wait";
  title: string;
  doing: string;
  /** 처음 화면처럼 자리가 좁은 곳의 짧은 할 일 (서류 이름을 늘어놓지 않는다) */
  brief: string;
  label: string;
  href: string;
}

type StepInput = Pick<CaseView, "id" | "nextAction" | "waitMate" | "mayNotPay" | "missing" | "route" | "s24Now" | "hospitalName">
  & { readyMates?: readonly { id: string }[]; counterDocs?: readonly { label: string }[]; anomaly?: { inTotal: boolean } | null };

export function nextStepOf(c: StepInput, canDraft: boolean): NextStep {
  const offline = c.s24Now === "HOSPITAL_OFFLINE";
  // (6차 검증 ADV-02) 같은 진료로 보이는 건이 하나 더 있다 — 먼저 확인하고, 다른 진료가 맞으면 이 건만 따로 청구서를 준비한다
  if (c.nextAction === "send" && suspectOf(c)) {
    const doing = "같은 진료가 두 번 잡혔는지 먼저 확인하기";
    return {
      tone: "review", title: "🔎 같은 진료로 보이는 건이 있어요", doing, brief: doing,
      label: canDraft ? "확인했어요 — 이 건만 따로 청구서 준비하기" : "보기", href: canDraft ? `/claim?cases=${c.id}` : `/gaps/${c.id}`,
    };
  }
  if (c.nextAction === "send" && c.waitMate) {
    const doing = "같은 날 다른 건의 서류를 먼저 챙기기";
    return { tone: "mate", title: "🔗 같은 날 다른 건과 함께 보내야 해요", doing, brief: doing, label: "함께 보낼 건 보기", href: `/gaps/${c.id}` };
  }
  if (c.nextAction === "send") {
    const mates = c.readyMates ?? [];
    const prep = offline ? "청구서 미리 준비하기" : "청구서 준비하기";
    return {
      tone: offline ? "wait" : "send",
      title: offline ? "⏳ 병원이 지금 응답하지 않아요" : "✅ 청구서를 준비할 수 있어요",
      doing: offline ? "청구서를 미리 준비해 두기" : "청구서를 준비해 보내기",
      brief: offline ? "청구서를 미리 준비해 두기" : "청구서를 준비해 보내기",
      label: mates.length > 0 ? `같은 날 ${mates.length + 1}건 함께 ${prep}` : prep,
      href: `/claim?cases=${[c.id, ...mates.map((m) => m.id)].join(",")}`,
    };
  }
  if (c.nextAction === "review") {
    return { tone: "review", title: "⚠ 읽은 값을 확인해 주세요", doing: "올린 서류의 읽은 값 확인하기", brief: "읽은 값 확인하기", label: "읽은 값 확인하러 가기", href: `/gaps/${c.id}#review` };
  }
  if (c.mayNotPay) {
    return {
      tone: "ask", title: `⚠ ${MAY_NOT_PAY_TITLE}`,
      doing: c.mayNotPay.askFirst ? `${ASK_FIRST_LINE}` : "보상받을 수 있는 진료였는지 확인하기",
      brief: "서류를 떼기 전에 병원에 먼저 물어보기",
      label: "무엇을 물어볼지 보기", href: `/gaps/${c.id}#ask`,
    };
  }
  const need = c.missing[0]?.label;
  const paper = c.route === "paper" || !!c.s24Now;
  // 창구에서 처음부터 달라고 할 서류가 여럿이면 한꺼번에 말한다 — 영수증을 읽은 뒤 병원에 또 가지 않게 (6차 A06 · S4)
  const counter = (c.counterDocs ?? []).map((d) => d.label);
  const docs = counter.length > 1 ? counter.join(", ") : need;
  return {
    tone: "docs", title: "📷 서류가 더 필요해요",
    doing: docs ? `${paper ? "병원 창구에서 " : ""}${docs}${josaOf(docs, "을", "를")} 받아 사진으로 올리기` : "서류를 사진으로 올리기",
    brief: paper ? `병원에서 서류${counter.length > 1 ? ` ${counter.length}가지` : ""}를 받아 사진으로 올리기` : "병원에서 따로 받는 서류를 사진으로 올리기",
    label: canDraft ? "서류 올리러 가기" : "필요한 서류 보기",
    href: `/gaps/${c.id}#upload`,
  };
}

/** 받침에 맞는 조사 (text.ts 안에서만 쓰는 작은 도우미 — 괄호로 끝나는 서류 이름도 앞 한글을 본다) */
function josaOf(word: string, withJong: string, without: string): string {
  const m = /[가-힣](?=[^가-힣]*$)/.exec(word.replace(/\([^)]*\)\s*$/, ""));
  if (!m) return withJong;
  return (m[0].charCodeAt(0) - 0xac00) % 28 ? withJong : without;
}

/** 남은 날을 읽어 줄 말로: '46일 남았어요' · '약 2년 5달 남았어요' · '오늘까지예요' (화면의 '46일 남음'을 말로 — 6차 A03 S9) */
export function daysLeftSay(daysLeft: number): string {
  if (daysLeft < 0) return "청구할 수 있는 기한이 지났어요";
  return daysLeftText(daysLeft).replace(/^오늘까지$/, "오늘까지예요").replace(/ 남음$/, " 남았어요");
}

/**
 * '다시 찾기' 결과 한 줄 (6차 A03 DEMO-2). found 는 청구할 수 있는 새 건, created 는 이번에 새로 만든 건 전체
 * (공제 미만·이미 청구한 진료 포함) — 새 진료를 찾았는데 받을 보험금이 없으면 '달라진 것이 없어요'라고 하지 않는다.
 */
export function findAgainText(r: { found: number; created: number; upgraded: number }): string {
  const none = Math.max(0, r.created - r.found);
  const parts: string[] = [];
  if (r.found > 0) parts.push(`이번에 새로 찾은 건은 ${r.found}건이에요.`);
  if (none > 0) {
    parts.push(`${r.found > 0 ? "그 밖에 " : ""}새 진료 ${none}건을 찾았지만 받을 보험금이 없어요 — 내가 내는 몫보다 적거나 이미 청구한 진료예요. 받을 돈 목록 아래 ‘청구 대상이 아닌 진료’에서 볼 수 있어요.`);
  }
  if (!parts.length) parts.push("지난번과 달라진 것은 없어요.");
  if (r.upgraded > 0) parts.push(`${r.upgraded}건은 이제 병원이 서류를 바로 보내 줄 수 있어요.`);
  return parts.join(" ");
}

/** 진료 기간을 말로: 하루면 그날, 입원이면 "…부터 …까지" */
export function periodText(date: string, endDate: string, fmt: (iso: string) => string): string {
  return endDate && endDate !== date ? `${fmt(date)} ~ ${fmt(endDate)}` : fmt(date);
}

// ───────────────────────── 어림·기한·보험 문구 (v3 검토 fidelity-3·5·10·13, ux-10) ─────────────────────────

/** 서류를 읽기 전의 금액에 붙이는 단서 — 찾기 결과·읽어 주기·첫 화면이 같은 말을 쓴다 */
export const ESTIMATE_CAVEAT = "서류를 읽기 전의 어림이라 서류와 심사에 따라 달라질 수 있어요.";

/** 어림(exact=false)인 금액이 가진 덧정보 — 본체(claims/board · rules)가 채운다. 서버 전용 모듈을 끌어오지 않으려고 모양만 적는다 */
export type RoughInfo = {
  exact: boolean;
  /** own_docs: 이 건의 서류를 아직 읽지 않음 / group_partner: 공제를 함께 나누는 같은 날 다른 건의 서류를 기다림 (R2-13) */
  /** held: 영수증 금액을 사람이 고쳐 찾을 때의 낸 돈과 달라 보험사 담당자가 병원 기록으로 정한다 — 그 전까지 찾을 때의 낸 돈으로 어림 (R4-6) */
  roughReason?: "own_docs" | "group_partner" | "held";
  waitingFor?: readonly { caseId: string; hospitalName: string; date: string }[];
  /** 범위의 근거 (rules.RoughEstimate.basis — 카드 결제만 / 실손24 조회 / 급여·비급여 나눔). 건 계산이 그대로 넘긴다 (R2-11) */
  basis?: { source: string; text: string };
};
const waitsPartner = (e: RoughInfo) => !e.exact && e.roughReason === "group_partner";
const isHeld = (e: RoughInfo) => !e.exact && e.roughReason === "held";

/**
 * 고친 금액 때문에 담당자 확인으로 가는 건의 어림 까닭 — 본체(claims/board)의 estimate.notes 첫 줄과 같은 말 (v3 4차 검토 R4-6).
 * 이 건은 서류를 다 읽었으니 '서류를 읽기 전'·'서류를 읽으면 정확해져요'라고 하지 않는다. 담당자 확인은 가상 우체국보험 규칙이라 '모의'
 */
export const HELD_WHY = "고친 영수증 금액은 보험사 담당자가 병원 기록으로 확인해 정해요(모의). 그 전까지는 찾을 때의 낸 돈으로 어림한 금액이에요.";
/** 받을 돈 덧말에서 held 건을 세는 말 — 본체 claims.estimateNoteText 와 같은 말 */
const HELD_COUNT = (n: number) => `${n}건은 고친 금액이라 보험사 담당자가 정할 때까지 찾을 때의 낸 돈으로 어림한 금액`;

/**
 * 받을 돈 합계 아래의 덧말. 몇 건은 서류로 확인했는데도 '서류를 읽기 전의 어림'이라고만 하면
 * 올린 서류가 소용없었던 것처럼 보인다 (v3 검토 ux-10) — 확인한 건수를 함께 말한다. 모두 확인했으면 null.
 * 서류는 다 읽었지만 같은 날 짝 건(약국 등)의 서류를 기다리는 어림은 '서류를 읽기 전'으로 세지 않는다 (v3 2차 검토 R2-13) —
 * 그런 건이 있을 때의 문장은 본체의 claims.estimateNoteText 와 같다.
 */
export function estimateNote(open: readonly { estimate: RoughInfo }[]): string | null {
  const n = open.length;
  const done = open.filter((c) => c.estimate.exact).length;
  if (n === 0 || done === n) return null;
  const partner = open.filter((c) => waitsPartner(c.estimate)).length;
  const held = open.filter((c) => isHeld(c.estimate)).length;
  const before = n - done - partner - held;
  if (held > 0) {
    // 고친 금액(held)은 '서류를 읽기 전'으로 세지 않는다 — 문장은 본체의 claims.estimateNoteText 와 같다 (R4-6)
    if (held === n) return HELD_WHY;
    const parts = [
      done > 0 ? `${done}건은 서류로 확인한 금액` : "",
      before > 0 ? `${before}건은 서류를 읽기 전의 어림` : "",
      partner > 0 ? `${partner}건은 서류는 읽었지만 같은 날 다른 건(약국 등)의 서류를 기다리는 어림` : "",
      HELD_COUNT(held),
    ].filter(Boolean);
    return `${n}건 가운데 ${parts.join(", ")}이에요.`;
  }
  if (partner === 0) {
    if (done === 0) return "서류를 읽기 전의 어림이에요. 영수증을 읽으면 정확해져요.";
    return `${n}건 가운데 ${done}건은 서류로 확인한 금액이고, 나머지 ${n - done}건은 서류를 읽기 전의 어림이에요.`;
  }
  if (done === 0 && before === 0) return "서류는 읽었지만 같은 날 다른 건(약국 등)의 서류를 기다리는 어림이에요. 그 건의 서류를 읽으면 금액이 정해져요.";
  const parts = [
    done > 0 ? `${done}건은 서류로 확인한 금액` : "",
    before > 0 ? `${before}건은 서류를 읽기 전의 어림` : "",
    `${partner}건은 서류는 읽었지만 같은 날 다른 건(약국 등)의 서류를 기다리는 어림`,
  ].filter(Boolean);
  return `${n}건 가운데 ${parts.join(", ")}이에요.`;
}

/** 합계를 읽어 줄 때의 단서: 어림이 모두 짝 건을 기다리는 것이면 '서류를 읽기 전'이라 하지 않는다 (R2-13) */
export function estimateCaveat(open: readonly { estimate: RoughInfo }[]): string {
  const rough = open.filter((c) => !c.estimate.exact);
  if (rough.length > 0 && rough.every((c) => waitsPartner(c.estimate))) return "같은 날 다른 건의 서류를 기다리는 어림이라 서류와 심사에 따라 달라질 수 있어요.";
  // 고친 금액(held)은 담당자가 정한다 — '서류를 읽기 전'이라 하지 않는다 (R4-6)
  if (rough.length > 0 && rough.every((c) => isHeld(c.estimate))) return "고친 금액은 보험사 담당자가 병원 기록으로 정하니(모의), 그 전까지의 어림이라 달라질 수 있어요.";
  if (rough.length > 0 && rough.every((c) => waitsPartner(c.estimate) || isHeld(c.estimate))) {
    return "같은 날 다른 건의 서류를 기다리거나 보험사 담당자가 정할 금액이 있는 어림이라 달라질 수 있어요.";
  }
  return ESTIMATE_CAVEAT;
}

/**
 * 금액이 왜 아직 어림인지 한 줄 (확정이면 null).
 *  - 같은 날 짝 건 때문이면: 그 건 이름과 링크할 건(partners) — '서류를 읽기 전'이라 하지 않는다 (R2-13)
 *  - 이 건의 서류 때문이면: 범위의 근거(카드 결제만 알아서 넓어요 등)와 '서류를 읽으면 정확해져요' (R2-11)
 * receiptRead: 영수증은 이미 읽었는가 (그래도 어림이면 세부내역서 같은 다른 서류가 모자란 것이다)
 */
export function roughWhy(e: RoughInfo, opts: { receiptRead?: boolean } = {}): { text: string; partners: { caseId: string; hospitalName: string; date: string }[] } | null {
  if (e.exact) return null;
  if (waitsPartner(e) && e.waitingFor?.length) {
    const partners = [...e.waitingFor];
    const names = [...new Set(partners.map((m) => m.hospitalName))].join("·");
    return { text: `이 건의 서류는 다 확인했어요. 같은 날 ${names} 건의 서류를 읽으면 금액이 정해져요 (공제를 함께 나눠요).`, partners };
  }
  // 고친 금액 때문에 담당자 확인으로 가는 건: 서류는 다 읽었다 — 담당자가 병원 기록으로 정한다고 말한다 (R4-6)
  if (isHeld(e)) return { text: HELD_WHY, partners: [] };
  const basis = e.basis?.text ? ` ${e.basis.text}` : "";
  const text = opts.receiptRead
    ? `영수증은 읽었지만 다른 서류가 모자라 아직 어림한 금액이에요.${basis} 필요한 서류를 모두 읽으면 정확해져요.`
    : `영수증을 읽기 전이라 어림한 금액이에요.${basis} 서류를 읽으면 정확해져요.`;
  return { text, partners: [] };
}

// ───────────────────────── 청구서·청구 진행 화면의 어림 안내 (v3 4차 검토 R4-9) ─────────────────────────
// 같은 안내('…서류를 읽으면 정확해져요')가 건 카드마다·합계에서 되풀이돼 한 화면에 네 번 넘게 나왔다.
// 공통 안내는 합계 아래에 한 번(roughTotalNote), 건 카드에는 이름표 '예상 보험금 (어림)'과 그 건만의 까닭(roughShort)만 둔다.

/** 건 카드의 짧은 어림 까닭: 같은 날 짝 건을 기다릴 때만(그 건 이름과 링크). 서류를 읽기 전·고친 금액은 이름표 '(어림)'으로 충분하다 */
export function roughShort(e: RoughInfo): { text: string; partners: { caseId: string; hospitalName: string; date: string }[] } | null {
  if (e.exact) return null;
  if (waitsPartner(e) && e.waitingFor?.length) {
    const partners = [...e.waitingFor];
    const names = [...new Set(partners.map((m) => m.hospitalName))].join("·");
    return { text: `같은 날 ${names} 건의 서류를 읽으면 금액이 정해져요 (공제를 함께 나눠요).`, partners };
  }
  // 고친 금액(held)은 청구서 위의 '보험사 담당자가 확인할 것' 칸과 합계 아래 안내가 이미 말한다 — 카드에서 되풀이하지 않는다
  return null;
}

/**
 * 청구서 합계 아래의 어림 안내 한 문단 — 어림인 건들의 까닭을 모아 한 번만 말한다. 어림인 건이 없으면 null.
 *  stage 'draft' 보내기 전 / 'sent' 보낸 뒤(받은 서류를 읽는 중)
 *  upTo: 합계의 작은 쪽이 0원 — '적게는 0원일 수도 있어요'를 여기서 한 번 (R3-8)
 *  hintElsewhere: 같은 화면 위쪽(기다리는 칸·읽기 칸)이 이미 '다 읽으면 정해져요'를 말했으면 true — 되풀이하지 않는다
 * 범위의 근거(카드 결제만 / 실손24 조회 — R2-11)는 서로 다른 것만 한 번씩 붙인다.
 */
export function roughTotalNote(
  items: readonly { estimate: RoughInfo; route: "s24" | "paper" }[],
  opts: { stage: "draft" | "sent"; upTo: boolean; hintElsewhere?: boolean },
): string | null {
  const rough = items.filter((c) => !c.estimate.exact);
  if (!rough.length) return null;
  const own = rough.filter((c) => !waitsPartner(c.estimate) && !isHeld(c.estimate));
  const out: string[] = [];
  if (own.length) {
    let head: string;
    if (opts.stage === "draft") {
      head = own.every((c) => c.route === "s24")
        ? "병원 서류는 보내는 순간에 가요. 보낸 뒤 서류를 읽으면 정확해져요"
        : "서류를 다 읽기 전이라 낸 돈으로 어림한 금액이에요. 서류를 읽으면 정확해져요";
    } else {
      head = opts.hintElsewhere ? "아직 서류를 다 읽기 전이라 낸 돈으로 어림한 금액이에요" : "아직 서류를 다 읽기 전이라 낸 돈으로 어림한 금액이에요. 서류를 다 읽으면 정확해져요";
    }
    const tail = !opts.upTo ? "."
      : /정확해져요$/.test(head) ? " — 서류를 읽기 전에는 공제를 빼고 얼마가 남을지 몰라, 적게는 0원일 수도 있어요."
        : " — 공제를 빼고 얼마가 남을지 몰라, 적게는 0원일 수도 있어요.";
    out.push(head + tail);
    // 범위의 근거는 출처(카드 결제만 · 실손24 조회 · 급여·비급여 나눔)마다 한 문장 — 한 값 어림(singleBasis)과 범위 어림의 글이 달라
    // 글자 단위로 겹침을 빼면 같은 뜻이 두 번 나왔다(UX-1, 6차 A15). 범위가 하나라도 있으면 범위 문장, 그중 긴 것(특약 안내 포함)을 쓴다
    const bySource = new Map<string, string[]>();
    for (const c of own) {
      const b = c.estimate.basis;
      if (!b?.text) continue;
      const k = b.source || b.text;
      bySource.set(k, [...(bySource.get(k) ?? []), b.text]);
    }
    for (const texts of bySource.values()) {
      const uniq = [...new Set(texts)];
      const range = uniq.filter((t) => /범위/.test(t));
      out.push((range.length ? range : uniq).sort((a, b) => b.length - a.length)[0]);
    }
  }
  if (rough.some((c) => waitsPartner(c.estimate))) out.push("같은 날 다른 건(약국 등)과 공제를 함께 나눠, 그 건의 서류를 기다리는 어림이 있어요.");
  if (rough.some((c) => isHeld(c.estimate))) out.push(HELD_WHY);
  return out.join(" ");
}

/**
 * '다음 할 일'의 기한 한 문장. 남은 날이 0 이면 오늘이 마지막 날이다(rules/deadline) —
 * 'N일 뒤면 청구할 수 없어요'는 기한을 하루 앞당겨 말했다 (v3 검토 fidelity-10)
 */
export function deadlineHint(hospitalName: string, deadline: string, daysLeft: number): string {
  if (daysLeft < 0) return `${hospitalName} 진료는 청구할 수 있는 기한(${koDate(deadline)})이 지났어요.`;
  if (daysLeft === 0) return `${hospitalName} 진료는 오늘(${koDate(deadline)})까지 청구할 수 있어요.`;
  return `${hospitalName} 진료는 ${koDate(deadline)}까지 청구할 수 있어요(${daysLeft}일 남음).`;
}

/**
 * 청구 기한을 어디서부터 세는지. 입원을 퇴원일부터 세는 것은 모의 규칙이라 그렇게 밝힌다 (v3 검토 fidelity-3).
 * 실무 안내는 진료(의료비가 생긴 날)마다 건별로 센다 — 입원 첫날분은 더 이를 수 있다.
 */
export function deadlineBasis(kind: VisitKind): string {
  const law = "보험금은 3년 안에 청구해야 받을 수 있어요(청구할 수 있는 기한 — 법률 용어로 소멸시효, 상법 제662조).";
  return kind === "inpatient"
    ? `${law} 이 화면은 입원을 퇴원한 날부터 셌어요 — 모의 규칙이에요. 입원 첫날부터 따지면 기한이 더 이를 수 있으니 되도록 일찍 청구하세요.`
    : `${law} 진료받은 날부터 세요. 하루라도 지나면 받지 못해요.`;
}

/**
 * 3세대·4세대 비급여 특약에 들지 않았을 때의 말. 주사는 특약이 없어도 항암제·항생제(항진균제 포함)·희귀의약품 주사는
 * 기본형에서 보장한다(research_coverage: 3세대 비급여 3대 특약) — '보험금이 나오지 않아요'라고 다 막으면 청구를 포기하게 된다
 * (v3 검토 fidelity-13). 이 시연의 산식은 그 예외를 따로 가리지 않는다(약관 확인 필요).
 */
export const RIDER_MISSING: Record<"manual" | "injection" | "mri", string> = {
  manual: "가입하지 않았어요 (도수치료·체외충격파·증식치료는 보험금이 나오지 않아요)",
  injection: "가입하지 않았어요 (영양제 같은 비급여 주사는 보험금이 나오지 않아요. 항암제·항생제 주사는 기본 보장이에요)",
  mri: "가입하지 않았어요 (비급여 MRI·MRA 검사는 보험금이 나오지 않아요)",
};
