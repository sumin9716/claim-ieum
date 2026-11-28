/**
 * 수납 미리 계산: 등록과 똑같은 길(createVisit)을 밟아 본 뒤 되돌린다.
 *
 * 본인부담 계산·항목 검증·진료과와 상병 고르기·처방전 잇기는 모두 createVisit 안에 있다. 화면용으로 따로 베껴 쓰면
 * 미리 본 금액과 실제 등록 금액이 어긋날 수 있어서, 트랜잭션 안에서 실제로 등록해 결과를 읽고 ROLLBACK 한다.
 * node:sqlite 는 동기라 BEGIN 과 ROLLBACK 사이에 다른 요청이 끼어들지 않고, createVisit 은 DB 밖에 남기는 것이 없다.
 */
import { db } from "@/lib/db";
import { copayRuleOf, createVisit, docTypesOf, drugsOf, itemsOf, type NewVisitInput } from "@/lib/hospital";
import { patientTotal, type DocType, type RxDrug, type Visit, type VisitItem } from "@/lib/types";

export interface VisitPreview {
  /** 등록하면 만들어질 수납 기록 (영수증번호·진료과·상병·의사·교부번호가 채워져 있다) */
  visit: Visit;
  items: VisitItem[];
  drugs: RxDrug[];
  /** 적용된 급여 본인부담 규칙 */
  rule: string | null;
  docTypes: DocType[];
  /** 진료비 총액 · 환자부담 총액 */
  total: number;
  patientTotal: number;
}

export function previewVisit(input: NewVisitInput): VisitPreview | { error: string } {
  const d = db();
  d.exec("BEGIN IMMEDIATE");
  try {
    const visit = createVisit(input);
    if ("error" in visit) return visit;
    return {
      visit,
      items: itemsOf(visit.id),
      drugs: drugsOf(visit.id),
      rule: copayRuleOf(visit.id),
      docTypes: docTypesOf(visit.id),
      total: visit.coveredSelf + visit.coveredInsurer + visit.fullSelf + visit.noncovered,
      patientTotal: patientTotal(visit),
    };
  } finally {
    // 미리 보기는 아무것도 남기지 않는다
    d.exec("ROLLBACK");
  }
}
