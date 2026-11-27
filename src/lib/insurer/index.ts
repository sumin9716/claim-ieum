/**
 * 우체국보험(가상)의 접수·심사·지급. 구현 전 뼈대.
 * 심사는 시간 경과로 흉내 낸다. 실제 지급 기일은 접수 후 3영업일(조사 시 10영업일)이다.
 */
import type { ClaimStatus, DocType } from "../types";

const todo = (): never => { throw new Error("insurer 모듈 구현 전"); };

export interface ClaimSubmission {
  claimId: string;
  userId: string;
  insuredName: string;
  policyId: string;
  product: string;
  /** 지급 계좌 — 계약자 본인 명의만 받는다 */
  account: string;
  estAmount: number;
  /** 실손24 전송번호. 사진 서류만 낸 청구면 null */
  transmissionNo: string | null;
  cases: { hospitalName: string; date: string; kind: string; paid: number; estimate: number }[];
  docs: { docType: DocType | "unknown"; source: string; sha256: string }[];
  /** 가족이 작성했으면 그 이름 */
  draftedByName: string | null;
}
/** 청구를 접수하고 접수번호(EP-YYYYMMDD-일련번호)를 돌려준다 */
export function receiveClaim(_s: ClaimSubmission): { receiptNo: string } { return todo(); }

/** 시연용 심사 진행: 접수 → 20초 뒤 심사 중 → 60초 뒤 지급 완료 */
export const REVIEW_AFTER_SEC = 20;
export const PAID_AFTER_SEC = 60;
export function claimStatus(sentAt: string, now: Date): ClaimStatus {
  const sec = (now.getTime() - Date.parse(sentAt)) / 1000;
  if (sec >= PAID_AFTER_SEC) return "paid";
  if (sec >= REVIEW_AFTER_SEC) return "reviewing";
  return "received";
}

export interface InboxRow extends ClaimSubmission { receiptNo: string; receivedAt: string; status: ClaimStatus }
/** 접수함 (우체국보험 가상 화면용), 최근 것부터 */
export function inbox(_limit?: number): InboxRow[] { return todo(); }
