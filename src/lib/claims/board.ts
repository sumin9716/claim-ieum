/**
 * 한 사람의 건 전체를 놓고 하는 계산: 묶음 번호, 예상 보험금, 서류 요건, 단계 다시 정하기.
 *
 * 예상 보험금은 저장하지 않고 볼 때마다 다시 계산한다 — 같은 날 외래와 약국의 합산 공제, 연간 한도처럼
 * 다른 건에 따라 달라지는 값이라, 한 건이 바뀌면 나머지도 따라 바뀌어야 하기 때문이다.
 * 병원·실손24 에는 묻지 않는다(조회 이력이 남는 실손24 조회는 '찾기'에서만 한다).
 */
import { age as ageOf, helpersOf, policiesOf } from "../core";
import { daysBetween } from "../dates";
import { today } from "../db";
import { josa, won } from "../format";
import { claimHistory, type ClaimHistoryRow } from "../mydata";
import {
  assignGroupKeys, deadlineOf, emptyUsage, estimateCases, isExpired, isModeledPlan, missingDocs, policyOn, requiredDocs, roughEstimateGroup, ruleCaseOf,
  planSpec, tagAmounts, usageKey, type DocRequirement, type RoughEstimate, type RoughInput, type Usage,
} from "../rules";
import type { DocType, Estimate, Policy, SkipReason, User, VisitKind } from "../types";
import {
  anomaliesOfUser, casesOfUser, claimsOfUser, docsOfUser, updateCase, updateDoc, type CaseAnomaly, type CaseRow, type ClaimRow, type DocRow, type StoredParsed,
} from "./store";
import { tagRows, TAG_LABEL } from "./tags";

// ───────────────────────── 작은 도구 ─────────────────────────

/** 병원 이름을 견줄 때의 모양: 공백을 뺀다 */
export const normName = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, "");

/**
 * 다시 살아나지 않는 건너뜀: 이미 청구함 · 기한 지남 · 계약 없음
 * · (6차 A18) 아직 계산하지 않는 계약(5세대) · 본인이 '이미 다른 곳에서 청구했어요'로 표시함(되돌리기는 markClaimedElsewhere 로만 — 단계 다시 정하기가 풀지 않는다)
 */
const DEAD: readonly SkipReason[] = ["claimed", "expired", "no_policy", "plan_not_modeled", "claimed_elsewhere"];
export const isDead = (c: Pick<CaseRow, "stage" | "skipReason">) => c.stage === "skipped" && !!c.skipReason && DEAD.includes(c.skipReason);

/** 아직 청구서에 담기지 않았고, 서류나 금액에 따라 단계가 달라질 수 있는 건 */
export const isOpen = (c: Pick<CaseRow, "stage" | "skipReason">) =>
  c.stage === "found" || c.stage === "reading" || c.stage === "review" || c.stage === "ready" || (c.stage === "skipped" && !isDead(c));

/** 지금 청구 대상으로 세는 건 (찾음 · 확인 필요 · 준비됨) */
export const isClaimable = (c: Pick<CaseRow, "stage">) => c.stage === "found" || c.stage === "reading" || c.stage === "review" || c.stage === "ready";

const RECEIPTS: readonly (DocType | "unknown")[] = ["receipt", "simple_receipt", "pharmacy_receipt"];
export const isReceiptType = (t: DocType | "unknown") => RECEIPTS.includes(t);

/** 판독이 끝났고 버려지지 않은 서류 */
export const isLive = (d: Pick<DocRow, "status" | "readState">) => d.status !== "rejected" && d.readState === "done";

const fieldOf = (p: StoredParsed | null, key: keyof StoredParsed["fields"]) => p?.fields[key]?.value ?? null;
export const numField = (p: StoredParsed | null, key: keyof StoredParsed["fields"]): number | null => {
  const v = fieldOf(p, key);
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};
export const strField = (p: StoredParsed | null, key: keyof StoredParsed["fields"]): string | null => {
  const v = fieldOf(p, key);
  return typeof v === "string" && v.trim() ? v.trim() : null;
};
const checkOk = (p: StoredParsed | null, id: string) => p?.checks.find((c) => c.id === id)?.ok;

// ───────────────────────── 서류 → 건의 금액 ─────────────────────────

/**
 * 이 서류의 금액을 믿고 써도 되는가.
 * 검증을 통과한(ok) 서류는 쓴다. 실손24 로 받은 서류는 판독이 '확인 필요'여도, 금액 검산이 맞고 환자부담 총액이
 * 진료내역 조회에서 병원이 알려 준 금액과 같으면 쓴다 — 조회 금액이 독립된 확인값이기 때문이다(이름 글자가 흐린 정도로 금액을 버리지 않는다).
 */
function moneyUsable(d: DocRow, c: CaseRow): boolean {
  if (!isLive(d) || !d.parsed) return false;
  // 고친 금액이 카드 결제액과 달라 보험사 담당자에게 넘기는 영수증(R3-1)은 청구인이 주장하는 금액으로 청구서에 담는다 — 지급은 담당자가 정한다
  if (d.status === "ok" || isHeld(d)) return true;
  if (d.source !== "s24") return false;
  const p = d.parsed;
  const s = numField(p, "coveredSelf"), f = numField(p, "fullSelf"), n = numField(p, "noncovered"), t = numField(p, "patientTotal");
  if (s === null || f === null || n === null) return false;
  if (checkOk(p, "sum_total") !== true) return false;
  if (d.docType === "detail") return checkOk(p, "rows_sum") === true && checkOk(p, "row_split") === true;
  return checkOk(p, "sum_patient") === true && t !== null && t === c.paid;
}

export interface ApplyResult {
  /** 영수증과 세부내역서의 금액이 서로 달라 세부내역서를 '확인 필요'로 돌렸다 */
  mismatch: boolean;
  /** 이름을 읽지 못한 비급여 줄의 금액 합 */
  unnamedNoncovered: number;
  /** 같은 진료의 서류끼리 질병분류기호가 달라 서류를 '확인 필요'로 돌렸다 */
  kcdConflict: boolean;
  /** 영수증의 환자부담 총액이 찾을 때의 낸 돈(카드 결제 · 실손24 조회)과 달라 영수증을 '확인 필요'로 돌렸다 */
  paidMismatch: boolean;
}

const MONEY_KEYS = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"] as const;
export const PAID_MISMATCH = "영수증의 환자부담 총액";
/** 실손24 로 받은 영수증의 금액을 견주는 '찾을 때의 금액'의 이름 — 실손24 경로 건은 실손24 진료 기록으로 찾았다 (R4-4) */
export const RECEIVED_FOUND_HOW = "실손24 진료 기록의 금액";

/**
 * 영수증 금액이 찾을 때의 낸 돈(카드 결제 · 실손24 조회)과 다를 때 사람이 고르는 까닭 (v3 2차 검토 R2-3).
 * 화면은 이 목록을 그대로 보여 준다. 까닭을 고르면 영수증 금액을 건의 금액으로 쓰고, 고른 까닭은 서류의 검사 기록(paid_match)에 남는다.
 * '잘 모르겠어요'를 고르거나 까닭 없이 확인하면 예전처럼 '확인 필요'에 남는다 (잘못 고친 금액이 그냥 통과하지 않게).
 *  - split_payment: 진료비 일부를 현금이나 다른 카드로 냈다 → 영수증 금액이 카드 결제보다 커야 맞다
 *  - combined_payment: 같은 날 다른 진료(약국 등)와 한 번에 결제했다 → 영수증 금액이 카드 결제보다 작아야 맞다
 * 방향이 맞지 않는 까닭은 받지 않는다 (금액을 몇 배로 잘못 적고 아무 까닭이나 고르는 것을 막는다).
 */
export const PAID_MISMATCH_REASONS = [
  { id: "split_payment", label: "일부를 현금·다른 카드로 냈어요" },
  { id: "combined_payment", label: "영수증 금액이 맞아요 (카드 결제가 다른 진료와 합쳐졌어요)" },
  { id: "unsure", label: "잘 모르겠어요" },
] as const;
export type PaidMismatchReason = (typeof PAID_MISMATCH_REASONS)[number]["id"];
export const paidReasonLabel = (r: PaidMismatchReason) => PAID_MISMATCH_REASONS.find((x) => x.id === r)?.label ?? r;

/** 사람이 고른 까닭의 기록. 판독 결과(parsed JSON)에 덧붙여 보관한다 — 그때의 두 금액이 지금과 같을 때만 쓴다 */
export interface PaidReasonRecord {
  reason: Exclude<PaidMismatchReason, "unsure">;
  /** 고를 때의 영수증 금액(본인부담금 + 전액본인부담 + 비급여)과 찾을 때의 낸 돈 */
  receipt: number;
  found: number;
  /** 고른 사람과 날짜 */
  by: string;
  at: string;
}
export const paidReasonOf = (p: StoredParsed | null): PaidReasonRecord | null =>
  ((p as (StoredParsed & { paidReason?: PaidReasonRecord }) | null)?.paidReason ?? null);
/** 영수증의 환자부담 금액(세 칸의 합). 하나라도 읽지 못했으면 null */
export const receiptPaid = (p: StoredParsed | null): number | null => {
  const s = numField(p, "coveredSelf"), f = numField(p, "fullSelf"), n = numField(p, "noncovered");
  return s === null || f === null || n === null ? null : s + f + n;
};
/** 고른 까닭이 두 금액의 방향과 맞는가 */
export const reasonFits = (reason: PaidMismatchReason, receipt: number, found: number) =>
  (reason === "split_payment" && receipt > found) || (reason === "combined_payment" && receipt < found);

/** 영수증의 판독한 그대로의 금액 (사람이 처음 고치기 전에 남겨 둔 값). 남겨 둔 것이 없으면 null */
export interface OcrMoney { coveredSelf: number | null; fullSelf: number | null; noncovered: number | null }
export const ocrMoneyOf = (p: StoredParsed | null): OcrMoney | null => ((p as (StoredParsed & { ocrMoney?: OcrMoney }) | null)?.ocrMoney ?? null);

/**
 * 담당자 확인으로 넘기는 영수증의 기록 (v3 3차 검토 R3-1).
 * 사람이 판독한 금액을 고쳤고 그 고친 금액이 찾을 때의 낸 돈(카드 결제 등)과 다를 때 '금액이 다른 까닭'을 골라도 통과(ok)시키지 않는다 —
 * 까닭 고르기 하나로 부풀린 금액이 통과하던 길(1차 access-1 우회)을 막는다. 대신 이 기록을 남기고 서류는 '확인 필요'에 두되,
 * 본인 확인은 끝난 것으로 보아(isHeld) 청구서에 담아 보낼 수 있게 한다. 보험사는 이 청구를 자동 지급하지 않고 담당자 확인으로 보낸다.
 * receipt: 고친 영수증 금액 · found: 찾을 때의 낸 돈 · ocrReceipt: 판독한 그대로의 금액(세 칸 중 읽지 못한 칸이 있으면 null)
 *
 * (v3 5차 검토 L5-1) 고친 금액을 견줄 독립된 값이 없는 두 경우도 같은 길로 보낸다 — 전에는 그대로 확정돼 자동 지급됐다:
 *  - no_record: 견줄 결제 기록이 없는 건(/upload 로 만든 현금 건 — 찾을 때의 낸 돈이 없다)의 금액을 고쳤다. found 는 null
 *  - split_moved: 합계는 서류에서 읽은 것·찾을 때의 낸 돈과 같은데 급여·비급여 나눔만 다르게 고쳤다 (비급여를 급여로 옮기면 보험금이 늘어난다)
 * 이 둘은 까닭을 고르는 길이 아니라서 reason 이 null 이다. kind 가 없는 예전 기록은 mismatch 로 읽는다(holdKindOf)
 */
export type AmountHoldKind = "mismatch" | "no_record" | "split_moved";
export interface AmountHoldRecord {
  reason: Exclude<PaidMismatchReason, "unsure"> | null;
  receipt: number;
  found: number | null;
  ocrReceipt: number | null;
  by: string;
  at: string;
  kind?: AmountHoldKind;
}
export const amountHoldOf = (p: StoredParsed | null): AmountHoldRecord | null =>
  ((p as (StoredParsed & { amountHold?: AmountHoldRecord }) | null)?.amountHold ?? null);
export const holdKindOf = (h: Pick<AmountHoldRecord, "kind">): AmountHoldKind => h.kind ?? "mismatch";
/** 담당자 확인으로 넘기는 영수증의 사유 글의 머리 (이 글만 남은 '확인 필요' 영수증이 isHeld 다) */
export const AMOUNT_HOLD = "고친 금액";
/** 찾을 때의 낸 돈을 부르는 짧은 말 (카드 결제액 / 실손24 진료내역의 낸 돈) */
export const foundShort = (c: Pick<CaseRow, "cardPaymentId">) => (c.cardPaymentId ? "카드 결제액" : "실손24 진료내역의 낸 돈");
/** 왜 담당자에게 넘기는지의 짧은 말 — 글은 언제나 '고친 금액'으로 시작한다(isHeld 가 이 머리로 알아본다) */
export const holdWhy = (c: Pick<CaseRow, "cardPaymentId"> | null, h: Pick<AmountHoldRecord, "kind">): string => {
  const kind = holdKindOf(h);
  if (kind === "no_record") return `${AMOUNT_HOLD}을 견줄 결제 기록이 없어요`;
  if (kind === "split_moved") return `${AMOUNT_HOLD}의 급여·비급여 나눔이 서류에서 읽은 것과 달라요`;
  return `${AMOUNT_HOLD}이 ${josa(c ? foundShort(c) : "찾을 때의 낸 돈", "과/와")} 달라요`;
};
const HOLD_TAIL = "보험사 담당자가 확인해요(모의). 이대로 청구서에 담아 보낼 수 있지만 저절로 지급되지 않아요";
export const amountHoldText = (c: Pick<CaseRow, "cardPaymentId"> | null, h: Pick<AmountHoldRecord, "receipt" | "found" | "ocrReceipt" | "kind">) => {
  const kind = holdKindOf(h);
  const read = h.ocrReceipt !== null ? `. 서류에서 읽은 금액은 ${won(h.ocrReceipt)}이에요` : "";
  if (kind === "no_record") return `${AMOUNT_HOLD}(${won(h.receipt)})을 견줄 결제 기록이 없어요 — ${HOLD_TAIL}${read}`;
  if (kind === "split_moved") return `${AMOUNT_HOLD}의 급여·비급여 나눔이 서류에서 읽은 것과 달라요 — ${HOLD_TAIL}. 합계(${won(h.receipt)})는 같아요`;
  return `${AMOUNT_HOLD}(${won(h.receipt)})이 ${josa(`${c ? foundShort(c) : "찾을 때의 낸 돈"}(${won(h.found ?? 0)})`, "과/와")} 달라요 — ${HOLD_TAIL}${read}`;
};

/**
 * 본인 확인은 끝났고 남은 것은 보험사 담당자 확인뿐인 영수증인가 (R3-1): '확인 필요'이지만 사유가 고친 금액 표시 하나뿐이고,
 * 기록의 금액이 지금 영수증 금액과 같다. 단계(refreshStages)·서류 요건·보내는 서류에서는 통과한 서류처럼 센다
 */
export function isHeld(d: Pick<DocRow, "status" | "docType" | "parsed" | "issues">): boolean {
  if (d.status !== "review" || !isReceiptType(d.docType) || !d.parsed) return false;
  const h = amountHoldOf(d.parsed);
  return !!h && receiptPaid(d.parsed) === h.receipt && d.issues.length > 0 && d.issues.every((x) => x.startsWith(AMOUNT_HOLD));
}
/** 담당자 확인으로 넘기는 영수증(isHeld)이 붙은 건과 그 기록 — 그 건의 금액은 확정이 아니다 (R4-6) */
export const heldCases = (docs: readonly DocRow[]): Map<string, AmountHoldRecord> =>
  new Map(docs.filter((d) => d.caseId && isLive(d) && isHeld(d)).map((d) => [d.caseId!, amountHoldOf(d.parsed)!]));
/** estimateAll 에 넘기는 '담당자 확인으로 넘긴 건' — 기록까지 주면 견줄 결제 기록이 없는 건을 서류에서 읽은 금액으로 어림한다 (L5-1) */
export type HeldCases = ReadonlySet<string> | ReadonlyMap<string, AmountHoldRecord>;
/** 청구서에 담을 수 있는(통과했거나 담당자 확인으로 넘기는) 서류 */
export const usableDoc = (d: Pick<DocRow, "status" | "docType" | "parsed" | "issues">) => d.status === "ok" || isHeld(d);

/**
 * 건에 붙은 서류에서 금액·종류·질병분류기호·꼬리표를 다시 뽑아 건에 적는다.
 * 서류가 바뀔 때(올림 · 사람이 고침 · 전송받은 서류를 읽음)마다 부른다. 단계는 바꾸지 않는다(refreshStages 의 일).
 */
export function applyDocs(c: CaseRow, docs: readonly DocRow[]): ApplyResult {
  const mine = docs.filter((d) => d.caseId === c.id && isLive(d));
  // 같은 종류가 여럿이면 나중에 온 것을 쓴다
  const last = (pred: (d: DocRow) => boolean) => [...mine].reverse().find(pred);
  let receipt = last((d) => isReceiptType(d.docType) && moneyUsable(d, c));
  let detail = last((d) => d.docType === "detail" && moneyUsable(d, c));
  const patch: Partial<CaseRow> = {};
  const out: ApplyResult = { mismatch: false, unnamedNoncovered: 0, kcdConflict: false, paidMismatch: false };

  // 찾을 때 알았던 낸 돈(카드 결제 금액 · 실손24 조회의 환자부담 총액)은 서류와 따로 온 확인값이다.
  // 영수증의 금액이 그와 다르면 잘못 읽었거나(사람이 잘못 고친 것 포함) 다른 진료의 영수증이다 — 건의 금액에 쓰지 않고 사람이 보게 한다
  const foundPaid = c.foundPaid ?? null;
  if (receipt?.parsed && foundPaid !== null) {
    const p = receipt.parsed;
    const total = numField(p, "coveredSelf")! + numField(p, "fullSelf")! + numField(p, "noncovered")!;
    // 사람이 서류를 보고 '금액이 다른 까닭'을 골라 확인했으면(R2-3) 영수증 금액을 쓴다 — 고를 때의 두 금액이 지금과 같을 때만
    const why = paidReasonOf(p);
    const hold = amountHoldOf(p);
    // 담당자 확인으로 넘긴 영수증(R3-1)은 금액 차이를 이미 표시했다 — 같은 두 금액이면 다시 묻지 않는다
    const explained = (!!why && why.receipt === total && why.found === foundPaid && reasonFits(why.reason, total, foundPaid))
      || (!!hold && hold.receipt === total && hold.found === foundPaid);
    if (total !== foundPaid && !explained) {
      out.paidMismatch = true;
      // 실손24 로 받은 영수증: 같은 병원이 같은 진료 기록에서 보낸 서류라 찾을 때의 금액(실손24 진료 기록)과 정당하게 다를 수 없다 —
      // 다르면 잘못 읽었거나 잘못 고친 것이다. 까닭을 고르는 길은 내놓지 않는다 (v3 4차 검토 R4-4)
      const issue = receipt.source === "s24"
        ? `${PAID_MISMATCH}(${won(total)})이 ${josa(`${RECEIVED_FOUND_HOW}(${won(foundPaid)})`, "과/와")} 달라요 — 서류의 숫자를 다시 확인해 주세요`
        : `${PAID_MISMATCH}(${won(total)})이 ${josa(`${c.cardPaymentId ? "카드로 결제한 금액" : "실손24 진료내역의 낸 돈"}(${won(foundPaid)})`, "과/와")} 달라요. `
          + "같은 진료의 영수증인지, 금액을 바르게 읽고 적었는지 확인해 주세요. 금액이 맞으면 다른 까닭(일부 현금 결제 등)을 골라 확인할 수 있어요";
      updateDoc(receipt.id, {
        status: "review", issues: [...receipt.issues.filter((x) => !x.startsWith(PAID_MISMATCH)), issue],
        reviewFields: [...new Set([...receipt.reviewFields, ...MONEY_KEYS])],
      });
      receipt = undefined;
    }
  }

  if (receipt?.parsed) {
    const p = receipt.parsed;
    const s = numField(p, "coveredSelf")!, f = numField(p, "fullSelf")!, n = numField(p, "noncovered")!;
    patch.coveredSelf = s;
    patch.fullSelf = f;
    patch.noncovered = n;
    patch.paid = s + f + n;
    patch.receiptNo = receipt.receiptNo;
    // '입원이었을 수 있다'는 덧말은 영수증을 읽기 전의 어림이었다
    patch.note = null;
    // 외래·입원과 진료기간은 영수증의 표시가 답이다 (카드 결제만 보고는 알 수 없었다).
    // 병원 기록과 이어진 건(실손24 조회)은 병원이 알려 준 값이 이미 있으므로 읽은 글자로 덮어쓰지 않는다
    if (!c.visitId) {
      const kind: VisitKind | null = receipt.docType === "pharmacy_receipt" ? "pharmacy" : p.kind;
      if (kind) patch.kind = kind;
      if (receipt.periodStart) {
        patch.date = receipt.periodStart;
        patch.endDate = receipt.periodEnd && receipt.periodEnd >= receipt.periodStart ? receipt.periodEnd : receipt.periodStart;
      }
    }
    const dept = strField(p, "dept");
    if (dept && !c.dept) patch.dept = dept;
  } else {
    patch.coveredSelf = null;
    patch.fullSelf = null;
    patch.noncovered = null;
    patch.receiptNo = null;
  }

  // 세부내역서의 합계가 영수증과 다르면 다른 진료의 서류이거나 잘못 읽은 것이다 — 쓰지 않고 사람이 보게 한다
  if (receipt?.parsed && detail?.parsed) {
    const same = (["coveredSelf", "fullSelf", "noncovered"] as const).every((k) => numField(detail!.parsed, k) === numField(receipt.parsed, k));
    if (!same) {
      out.mismatch = true;
      const issue = "영수증과 세부내역서의 금액이 서로 달라요. 같은 진료의 서류인지 확인해 주세요";
      if (detail.status === "ok") {
        updateDoc(detail.id, {
          status: "review", issues: [...detail.issues.filter((x) => x !== issue), issue],
          reviewFields: [...new Set([...detail.reviewFields, "coveredSelf", "fullSelf", "noncovered"] as const)],
        });
      }
      detail = undefined;
    }
  }

  if (detail?.parsed) {
    // 세부내역서의 일수 칸은 판독하지 않는다 — 입원 건이면 입원 기간(박)을 상급병실료 일수로 쓴다 (tagRows 참고)
    const kind = patch.kind ?? c.kind;
    const stay = kind === "inpatient" ? daysBetween(patch.date ?? c.date, patch.endDate ?? c.endDate) : 0;
    const tagged = tagRows(detail.parsed.rows, { stayDays: stay });
    const amounts = tagAmounts(tagged.items);
    patch.excluded = amounts.excluded;
    patch.manual = amounts.manual;
    patch.injection = amounts.injection;
    patch.mri = amounts.mri;
    patch.excludedWhy = amounts.reasons.map((r) => ({ tag: r.tag, label: r.label ?? TAG_LABEL[r.tag], amount: r.amount }));
    out.unnamedNoncovered = tagged.unnamedNoncovered;
  } else {
    patch.excluded = 0;
    patch.manual = 0;
    patch.injection = 0;
    patch.mri = 0;
    patch.excludedWhy = [];
  }

  // 질병분류기호와 처방전 교부번호: 처방전·확인서에서 (검증을 통과한 서류만)
  const kcdOf = (d: DocRow) => strField(d.parsed, "kcd")!.toUpperCase();
  const kcdDocs = mine.filter((d) => d.status === "ok" && !!strField(d.parsed, "kcd"));
  const kcds = new Set(kcdDocs.map(kcdOf));
  const flipped = new Set<string>();
  const restored = new Set<string>();
  let kcd: string | null = kcdDocs.length ? strField(kcdDocs[kcdDocs.length - 1].parsed, "kcd") : null;
  // 사람이 확인한 질병분류기호가 하나로 정해져 있으면 그것이 기준이다
  const confirmedKcd = new Set(kcdDocs.filter((d) => d.parsed?.fields.kcd?.origin === "user").map(kcdOf));
  const ref = confirmedKcd.size === 1 ? [...confirmedKcd][0] : null;
  const kcdIssue = (x: string) => x.startsWith("다른 서류와 질병분류기호") || x.startsWith("확인된 다른 서류의 질병분류기호");
  if (kcds.size > 1) {
    // 같은 진료의 서류인데 질병분류기호가 다르면 어느 하나는 잘못 읽은 것이다. 어느 쪽이 맞는지는 순서로 알 수 없다
    // (먼저 올린 서류가 틀리게 읽혔을 수도 있다). 기준(사람이 확인한 값)이 있으면 그와 다른 서류만,
    // 없으면 서로 다른 값의 서류를 모두 '확인 필요'로 돌리고 건의 질병분류기호는 비워 둔다 — 확인 필요 서류는 사람이 고칠 수 있다
    const list = [...kcds].join(" / ");
    for (const d of kcdDocs) {
      if (ref !== null && kcdOf(d) === ref) continue;
      const issue = ref !== null
        ? `확인된 다른 서류의 질병분류기호(${ref})와 달라요 (이 서류: ${kcdOf(d)}). 어느 것이 맞는지 확인해 주세요`
        : `다른 서류와 질병분류기호가 달라요 (${list}). 어느 것이 맞는지 확인해 주세요`;
      updateDoc(d.id, { status: "review", issues: [...d.issues.filter((x) => !kcdIssue(x)), issue], reviewFields: [...new Set([...d.reviewFields, "kcd"] as const)] });
      flipped.add(d.id);
    }
    out.kcdConflict = true;
    kcd = ref !== null ? strField(kcdDocs.find((d) => kcdOf(d) === ref)!.parsed, "kcd") : null;
  }
  if (ref !== null) {
    // 충돌 때문에만 '확인 필요'로 돌렸던 서류가 기준과 같은 값이면 다시 통과로 돌린다 (맞게 읽은 서류를 사람이 또 확인하지 않아도 되게).
    // 기준과 다른 값이면 무엇과 다른지 사유를 새로 적는다
    for (const d of mine) {
      if (d.status !== "review" || !strField(d.parsed, "kcd")) continue;
      if (kcdOf(d) !== ref) {
        if (!d.issues.some(kcdIssue)) continue;
        const issue = `확인된 다른 서류의 질병분류기호(${ref})와 달라요 (이 서류: ${kcdOf(d)}). 어느 것이 맞는지 확인해 주세요`;
        if (!d.issues.includes(issue)) updateDoc(d.id, { issues: [...d.issues.filter((x) => !kcdIssue(x)), issue] });
        continue;
      }
      if (!d.issues.length || !d.issues.every(kcdIssue) || !d.reviewFields.every((f) => f === "kcd")) continue;
      updateDoc(d.id, { status: "ok", issues: [], reviewFields: [] });
      restored.add(d.id);
    }
  }
  patch.kcd = kcd;
  const rx = last((d) => (d.status === "ok" || restored.has(d.id)) && !flipped.has(d.id) && d.docType === "prescription" && !!d.rxNo);
  patch.rxNo = rx?.rxNo ?? null;

  // 금액이 확정됐는가: 영수증이 있고, 비급여가 있으면 세부내역서로 무엇인지까지 확인돼야 한다
  patch.confirmed = !!receipt && ((patch.noncovered ?? 0) === 0 || !!detail);
  updateCase(c.id, patch);
  return out;
}

// ───────────────────────── 예상 보험금 ─────────────────────────

/** 두 건이 공제를 함께 나누는가: 외래끼리는 어느 판이든, 약국은 외래와 합쳐 공제하는 판(merged)에서만 */
export function sharesDeductible(a: Pick<CaseRow, "kind" | "date">, b: Pick<CaseRow, "kind">, policies: readonly Policy[]): boolean {
  if (a.kind !== "pharmacy" && b.kind !== "pharmacy") return true;
  const policy = policyOn(policies, a.date);
  return !!policy && planSpec(policy).pharmacy.mode === "merged";
}

export interface CaseEst {
  estimate: Estimate;
  /** 예상 보험금이 0 일 때의 사유 */
  zeroReason: SkipReason | null;
  /** 이 가운데 비급여로 받는 보험금 (4세대 비급여 보험료 차등제 누계용). 낸 돈만 아는 건은 알 수 없어 0 */
  noncoveredPay: number;
  /**
   * 비급여로 받을 수 있는 보험금의 큰 쪽. 확정된 건은 noncoveredPay 와 같다.
   * 낸 돈만 아는 건(실손24 로 보내기 전의 건 등)은 급여·비급여 구분을 몰라 범위의 큰 쪽을 둔다 —
   * 4세대 차등제 안내가 '비급여 보험금을 받게 될 수 있다'를 알릴 때 쓴다
   */
  noncoveredPayMax: number;
  policyId: string | null;
  /**
   * 어림(estimate.exact=false)인 이유 (v3 2차 검토 R2-13). 확정이거나 0 원으로 정해진 건은 null.
   *  - own_docs: 이 건의 서류를 아직 읽지(확인하지) 않았다
   *  - group_partner: 이 건의 서류는 다 확인했지만, 공제를 함께 나누는 같은 날 묶음의 다른 건(partnerIds)이 아직 어림이다
   *  - held: 영수증 금액을 사람이 고쳐 찾을 때의 낸 돈과 달라 보험사 담당자가 병원 기록으로 산정한다(R3-1) — 고친 금액은 확정이 아니라
   *    찾을 때의 낸 돈(카드 결제액 등)으로 어림한다 (v3 4차 검토 R4-6)
   * 같은 값이 estimate.roughReason · estimate.waitingFor 로도 나간다(건 보기 화면이 그대로 쓴다).
   */
  reason: "own_docs" | "group_partner" | "held" | null;
  /** reason 이 group_partner 일 때 그 묶음 상대 건 id (아직 확정되지 않은 건). 그 밖에는 빈 배열 */
  partnerIds: string[];
  /**
   * (v3 5차 K1) 이 건과 공제를 함께 나누는 같은 날 짝 건 가운데
   *  - togetherIds: 이 계산에 함께 넣은 건 — 같은 청구서에 담겼거나, 둘 다 아직 보내지 않아 한 청구서로 함께 보낼 수 있는 건
   *  - apartIds: 이 계산에 넣지 않은 건 — 이 건이 담긴 청구서 밖에 있거나, 이미 따로 보낸 건. 이 건의 공제는 따로 뺐다
   */
  togetherIds: string[];
  apartIds: string[];
  /**
   * (K1) 아직 청구서에 없고 함께 계산한 짝(togetherIds)이 있는 건: 짝 없이 **이 건만** 한 청구서로 보낼 때의 금액 범위.
   * high 가 0 이면 이 건만으로는 받을 돈이 없다(청구서를 만들 수 없다 — draftClaim 409). 그 밖의 건은 null
   */
  alone: { low: number; high: number } | null;
}

const ZERO_TEXT: Record<SkipReason, string> = {
  claimed: "이미 청구한 진료예요.",
  expired: "청구할 수 있는 기한(진료받은 날부터 3년)이 지났어요.",
  no_policy: "진료받은 날에 가입돼 있던 실손보험을 찾지 못했어요.",
  below_deductible: "낸 돈이 공제금액(본인이 내는 몫)보다 적어 받을 보험금이 없어요.",
  excluded_item: "보상하지 않는 항목이라 받을 보험금이 없어요.",
  rider_missing: "가입하지 않은 특약의 항목(도수치료·비급여 주사·MRI)이라 받을 보험금이 없어요.",
  over_limit: "올해 받을 수 있는 한도를 다 써서 받을 보험금이 없어요.",
  pharmacy_not_covered: "이 보험은 약국에서 낸 약값을 보장하지 않아요.",
  plan_not_modeled: "5세대 실손 계약은 청구이음이 아직 계산하지 않아요. 받을 보험금은 보험사에 확인해 주세요.",
  claimed_elsewhere: "이미 다른 곳에서 청구했다고 표시한 진료예요. 받을 돈 합계와 기한 알림에서 뺐어요 — 잘못 눌렀으면 되돌릴 수 있어요.",
};
export const zeroText = (reason: SkipReason) => ZERO_TEXT[reason];
/** 0원 사유의 글 전부 — 검토 결과의 줄에서 0원 사유를 알아볼 때 쓴다 */
export const ZERO_TEXTS: readonly string[] = Object.values(ZERO_TEXT);

const zeroEstimate = (paid: number, reason: SkipReason): Estimate => ({
  amount: 0, low: 0, high: 0, exact: true,
  lines: [{ label: "낸 돈", amount: paid }, { label: "예상 보험금", amount: 0 }],
  notes: [ZERO_TEXT[reason]],
});

/** 청구 이력의 한 줄과 같은 진료의 건 (병원 이름 + 진료일, 입원은 퇴원일도 본다) */
const sameVisit = (c: CaseRow, h: ClaimHistoryRow) =>
  normName(h.hospitalName) === normName(c.hospitalName) && (h.date === c.date || h.endDate === c.endDate);

/**
 * 다른 경로(창구·앱·팩스 등)로 이미 청구해 지급받은 진료가 쓴 연간 한도 — 계약 연도(usageKey)별.
 * 신용정보원 이력에는 진료일·지급액만 있고 항목 구분이 없어, 통원 횟수·처방조제 건수·입원 지급액만 센다(모의 규칙).
 * 그 진료에 든 3대 비급여 특약 항목(도수치료 등)의 한도 사용분은 알 수 없어 세지 않고, 해당 건의 계산 근거에 알린다.
 * 청구이음으로 보낸 건(stage claimed)은 그 건 자체가 확정 계산에 들어가므로 빼서 두 번 세지 않는다.
 */
function historyUsage(cases: readonly CaseRow[], policies: readonly Policy[], history: readonly ClaimHistoryRow[]): Record<string, Usage> {
  const initial: Record<string, Usage> = {};
  for (const h of history) {
    if (!(h.paidAmount > 0)) continue;
    const matched = cases.filter((c) => sameVisit(c, h));
    if (matched.some((c) => c.stage === "claimed" || c.stage === "drafted")) continue;
    const policy = policyOn(policies, h.date);
    if (!policy) continue;
    const kind: VisitKind = matched[0]?.kind ?? (h.endDate > h.date ? "inpatient" : /약국/.test(h.hospitalName) ? "pharmacy" : "outpatient");
    const u = (initial[usageKey(policy, h.date)] ??= emptyUsage());
    if (kind === "inpatient") u.inpatientPaid += h.paidAmount;
    else if (kind === "pharmacy") u.pharmacyCount += 1;
    else u.outpatientCount += 1;
  }
  return initial;
}

const NOTE_OTHER_CHANNEL = "다른 경로로 이미 청구한 진료는 통원 횟수와 입원 지급액만 셌어요. "
  + "그 진료에 든 특약 항목(도수치료·비급여 주사·MRI)의 연간 한도 사용분은 알 수 없어 빼지 않았어요. 실제 지급액은 더 적을 수 있어요.";

/** 따로 보내면 공제를 따로 뺀다는 말 — 지어낸 규칙이라 '모의 규칙·약관 확인 필요'를 단다 (R3-3, K1) */
export const SEPARATE_RULE = "모의 규칙 — 실제로는 보험사가 합쳐 볼 수 있어요, 약관 확인 필요";
export const SEPARATE_TEXT = `따로 보내면 공제를 따로 빼서 덜 받을 수 있어요(${SEPARATE_RULE}).`;
const namesOf = (list: readonly CaseRow[]) => [...new Set(list.map((m) => m.hospitalName))].join("·");
/** 아직 보내지 않은 건의 금액이 '짝 건과 한 청구서로 함께 보낼 때'의 금액임을 알리는 말 (K1) */
export const ALONE_ZERO_TEXT = `이 건만 보내면 공제를 따로 빼서 0원이에요(${SEPARATE_RULE}).`;
export const togetherNote = (mates: readonly CaseRow[], aloneZero = false) =>
  `같은 날 ${namesOf(mates)} 건과 한 청구서로 함께 보낼 때의 금액이에요. ${aloneZero ? ALONE_ZERO_TEXT : SEPARATE_TEXT}`;
/** 짝 건을 함께 계산하지 않았음을 알리는 말 (K1). inClaim: 이 건이 청구서에 담겨 있다(짝은 그 청구서에 없다) / 아니면 짝을 이미 따로 보냈다 */
export const apartNote = (mates: readonly CaseRow[], inClaim: boolean) =>
  `같은 날 ${namesOf(mates)} 건과 공제를 함께 나누는데 ${inClaim ? "이 청구서에 함께 담지 않아" : "그 건을 이미 따로 청구해"}, `
  + `이 건에서 공제를 따로 뺐어요(${SEPARATE_RULE}).`;

/**
 * 건마다의 예상 보험금.
 *  - 서류로 금액이 확정된 건(confirmed): rules.estimateCases 로 날짜순으로 연간 한도를 쌓아 가며 계산한다.
 *    이미 보낸 건도 함께 넣어 그 건이 쓴 한도까지 반영하고, 다른 경로로 청구한 이력(history)도 한도 누계의 처음 값으로 넣는다.
 *    다만 같은 묶음에 공제를 함께 나누는 건(같은 날의 다른 외래, 4세대·노후실손의 외래 + 약국)이 아직 확정되지 않았으면
 *    그 건은 묶음과 함께 어림으로 낸다 — 확정된 건만 따로 계산하면 공제를 혼자 다 떠안아 '받을 돈 없음'으로 잘못 나올 수 있다.
 *  - 아직 낸 돈만 아는 건: 같은 묶음의 건들과 함께 rules.roughEstimateGroup 으로 범위를 낸다.
 *
 * 누구와 함께 계산하나 (v3 5차 K1 · L5-2 — 보험사가 계산하는 방식과 같게, 모의 규칙):
 *  - 청구서에 담긴 건(작성 중이든 보냈든)은 **그 청구서에 담긴 건끼리만** 묶는다. 짝 건이 청구서 밖에 있으면 공제를 따로 뺀다.
 *    전에는 청구서의 예상액이 묶음 전체 기준(1,150~1,320원)인데 보험사는 그 청구서만으로 계산해 0원을 지급했고,
 *    확정된 건은 청구서와 상관없이 묶여, 따로 보낸 두 건의 지급액이 보내는 순서에 따라 달랐다(8,870원 / 11,130원).
 *  - 아직 청구서에 없는 건은 함께 보낼 수 있는 건끼리 묶는다: 청구서에 없는 건 + '작성 중'인 청구서에 담긴 짝
 *    (그 청구서를 고쳐 함께 보낼 수 있다). 이미 보낸 짝과는 묶지 않는다. 이때의 금액은 '함께 보낼 때'의 금액이다(togetherIds).
 */
export function estimateAll(
  cases: readonly CaseRow[], policies: readonly Policy[], history: readonly ClaimHistoryRow[] = [], held: HeldCases = new Set<string>(),
): Map<string, CaseEst> {
  const inDraft = (m: CaseRow) => m.stage === "drafted" && !!m.claimId;
  // 짝이 있는 건을 저마다 혼자 보낸다고 치고 한 번 더 계산한다 — '이 건만 보내면 얼마'를 건 화면과 청구서 경고가 말할 수 있게 (K1)
  const mated = cases.filter((c) => !c.claimId && !!c.groupKey && !isDead(c) && c.stage !== "claimed"
    && cases.some((m) => m.id !== c.id && m.groupKey === c.groupKey && !isDead(m) && (!m.claimId || inDraft(m)) && sharesDeductible(c, m, policies)));
  const alone = new Map<string, { low: number; high: number }>();
  if (mated.length) {
    const ids = new Set(mated.map((c) => c.id));
    const solo = estimateScoped(cases.map((c) => (ids.has(c.id) ? { ...c, claimId: `(alone:${c.id})` } : c)), policies, history, held);
    for (const c of mated) {
      const e = solo.get(c.id)!.estimate;
      alone.set(c.id, { low: e.low, high: e.high });
    }
  }
  const out = estimateScoped(cases, policies, history, held, alone);
  // 아직 청구서에 없는 건인데 짝이 '작성 중'인 청구서에 담겨 있다 → 그 짝을 청구서에서 꺼낸 셈 치고 함께 계산한다
  const lift = new Set<string>();
  for (const c of cases) {
    if (c.claimId || !c.groupKey || isDead(c) || lift.has(c.groupKey)) continue;
    if (cases.some((m) => m.groupKey === c.groupKey && inDraft(m) && sharesDeductible(c, m, policies))) lift.add(c.groupKey);
  }
  if (lift.size) {
    const whatIf = estimateScoped(cases.map((m) => (inDraft(m) && lift.has(m.groupKey) ? { ...m, claimId: null } : m)), policies, history, held, alone);
    for (const c of cases) if (!c.claimId && lift.has(c.groupKey) && !isDead(c)) out.set(c.id, whatIf.get(c.id)!);
  }
  return out;
}

/**
 * ids 의 건을 한 청구서(claimId)에 담았다고 치고 계산한 예상 보험금 — 청구서를 만들기 전·고칠 때 '그 청구서만으로' 계산한 금액을 본다 (K1).
 * 다른 건의 금액은 쓰지 않는다(ids 의 건만 읽는다)
 */
export function estimateIfClaimed(b: Pick<Board, "cases" | "policies" | "history" | "docs">, ids: ReadonlySet<string>, claimId: string): Map<string, CaseEst> {
  return estimateScoped(
    b.cases.map((c) => (ids.has(c.id) ? { ...c, claimId, stage: c.stage === "claimed" ? c.stage : "drafted" as const } : c)),
    b.policies, b.history, heldCases(b.docs),
  );
}

function estimateScoped(
  cases: readonly CaseRow[], policies: readonly Policy[], history: readonly ClaimHistoryRow[], held: HeldCases,
  /** 건마다 '이 건만 보낼 때'의 금액 (estimateAll 이 먼저 계산해 넘긴다). 없으면 덧말에 넣지 않는다 */
  alone: ReadonlyMap<string, { low: number; high: number }> = new Map(),
): Map<string, CaseEst> {
  const holdOf = (id: string) => (held instanceof Map ? (held as ReadonlyMap<string, AmountHoldRecord>).get(id) ?? null : null);
  const out = new Map<string, CaseEst>();
  /** 금액이 서류로 정해진 건 — 담당자 확인으로 넘기는 영수증(held)의 건은 고친 금액이라 정해지지 않았다 (R4-6) */
  const settled = (m: CaseRow) => m.confirmed && !held.has(m.id);
  const groupOf = (c: CaseRow) => c.groupKey || c.id;
  /** 함께 계산하는 범위: 청구서에 담긴 건은 그 청구서, 아니면 '아직 청구서에 없는 건' */
  const scopeOf = (c: CaseRow) => c.claimId ?? "";
  const shares = (a: CaseRow, b: CaseRow) => sharesDeductible(a, b, policies);
  /** 공제를 함께 나누는 같은 날 짝 건 (끝난 건 빼고) */
  const matesOf = (c: CaseRow) => (!c.groupKey ? [] : cases.filter((m) => m.id !== c.id && m.groupKey === c.groupKey && !isDead(m) && shares(c, m)));
  const together = (c: CaseRow) => matesOf(c).filter((m) => scopeOf(m) === scopeOf(c));
  const apart = (c: CaseRow) => matesOf(c).filter((m) => scopeOf(m) !== scopeOf(c));
  /** 함께 계산하는 짝 가운데 아직 확정되지 않은 건 */
  const partnersOf = (c: CaseRow) => together(c).filter((m) => !settled(m));
  const waiting = (c: CaseRow) => partnersOf(c).length > 0;
  /** 짝 건에 대한 덧말: 아직 보내지 않은 건은 '함께 보낼 때'의 금액임을, 짝을 함께 계산하지 않았으면 공제를 따로 뺐음을 말한다 */
  /** 아직 청구서에 없고 함께 계산한 짝이 있는 건의 '이 건만 보낼 때' 금액 */
  const aloneOf = (c: CaseRow) => (!c.claimId && c.stage !== "claimed" && together(c).length ? alone.get(c.id) ?? null : null);
  const mateNotes = (c: CaseRow): string[] => {
    const tg = together(c), ap = apart(c);
    return [
      ...(tg.length && c.stage !== "claimed" && !c.claimId ? [togetherNote(tg, (aloneOf(c)?.high ?? 1) <= 0)] : []),
      ...(ap.length ? [apartNote(ap, !!c.claimId)] : []),
    ];
  };
  const exact = cases.filter((c) => settled(c) && !isDead(c) && !waiting(c));
  const ruleCases = exact.flatMap((c) => {
    const r = ruleCaseOf(c, c.rxNo);
    // 묶음은 같은 범위(청구서) 안에서만 — 따로 보낸 짝과는 공제를 함께 나누지 않는다. 연간 한도 누계는 한 번에 넣어 그대로 쌓인다
    return r ? [{ ...r, groupKey: r.groupKey ? `${r.groupKey}|${scopeOf(c)}` : r.groupKey }] : [];
  });
  const initial = historyUsage(cases, policies, history);
  const byId = new Map(cases.map((c) => [c.id, c]));
  for (const r of estimateCases(ruleCases, policies, initial)) {
    let estimate = r.estimate;
    const c = byId.get(r.id);
    const policy = r.policyId ? policies.find((p) => p.id === r.policyId) : undefined;
    if (c && policy && initial[usageKey(policy, c.date)] && c.manual + c.injection + c.mri > 0) {
      estimate = { ...estimate, notes: [...estimate.notes, NOTE_OTHER_CHANNEL] };
    }
    const extra = c ? mateNotes(c) : [];
    if (extra.length) estimate = { ...estimate, notes: [...estimate.notes, ...extra] };
    out.set(r.id, {
      estimate, zeroReason: r.skipReason, noncoveredPay: r.noncoveredPay, noncoveredPayMax: r.noncoveredPay, policyId: r.policyId, reason: null, partnerIds: [],
      togetherIds: c ? together(c).map((m) => m.id) : [], apartIds: c ? apart(c).map((m) => m.id) : [], alone: c ? aloneOf(c) : null,
    });
  }

  const none = { togetherIds: [] as string[], apartIds: [] as string[], alone: null };
  const roughByGroup = new Map<string, Map<string, RoughEstimate>>();
  for (const c of cases) {
    if (out.has(c.id)) continue;
    if (isDead(c)) {
      out.set(c.id, { estimate: zeroEstimate(c.paid, c.skipReason!), zeroReason: c.skipReason, noncoveredPay: 0, noncoveredPayMax: 0, policyId: null, reason: null, partnerIds: [], ...none });
      continue;
    }
    const policy = policyOn(policies, c.date);
    if (!policy) {
      out.set(c.id, { estimate: zeroEstimate(c.paid, "no_policy"), zeroReason: "no_policy", noncoveredPay: 0, noncoveredPayMax: 0, policyId: null, reason: null, partnerIds: [], ...none });
      continue;
    }
    // (6차 A18) 아직 계산하지 않는 판(5세대): 어림도 내지 않는다 — 단계 다시 정하기가 곧 plan_not_modeled 로 건너뛴다
    if (!isModeledPlan(policy.plan)) {
      out.set(c.id, { estimate: zeroEstimate(c.paid, "plan_not_modeled"), zeroReason: "plan_not_modeled", noncoveredPay: 0, noncoveredPayMax: 0, policyId: policy.id, reason: null, partnerIds: [], ...none });
      continue;
    }
    const key = `${policy.id}|${groupOf(c)}|${scopeOf(c)}`;
    let group = roughByGroup.get(key);
    if (!group) {
      // 묶음의 건을 모두 넣어야 4세대·노후실손의 '외래+약국 합산 공제'가 반영된다 — 같은 범위(청구서)의 건만
      const members = cases.filter((m) => groupOf(m) === groupOf(c) && !isDead(m) && scopeOf(m) === scopeOf(c));
      const rough = roughEstimateGroup(members.map((m) => roughInputOf(m, held.has(m.id), holdOf(m.id))), policy);
      group = new Map(rough.cases.map((x) => [x.id, x.estimate]));
      roughByGroup.set(key, group);
    }
    const est = group.get(c.id)!;
    // 어림인 이유: 이 건의 서류를 다 확인했는데 어림이면, 공제를 함께 나누는 묶음 상대 건이 아직이기 때문이다 (R2-13)
    const partners = settled(c) ? partnersOf(c) : [];
    const reason = held.has(c.id) ? "held" as const : partners.length ? "group_partner" as const : "own_docs" as const;
    const extra = mateNotes(c);
    const estimate: RoughEstimate = reason === "group_partner"
      ? {
        ...est, roughReason: reason,
        waitingFor: partners.map((m) => ({ caseId: m.id, hospitalName: m.hospitalName, date: m.date })),
        // '서류를 읽기 전이라 …' 대신 무엇을 기다리는지 말한다
        notes: [partnerNote(c, partners), ...extra, ...est.notes.filter((x) => !BEFORE_READ.test(x))],
      }
      : reason === "held"
        // '서류를 읽기 전이라 …' 대신 왜 어림인지 말한다
        ? { ...est, roughReason: reason, notes: [c.foundPaid != null ? HELD_NOTE : HELD_NOTE_NO_RECORD, ...extra, ...est.notes.filter((x) => !BEFORE_READ.test(x))] }
        : { ...est, roughReason: reason, notes: [...est.notes, ...extra] };
    // 급여·비급여 구분을 모르니 비급여 보험금은 0 부터 '받을 수 있는 큰 쪽'까지다 (범위의 큰 쪽은 어느 구성보다도 크다)
    out.set(c.id, {
      estimate, zeroReason: est.skipReason, noncoveredPay: 0, noncoveredPayMax: Math.max(0, est.high), policyId: policy.id,
      reason, partnerIds: partners.map((m) => m.id),
      togetherIds: together(c).map((m) => m.id), apartIds: apart(c).map((m) => m.id), alone: aloneOf(c),
    });
  }
  return out;
}

/** rules 의 어림 문구 가운데 '서류(영수증)를 읽기 전이라 …'인 것 */
const BEFORE_READ = /읽기 전이라/;
/** 고친 금액 때문에 담당자 확인으로 넘기는 건의 첫 문구 (R4-6) */
const HELD_NOTE = "고친 영수증 금액은 보험사 담당자가 병원 기록으로 확인해 정해요(모의). 그 전까지는 찾을 때의 낸 돈으로 어림한 금액이에요.";
/** 견줄 결제 기록이 없는 건(찾을 때의 낸 돈이 없음 — L5-1): 서류에서 읽은 금액으로 어림한다 */
const HELD_NOTE_NO_RECORD = "고친 영수증 금액은 보험사 담당자가 병원 기록으로 확인해 정해요(모의). 그 전까지는 서류에서 읽은 금액으로 어림한 금액이에요.";

/** 담당자가 원본으로 정해 지급한 청구의 건에 붙는 말 — 지급 전의 어림 문구(HELD_NOTE·짝 건 안내) 대신 (v3 5차 검토 L5-8) */
export const STAFF_PAID_NOTE = "보험사 담당자가 병원 기록으로 금액을 정해 지급했어요(모의).";

/** 묶음 상대 건 때문에 어림일 때의 첫 문구: '같은 날 내당약국 건의 서류를 읽으면 금액이 정해져요 (공제를 함께 나눠요).' */
function partnerNote(c: CaseRow, partners: readonly CaseRow[]): string {
  const names = [...new Set(partners.map((m) => m.hospitalName))].join("·");
  const when = partners.every((m) => m.date === c.date) ? "같은 날 " : "";
  return `서류는 다 확인했어요. ${when}${names} 건의 서류를 읽으면 금액이 정해져요 (공제를 함께 나눠요).`;
}

/**
 * 어림 계산에 넘길 건의 정보 — 가진 정보로만 범위를 좁힌다 (rules.RoughInput, 2차 검토 R2-11).
 *  - source: 실손24 조회로 찾았거나(병원이 진료 종류를 알려 줌) 실손24 경로면 "s24", 카드 결제만이면 "card"
 *  - split: 영수증을 읽어 급여(본인부담금 + 전액본인부담)·비급여 금액을 알면 넣는다
 */
function roughInputOf(m: CaseRow, held = false, hold: AmountHoldRecord | null = null): RoughInput & { id: string } {
  const fromS24 = m.route === "s24" || m.foundBy.split(",").map((s) => s.trim()).includes("s24");
  // 담당자 확인으로 넘기는 건(R4-6): 영수증의 금액·급여/비급여 나눔은 사람이 고친 값이라 쓰지 않고, 찾을 때의 낸 돈으로만 어림한다.
  // 찾을 때의 낸 돈이 없는 건(/upload 로 만든 건 — L5-1)은 고친 금액 대신 서류에서 읽은 금액으로 어림한다 (그것도 없으면 고친 금액뿐이다)
  const known = !held && m.coveredSelf != null && m.fullSelf != null && m.noncovered != null;
  return {
    id: m.id, paid: held ? m.foundPaid ?? hold?.ocrReceipt ?? m.paid : m.paid, kind: m.kind, hospitalType: m.hospitalType, source: fromS24 ? "s24" : "card",
    split: known ? { covered: m.coveredSelf! + m.fullSelf!, noncovered: m.noncovered! } : null,
  };
}

// ───────────────────────── 서류 요건 ─────────────────────────

export interface DocNeeds {
  required: DocRequirement[];
  notes: string[];
  /** 아직 채워지지 않은 요건 — 이것이 남아 있으면 청구서를 만들 수 없다 */
  missing: DocRequirement[];
  /**
   * 실손24 로 보내는 건에서, 병원이 전송할 서류로는 채워지지 않을 수 있는 요건 (예: 약 처방이 없어 처방전이 없는 3만원 초과 통원).
   * 청구는 막지 않고, 보험사가 서류를 더 달라고 할 수 있다고 알리기만 한다.
   */
  soft: DocRequirement[];
  /** 지금 가진(쓸 수 있는) 서류 종류. 실손24 로 보낼 건은 병원이 전송할 서류도 가진 것으로 센다 */
  have: DocType[];
}

/**
 * 이 건을 청구하려면 무엇이 필요하고 무엇이 모자란가.
 *
 *  - 올린 서류로 내는 건(paper): 요건을 모두 올린 서류로 채워야 한다.
 *  - 실손24 로 보내는 건(s24): 전자 전송되는 서류(영수증·세부내역서·처방전)는 병원이 보내므로 미리 올릴 필요가 없다.
 *    전송되지 않는 추가 서류(입·퇴원확인서, 10만원 초과 통원의 통원확인서)만 미리 올려져 있어야 한다.
 *    다만 병원이 실제로 보낼 서류 목록(진료내역 조회가 알려 준 것)에 처방전이 없으면 그 사실을 soft 로 알린다.
 *
 * 영수증·세부내역서는 그 건의 것이어야 하고, 질병분류기호·진단명 서류(처방전·확인서)는 같은 날 묶음의 것이면 된다
 * (약국 건의 처방전은 처방한 외래 건에 붙어 있다).
 * together: 한 청구서에 함께 담는 건의 id 들 (청구서를 만들 때만 넘긴다).
 */
export function docNeeds(c: CaseRow, cases: readonly CaseRow[], docs: readonly DocRow[], together?: ReadonlySet<string>): DocNeeds {
  const req = requiredDocs({ kind: c.kind, paid: c.paid, noncovered: c.coveredSelf != null ? c.noncovered : null, dept: c.dept });
  const typesOf = (ids: Set<string>) => {
    const set = new Set<DocType>();
    for (const d of docs) if (d.caseId && ids.has(d.caseId) && isLive(d) && usableDoc(d) && d.docType !== "unknown") set.add(d.docType);
    return set;
  };
  const own = typesOf(new Set([c.id]));
  if (c.route === "s24") for (const t of c.s24DocTypes ?? []) own.add(t);
  const mates = c.kind === "inpatient" || !c.groupKey
    ? [c]
    : cases.filter((m) => m.groupKey === c.groupKey && m.kind !== "inpatient");
  const group = typesOf(new Set(mates.map((m) => m.id)));
  for (const t of own) group.add(t);
  // 묶음의 다른 건이 실손24 로 처방전을 보내면 그것도 묶음의 서류다. 다만 그 건을 함께 보낼 때만 처방전이 간다 —
  // together(이번 청구서에 담는 건들)가 주어지면 거기 든 건과 이미 보낸 건만 센다
  for (const m of mates) {
    if (m.id === c.id || m.route !== "s24" || !(m.s24DocTypes ?? []).includes("prescription")) continue;
    if (!together || together.has(m.id) || m.stage === "claimed") group.add("prescription");
  }

  const uncovered = [
    ...missingDocs(req.required.filter((r) => r.id === "receipt" || r.id === "detail"), own),
    ...missingDocs(req.required.filter((r) => r.id !== "receipt" && r.id !== "detail"), group),
  ];
  const notes = [...req.notes];
  if (c.route !== "s24") return { required: req.required, notes, missing: uncovered, soft: [], have: [...own] };
  const soft = uncovered.filter((r) => !r.paperOnly);
  if (soft.some((r) => r.id === "kcd")) {
    // 이 시연의 우체국보험(가상)에는 보완 요청 단계가 없다 — 요청이 온다고 약속하지 않고 사실만 알린다
    notes.push("이 진료에는 병원이 보낼 처방전이 없어요. 보험사가 병명을 확인하는 서류(통원확인서 등)를 더 달라고 할 수 있어요. "
      + "미리 통원확인서를 올려 두면 확실해요. (이 시연에는 보험사의 보완 요청 단계가 없어요)");
  }
  return { required: req.required, notes, missing: uncovered.filter((r) => r.paperOnly), soft, have: [...own] };
}

// ───────────────────────── 한 사람의 판 ─────────────────────────

export interface Board {
  user: User;
  today: string;
  policies: Policy[];
  cases: CaseRow[];
  docs: DocRow[];
  claims: ClaimRow[];
  /** 다른 경로로 청구한 이력 (연간 한도 누계의 처음 값 — estimateIfClaimed 가 다시 쓴다) */
  history: ClaimHistoryRow[];
  est: Map<string, CaseEst>;
  age: number;
  hasFamily: boolean;
  /** 청구를 해 본 적이 있는가 — 청구이음으로 보낸 것과, 신용정보원 이력에 다른 경로로 청구한 것으로 나오는 건 */
  everClaimed: boolean;
  /** (6차 A10) 건 id → 저장된 이상 신호 (claims/anomaly.ts refreshAnomalies 가 정한다). 신호가 없는 건은 빠진다 */
  anomalies: Map<string, CaseAnomaly>;
}

export function loadBoard(user: User): Board {
  const policies = policiesOf(user.id);
  let cases = casesOfUser(user.id);
  // 날이 지나 그사이 청구 기한을 넘긴 건이 있으면 단계부터 바로잡는다 (지난 건을 '청구할 수 있음'으로 보여 주지 않으려고)
  const now = today();
  if (cases.some((c) => isOpen(c) && isExpired(deadlineOf(c), now))) {
    refreshStages(user);
    cases = casesOfUser(user.id);
  }
  const claims = claimsOfUser(user.id);
  const history = claimHistory(user);
  const docs = docsOfUser(user.id);
  return {
    user, today: now, policies, cases, docs, claims, history,
    est: estimateAll(cases, policies, history, heldCases(docs)),
    age: ageOf(user), hasFamily: helpersOf(user.id).length > 0,
    // 위험도 사유 '아직 청구해 본 적이 없어요'가 창구 등 다른 경로로 청구한 이력과 어긋나지 않게 이력도 본다
    everClaimed: claims.some((c) => c.state === "sent") || history.length > 0,
    anomalies: new Map(anomaliesOfUser(user.id).map((a) => [a.caseId, a])),
  };
}

// ───────────────────────── 단계 다시 정하기 ─────────────────────────

/** 청구 이력의 한 줄이 이 건과 같은 진료인가: 병원 이름(공백 무시) + 진료일(입원은 퇴원일도 본다) */
function inHistory(c: CaseRow, history: readonly ClaimHistoryRow[]): boolean {
  const name = normName(c.hospitalName);
  return history.some((h) => normName(h.hospitalName) === name && (h.date === c.date || h.endDate === c.endDate));
}

/**
 * 한 사람의 건 전체를 훑어 묶음 번호와 단계를 다시 정한다.
 *   이미 청구한 이력과 맞음 → skipped/claimed, 기한 지남 → expired, 진료일에 유효한 계약 없음 → no_policy
 *   확인할 서류가 있음 → review
 *   금액 확정 → 예상 보험금이 있으면 ready, 없으면 skipped + 사유
 *   낸 돈만 앎 → 범위의 큰 쪽도 0 이면 skipped(공제 미만 등), 아니면 found
 * 청구서에 담긴 건(drafted·claimed)과 이미 끝난 건너뜀은 건드리지 않는다.
 */
export function refreshStages(user: User): void {
  let cases = casesOfUser(user.id);
  if (!cases.length) return;

  // ① 묶음 번호 — 같은 날 같은 질병(또는 같은 처방전)의 외래·약국
  const keys = assignGroupKeys(cases.map((c) => ({ id: c.id, kind: c.kind, date: c.date, kcd: c.kcd, rxNo: c.rxNo })));
  for (const c of cases) {
    const key = keys.get(c.id) ?? "";
    if (key !== c.groupKey) updateCase(c.id, { groupKey: key });
  }

  // ② 청구 대상이 아닌 건
  const now = today();
  const policies = policiesOf(user.id);
  const history = claimHistory(user);
  for (const c of cases) {
    if (!isOpen(c)) continue;
    const policy = policyOn(policies, c.date);
    const dead: SkipReason | null = inHistory(c, history) ? "claimed"
      : isExpired(deadlineOf(c), now) ? "expired"
      : !policy ? "no_policy"
      // (6차 A18) 아직 계산하지 않는 계약(5세대) — 조용히 빠지지 않게 사유를 단다
      : !isModeledPlan(policy.plan) ? "plan_not_modeled" : null;
    if (dead) updateCase(c.id, { stage: "skipped", skipReason: dead });
  }

  // ③ 서류와 금액에 따른 단계
  cases = casesOfUser(user.id);
  const docs = docsOfUser(user.id);
  const est = estimateAll(cases, policies, history, heldCases(docs));
  for (const c of cases) {
    if (!isOpen(c)) continue;
    const mine = docs.filter((d) => d.caseId === c.id && d.status !== "rejected");
    const e = est.get(c.id)!;
    let stage = c.stage;
    let skip: SkipReason | null = null;
    if (mine.some((d) => d.readState === "pending")) stage = "reading";
    // 담당자 확인으로 넘기는 영수증(isHeld)은 본인 확인이 끝났다 — 청구서에 담을 수 있다 (R3-1)
    else if (mine.some((d) => d.status === "review" && !isHeld(d))) stage = "review";
    else if (c.confirmed && e.estimate.exact) {
      if (e.estimate.amount > 0) stage = "ready";
      else { stage = "skipped"; skip = e.zeroReason ?? "below_deductible"; }
    } else if (c.confirmed) {
      // 서류는 다 확인했지만 같은 묶음의 다른 건이 아직 어림이다 — 묶음을 함께 계산해 받을 몫이 있으면 청구할 수 있다.
      // 고친 금액 때문에 담당자에게 넘기는 건(held)은 찾을 때의 낸 돈으로 어림한 범위가 0 이어도 보낼 수 있다 — 지급액은 담당자가 정한다 (R4-6)
      if (e.estimate.high > 0 || e.reason === "held") stage = "ready";
      else { stage = "skipped"; skip = e.zeroReason ?? "below_deductible"; }
    } else if (e.estimate.high <= 0) { stage = "skipped"; skip = e.zeroReason ?? "below_deductible"; }
    else stage = "found";
    if (stage !== c.stage || skip !== c.skipReason) updateCase(c.id, { stage, skipReason: skip });
  }
}

// ───────────────────────── 짝 없는 서류 ─────────────────────────

/**
 * 건을 찾지 못해 따로 보관하던 서류(처방전·확인서 등)를, 맞는 건이 생겼으면 붙인다.
 * 처방전은 처방한 병원의 외래 건에, 그런 건이 없으면 처방일부터 사흘 안의 약국 건(하나뿐일 때)에 붙인다.
 */
export function adoptOrphans(user: User): number {
  const docs = docsOfUser(user.id).filter((d) => !d.caseId && isLive(d) && d.status === "ok");
  if (!docs.length) return 0;
  const cases = casesOfUser(user.id);
  let adopted = 0;
  const touched = new Set<string>();
  for (const d of docs) {
    const target = matchCase(cases, {
      docType: d.docType, hospitalId: d.hospitalId, hospitalName: d.hospitalName, periodStart: d.periodStart, periodEnd: d.periodEnd,
      kind: d.parsed?.kind ?? null, receiptNo: d.receiptNo, paid: numField(d.parsed, "patientTotal"),
    });
    if (!target || target.stage === "drafted" || target.stage === "claimed" || isDead(target)) continue;
    updateDoc(d.id, { caseId: target.id });
    touched.add(target.id);
    adopted++;
  }
  if (touched.size) {
    const all = docsOfUser(user.id);
    for (const c of casesOfUser(user.id)) if (touched.has(c.id)) applyDocs(c, all);
  }
  return adopted;
}

export interface DocKey {
  docType: DocType | "unknown";
  hospitalId: string | null;
  hospitalName: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  kind: VisitKind | null;
  receiptNo: string | null;
  paid: number | null;
}

/** 건의 종류(외래·입원)를 아직 추정으로만 아는가 — 카드 결제만으로 찾았고 서류를 읽지 않은 건 */
const kindIsGuess = (c: CaseRow) => !c.visitId && !c.confirmed;

const addDaysIso = (iso: string, days: number) => {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** 서류에 맞는 기존 건을 찾는다: 병원 + 진료일(+ 영수증번호 · 금액 · 종류로 가장 잘 맞는 것). 없으면 undefined */
export function matchCase(cases: readonly CaseRow[], k: DocKey): CaseRow | undefined {
  const start = k.periodStart;
  if (!start || (!k.hospitalId && !k.hospitalName)) return undefined;
  const end = k.periodEnd && k.periodEnd >= start ? k.periodEnd : start;
  const sameHospital = (c: CaseRow) =>
    (!!k.hospitalId && c.hospitalId === k.hospitalId) || (!!k.hospitalName && normName(c.hospitalName) === normName(k.hospitalName));

  const scored = cases.flatMap((c) => {
    if (!sameHospital(c)) return [];
    // 통원은 그날, 입원은 입원일이나 퇴원일이 같아야 한다 (카드로 찾은 입원 건은 퇴원일만 안다)
    if (!(c.date === start || c.endDate === end)) return [];
    if (k.kind && c.kind !== k.kind && !kindIsGuess(c)) return [];
    // 입원 건에 그날의 외래 서류(종류를 모르는 세부내역서·확인서)가 잘못 붙지 않게: 기간이 다르면 종류를 아는 건에는 붙이지 않는다
    if (!k.kind && !kindIsGuess(c) && (c.date !== start || c.endDate !== end) && c.kind === "inpatient") return [];
    let score = 0;
    if (k.receiptNo && c.receiptNo === k.receiptNo) score += 8;
    if (k.paid !== null && c.paid === k.paid) score += 4;
    if (k.kind && c.kind === k.kind) score += 2;
    if (isOpen(c)) score += 1;
    return [{ c, score }];
  });
  if (scored.length) return scored.sort((a, b) => b.score - a.score || a.c.id.localeCompare(b.c.id))[0].c;

  // 처방전: 처방한 병원의 외래 건이 없으면, 그 처방으로 조제한 약국 건(처방일부터 사흘 안, 하나뿐일 때)
  if (k.docType === "prescription") {
    const until = addDaysIso(start, 3);
    const fills = cases.filter((c) => c.kind === "pharmacy" && c.date >= start && c.date <= until && !isDead(c));
    if (fills.length === 1) return fills[0];
  }
  return undefined;
}
