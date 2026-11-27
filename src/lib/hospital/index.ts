/**
 * 병원 자체 시스템(가상)의 공개 함수. 다른 모듈은 병원 테이블을 직접 읽지 않고 이 함수들만 쓴다.
 * 구현 전 뼈대 — 서명은 계약이므로 바꾸지 않는다(인자를 뒤에 선택적으로 덧붙이는 것은 가능).
 */
import type { DocModel, DocType, Hospital, LinkStatus, RxDrug, Visit, VisitItem } from "../types";

const todo = (): never => { throw new Error("hospital 모듈 구현 전"); };

export function listHospitals(): Hospital[] { return todo(); }
export function getHospital(_id?: string | null): Hospital | undefined { return todo(); }
/** 상호로 요양기관 찾기 — 카드 가맹점명과 맞춰 볼 때 쓴다 (공백 무시, 완전 일치) */
export function findHospitalByName(_name: string): Hospital | undefined { return todo(); }
/** 그 병원의 수납 내역, 최근 것부터 */
export function visitsAt(_hospitalId: string): Visit[] { return todo(); }
export function getVisit(_id: string): Visit | undefined { return todo(); }
export function itemsOf(_visitId: string): VisitItem[] { return todo(); }
export function drugsOf(_visitId: string): RxDrug[] { return todo(); }
/** 병원 창구 본인확인의 대역: 이름과 생년월일이 같은 환자의 모든 병원 기록, 최근 것부터 */
export function visitsOfPatient(_p: { name: string; birth: string }): Visit[] { return todo(); }
/** 시드 전용: 이 환자의 기록 가운데 "예전에 이미 청구한 것"으로 심어 둔 진료. mydata 시드만 쓴다 */
export function seededClaimedVisits(_p: { name: string; birth: string }): Visit[] { return todo(); }
/** 서류 한 장의 모델 (docs/model.ts 의 makeDocModel 로 만든다). 뗄 수 없는 서류면 null */
export function buildDoc(_visitId: string, _docType: DocType): DocModel | null { return todo(); }
export function setLinkStatus(_hospitalId: string, _status: LinkStatus): void { todo(); }
export function setOnline(_hospitalId: string, _online: boolean): void { todo(); }

export interface NewVisitInput {
  hospitalId: string;
  patientName: string;
  patientBirth: string;
  date: string;
  /** 입원이면 퇴원일. 생략하면 date */
  endDate?: string;
  kind: "outpatient" | "inpatient" | "pharmacy";
  paidBy: "card" | "cash";
  /** 카탈로그에서 고른 항목들 */
  picks: { code: string; qty?: number; days?: number }[];
}
/** 수납 등록: 카탈로그 항목으로 본인부담을 계산해 진료 기록과 세부 항목을 만든다 */
export function createVisit(_input: NewVisitInput): Visit | { error: string } { return todo(); }
