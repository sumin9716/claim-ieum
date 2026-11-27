/**
 * 실손24 중계(가상)의 공개 함수. 구현 전 뼈대.
 *
 * 실제 제도의 원칙을 그대로 둔다:
 *  - 연계된 요양기관만, 가입자가 요청한 진료 건의 서류만 보험사로 전송한다.
 *  - 중계기관은 서류 내용을 열람·보관하지 않는다(전송 이력에는 해시·크기 같은 메타데이터만).
 *  - 진료내역 조회는 병원 시스템에 실시간으로 묻는 것이라 병원이 응답하지 않으면 볼 수 없다.
 */
import type { DocType, Hospital, S24Block, User, VisitRef } from "../types";

const todo = (): never => { throw new Error("silson24 모듈 구현 전"); };

/** 전산 청구 시행일: 병상 30개 이상 병원·보건소 / 의원·약국 */
export const LAUNCH_HOSPITAL = "2024-10-25";
export const LAUNCH_CLINIC = "2025-10-25";

/** 이 병원의 이 진료일 건을 실손24 로 보낼 수 없는 사유. 보낼 수 있으면 null (순수 함수) */
export function blockReason(_h: Hospital, _visitDate: string): S24Block | null { return todo(); }

export interface InquiryGroup {
  hospitalId: string;
  hospitalName: string;
  /** ok: 조회됨 / 그 밖: 조회하지 못한 사유 */
  status: "ok" | S24Block;
  /** 전산 청구가 가능한 진료만 (최근 3년) */
  visits: VisitRef[];
}
/** 연계 기관들에 가입자의 진료내역을 묻는다. 금액은 환자부담 총액만 돌아온다 */
export function inquire(_patient: User, _requester: User): InquiryGroup[] { return todo(); }

export interface ReceivedDoc {
  visitId: string;
  docType: DocType;
  sha256: string;
  image: Buffer;
}
export interface Transmission {
  /** 전송번호 (S24-YYYYMMDD-일련번호) */
  id: string;
  at: string;
  patientName: string;
  /** 본인 / 대리 작성 후 본인 전송 */
  requesterName: string;
  channel: string;
  insurer: string;
  status: "sent" | "failed";
  failure: S24Block | null;
  items: { visitId: string; hospitalId: string; hospitalName: string; docTypes: DocType[]; bytes: number }[];
}
/**
 * 요청한 진료 건의 전송 가능 서류를 병원에서 받아 보험사(호출자)에게 넘긴다.
 * 하나라도 보낼 수 없으면 아무것도 보내지 않고 status "failed" 와 사유를 돌려준다.
 */
export function transmit(_patient: User, _requester: User, _visitIds: string[]): { transmission: Transmission; docs: ReceivedDoc[] } {
  return todo();
}
export function listTransmissions(_limit?: number): Transmission[] { return todo(); }
