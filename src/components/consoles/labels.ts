/**
 * 가상 기관 화면이 함께 쓰는 말과 표기. 서버·클라이언트 어디서나 쓸 수 있게 순수한 값만 둔다
 * (서버 전용 모듈을 끌어오지 않는다).
 */
import type { ClaimStatus, DocType, HospitalType, ItemTag, LinkStatus, S24Block, VisitKind } from "@/lib/types";

export const TYPE_LABEL: Record<HospitalType, string> = {
  tertiary: "상급종합병원", general: "종합병원", hospital: "병원", clinic: "의원", pharmacy: "약국",
};
export const TYPE_ORDER: HospitalType[] = ["tertiary", "general", "hospital", "clinic", "pharmacy"];

export const LINK_LABEL: Record<LinkStatus, string> = { linked: "연계 완료", in_progress: "연계 절차 중", unlinked: "미연계" };
export const LINK_SHORT: Record<LinkStatus, string> = { linked: "연계", in_progress: "절차 중", unlinked: "미연계" };
/** 꼬리표 색: 연계 초록 / 절차 중 노랑 / 미연계 빨강 */
export const LINK_TAG: Record<LinkStatus, string> = { linked: "tag ok", in_progress: "tag warn", unlinked: "tag red" };
export const LINK_ORDER: LinkStatus[] = ["unlinked", "in_progress", "linked"];

export const KIND_LABEL: Record<VisitKind, string> = { outpatient: "외래", inpatient: "입원", pharmacy: "조제" };
export const PAID_LABEL: Record<"card" | "cash", string> = { card: "카드", cash: "현금" };

/** 표의 좁은 칸에 넣는 서류 이름 */
export const DOC_SHORT: Record<DocType, string> = {
  receipt: "영수증", simple_receipt: "간이영수증", pharmacy_receipt: "약제비영수증", detail: "세부내역",
  prescription: "처방전", admission_cert: "입퇴원확인서", visit_cert: "통원확인서", card_slip: "카드전표",
};

/** 세부 항목 꼬리표를 창구 직원이 알아볼 말로 */
export const ITEM_TAG_LABEL: Record<ItemTag, string> = {
  manual: "도수·체외충격파·증식", injection: "비급여 주사", mri: "비급여 MRI",
  nutrition: "영양제", cosmetic: "미용", checkup: "건강검진", vaccine: "예방접종",
  dental_noncovered: "치과 비급여", oriental_noncovered: "한방 비급여", certificate: "제증명", upper_room: "상급병실 차액",
};

export const COVERAGE_LABEL: Record<"covered" | "full_self" | "noncovered", string> = {
  covered: "급여", full_self: "전액본인", noncovered: "비급여",
};
export const COVERAGE_TAG: Record<"covered" | "full_self" | "noncovered", string> = {
  covered: "tag ok", full_self: "tag warn", noncovered: "tag red",
};

/** 우체국보험 접수 건의 상태 꼬리표 */
export const CLAIM_TAG: Record<ClaimStatus, string> = { received: "tag gray", reviewing: "tag warn", paid: "tag ok" };

/** 전산 청구를 할 수 없는 다섯 가지 사유를 쉬운 말로: 무슨 뜻인지, 그러면 가입자는 어떻게 하는지 */
export const BLOCK_EXPLAIN: Record<S24Block, { title: string; meaning: string; then: string }> = {
  NOT_LINKED: {
    title: "미연계 기관",
    meaning: "이 병원·약국이 아직 실손24에 연결되어 있지 않습니다.",
    then: "병원에서 종이 서류(또는 병원 앱의 서류 이미지)를 받아 사진으로 올려 청구합니다.",
  },
  LINK_IN_PROGRESS: {
    title: "연계 절차 진행 중",
    meaning: "병원이 연계를 신청해 인증서·프로그램 점검 같은 사전 절차를 밟고 있습니다. 끝나기 전에는 전송하지 못합니다.",
    then: "연계가 끝난 뒤의 진료분부터 전산으로 청구할 수 있습니다. 그 전 진료분은 종이 서류로 청구합니다.",
  },
  BEFORE_LAUNCH: {
    title: "제도 시행 전 진료",
    meaning: "실손24 전산 청구가 시작되기 전(병원급 2024-10-25, 의원·약국 2025-10-25 전)에 받은 진료입니다.",
    then: "기존 방식대로 종이 서류를 받아 청구합니다.",
  },
  BEFORE_LINK: {
    title: "기관 연계일 전 진료",
    meaning: "이 병원이 실손24에 연계된 날보다 앞선 진료입니다.",
    then: "종이 서류를 받아 청구합니다. (연계일 전 진료분이 전산으로 되는지는 공개 자료로 확인하지 못해 '안 된다'로 둔 모의 규칙)",
  },
  HOSPITAL_OFFLINE: {
    title: "병원 전산 응답 없음",
    meaning: "진료내역 조회와 전송은 병원 전산에 그때그때 묻는 방식이라, 운영시간이 아니거나 점검 중이면 응답하지 않습니다.",
    then: "병원 운영시간에 다시 시도합니다.",
  },
};

/** ISO 시각을 한국 시각 'YYYY-MM-DD HH:MM:SS' 로 (서버·브라우저의 시간대와 상관없이 같은 글자가 나온다) */
export function kst(iso: string | null | undefined, withSeconds = true): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Date(t + 9 * 3600 * 1000).toISOString().replace("T", " ").slice(0, withSeconds ? 19 : 16);
}

/** 진료기간: 통원·조제는 하루, 입원은 '입원일 ~ 퇴원일' */
export function period(v: { date: string; endDate: string }): string {
  return v.date === v.endDate ? v.date : `${v.date} ~ ${v.endDate}`;
}

export function bytes(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024).toLocaleString("ko-KR")}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

export const pct = (ratio: number) => `${Math.round(ratio * 1000) / 10}%`;

// ───────────────────────── 우체국보험 접수 화면 ─────────────────────────

/** 청구서에 적힌 진료 구분 (보험 쪽 말: 통원·입원·약제) */
export const CLAIM_KIND_LABEL: Record<string, string> = { outpatient: "통원", inpatient: "입원", pharmacy: "약제(조제)" };
/** 서류가 들어온 길 */
export const DOC_SOURCE_LABEL: Record<string, string> = { s24: "실손24 전자 전송", app: "병원 앱 이미지", photo: "종이 사진" };
/** 서류 검토의 서류별 판정 */
export const REVIEW_STATUS: Record<string, { label: string; tag: string }> = {
  ok: { label: "확인됨", tag: "tag ok" },
  review: { label: "확인 필요", tag: "tag warn" },
  rejected: { label: "쓸 수 없음", tag: "tag red" },
};
