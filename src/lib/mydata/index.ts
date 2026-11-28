/**
 * 가상 금융 마이데이터(카드 결제내역)와 가상 신용정보원(실손 청구·지급 이력).
 * 금융위가 2027년 1분기 도입을 예고한 '미청구 보험금 찾기'의 재료를 흉내 낸다:
 * 카드 결제정보(요양기관명·결제일·결제금액)로 병원에 간 날을 찾고, 청구·지급 이력과 견줘 청구하지 않은 건을 가려낸다.
 *
 * 가상 설정: 실제 마이데이터 사업자·신용정보원과 연동하지 않는다. 조회 동의를 받았는지는 호출자(청구이음)가 확인한다.
 */
import { AppError } from "../core";
import { addYears } from "../dates";
import { all, get, run, today } from "../db";
import type { CardPayment, ClaimRecord, User } from "../types";
import { importCardPayments } from "./cards";
import { INSERT_CLAIM } from "./schema";

/** 결제내역 조회 범위: 최근 3년 (청구권 소멸시효와 같다) */
export const CARD_LOOKBACK_YEARS = 3;

/**
 * 최근 3년 병·의원·약국 카드 결제 (현금 결제는 여기 없다), 최근 것부터.
 * 조회할 때마다 그 사이 병원에서 카드로 낸 수납을 먼저 반영한다 — 시연에서 병원 화면으로 새 수납을 등록하면
 * 곧바로 결제내역에 잡히게 하려는 것으로, 카드 승인 내역이 실시간으로 쌓이는 것의 대역이다.
 */
export function cardPayments(user: User): CardPayment[] {
  importCardPayments(user);
  return all<CardPayment>(
    "SELECT id,userId,date,merchant,amount FROM md_card_payments WHERE userId = ? AND date >= ? ORDER BY date DESC, id DESC",
    user.id, addYears(today(), -CARD_LOOKBACK_YEARS),
  );
}

/** 청구·지급 이력 한 건에 화면용 정보를 덧붙인 것 (ClaimRecord 로 그대로 쓸 수 있다) */
export interface ClaimHistoryRow extends ClaimRecord {
  /** 진료기간의 끝. 통원·조제는 date 와 같고 입원은 퇴원일 — 카드 결제일(퇴원일)과 맞춰 볼 때 쓴다 */
  endDate: string;
  /** "자기부담금(공제금액)보다 적어 지급액 없음" 같은 메모. 없으면 null */
  memo: string | null;
}

/** 이미 청구했거나 지급받은 이력 (창구·앱 등 다른 경로 포함), 최근 진료부터 */
export function claimHistory(user: User): ClaimHistoryRow[] {
  return all<ClaimHistoryRow>(
    `SELECT id,userId,hospitalName,date,endDate,claimedAt,paidAmount,channel,memo
       FROM md_claim_history WHERE userId = ? ORDER BY date DESC, claimedAt DESC, id DESC`,
    user.id,
  );
}

const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

/**
 * 새로 접수한 청구를 이력에 쌓는다. 똑같은 건(가입자·기관·진료일·접수 시각·채널)을 다시 넣으면 한 번만 남는다.
 * endDate(입원의 퇴원일)와 memo 는 계약에 덧붙인 선택 항목이다.
 */
export function recordClaim(rec: Omit<ClaimRecord, "id"> & { endDate?: string; memo?: string | null }): void {
  if (!rec || typeof rec.userId !== "string" || !rec.userId) throw new AppError("청구 이력에 가입자가 없어요.");
  const hospitalName = String(rec.hospitalName ?? "").trim();
  if (!hospitalName) throw new AppError("청구 이력에 요양기관 이름이 없어요.");
  if (!isDate(rec.date)) throw new AppError("청구 이력의 진료일이 올바르지 않아요.");
  const endDate = rec.endDate ?? rec.date;
  if (!isDate(endDate) || endDate < rec.date) throw new AppError("청구 이력의 진료기간이 올바르지 않아요.");
  if (typeof rec.claimedAt !== "string" || Number.isNaN(Date.parse(rec.claimedAt))) throw new AppError("청구 이력의 접수 시각이 올바르지 않아요.");
  if (!Number.isFinite(rec.paidAmount) || rec.paidAmount < 0) throw new AppError("청구 이력의 지급액이 올바르지 않아요.");
  const channel = String(rec.channel ?? "").trim();
  if (!channel) throw new AppError("청구 이력에 접수 경로가 없어요.");

  const seq = (get<{ n: number | null }>("SELECT MAX(CAST(SUBSTR(id, 4) AS INTEGER)) AS n FROM md_claim_history")?.n ?? 0) + 1;
  run(INSERT_CLAIM, `ch_${String(seq).padStart(5, "0")}`, rec.userId, hospitalName, rec.date, endDate, rec.claimedAt, Math.round(rec.paidAmount), channel, rec.memo ?? null);
}
