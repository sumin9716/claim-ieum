export type Gen = "gen1" | "gen2" | "gen3" | "gen4" | "senior";
export type HospitalType = "clinic" | "hospital" | "tertiary" | "pharmacy";
export type Kind = "outpatient" | "inpatient" | "pharmacy";

export interface User {
  id: string;
  name: string;
  birth: string;
  phone: string;
  role: "senior" | "family";
  account: string;
  linked: number;
  lastSyncAt: string | null;
}

export interface Policy {
  id: string;
  userId: string;
  insurer: string;
  product: string;
  gen: Gen;
  startDate: string;
  status: "active" | "lapsed";
}

/** 병원 자체 시스템(모의)의 요양기관 */
export interface Hospital {
  /** 요양기관기호 (가상) */
  id: string;
  name: string;
  type: HospitalType;
  dept: string;
  /** 실손24 연계 여부 */
  linked: number;
}

/** 병원 자체 시스템(모의)에 쌓인 진료·수납 기록. id 가 영수증번호다. */
export interface Visit {
  id: string;
  hospitalId: string;
  patientName: string;
  patientBirth: string;
  date: string;
  kind: Kind;
  diagnosis: string;
  covered: number;
  noncovered: number;
}

/** 청구이음이 영수증 이미지를 OCR 로 읽어 만든 진료내역 */
export interface Treatment {
  id: string;
  userId: string;
  date: string;
  hospital: string;
  hospitalType: HospitalType;
  kind: Kind;
  dept: string;
  diagnosis: string;
  /** 급여 본인부담금 */
  covered: number;
  /** 비급여 */
  noncovered: number;
  /** 1: 실손24 가 병원에서 받아 중계한 서류, 0: 가입자가 직접 올린 영수증 사진 */
  linked: number;
  receiptNo: string;
  docId: string;
  /** OCR 인식 신뢰도 (0~100) */
  confidence: number;
}

export interface Claim {
  id: string;
  userId: string;
  policyId: string;
  treatmentId: string;
  estAmount: number;
  receiptNo: string;
  submittedAt: string;
  submittedBy: string;
  account: string;
  docs: string;
  paidNotified: number;
}

export type ClaimStatus = "received" | "reviewing" | "paid";

export interface Delegation {
  id: string;
  seniorId: string;
  delegateId: string;
  relation: string;
  scope: "view" | "claim";
  status: "pending" | "active" | "revoked" | "rejected";
  requestedAt: string;
  decidedAt: string | null;
  expiresAt: string | null;
}

export interface Notification {
  id: number;
  userId: string;
  kind: string;
  title: string;
  body: string;
  href: string;
  read: number;
  createdAt: string;
}
