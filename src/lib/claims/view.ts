/**
 * 화면이 바로 쓸 수 있는 모양 만들기: 건 보기(CaseView), 가족 화면용 요약(Summary).
 * 여기서는 읽기만 한다. 실손24 조회처럼 이력이 남는 호출은 하지 않는다.
 */
import { AppError, getUser, type Ctx } from "../core";
import { all, demoNow, run } from "../db";
import { fixJosa, isUpTo, josa, koDate, rangeIs, rangeText, won } from "../format";
import type { AnomalyKind } from "../ai/anomaly";
import { batchKeyOf, byPriority, priorityInputOf, priorityOf, type Priority } from "../ai/priority";
import { deptsOf, getHospital } from "../hospital";
import { getClaim as insurerClaim, type StaffCheck } from "../insurer";
import {
  CERT_FEE_TEXT, certFeeNote, daysLeft as daysLeftOf, deadlineOf, DETAIL_LABEL, isExpired, isFeeRequirement, isUrgent, mayNotPayOf, needsExtraDoc, needsPaperDoc,
  planSpec, premiumTier, riskScore, roughEstimateGroup, type DocRequirement, type MayNotPay, type PremiumNotice, type Risk, type ZeroPast,
} from "../rules";
import { blockReason } from "../silson24";
import { DOC_LABEL, type CaseDoc, type DocType, type Estimate, type FieldKey, type GapCase, type LinkStatus, type S24Block, type SkipReason, type User } from "../types";
import { ALONE_ZERO_TEXT, amountHoldOf, apartNote, docNeeds, foundShort, holdKindOf, isClaimable, isDead, isHeld, isLive, isOpen, loadBoard, normName, STAFF_PAID_NOTE, togetherNote, zeroText, type AmountHoldKind, type AmountHoldRecord, type Board } from "./board";
import { s24Fallback, waitMateOf, type S24Fallback } from "./mates";
import { claimMeta, type CaseRow, type DocRow, type ExcludedWhy } from "./store";

/**
 * 다음에 할 일.
 * send 바로 보낼 수 있음(청구서를 만들 수 있거나, 만든 청구서가 본인의 보내기를 기다림) /
 * need_docs 서류가 더 필요함 / review 읽은 값을 확인해야 함 / none 할 일 없음
 */
export type NextAction = "send" | "need_docs" | "review" | "none";

/** 건에 붙은 서류 한 장의 요약 (이미지·판독 원문은 docView·docImage 로 따로 받는다) */
export interface CaseDocView extends CaseDoc {
  /** 서류 이름 (진료비 계산서·영수증 …) */
  label: string;
  /** pending: 받았지만 아직 읽는 중 */
  readState: DocRow["readState"];
  /** 사람이 확인해야 하는 항목 */
  reviewFields: FieldKey[];
  hospitalName: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  /**
   * (R3-1) '확인 필요'이지만 본인 확인은 끝났고 보험사 담당자 확인만 남은 영수증(고친 금액이 카드 결제액과 다름) — 청구서에 담을 수 있다.
   * 화면은 '읽은 값 확인하기' 대신 issues[0] 을 보여 주면 된다 (금액을 되돌려 다시 확인할 수도 있다)
   */
  held: boolean;
}

export interface CaseView extends GapCase {
  /** found·review 단계는 낸 돈 기준의 범위(exact=false), 서류 확인 뒤에는 확정값 */
  estimate: Estimate;
  /** 예상 보험금이 0 일 때의 사유 (건너뛴 건은 skipReason 과 같다) */
  zeroReason: SkipReason | null;
  /** 청구할 수 있는 마지막 날과 남은 날 (음수면 지났다) */
  deadline: string;
  daysLeft: number;
  /** 기한이 90일 이하로 남았다 */
  urgent: boolean;
  risk: Risk;
  /** 청구에 필요한 서류와 아직 없는 서류 */
  required: DocRequirement[];
  missing: DocRequirement[];
  docNotes: string[];
  /** 실손24 로 보내면 병원이 전송할 서류 종류 (종이 경로면 빈 배열) */
  s24DocTypes: DocType[];
  /**
   * 사람이 고친 영수증 금액(담당자 확인으로 넘긴 금액). 그런 영수증이 없으면 null.
   * 그 건의 paid 는 어림에 쓴 찾을 때의 낸 돈(카드 결제액)이다 — 화면의 '낸 돈'과 계산 줄이 같은 금액을 쓰게 (v3 4차 재검증)
   */
  heldPaid: number | null;
  /**
   * (L5-1) heldPaid 가 있을 때 왜 담당자에게 넘기는지. mismatch: 찾을 때의 낸 돈(카드 결제액 등)과 다름 — paid 는 그 낸 돈 /
   * no_record: 견줄 결제 기록이 없음 — paid 는 서류에서 읽은 금액(읽지 못했으면 고친 금액) / split_moved: 합계는 같고 급여·비급여 나눔만 다름.
   * 그런 영수증이 없으면 null
   */
  heldKind: AmountHoldKind | null;
  docs: CaseDocView[];
  nextAction: NextAction;
  /** 지금 상태를 쉬운 말로 */
  explain: string;
  /** 덧말 (예: 금액이 커서 입원일 수 있음). 없으면 null */
  note: string | null;
  /** 서류로 금액이 확정됐는가 */
  confirmed: boolean;
  /** 보상 제외로 본 항목 내역 */
  excludedWhy: ExcludedWhy[];
  /** 같은 묶음(같은 날 같은 질병의 외래·약국)의 다른 건 id — 함께 청구하면 공제가 한 번만 적용된다 */
  groupMates: string[];
  /**
   * (v3 5차 K1) 이 건의 예상 보험금이 같은 날 짝 건과 '한 청구서로 함께 보낼 때'의 금액이면 그 말 한 문장
   * ('같은 날 내당약국 건과 한 청구서로 함께 보낼 때의 금액이에요. 따로 보내면 공제를 따로 빼서 덜 받을 수 있어요(모의 규칙 — …).').
   * 이 건만 보내면 0원이면 끝이 '이 건만 보내면 공제를 따로 빼서 0원이에요(모의 규칙 — …).'로 바뀐다.
   * 아직 청구서에 없는 건에만 나온다. 같은 말이 estimate.notes 에도 들어 있다. 해당 없으면 null
   */
  togetherNote: string | null;
  /**
   * (K1) togetherNote 가 있는 건: 짝 건 없이 이 건만 한 청구서로 보낼 때의 금액 범위. high 가 0 이면 이 건만으로는 청구서를 만들 수 없다
   * (draftClaim 이 409 로 까닭을 말한다 — 짝 건도 청구할 수 있으면 draftClaim 이 저절로 함께 담는다). 해당 없으면 null
   */
  aloneEstimate: { low: number; high: number } | null;
  /**
   * (K1) 짝 건을 함께 계산하지 않아 이 건에서 공제를 따로 뺐으면 그 말 한 문장 — 이 건이 담긴 청구서에 짝이 없거나, 짝을 이미 따로 보냈다.
   * 같은 말이 estimate.notes 에도 들어 있다. 해당 없으면 null
   */
  apartNote: string | null;
  /** 이 건이 담긴 청구서 (없으면 null) */
  claimId: string | null;
  /** 청구 대상으로 세는 건인가 (찾음 · 확인 필요 · 준비됨) */
  open: boolean;
  /** 병원 정보 (찾지 못한 병원이면 null). hasApp 이면 병원 앱에서 서류를 받을 수 있다 */
  hospital: { hasApp: boolean; linkStatus: LinkStatus; online: boolean; phone: string } | null;
  /** 실손24 경로 건을 지금 보낼 수 없는 사유 (병원이 응답하지 않음 등). 보낼 수 있으면 null */
  s24Now: S24Block | null;
  /** 적용한 약관 판 이름 (계약이 없으면 null) */
  planLabel: string | null;
  /** 4세대 비급여 보험료 차등제 안내 (해당 없으면 null). rough 면 어림(범위의 큰 쪽)으로 판단한 것이다 */
  premium: PremiumView | null;
  /** 서류를 읽어 확정한 금액이 찾을 때(실손24 건은 보낼 때)의 어림보다 적으면 그 설명. 아니면 null (v3 2차 검토 R2-9) */
  belowRough: BelowRough | null;
  /**
   * (6차 A02) '받지 못할 수도 있어요' — 보상하지 않는 진료일 수 있는 건의 까닭(why)과 서류를 떼기 전에 병원에 먼저 물어볼 말(askFirst — 병원에서
   * 받아 올 서류가 없으면 null). source: dept(건강검진·피부과) · checkup_hospital(검진 진료과가 있는 병원의 큰 카드 결제) · history(같은 병원·과의 지난 0원 판독).
   * 청구 대상이고 아직 낸 돈만 아는(어림) 건에만 붙는다 (모의 규칙 — rules/maynotpay.ts). 이런 건은 어림의 작은 쪽이 0원이고(estimate.low·amount 0),
   * 서류를 하나도 올리지 않은 동안 missing 이 비고 그 서류는 counterDocs 로만 알린다('먼저 병원에 물어보세요'). 목록에서 숨기지 않는다. 해당 없으면 null
   */
  mayNotPay: MayNotPay | null;
  /**
   * (6차 — v3 5차 남은 한계) 이 건 자신은 서류를 다 갖췄지만(nextAction 'send') 이 건만 보내면 공제를 따로 빼서 0원이고, 같은 날 짝 건을 지금 함께
   * 담을 수 없을 때(짝의 서류가 모자람 · 확인할 곳이 있음 · 다른 청구서에 담김) 그 까닭 한 문장. 이런 건만으로는 청구서를 만들 수 없다(draftClaim 409).
   * Summary.sendable('바로 보낼 수 있어요')에서 빠지고 Summary.waitMate 로 센다. 해당 없으면 null
   */
  waitMate: string | null;
  /** (6차 A08) 청구공백 점수 v2 — 목록 순서(클수록 위)와 그 까닭 (@/lib/ai/priority, 모의 규칙). 청구 대상이 아닌 건은 {score: 0, why: ""} */
  priority: Priority;
  /** (6차 A08) 소액 묶음 열쇠 'small:<병원 id>' — 같은 열쇠의 건은 '다음에 그 병원 갈 때 한꺼번에' 한 줄로 접는다. 청구 대상이 아니거나 해당 없으면 null */
  batchKey: string | null;
  /**
   * (6차 A02·A06) 병원 창구에서 처음부터 달라고 할 서류 — 지금 모자란 서류(받지 못할 수도 있는 건은 미룬 서류까지)와, 영수증을 읽기 전이라 비급여 여부를
   * 모르면 진료비 세부내역서(입원이었을 수 있으면 입·퇴원확인서도). 영수증을 읽은 뒤 새로 요구하는 서류가 이 목록 밖에 없게 한다.
   * 발급 수수료가 드는 서류(통원확인서·입퇴원확인서)는 why 에 수수료를 말한다. 병원에서 받아 올 서류가 없으면 빈 배열
   */
  counterDocs: CounterDoc[];
  /**
   * (6차 A10) 이상 청구 신호 (@/lib/ai/anomaly 의 판정을 저장한 것 — claims/anomaly.ts). 해당 없으면 null.
   *   kind  same_visit(같은 병원 진료 기록이 다른 건에도) · receipt_reused(같은 영수증 번호) · duplicate_suspect(같은 날·같은 금액·다른 병원 이름 +
   *         사람이 고친 칸이나 등록되지 않은 기관) · id_edited(고친 병원 정보가 등록된 병원과 맞지 않음 · 가족이 환자 이름을 고침) ·
   *         unregistered_high(등록되지 않은 병원의 10만원 이상 진료가 올린 서류로 새로 생김 — 모의 규칙)
   *   why   본인·담당자에게 보일 쉬운 말 (견준 건의 병원 이름이 들어갈 수 있다 — 사람이 고친 이름일 수 있으니 화면은 글자 그대로 보인다)
   *   mateId 같은 진료로 보이는 다른 건 (없으면 null)
   *   inTotal 받을 돈 합계에 세는가 — 같은 진료로 보이는 짝 가운데 의심 쪽은 false 라 Summary 의 합계(low·high·sure·maybe)에서 빠진다(한 번만 센다)
   * 숨기지 않고 청구도 막지 않는다 — 청구되면 보험사 담당자가 원본으로 확인한다(모의, 자동 거절 없음)
   */
  anomaly: { kind: AnomalyKind; why: string; mateId: string | null; inTotal: boolean } | null;
  /**
   * (6차 검증 ADV-01) 병원 이름을 사람이 고쳤고 등록된 기관으로 정해지지 않았다 — 화면은 이름을 글자 그대로(링크로 만들지 않고)
   * '(직접 고친 이름 — 확인 전)'과 함께 보인다. 알림에는 이 이름을 옮기지 않는다('등록되지 않은 병원' — notice.noticeName)
   */
  nameEdited: boolean;
}

/**
 * (6차 검증 ADV-02·03) 같은 진료로 보이는 짝 가운데 받을 돈에 세지 않는 쪽(중복 의심 — anomaly.inTotal false)인가.
 * 이런 건은 '바로 보낼 수 있어요'(Summary.sendable·고르기·모두 고르기)·기한 임박(urgent·nearestDeadline)·기한 알림에서 빠지고 목록 맨 아래에 선다.
 * 숨기지는 않는다 — '확인해 주세요'를 거쳐 따로 청구할 수 있다(그러면 그 청구서만 보험사 담당자가 확인 — 모의)
 */
export const isSuspect = (v: { anomaly: { inTotal: boolean } | null }): boolean => !!v.anomaly && !v.anomaly.inTotal;
/** 중복 의심 건의 목록 까닭 (CaseView.priority.why) */
export const SUSPECT_WHY = "같은 진료로 보이는 건이 하나 더 있어 받을 돈으로 세지 않았어요. 먼저 확인해 주세요.";

/** 창구에서 달라고 할 서류 한 장 (6차 A02·A06) */
export interface CounterDoc {
  label: string;
  why: string;
}

/**
 * 서류를 읽어 확정한 금액이 그 전에 보여 준 어림의 작은 쪽보다 적을 때의 설명 (v3 2차 검토 R2-9).
 * 어림은 서류를 읽기 전이라 보상 제외 항목을 알 수 없다 — 줄었다면 무엇 때문인지(항목 이름·금액)를 말한다.
 */
export interface BelowRough {
  /** 그 전에 보여 준 어림 범위와 확정한 금액 */
  roughLow: number;
  roughHigh: number;
  amount: number;
  /** 보상 제외로 본 항목. 비어 있으면 다른 까닭(가입하지 않은 특약 항목·연간 한도 등)이라 text 가 계산 근거를 보라고 한다 */
  items: (ExcludedWhy & { hospitalName: string })[];
  text: string;
}

export function belowRoughText(low: number, high: number, amount: number, items: readonly ExcludedWhy[]): string {
  // '많게는 …까지'는 '…보다' 앞에 바로 붙이면 어색하다 — '어림한 금액(많게는 …까지)보다'
  const range = isUpTo(low, high) ? `금액(${rangeText(low, high)})` : rangeText(low, high);
  if (items.length) {
    return `서류를 읽어 보니 보상하지 않는 항목(${items.map((x) => `${x.label} ${won(x.amount)}`).join(", ")})이 있어, `
      + `찾을 때 어림한 ${range}보다 적은 ${won(amount)}이에요. 치료 목적이었다면 보험사에 확인해 보세요.`;
  }
  return `서류를 읽어 보니 찾을 때 어림한 ${range}보다 적은 ${won(amount)}이에요. 줄어든 까닭은 계산 근거에서 볼 수 있어요.`;
}

/** 확정 금액(est)과 그 전의 어림(rough)으로 설명을 만든다. 어림이 없거나 확정이 아니거나 줄지 않았으면 null */
export function belowRoughOf(
  c: Pick<CaseRow, "hospitalName" | "excludedWhy">, est: { amount: number; exact: boolean },
  rough: { low: number; high: number; exact?: boolean } | null | undefined,
): BelowRough | null {
  if (!rough || rough.exact || !est.exact || est.amount >= rough.low) return null;
  const items = c.excludedWhy.map((x) => ({ ...x, hospitalName: c.hospitalName }));
  return { roughLow: rough.low, roughHigh: rough.high, amount: est.amount, items, text: belowRoughText(rough.low, rough.high, est.amount, items) };
}

/**
 * 찾을 때 보여 준 어림 — 찾을 때의 낸 돈(foundPaid)으로 같은 묶음과 함께 다시 계산한다 (board 의 어림과 같은 입력).
 * 올린 서류로 만든 건(찾을 때의 낸 돈이 없음)은 어림을 보여 준 적이 없어 null
 */
function foundRough(b: Board, c: CaseRow): { low: number; high: number } | null {
  if (c.foundPaid == null) return null;
  const policy = b.policies.find((p) => p.id === b.est.get(c.id)?.policyId);
  if (!policy) return null;
  const members = c.groupKey ? b.cases.filter((m) => m.groupKey === c.groupKey && !isDead(m)) : [c];
  const fromS24 = (m: CaseRow) => m.route === "s24" || m.foundBy.split(",").map((x) => x.trim()).includes("s24");
  const r = roughEstimateGroup(members.map((m) => ({
    id: m.id, paid: m.foundPaid ?? m.paid, kind: m.kind, hospitalType: m.hospitalType, source: fromS24(m) ? "s24" as const : "card" as const,
  })), policy);
  const x = r.cases.find((k) => k.id === c.id)?.estimate;
  return x ? { low: x.low, high: x.high } : null;
}

/** 건의 '그 전의 어림': 청구서로 보낸 건은 보낼 때의 예상액(어림이었으면 범위), 아니면 찾을 때의 어림 */
function earlierRough(b: Board, c: CaseRow): { low: number; high: number; exact?: boolean } | null {
  if (c.claimId) {
    const sent = claimMeta(c.claimId).sentEst?.[c.id];
    if (sent) return sent;
  }
  return foundRough(b, c);
}

const BLOCK_TEXT: Record<S24Block, string> = {
  NOT_LINKED: "실손24에 연결되지 않은 병원이라, 병원에서 서류를 받아 사진으로 올려야 해요.",
  LINK_IN_PROGRESS: "병원이 실손24 연결을 준비하고 있어요. 지금은 병원에서 서류를 받아 사진으로 올려야 해요.",
  BEFORE_LAUNCH: "실손24 전산 청구가 시작되기 전의 진료라, 병원에서 서류를 받아 사진으로 올려야 해요.",
  BEFORE_LINK: "병원이 실손24에 연결되기 전의 진료라, 병원에서 서류를 받아 사진으로 올려야 해요.",
  HOSPITAL_OFFLINE: "지금은 병원이 응답하지 않아요. 나중에 다시 찾으면 바로 보낼 수 있어요. 급하면 병원에서 서류를 받아 사진으로 올려도 돼요.",
};
export const blockText = (b: S24Block) => BLOCK_TEXT[b];

/** 실손24 로 보낼 수 없는 지금의 사유를 '올린 사진으로 낸다'는 말과 함께 (s24 건을 사진으로 돌릴 때) */
const VIA_PHOTO_TEXT: Record<S24Block, string> = {
  NOT_LINKED: "병원이 실손24에 연결돼 있지 않아서",
  LINK_IN_PROGRESS: "병원이 실손24 연결을 다시 준비하고 있어서",
  BEFORE_LAUNCH: "실손24 전산 청구가 시작되기 전의 진료라서",
  BEFORE_LINK: "병원이 실손24에 연결되기 전의 진료라서",
  HOSPITAL_OFFLINE: "지금은 병원이 응답하지 않아서",
};

/** 실손24 로 지금 보낼 수 없을 때의 종이 경로 요건 — mates.ts 로 옮겼다(draftClaim 과 waitMate 가 함께 쓴다). 예전 이름을 그대로 내보낸다 */
export { s24Fallback, type S24Fallback } from "./mates";

const labels = (list: readonly DocRequirement[]) => [...new Set(list.map((r) => r.label))].join(", ");

/**
 * 금액 범위를 말로 — format.rangeText 와 같다(서버와 화면이 한 규칙을 쓴다, v3 4차 검토 R4-3).
 * 같으면 "약 12,000원", 작은 쪽이 0원이면 "많게는 12,000원까지", 그 밖에는 "8,000원~12,000원"
 */
export { rangeIs, rangeText };

interface ExplainExtra {
  /** 같은 날 짝 건에 대한 덧말의 재료 (K1) */
  partner: PartnerInfo;
  fb: S24Fallback | null;
  /** 고친 금액 때문에 담당자 확인으로 넘기는 영수증의 기록 (없으면 null) — R4-6 */
  hold: AmountHoldRecord | null;
  deadline: string;
  expired: boolean;
  /** 서류로 확정해 보니 받을 보험금이 0 이다 (그 사유) */
  nothing: SkipReason | null;
}

/**
 * 같은 날 공제를 함께 나누는 짝 건이 있는 건의 덧말. 그런 짝이 없으면 빈 문자열.
 *  - 서류는 다 확인했는데 짝 건 때문에 금액이 어림이면 '서류를 읽기 전'이 아니라 무엇을 기다리는지 말한다 (v3 2차 검토 R2-13)
 *  - 아직 청구서에 없는 건의 금액은 짝 건과 '한 청구서로 함께 보낼 때'의 금액임을 말한다 — 청구서는 담긴 건만으로 계산하므로
 *    따로 보내면 공제를 따로 뺀다 (v3 5차 K1)
 *  - 청구서에 담긴 건인데 짝이 그 청구서에 없으면(또는 짝을 이미 따로 보냈으면) 공제를 따로 뺀 금액임을 말한다
 */
function partnerText(x: PartnerInfo): string {
  const { est } = x;
  if (x.apart) return ` ${x.apart}`;
  if (!est.exact && est.roughReason === "group_partner" && est.waitingFor?.length) {
    const names = [...new Set(est.waitingFor.map((w) => w.hospitalName))].join("·");
    return ` 같은 날 ${names} 건과 공제를 함께 나눠요 — 그 건의 서류를 읽으면 금액이 정해져요.`
      + (x.togetherNames ? ` ${x.togetherNames} 건과 한 청구서로 함께 보낼 때의 금액이에요.` : " 함께 청구하면 좋아요.");
  }
  return x.togetherNames ? ` 같은 날 ${x.togetherNames} 건과 한 청구서로 함께 보낼 때의 금액이에요(공제를 함께 나눠요).` : "";
}
/**
 * '청구서를 만들어 보내면 돼요' 자리의 끝말. 이 건만 보내면 0원인 건(K1)은 혼자서는 청구서를 만들 수 없으므로(draftClaim 409)
 * 짝 건과 함께 담아야 한다고 말한다. 고친 금액 때문에 담당자가 금액을 정하는 건은 혼자 보낼 수 있어 평소 말 그대로
 */
const closing = (x: PartnerInfo, usual: string) => (x.aloneZero && x.togetherNames
  ? `${x.togetherNames} 건과 한 청구서에 함께 담아 보내야 해요 — ${ALONE_ZERO_TEXT}`
  : usual);
interface PartnerInfo {
  est: Estimate;
  /** 짝 건 없이 이 건만 보내면 0원인가 (고친 금액으로 담당자가 정하는 건은 거짓) */
  aloneZero: boolean;
  /** 아직 청구서에 없는 건: 함께 보낼 때의 금액에 함께 넣은 짝 건들의 이름. 없으면 null */
  togetherNames: string | null;
  /** 짝을 함께 계산하지 않아 공제를 따로 뺐다는 말 (board.apartNote). 없으면 null */
  apart: string | null;
}

/**
 * 고친 영수증 금액 때문에 보험사 담당자에게 넘기는 건의 설명 (R3-1, v3 4차 검토 R4-6). 고친 금액은 확정 예상액이 아니다 —
 * 담당자가 병원 기록으로 산정하고, 그 전까지는 찾을 때의 낸 돈(카드 결제액 등)으로 어림한 범위만 말한다.
 * (3차에서는 '서류 확인이 끝났어요. 예상 보험금은 약 93,000원이에요'처럼 고친 금액을 확정값으로 보였다 — 담당자는 300원 지급)
 */
function heldText(c: CaseRow, hold: Pick<AmountHoldRecord, "receipt" | "found" | "ocrReceipt" | "kind">, est: Estimate): string {
  const how = foundShort(c);
  const tail = "보내면 보험사 담당자가 확인한 뒤 지급해요(모의) — 지급액은 담당자가 병원 기록으로 산정해요.";
  const kind = holdKindOf(hold);
  // 견줄 결제 기록이 없거나 급여·비급여 나눔만 옮긴 경우 (v3 5차 검토 L5-1)
  if (kind === "no_record") {
    return `고친 영수증 금액(${won(hold.receipt)})을 견줄 결제 기록이 없어, ${tail} `
      + `${hold.ocrReceipt !== null ? `서류에서 읽은 금액(${won(hold.ocrReceipt)})` : "고친 금액"} 기준으로는 ${rangeIs(est.low, est.high)}.`;
  }
  if (kind === "split_moved") {
    return `고친 영수증 금액의 급여·비급여 나눔이 서류에서 읽은 것과 달라, ${tail} ${how}(${won(hold.receipt)}) 기준으로는 ${rangeIs(est.low, est.high)}.`;
  }
  return `고친 영수증 금액(${won(hold.receipt)})이 ${josa(`${how}(${won(hold.found ?? 0)})`, "과/와")} 달라, ${tail} ${how} 기준으로는 ${rangeIs(est.low, est.high)}.`;
}

function explainOf(c: CaseRow, action: NextAction, missing: readonly DocRequirement[], est: Estimate, s24Now: S24Block | null, x: ExplainExtra): string {
  const { fb } = x;
  if (x.nothing) {
    // 단계는 '확인 필요'여도 이미 금액이 0 으로 확정됐다 — 서류를 더 달라고 하지 않는다 (v3 검토 ux-4)
    const why = x.nothing === "excluded_item" && c.excludedWhy.length
      ? `보상하지 않는 항목(${c.excludedWhy.map((e) => e.label).join(", ")})이라 받을 보험금이 없어요. 치료 목적이었다면 보험사에 확인해 보세요.`
      : zeroText(x.nothing);
    return c.stage === "review" ? `${why} 읽은 값이 틀렸다면 서류에서 고쳐 주세요.` : why;
  }
  switch (c.stage) {
    case "skipped": {
      const why = c.skipReason ?? "below_deductible";
      if (why === "excluded_item" && c.excludedWhy.length) {
        return `보상하지 않는 항목(${c.excludedWhy.map((x) => x.label).join(", ")})이라 받을 보험금이 없어요. 치료 목적이었다면 보험사에 확인해 보세요.`;
      }
      return zeroText(why);
    }
    case "claimed": return "청구를 보냈어요. 진행 상황은 '청구 내역'에서 볼 수 있어요.";
    case "drafted":
      // 기한이 지나면 보내기가 막힌다 (v3 검토 flow-5·flow-6)
      if (x.expired) return `청구 기한(${koDate(x.deadline)})이 지나 이 청구서는 보낼 수 없어요. 청구서를 지워 주세요. 사정이 있으면 우체국 창구에 물어보세요.`;
      if (fb?.paperReady) return `청구서가 준비됐어요. ${VIA_PHOTO_TEXT[fb.block]} 올린 서류 사진으로 보내요. 본인이 '보내기'를 누르면 접수돼요.`;
      if (fb?.permanent) return `${BLOCK_TEXT[fb.block]} 청구서를 지우고 이 진료에 ${labels(fb.paperNeeds.missing)} 사진을 올린 뒤 다시 만들어 주세요.`;
      return `청구서가 준비됐어요. 본인이 '보내기'를 누르면 접수돼요.${partnerText(x.partner)}`;
    case "review": return "올린 서류에 확인할 곳이 있어요. 읽은 값이 맞는지 봐 주세요.";
    case "reading": return "서류를 읽고 있어요. 잠시만 기다려 주세요.";
    case "ready": {
      if (x.hold) {
        // 고친 금액은 확정값이 아니다 — '서류 확인이 끝났어요. 예상 보험금은 …'이라고 하지 않는다 (R4-6)
        return `${heldText(c, x.hold, est)} ${action === "need_docs" ? `청구하려면 ${labels(missing)}이(가) 더 필요해요.` : "청구서를 만들어 보내면 돼요."}`;
      }
      const partner = partnerText(x.partner);
      if (fb?.paperReady) {
        return `서류 확인이 끝났어요. 예상 보험금은 ${rangeIs(est.low, est.high)}.${partner} ${VIA_PHOTO_TEXT[fb.block]} ${closing(x.partner, "올린 서류 사진으로 청구서를 만들어 보내면 돼요.")}`;
      }
      if (fb && action === "need_docs") {
        return `서류를 읽었어요. 예상 보험금은 ${rangeIs(est.low, est.high)}.${partner} ${VIA_PHOTO_TEXT[fb.block]} 사진으로 내야 해요. 청구하려면 ${labels(missing)}이(가) 더 필요해요.`;
      }
      return action === "need_docs"
        ? `서류를 읽었어요. 예상 보험금은 ${rangeIs(est.low, est.high)}.${partner} 청구하려면 ${labels(missing)}이(가) 더 필요해요.`
        : `서류 확인이 끝났어요. 예상 보험금은 ${rangeIs(est.low, est.high)}.${partner} ${closing(x.partner, "청구서를 만들어 보내면 돼요.")}`;
    }
    default:
      if (c.route === "s24") {
        if (s24Now && fb?.paperReady) return `${VIA_PHOTO_TEXT[s24Now]} 올린 서류 사진으로 청구서를 만들어 보내면 돼요.`;
        if (s24Now === "HOSPITAL_OFFLINE") return "지금은 병원이 응답하지 않아요. 병원 운영시간에 다시 보내 주세요. 급하면 병원에서 서류를 받아 사진으로 올려도 돼요.";
        if (s24Now) return missing.length ? `${BLOCK_TEXT[s24Now]} 필요한 서류: ${labels(missing)}.` : BLOCK_TEXT[s24Now];
        return action === "need_docs"
          ? `영수증은 병원이 바로 보내 주지만, ${labels(missing)}은(는) 병원에서 받아 사진으로 올려야 해요.`
          : `병원이 서류를 바로 보내 줄 수 있어요. ${closing(x.partner, "청구서를 만들어 보내기만 하면 돼요.")}`;
      }
      // 영수증은 읽었는데 다른 서류가 모자란 경우
      if (c.coveredSelf != null && missing.length) return `영수증을 읽었어요. 청구하려면 ${labels(missing)}이(가) 더 필요해요.`;
      return c.blocked ? BLOCK_TEXT[c.blocked] : "실손24로 조회되지 않은 진료예요. 병원에서 영수증을 받아 사진으로 올려 주세요.";
  }
}

function docView(d: DocRow): CaseDocView {
  return {
    id: d.id, caseId: d.caseId, userId: d.userId, uploadedBy: d.uploadedBy, source: d.source, docType: d.docType, status: d.status,
    issues: d.issues, confidence: d.confidence, createdAt: d.createdAt,
    label: d.docType === "unknown" ? "알 수 없는 서류" : DOC_LABEL[d.docType],
    readState: d.readState, reviewFields: d.reviewFields, hospitalName: d.hospitalName, periodStart: d.periodStart, periodEnd: d.periodEnd,
    held: isHeld(d),
  };
}
export const caseDocView = docView;

/** 최근 1년 동안 청구이음으로 보낸 청구의 비급여 보험금 누계 (4세대 차등제 안내용) */
function noncoveredReceived(b: Board): number {
  // 보낸 때(sentAt)가 시연 시계로 적히므로 같은 시계로 1년을 센다
  const since = new Date(demoNow().getTime() - 365 * 86400000).toISOString();
  const recent = new Set(b.claims.filter((cl) => cl.state === "sent" && (cl.sentAt ?? "") >= since).flatMap((cl) => cl.caseIds));
  let sum = 0;
  for (const c of b.cases) if (recent.has(c.id)) sum += b.est.get(c.id)?.noncoveredPay ?? 0;
  return sum;
}

/** 4세대 차등제 안내 + 이번에 더한 금액이 어림인가 */
export type PremiumView = PremiumNotice & {
  /** 서류를 읽기 전의 건이 있어 비급여 보험금을 범위의 큰 쪽(noncoveredPayMax)으로 셌다 — 문구에 '어림'을 밝힌다 */
  rough: boolean;
};

const ROUGH_PREMIUM_NOTE = "서류를 읽기 전이라 비급여 보험금을 받을 수 있는 큰 쪽으로 셌어요 — 어림이라 실제와 다를 수 있어요.";

/**
 * 4세대 계약이면 이번에 더하는 비급여 보험금으로 할증 구간이 어떻게 되는지 알려 준다. 그 밖의 계약은 null.
 * 서류를 읽기 전의 건(낸 돈만 앎)은 급여·비급여 나눔을 몰라 비급여 보험금이 0 부터 범위의 큰 쪽까지다.
 * '보험료가 오를 수 있어요'는 놓치면 안 되는 안내라 큰 쪽(noncoveredPayMax)으로 판단하고, 어림이라고 밝힌다 (v3 2차 검토 R2-10 —
 * 전에는 확정된 비급여 보험금만 더해 실손24 로 보낼 건의 안내가 늘 비어 있었다).
 */
export function premiumNotice(b: Board, caseIds: readonly string[]): PremiumView | null {
  const policyIds = new Set(caseIds.map((id) => b.est.get(id)?.policyId).filter((x): x is string => !!x));
  const policy = b.policies.find((p) => policyIds.has(p.id));
  if (!policy || policy.plan !== "gen4") return null;
  let adding = 0;
  let rough = false;
  for (const id of caseIds) {
    const e = b.est.get(id);
    if (!e) continue;
    if (e.estimate.exact) adding += e.noncoveredPay;
    else {
      adding += e.noncoveredPayMax;
      if (e.noncoveredPayMax > 0) rough = true;
    }
  }
  const notice = premiumTier({ plan: policy.plan, received: noncoveredReceived(b), adding });
  return { ...notice, rough, message: rough && notice.message ? `${notice.message} ${ROUGH_PREMIUM_NOTE}` : notice.message };
}

/**
 * 이 건이 담긴 청구를 보험사 담당자가 원본으로 정해 지급했으면 그 기록 (v3 5차 검토 L5-8). 아니면 null.
 * amount: 담당자가 이 건에 정한 금액 (예전 기록이라 건별 금액이 없으면 null)
 */
const staffSeen = new WeakMap<Board, Map<string, StaffCheck | null>>();
function staffPaidOf(b: Board, c: CaseRow): { amount: number | null } | null {
  if (c.stage !== "claimed" || !c.claimId) return null;
  const r = b.claims.find((x) => x.id === c.claimId);
  if (!r || r.state !== "sent" || !r.receiptNo) return null;
  let seen = staffSeen.get(b);
  if (!seen) staffSeen.set(b, seen = new Map());
  if (!seen.has(r.id)) seen.set(r.id, insurerClaim(r.receiptNo)?.staff ?? null);
  const staff = seen.get(r.id);
  if (!staff) return null;
  return { amount: staff.caseAmounts?.[r.caseIds.indexOf(c.id)] ?? null };
}

export function buildCaseView(b: Board, c: CaseRow): CaseView {
  const computed = b.est.get(c.id)!;
  // 담당자가 정해 지급한 건: 지급 전의 어림(범위·'담당자가 확인해 정해요'·'짝 건의 서류를 읽으면 …')을 현재형으로 보이지 않는다 (L5-8)
  const staffPaid = staffPaidOf(b, c);
  const e = !staffPaid ? computed : {
    ...computed,
    estimate: staffPaid.amount !== null
      ? {
        amount: staffPaid.amount, low: staffPaid.amount, high: staffPaid.amount, exact: true,
        lines: [{ label: "보험사 담당자가 정한 금액", amount: staffPaid.amount }], notes: [STAFF_PAID_NOTE],
      } satisfies Estimate
      : { ...computed.estimate, notes: [STAFF_PAID_NOTE] },
  };
  const deadline = deadlineOf(c);
  const left = daysLeftOf(deadline, b.today);
  const expired = isExpired(deadline, b.today);
  const hospital = c.hospitalId ? getHospital(c.hospitalId) : undefined;
  const s24Now = c.route === "s24" && hospital ? blockReason(hospital, c.date) : c.route === "s24" ? "NOT_LINKED" : null;
  // 서류로 확정한 금액이 0 인데 다른 서류가 '확인 필요'라 단계가 남은 건: 청구 대상으로 세지 않고, 서류를 더 달라고 하지 않는다 (v3 검토 ux-4)
  const nothing: SkipReason | null = isClaimable(c) && c.confirmed && e.estimate.exact && e.estimate.amount <= 0
    ? e.zeroReason ?? "below_deductible" : null;
  const open = isClaimable(c) && !nothing;
  const live = open || c.stage === "drafted";
  // 실손24 로 지금 보낼 수 없는 s24 건은 종이 경로의 서류 요건을 본다 (응답 없음은 잠깐일 수 있어, 사진이 다 있을 때만)
  const fb = live ? s24Fallback(c, b.cases, b.docs) : null;
  const needs = fb && (fb.permanent || fb.paperReady) ? fb.paperNeeds : docNeeds(c, b.cases, b.docs);
  // 고친 금액 때문에 담당자 확인으로 넘기는 영수증 (보낸 건은 청구 내역이 따로 말한다)
  const anyHeld = b.docs.find((d) => d.caseId === c.id && isLive(d) && isHeld(d));
  const heldRecord = anyHeld ? amountHoldOf(anyHeld.parsed) : null;
  // 담당자가 이미 금액을 정해 지급했으면 '고친 금액은 담당자가 확인해요'는 끝난 일이다 (L5-8)
  const heldAmt = staffPaid ? null : heldRecord;
  const hold = c.stage !== "claimed" ? heldAmt : null;

  // 같은 날 공제를 함께 나누는 짝 건 (K1): 아직 청구서에 없는 건의 금액은 '함께 보낼 때'의 금액이다
  const mateRows = (ids: readonly string[]) => ids.map((id) => b.cases.find((m) => m.id === id)).filter((m): m is CaseRow => !!m);
  const tog = !c.claimId && c.stage !== "claimed" && !isDead(c) ? mateRows(e.togetherIds) : [];
  const ap = !isDead(c) ? mateRows(e.apartIds) : [];
  const aloneEst = tog.length ? e.alone : null;
  const aloneZero = !!aloneEst && aloneEst.high <= 0;
  const partner: PartnerInfo = {
    est: e.estimate, aloneZero: aloneZero && !hold, togetherNames: tog.length ? [...new Set(tog.map((m) => m.hospitalName))].join("·") : null,
    apart: ap.length ? apartNote(ap, !!c.claimId) : null,
  };

  let nextAction: NextAction = "none";
  if (nothing) nextAction = "none";
  else if (c.stage === "drafted") nextAction = expired ? "none" : fb?.permanent && !fb.paperReady ? "need_docs" : "send";
  else if (c.stage === "review") nextAction = "review";
  else if (c.stage === "ready") nextAction = needs.missing.length ? "need_docs" : "send";
  else if (c.stage === "found") {
    nextAction = c.route === "s24" && !needs.missing.length && !(fb?.permanent) ? "send" : fb?.paperReady ? "send" : "need_docs";
  }

  const policy = b.policies.find((p) => p.id === e.policyId);
  const risk = riskScore({
    daysLeft: left, amount: e.estimate.amount, paperRoute: c.route === "paper",
    extraDocs: needsExtraDoc(needs.required), paidDoc: needsPaperDoc(needs.required),
    age: b.age, hasFamily: b.hasFamily, everClaimed: b.everClaimed,
  });
  // (6차 A02) '받지 못할 수도 있어요' — 청구 대상이고 아직 낸 돈만 아는 건에만 (고친 금액·담당자 지급 건은 아니다).
  // 판단은 mayNotPayFor 한 곳 — 청구서의 예상액(claim.ts draftClaim·removeFromDraft)도 같은 판단으로 작은 쪽을 0원으로 둔다 (6차 검증 P6)
  const mnp = open ? mayNotPayFor(b, c) : null;
  // 서류를 하나도 올리지 않은 동안은 '먼저 병원에 물어보세요' — 떼야 할 서류를 요구하지(missing) 않고 창구 목록(counterDocs)으로만 알린다.
  // 서류를 하나라도 올렸으면 진료였다고 보고 평소처럼 모자란 서류를 말한다. 청구서를 만들 때의 요건(draftClaim)은 그대로다
  const deferDocs = !!mnp && !b.docs.some((d) => d.caseId === c.id && d.status !== "rejected");
  const estimate: Estimate = mnp ? { ...e.estimate, low: 0, amount: 0, notes: [...e.estimate.notes, MAY_NOT_PAY_NOTE] } : e.estimate;
  const counterDocs = live ? counterDocsOf(c, needs.missing, fb, mnp, estimate.high) : [];
  const feeNote = live ? certFeeNote(needs.missing.filter(isFeeRequirement).length, estimate.high) : null;
  const missing = live && !deferDocs ? needs.missing : [];
  const hospitalView = hospital ? { hasApp: hospital.hasApp === 1, linkStatus: hospital.linkStatus, online: hospital.online === 1, phone: hospital.phone } : null;
  // (6차 — 5차 남은 한계) 이 건만 보내면 0원인데 짝 건을 지금 함께 담을 수 없다
  const waitMate = open && nextAction === "send" && aloneZero && !hold && !staffPaid ? waitMateOf(b, c) : null;
  const usual = fixJosa(explainOf(c, nextAction, needs.missing, e.estimate, open ? s24Now : null, { partner, fb, hold, deadline, expired, nothing })
    // 고친 영수증 금액이 찾을 때의 낸 돈과 달라 담당자에게 넘기는 건: 보내도 저절로 지급되지 않는다고 미리 말한다 (R3-1).
    // ready 단계는 explainOf 가 이 말로 시작한다 (R4-6). 청구서에 담긴 건 등은 그 단계의 말 뒤에 붙인다
    + (hold && c.stage !== "ready" ? ` ${heldText(c, hold, e.estimate)}` : ""));

  const anomaly = anomalyView(b, c);
  const suspect = isSuspect({ anomaly });
  const { cardPaymentId: _card, s24DocTypes, rxNo: _rx, receiptNo: _receipt, ...rest } = c;
  return {
    ...rest,
    // 금액이 0 으로 확정된 건은 화면에서 '청구 대상이 아닌 진료'로 보인다 (저장된 단계는 확인할 서류가 남아 'review' 일 수 있다)
    ...(nothing ? { stage: "skipped" as const, skipReason: nothing } : {}),
    estimate,
    zeroReason: nothing ?? e.zeroReason,
    // 청구서에 담겼어도 본인이 보내기 전까지는 기한이 흐른다 — 가족이 준비해 두고 보내지 않은 청구서도 임박을 알린다 (v3 검토 flow-5)
    // 중복 의심 건(받을 돈에 세지 않는 쪽)은 기한 임박으로 세지 않는다 — 원래 건이 기한을 알린다 (6차 검증 ADV-03)
    deadline, daysLeft: left, urgent: live && isUrgent(deadline, b.today) && !suspect,
    risk,
    required: needs.required, missing, docNotes: feeNote ? [...needs.notes, feeNote] : needs.notes,
    s24DocTypes: c.route === "s24" ? s24DocTypes ?? [] : [],
    // 고친 금액은 담당자가 확인한다 — 어림은 찾을 때의 낸 돈으로 하므로 '낸 돈'도 그 금액으로 보인다 (R4-6 의 화면 짝)
    // (견줄 결제 기록이 없는 건은 서류에서 읽은 금액으로 어림한다 — L5-1)
    ...(heldRecord ? { paid: heldRecord.found ?? heldRecord.ocrReceipt ?? c.paid } : {}),
    heldPaid: heldAmt ? heldAmt.receipt : null,
    heldKind: heldAmt ? holdKindOf(heldAmt) : null,
    docs: b.docs.filter((d) => d.caseId === c.id).map(docView),
    nextAction,
    // 조사는 받침에 맞게 서버에서 끝낸다 — 알림·도우미가 이 문장을 그대로 옮긴다
    explain: staffPaid ? `${STAFF_PAID_NOTE} 자세한 것은 '청구 내역'에서 볼 수 있어요.`
      : mnp ? fixJosa(`${mnp.why}${mnp.askFirst ? ` ${mnp.askFirst}` : ""} `
        + (deferDocs && counterDocs.length ? `보상받을 수 있는 진료였다면 창구에서 ${counterDocs.map((d) => d.label).join(", ")}을(를) 한 번에 받아 사진으로 올려 주세요.` : usual))
      // 짝 건을 지금 함께 담을 수 없는 건: 평소 말('… 건과 한 청구서에 함께 담아 보내야 해요 — 이 건만 보내면 …0원') 뒤에 짝 건의 사정을 붙인다
      : waitMate ? fixJosa(`${usual} ${waitMate.why}`) : usual,
    groupMates: c.groupKey ? b.cases.filter((m) => m.id !== c.id && m.groupKey === c.groupKey && !isDead(m)).map((m) => m.id) : [],
    togetherNote: tog.length ? togetherNote(tog, aloneZero) : null,
    aloneEstimate: aloneEst,
    apartNote: partner.apart,
    open,
    hospital: hospitalView,
    s24Now: open ? s24Now : null,
    planLabel: policy ? planSpec(policy).label : null,
    premium: c.confirmed && isOpen(c) ? premiumNotice(b, [c.id]) : null,
    belowRough: c.confirmed && e.estimate.exact && !staffPaid ? belowRoughOf(c, e.estimate, earlierRough(b, c)) : null,
    mayNotPay: mnp,
    waitMate: waitMate ? fixJosa(waitMate.text) : null,
    // (6차 A08) 목록 순서 — 화면에 보이는 값(어림·모자란 서류·신호)으로 센다. eval:gaps 와 AI 시험이 CaseView 로 다시 세는 값과 같다
    // 중복 의심 건은 점수 0 과 '먼저 확인해 주세요' — 목록에서는 청구 대상 건 맨 아래(order)에 선다 (6차 검증 ADV-03)
    priority: open && suspect ? { score: 0, why: SUSPECT_WHY }
      : open ? priorityOf(priorityInputOf({ daysLeft: left, estimate, route: c.route, missing, hospital: hospitalView, mayNotPay: mnp }))
        : { score: 0, why: "" },
    batchKey: open ? batchKeyOf({ hospitalKey: c.hospitalId ?? c.hospitalName, estHigh: estimate.high, daysLeft: left }) : null,
    counterDocs,
    anomaly,
    nameEdited: nameEditedOf(b, c),
  };
}

/** (6차 검증 ADV-01) 등록되지 않은 기관의 건인데, 그 건에 붙은 서류의 병원 이름을 사람이 고쳤다 (판독 칸의 origin 'user') */
function nameEditedOf(b: Board, c: CaseRow): boolean {
  if (c.hospitalId) return false;
  return b.docs.some((d) => d.caseId === c.id && d.status !== "rejected" && d.parsed?.fields?.hospitalName?.origin === "user");
}

/**
 * (6차 A02 · 검증 P6) '받지 못할 수도 있어요' 신호 — 건 보기와 청구서의 예상액(claim.ts draftClaim·removeFromDraft)이 같은 판단을 쓰게 꺼냈다.
 * 청구할 수 있는 건(찾음·확인 필요·준비됨)이나 청구서에 담긴(보내기 전) 건 가운데, 아직 낸 돈만 아는(어림) 건에만 붙는다.
 * 고친 금액으로 담당자 확인에 넘긴 건과 담당자가 정해 지급한 건은 아니다. 신호가 있으면 어림의 작은 쪽을 0원으로 둔다(모의 규칙)
 */
export function mayNotPayFor(b: Board, c: CaseRow): MayNotPay | null {
  if (!isClaimable(c) && c.stage !== "drafted") return null;
  const e = b.est.get(c.id);
  if (!e || e.estimate.exact || staffPaidOf(b, c)) return null;
  if (b.docs.some((d) => d.caseId === c.id && isLive(d) && isHeld(d))) return null;
  const fb = s24Fallback(c, b.cases, b.docs);
  const needs = fb && (fb.permanent || fb.paperReady) ? fb.paperNeeds : docNeeds(c, b.cases, b.docs);
  return mayNotPayOf({
    dept: c.dept, hospitalDepts: c.hospitalId ? deptsOf(c.hospitalId) : [], kind: c.kind, paid: c.foundPaid ?? c.paid,
    zeroPast: zeroPastOf(b, c), needsHospitalDocs: needs.missing.length > 0,
  });
}

/** (6차 A10) 저장된 이상 신호. 끝난 건(이미 청구한 이력·기한 지남 등으로 건너뜀)에는 보이지 않는다 */
function anomalyView(b: Board, c: CaseRow): CaseView["anomaly"] {
  const a = b.anomalies.get(c.id);
  if (!a || isDead(c)) return null;
  return { kind: a.kind, why: a.why, mateId: a.mateId, inTotal: a.inTotal };
}

/** 받지 못할 수도 있는 건의 어림에 덧붙이는 말 (6차 A02) */
const MAY_NOT_PAY_NOTE = "받지 못할 수도 있는 진료라 어림의 작은 쪽을 0원으로 잡았어요(모의 규칙).";

/** 같은 병원·같은 진료과의 지난 진료 가운데 서류로 0원이 정해진 것 (6차 A02 — '지난 판독 꼬리표') */
function zeroPastOf(b: Board, c: CaseRow): ZeroPast[] {
  const sameHospital = (m: CaseRow) => (c.hospitalId && m.hospitalId ? m.hospitalId === c.hospitalId : normName(m.hospitalName) === normName(c.hospitalName));
  return b.cases.flatMap((m) => {
    if (m.id === c.id || !m.confirmed || !sameHospital(m) || (m.dept ?? "") !== (c.dept ?? "")) return [];
    const x = b.est.get(m.id);
    if (!x || !x.estimate.exact || x.estimate.amount > 0 || !x.zeroReason) return [];
    return [{ date: m.date, paid: m.foundPaid ?? m.paid, zeroReason: x.zeroReason, labels: m.excludedWhy.map((w) => w.label) }];
  });
}

const VISIT_KIND_GUESS_NOTE = /입원 진료였을 수 있어요/;
const UNKNOWN_DETAIL_WHY = "비급여 진료가 있었는지 아직 몰라요. 있으면 이 서류도 필요하니 창구에서 처음부터 함께 달라고 하세요(없으면 병원이 '없다'고 해요).";

/**
 * 창구에서 처음부터 달라고 할 서류 (6차 A02·A06). 지금 모자란 서류(missing — 받지 못할 수도 있는 건은 미룬 서류) + 영수증을 읽기 전이라
 * 비급여 여부를 모르는 종이 외래면 진료비 세부내역서 + 입원이었을 수 있는 큰 카드 결제면 입·퇴원확인서.
 * '올리기 전에 말한 서류 = 영수증을 읽은 뒤 필요한 서류'가 되게 해, 병원에 두 번 가지 않게 한다.
 */
function counterDocsOf(c: CaseRow, missing: readonly DocRequirement[], fb: S24Fallback | null, mnp: MayNotPay | null, high: number): CounterDoc[] {
  if (!missing.length) return [];
  const ask = mnp?.askFirst ? "먼저 병원에 물어보고, 보상받을 수 있는 진료였다면 받아 오세요. " : "";
  const out: CounterDoc[] = missing.map((r) => ({
    label: r.label,
    why: `${isFeeRequirement(r) ? ask : ""}${r.why}${isFeeRequirement(r) ? ` ${CERT_FEE_TEXT}` : ""}`,
  }));
  const paper = c.route === "paper" || !!(fb && (fb.permanent || fb.paperReady));
  const has = (label: string) => out.some((d) => d.label === label);
  if (paper && c.kind === "outpatient" && c.coveredSelf == null && !has(DETAIL_LABEL)) out.push({ label: DETAIL_LABEL, why: UNKNOWN_DETAIL_WHY });
  if (paper && c.kind === "outpatient" && !c.confirmed && VISIT_KIND_GUESS_NOTE.test(c.note ?? "") && !has("입·퇴원확인서")) {
    out.push({ label: "입·퇴원확인서", why: `입원이었다면 필요해요 — 창구에서 입원이었는지 함께 물어보세요. ${CERT_FEE_TEXT}` });
  }
  const fee = certFeeNote(missing.filter(isFeeRequirement).length, high);
  return fee ? out.map((d) => (missing.some((r) => r.label === d.label && isFeeRequirement(r)) ? { ...d, why: `${d.why} ${fee}` } : d)) : out;
}

/**
 * 정렬: 할 일이 있는 건을 청구공백 점수 v2 높은 순(@/lib/ai/priority byPriority — 같으면 기한이 가까운 순, 6차 A08)으로,
 * 그다음 청구서에 담긴 건, 보낸 건, 건너뛴 건(최근 진료부터). 5차까지는 위험도(rules/risk.ts) 높은 순이었다 — 작고 서류가 번거로운 건이 위로 왔다
 */
function order(a: CaseView, b: CaseView): number {
  // 중복 의심 건(받을 돈에 세지 않는 쪽)은 청구 대상 건 가운데 맨 아래 — '지금 할 일'·TOP 3 에 들지 않는다 (6차 검증 ADV-03)
  const rank = (v: CaseView) => (v.open ? (isSuspect(v) ? 0.5 : 0) : v.stage === "drafted" ? 1 : v.stage === "claimed" ? 2 : 3);
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0) return byPriority(a, b);
  return b.date.localeCompare(a.date) || a.id.localeCompare(b.id);
}

export function viewsOf(b: Board): CaseView[] {
  return b.cases.map((c) => buildCaseView(b, c)).sort(order);
}

/** 그 사람의 건 전부. 화면은 open(청구 대상) · stage 로 걸러 쓴다 */
export function casesOf(userId: string): CaseView[] {
  const user = getUser(userId);
  return user ? viewsOf(loadBoard(user)) : [];
}

/** 건 하나. 지금 보고 있는 사람(ctx.subject)의 건이 아니면 404 */
export function caseView(ctx: Ctx, caseId: string): CaseView {
  const b = loadBoard(ctx.subject);
  const c = b.cases.find((x) => x.id === String(caseId ?? ""));
  if (!c) throw new AppError("그 진료 건을 찾지 못했어요.", 404);
  return buildCaseView(b, c);
}

// ───────────────────────── 요약 ─────────────────────────

export interface Summary {
  userId: string;
  /** 조회 동의를 마치고 '찾기'를 한 번이라도 했는가 */
  linked: boolean;
  lastSyncAt: string | null;
  /** 청구할 수 있는 건 수와 예상 금액 범위 */
  open: number;
  low: number;
  high: number;
  /** 모든 건의 금액이 서류로 확정됐는가 */
  exact: boolean;
  /**
   * 금액이 어림인 청구 대상 건을 이유로 나눈 수 (v3 2차 검토 R2-13).
   *   beforeDocs: 이 건의 서류를 아직 읽지(확인하지) 않아 어림 — '서류를 읽기 전의 어림'은 이것만 센다
   *   waitingPartner: 서류는 다 확인했지만 공제를 함께 나누는 같은 날 다른 건(약국 등)의 서류가 아직이라 어림
   */
  beforeDocs: number;
  waitingPartner: number;
  /** (v3 4차 검토 R4-6) 고친 영수증 금액 때문에 보험사 담당자가 병원 기록으로 산정할 건 — 찾을 때의 낸 돈으로 어림한다. beforeDocs 에 세지 않는다 */
  held: number;
  /**
   * 기한이 90일 이하로 남은 건 수와 가장 가까운 기한 — 청구 대상 건과, 청구서에 담겨 본인의 보내기를 기다리는 건을 함께 센다
   * (가족이 준비해 두고 아직 보내지 않은 청구서의 기한도 흐르기 때문 — v3 검토 flow-5)
   */
  urgent: number;
  nearestDeadline: string | null;
  /** urgent 가운데 청구서에 담겨 보내기를 기다리는 건 수 */
  urgentDrafted: number;
  /**
   * 바로 청구서를 만들 수 있는 건 / 서류가 더 필요한 건 / 읽은 값을 확인해야 하는 건.
   * (6차) sendable 은 waitMate(혼자 보내면 0원인데 같은 날 짝 건을 지금 함께 담을 수 없는 건)를 뺀다 — 그런 건은 waitMate 로 센다.
   * (6차 검증 ADV-02) 중복 의심 건(isSuspect — 받을 돈에 세지 않는 쪽)도 뺀다
   */
  sendable: number;
  needDocs: number;
  review: number;
  /** (6차 — 5차 남은 한계) '같은 날 다른 건과 함께' 보내야 해서 지금은 혼자 보낼 수 없는 건 수 (CaseView.waitMate 가 있는 건) */
  waitMate: number;
  /**
   * (6차 A02) 합계 두 겹 — '확실한 편'과 그 위로 더 받을 수 있는 몫.
   *   sure  받지 못할 수도 있는 건(mayNotPay)을 뺀 청구 대상 건의 어림 작은 쪽 합 (받지 못할 수도 있는 건의 작은 쪽은 0원이라 low 와 같다)
   *   maybe sure 위로 더 받을 수 있는 몫 = high − sure (어림의 폭 + 받지 못할 수도 있는 건의 큰 쪽)
   *   mayNotPay · mayNotPayHigh  받지 못할 수도 있는 건 수와 그 건들의 큰 쪽 합 — '그중 받지 못할 수도 있는 건 N건, 많게는 …원'
   * sure ≤ 받을 돈 ≤ sure + maybe 가 되게 하는 것이 목표다(모의 산식 안에서 — eval:gaps 의 '두 겹' 포함)
   */
  sure: number;
  maybe: number;
  mayNotPay: number;
  mayNotPayHigh: number;
  /**
   * (6차 A10) 이상 신호(CaseView.anomaly)가 붙은 청구 대상 건 수와, 그 가운데 같은 진료로 보여 받을 돈 합계에서 뺀(한 번만 센) 건 수.
   * notCounted 건은 open·sendable 등 건수에는 들어가고 low·high·sure·maybe·mayNotPayHigh 에서만 빠진다
   */
  anomaly: number;
  notCounted: number;
  /** 실손24 로 보낼 수 있는 건 / 종이 서류가 필요한 건 */
  s24: number;
  paper: number;
  /** 본인의 '보내기'를 기다리는 청구서 수 */
  drafts: number;
  /** 보낸 건 수와 청구 대상이 아닌 건 수 */
  claimed: number;
  skipped: number;
  /** 지난번 찾기에서 진료내역을 조회하지 못한 병원 (운영시간 외·점검 중). 그 병원의 진료는 빠졌을 수 있다 */
  unreachable: Unreachable[];
}

export interface Unreachable {
  hospitalId: string;
  hospitalName: string;
  reason: S24Block;
  message: string;
  /** 조회하지 못한 때 (찾기를 누른 때) */
  at: string;
}

export function summaryOfBoard(b: Board, views: readonly CaseView[] = viewsOf(b)): Summary {
  const open = views.filter((v) => v.open);
  const waiting = views.filter((v) => v.stage === "drafted");
  const urgent = [...open, ...waiting].filter((v) => v.urgent);
  // (6차 A10) 같은 진료로 보이는 짝 가운데 의심 쪽은 합계에 세지 않는다 — 한 번만 센다
  const counted = open.filter((v) => !v.anomaly || v.anomaly.inTotal);
  const flagged = counted.filter((v) => v.mayNotPay);
  const low = counted.reduce((s, v) => s + v.estimate.low, 0);
  const high = counted.reduce((s, v) => s + v.estimate.high, 0);
  const sure = counted.filter((v) => !v.mayNotPay).reduce((s, v) => s + v.estimate.low, 0);
  return {
    userId: b.user.id,
    linked: b.user.linked === 1,
    lastSyncAt: b.user.lastSyncAt,
    open: open.length,
    low,
    high,
    exact: open.every((v) => v.estimate.exact),
    beforeDocs: open.filter((v) => !v.estimate.exact && v.estimate.roughReason !== "group_partner" && v.estimate.roughReason !== "held").length,
    waitingPartner: open.filter((v) => !v.estimate.exact && v.estimate.roughReason === "group_partner").length,
    held: open.filter((v) => !v.estimate.exact && v.estimate.roughReason === "held").length,
    urgent: urgent.length,
    // 중복 의심 건은 가장 가까운 기한에서 뺀다 (6차 검증 ADV-03 — urgent 는 CaseView.urgent 가 이미 뺐다)
    nearestDeadline: [...open, ...waiting].filter((v) => v.daysLeft >= 0 && !isSuspect(v)).map((v) => v.deadline).sort()[0] ?? null,
    urgentDrafted: urgent.filter((v) => v.stage === "drafted").length,
    // 중복 의심 건은 '바로 보낼 수 있어요'에서 뺀다 — '확인해 주세요'를 거쳐 따로 청구한다 (6차 검증 ADV-02)
    sendable: open.filter((v) => v.nextAction === "send" && !v.waitMate && !isSuspect(v)).length,
    needDocs: open.filter((v) => v.nextAction === "need_docs").length,
    review: open.filter((v) => v.nextAction === "review").length,
    waitMate: open.filter((v) => v.waitMate).length,
    sure,
    maybe: high - sure,
    mayNotPay: flagged.length,
    mayNotPayHigh: flagged.reduce((s, v) => s + v.estimate.high, 0),
    anomaly: open.filter((v) => v.anomaly).length,
    notCounted: open.length - counted.length,
    s24: open.filter((v) => v.route === "s24").length,
    paper: open.filter((v) => v.route === "paper").length,
    drafts: b.claims.filter((c) => c.state === "draft").length,
    claimed: views.filter((v) => v.stage === "claimed").length,
    skipped: views.filter((v) => v.stage === "skipped").length,
    unreachable: unreachableOf(b.user.id),
  };
}

// ───────────────────────── 조회하지 못한 병원 (찾기 결과) ─────────────────────────

/**
 * 찾기에서 진료내역을 조회하지 못한 병원을 사람마다 남겨 둔다 — 찾기를 마친 뒤에도 첫 화면이
 * '이 병원의 진료는 빠졌을 수 있어요'를 알릴 수 있게. 새로 찾을 때마다 갈아 끼운다.
 * 테이블(ci_unreachable)은 모듈 스키마에 있다 — 6차에 요청마다 테이블을 만들던 DDL 을 없앴다. 시연 초기화가 비운다.
 */
export function saveUnreachable(userId: string, list: readonly Omit<Unreachable, "at">[], at: string): void {
  run("DELETE FROM ci_unreachable WHERE userId = ?", userId);
  for (const u of list) {
    run(
      "INSERT OR REPLACE INTO ci_unreachable (userId,hospitalId,hospitalName,reason,message,at) VALUES (?,?,?,?,?,?)",
      userId, u.hospitalId, u.hospitalName, u.reason, u.message, at,
    );
  }
}

export function unreachableOf(userId: string): Unreachable[] {
  return all<Unreachable>("SELECT hospitalId, hospitalName, reason, message, at FROM ci_unreachable WHERE userId = ? ORDER BY hospitalName, hospitalId", userId);
}

/** 가족 화면·첫 화면용 요약: 건수 · 금액 범위 · 임박 건수 · 보내기를 기다리는 청구서 수 */
export function summaryFor(userId: string): Summary | null {
  const user = getUser(userId);
  return user ? summaryOfBoard(loadBoard(user)) : null;
}

/** 기한 임박 덧말: 청구 대상 가운데 몇 건, 보내기를 기다리는 청구서에 몇 건 */
export function urgentText(s: Pick<Summary, "urgent"> & Partial<Pick<Summary, "urgentDrafted">>): string {
  const drafted = s.urgentDrafted ?? 0;
  const open = s.urgent - drafted;
  return (open > 0 ? ` 그중 ${open}건은 청구 기한이 석 달도 남지 않았어요.` : "")
    + (drafted > 0 ? ` 보내기를 기다리는 청구서에도 기한이 석 달도 남지 않은 진료가 ${drafted}건 있어요.` : "");
}

/**
 * 받을 돈 합계의 덧말 — 확정한 건, 서류를 읽기 전의 어림, 같은 날 짝 건을 기다리는 어림을 나눠 말한다 (v3 2차 검토 R2-13 —
 * 서류를 다 읽은 건까지 '서류를 읽기 전의 어림'으로 세었다). 모두 확정이면(또는 건이 없으면) null.
 * 화면의 components/cases/text.ts estimateNote 를 대신할 수 있게 같은 첫 두 문장을 쓴다.
 */
export function estimateNoteText(s: Pick<Summary, "open" | "exact" | "beforeDocs" | "waitingPartner"> & Partial<Pick<Summary, "held">>): string | null {
  const n = s.open;
  if (n === 0 || s.exact) return null;
  const held = s.held ?? 0;
  const rough = s.beforeDocs + s.waitingPartner + held;
  const done = Math.max(0, n - rough);
  if (done === 0 && s.waitingPartner === 0 && held === 0) return "서류를 읽기 전의 어림이에요. 영수증을 읽으면 정확해져요.";
  const parts = [
    done > 0 ? `${done}건은 서류로 확인한 금액` : "",
    s.beforeDocs > 0 ? `${s.beforeDocs}건은 서류를 읽기 전의 어림` : "",
    s.waitingPartner > 0 ? `${s.waitingPartner}건은 서류는 읽었지만 같은 날 다른 건(약국 등)의 서류를 기다리는 어림` : "",
    // R4-6: 고친 금액은 확정이 아니다 — 담당자가 병원 기록으로 정한다
    held > 0 ? `${held}건은 고친 금액이라 보험사 담당자가 정할 때까지 찾을 때의 낸 돈으로 어림한 금액` : "",
  ].filter(Boolean);
  return `${n}건 가운데 ${parts.join(", ")}이에요.`;
}

/** 요약을 한 문장으로 (알림·도우미가 쓴다) */
export function summaryText(s: Pick<Summary, "open" | "low" | "high" | "urgent"> & Partial<Pick<Summary, "urgentDrafted">>, who?: User): string {
  if (!s.open) return (s.urgentDrafted ?? 0) > 0 ? `새로 청구할 진료는 없어요.${urgentText(s)}` : "지금은 받지 못한 보험금이 없어요.";
  const head = who ? `${who.name} 님이 ` : "";
  return `${head}청구할 수 있는 진료가 ${s.open}건, 모두 받으면 ${rangeIs(s.low, s.high)}.${urgentText(s)}`;
}
