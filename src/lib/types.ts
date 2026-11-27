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
  /** 실손24 전자 전송 가능 요양기관 여부 */
  linked: number;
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
