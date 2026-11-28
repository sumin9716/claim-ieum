/**
 * 화면 글에 쓰는 작은 도우미. 서버·브라우저 어디서나 쓸 수 있게 서버 전용 모듈을 끌어오지 않는다
 * (본체의 rangeText 와 같은 말투를 브라우저에서도 쓰려고 여기에 한 벌 둔다).
 */
import { won } from "@/lib/format";
import type { DocType, VisitKind } from "@/lib/types";

/** 금액 범위를 말로: 같으면 "약 12,000원", 다르면 "8,000원~12,000원" */
export const rangeText = (low: number, high: number) => (low === high ? `약 ${won(low)}` : `${won(low)}~${won(high)}`);

export const KIND: Record<VisitKind, string> = { outpatient: "통원", inpatient: "입원", pharmacy: "약국" };

/** 서류 이름을 짧고 쉬운 말로 */
export const EASY_DOC: Record<DocType | "unknown", string> = {
  receipt: "영수증",
  simple_receipt: "영수증",
  pharmacy_receipt: "약값 영수증",
  detail: "세부내역서",
  prescription: "처방전",
  admission_cert: "입·퇴원확인서",
  visit_cert: "통원확인서",
  card_slip: "카드 전표",
  unknown: "알 수 없는 서류",
};

/** 겹치는 이름을 빼고 가운뎃점으로 잇는다: 영수증·세부내역서·처방전 */
export const docNames = (types: readonly (DocType | "unknown")[]) => [...new Set(types.map((t) => EASY_DOC[t]))].join("·");

/** "달구벌대학교병원 등 3건" */
export function whereText(cases: readonly { hospitalName: string }[]): string {
  if (!cases.length) return "진료";
  return cases.length > 1 ? `${cases[0].hospitalName} 등 ${cases.length}건` : cases[0].hospitalName;
}

/** 한국 시각으로 "11월 27일 오후 3:20" */
export function koDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const k = new Date(t + 9 * 3600 * 1000);
  const h = k.getUTCHours();
  const half = h < 12 ? "오전" : "오후";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일 ${half} ${h12}:${String(k.getUTCMinutes()).padStart(2, "0")}`;
}

export const SCOPE_LABEL = { view: "보기만", claim: "청구서 준비까지" } as const;

/** 받침에 따라 조사를 고른다: josa("처방전", "을", "를") → "을" */
export function josa(word: string, withFinal: string, withoutFinal: string): string {
  const code = word.charCodeAt(word.length - 1);
  if (Number.isNaN(code) || code < 0xac00 || code > 0xd7a3) return withFinal;
  return (code - 0xac00) % 28 ? withFinal : withoutFinal;
}

/**
 * 본체가 준 계산 줄의 이름을 어르신이 읽기 쉬운 말로 바꾼다 (금액과 뜻은 그대로, 글만 바꾼다).
 * 공제·자기부담 → 내가 내는 몫 / 급여 → 건강보험이 되는 진료 / 비급여 → 건강보험이 안 되는 진료
 */
export function easyLine(label: string): string {
  return label
    .replace(/비급여( 진료)?/g, "건강보험이 안 되는 진료")
    .replace(/(?<!비)급여( 진료)?/g, "건강보험이 되는 진료")
    .replace(/ ?(공제|자기부담)(?= \()/, " — 내가 내는 몫")
    .replace("보상 제외로 본 항목", "보험금이 나오지 않는 항목");
}
