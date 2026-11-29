/**
 * 화면 글에 쓰는 작은 도우미. 서버·브라우저 어디서나 쓸 수 있게 서버 전용 모듈을 끌어오지 않는다
 * (본체의 rangeText 와 같은 말투를 브라우저에서도 쓰려고 여기에 한 벌 둔다).
 */
import { josa as josa2, won } from "@/lib/format";
import type { DocType, VisitKind } from "@/lib/types";

/**
 * 어림의 작은 쪽이 0원일 때(R3-8): '0원~57,520원'은 0원을 받을 것처럼 읽힌다. 작은 쪽이 0원인 것은 서류를 읽기 전에는
 * 공제·특약 항목을 몰라서이니, 큰 쪽만 '많게는 57,520원까지'로 말하고 덧말(UPTO_HINT)로 서류를 읽으면 정확해진다고 알린다.
 */
export const upToText = (high: number) => `많게는 ${won(high)}까지`;
export const UPTO_HINT = "서류를 읽으면 정확해져요";
/** 금액이 '많게는 …까지'로 나오는 범위인가 (덧말을 붙일 자리에서 쓴다) */
export const isUpTo = (low: number, high: number) => low === 0 && high > 0;

/** 금액 범위를 말로: 같으면 "약 12,000원", 다르면 "8,000원~12,000원", 작은 쪽이 0원이면 "많게는 12,000원까지" */
export const rangeText = (low: number, high: number) =>
  (low === high ? `약 ${won(low)}` : isUpTo(low, high) ? upToText(high) : `${won(low)}~${won(high)}`);
/** 말 뒤에 붙는 '이에요' 또는 '예요' ('…원' 뒤에는 이에요, '…까지' 뒤에는 예요) */
export const ieyo = (word: string) => josa2(word, "이에요/예요").slice(word.length);
/** 범위 + '이에요/예요' — '많게는 …까지'에는 '예요'가 붙는다 */
export const rangeIs = (low: number, high: number) => `${rangeText(low, high)}${ieyo(rangeText(low, high))}`;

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

/** 그 사람의 자료를 보여 주는 화면 — 가족이 어르신 화면에 들어가 있으면 '그분의' 자료로 열린다 */
const SUBJECT_PATHS = ["/home", "/gaps", "/claims", "/claim", "/upload"];
export const isSubjectPath = (href: string) =>
  SUBJECT_PATHS.some((p) => href === p || href.startsWith(`${p}/`) || href.startsWith(`${p}?`) || href.startsWith(`${p}#`));

/** 감사 기록(core.auditOf)의 일을 어르신이 읽을 말로. 여기 없는 일(시스템 작업 등)은 '가족이 한 일'에 보이지 않는다 */
const AUDIT_TEXT: Record<string, string> = {
  "acting.start": "내 화면에 들어와 봤어요",
  "gaps.find": "놓친 보험금 찾기를 눌렀어요",
  "doc.upload": "서류 사진을 올렸어요",
  "doc.confirm": "서류에서 읽은 값을 확인했어요",
  "doc.remove": "올린 서류를 지웠어요",
  "claim.draft": "청구서를 준비했어요",
  "claim.discard": "준비한 청구서를 지웠어요",
  "claim.remove": "청구서에서 진료를 뺐어요",
  "delegation.request": "가족 연결을 요청했어요",
  "delegation.revoke": "가족 연결을 끊었어요",
};

export interface FamilyAct { at: string; who: string; what: string }

/**
 * 가족 화면의 '가족이 한 일': 그 사람(어르신)의 감사 기록에서 본인이 아닌 사람이 한 일만 골라 쉬운 말로 바꾼다.
 * 서류는 기록에 적힌 종류(두 번째 낱말)로 '영수증 사진을 올렸어요'처럼 말한다. 내부 번호는 보여 주지 않는다.
 */
export function familyActs(entries: readonly { at: string; actorId: string; actorName: string; action: string; detail: string }[], ownerId: string): FamilyAct[] {
  return entries
    .filter((e) => e.actorId !== ownerId && e.actorId !== "system" && AUDIT_TEXT[e.action])
    .map((e) => {
      let what = AUDIT_TEXT[e.action];
      if (e.action.startsWith("doc.")) {
        const type = e.detail.split(" ")[1] as DocType | "unknown" | undefined;
        const name = type && type in EASY_DOC ? EASY_DOC[type] : null;
        if (name && name !== EASY_DOC.unknown) {
          what = e.action === "doc.upload" ? `${name} 사진을 올렸어요`
            : e.action === "doc.confirm" ? `${name}에서 읽은 값을 확인했어요` : `올린 ${name}${josa(name, "을", "를")} 지웠어요`;
        }
        if (e.action === "doc.upload" && / rejected/.test(e.detail)) what += " (쓸 수 없는 서류였어요)";
      }
      return { at: e.at, who: e.actorName, what };
    });
}

// ───────────────────────── 보낸 뒤: 지급이 기다리는 것 · 서류 검토 결과 (v3 2차 검토 R2-2 · R2-6) ─────────────────────────

/**
 * 지급이 서류 검토를 기다릴 때(ClaimView.waitingForReview.what)의 제목. 본문은 본체가 준 text 를 그대로 쓴다.
 * 담당자 확인은 이 시연의 가상 우체국보험 규칙이라 '모의'를 붙인다.
 */
export const WAIT_TITLE = {
  reading: "서류를 읽는 중이라 지급을 기다려요",
  unreadable: "서류를 읽지 못해 지급을 기다려요",
  failed: "서류 검토를 마치지 못해 지급을 기다려요",
  staff: "보험사 담당자가 원본 서류를 확인해요 (모의)",
  // 받은 서류에 확인할 곳이 있다 — 본인(또는 가족)이 확인하면 심사가 이어진다. 화면은 '서류 확인하러 가기'를 함께 둔다 (R3-2)
  confirm: "보험사가 서류 확인을 기다려요",
} as const;

/** 검토 결과의 맨 끝 일반 안내 — 모든 검토에 붙으므로 '걸리는 것'으로 세지 않는다 */
const GENERAL_FLAG = /^모의 산식/;

/**
 * 서류 검토 결과에서 어르신께 알릴 주의 표시와, '서류에서 따로 걸리는 것이 없었어요'라고 말해도 되는지.
 * 일반 안내(모의 산식…)를 뺀 표시가 하나라도 있거나, 검토가 다 끝나지 않았으면(partial · unreadable) 깨끗하다고 하지 않는다 —
 * 질병분류기호 서류가 없는 청구에 '걸리는 것이 없었어요'가 나갔다 (v3 2차 검토 R2-6).
 */
export function reviewVerdict(review: { flags: readonly string[]; state?: string | null } | null | undefined): { flags: string[]; clean: boolean } {
  if (!review) return { flags: [], clean: false };
  const flags = review.flags.filter((f) => !GENERAL_FLAG.test(f));
  const done = review.state == null || review.state === "complete";
  return { flags, clean: done && flags.length === 0 };
}
