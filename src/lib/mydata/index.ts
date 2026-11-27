/**
 * 가상 금융 마이데이터(카드 결제내역)와 가상 신용정보원(실손 청구·지급 이력). 구현 전 뼈대.
 * 금융위가 2027년 1분기 도입을 예고한 '미청구 보험금 찾기'의 재료를 흉내 낸다.
 */
import type { CardPayment, ClaimRecord, User } from "../types";

const todo = (): never => { throw new Error("mydata 모듈 구현 전"); };

/** 최근 3년 병·의원·약국 카드 결제 (현금 결제는 여기 없다), 최근 것부터 */
export function cardPayments(_user: User): CardPayment[] { return todo(); }
/** 이미 청구했거나 지급받은 이력 (창구·앱 등 다른 경로 포함) */
export function claimHistory(_user: User): ClaimRecord[] { return todo(); }
/** 새로 접수한 청구를 이력에 쌓는다 */
export function recordClaim(_rec: Omit<ClaimRecord, "id">): void { todo(); }
