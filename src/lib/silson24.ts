/**
 * 모의 실손24(실손보험 청구 전산화) 중계.
 *
 * 실제 실손24와 연동하지 않습니다. 가입자의 요청을 받아 연계된 병원 시스템에서
 * 청구 서류(영수증 이미지)를 받아 넘겨 주고, 그 전송 이력을 남기는 대역(stub)입니다.
 * 실손24 에 연계되지 않은 병원의 서류는 여기로 오지 않습니다.
 */
import { all, get, run } from "./db";
import { issueReceipt, visitsOfPatient } from "./hospital";
import type { ClaimStatus, User } from "./types";

export interface RelayedDoc {
  receiptNo: string;
  image: Buffer;
}

/** 가입자 요청으로 연계 병원의 서류를 받아 온다. skip 에 있는 영수증번호는 이미 받은 것으로 보고 건너뛴다. */
export function pullDocuments(patient: User, requestedBy: User, skip: Set<string>): RelayedDoc[] {
  const docs: RelayedDoc[] = [];
  for (const v of visitsOfPatient(patient)) {
    if (!v.hospitalLinked || skip.has(v.id)) continue;
    const image = issueReceipt(v.id);
    if (!image) continue;
    run(
      "INSERT OR IGNORE INTO relay (visitId,hospitalId,patientName,requestedBy,at,bytes) VALUES (?,?,?,?,?,?)",
      v.id, v.hospitalId, v.patientName, requestedBy.name, new Date().toISOString(), image.length,
    );
    docs.push({ receiptNo: v.id, image });
  }
  return docs;
}

export interface RelayRow {
  id: number; visitId: string; hospitalName: string; patientName: string; requestedBy: string; at: string; bytes: number;
}
export const relayLog = () =>
  all<RelayRow>(
    `SELECT r.*, h.name AS hospitalName FROM relay r JOIN hospitals h ON h.id = r.hospitalId ORDER BY r.id DESC LIMIT 100`,
  );

/** 청구 서류 전자 전송 → 접수번호 발급 (모의) */
export function submitToInsurer(at: Date): string {
  const seq = get<{ n: number }>("SELECT COUNT(*) AS n FROM claims")!.n + 1;
  const ymd = at.toISOString().slice(0, 10).replaceAll("-", "");
  return `S24-${ymd}-${String(seq).padStart(5, "0")}`;
}

/** 시연용 심사 진행: 접수 → 20초 뒤 심사 중 → 60초 뒤 지급 완료 */
export const REVIEW_AFTER_SEC = 20;
export const PAID_AFTER_SEC = 60;

export function claimStatus(submittedAt: string, now: Date): ClaimStatus {
  const sec = (now.getTime() - Date.parse(submittedAt)) / 1000;
  if (sec >= PAID_AFTER_SEC) return "paid";
  if (sec >= REVIEW_AFTER_SEC) return "reviewing";
  return "received";
}
