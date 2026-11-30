/**
 * 과거 지급액 지어내기 (모의 규칙) — 가상 신용정보원 이력의 시드에만 쓴다.
 */
import type { HospitalType, ItemTag, Policy, Visit, VisitItem } from "../types";

/** 보상 제외로 보는 세부 항목 꼬리표 (영양주사·미용·검진·예방접종·치과 보철·한방 비급여·제증명) */
const EXCLUDED_TAGS: readonly ItemTag[] = ["nutrition", "cosmetic", "checkup", "vaccine", "dental_noncovered", "oriental_noncovered", "certificate"];
const RIDER_OF: Partial<Record<ItemTag, "riderManual" | "riderInjection" | "riderMri">> = {
  manual: "riderManual", injection: "riderInjection", mri: "riderMri",
};
const floor10 = (n: number) => Math.max(0, Math.floor(n / 10) * 10);

/** 2·3세대 통원 정액 공제: 의원 1만 / 병원·종합병원 1만5천 / 상급종합 2만 / 처방조제 8천원 (표준약관) */
function flatDeductible(type: HospitalType): number {
  if (type === "pharmacy") return 8000;
  if (type === "tertiary") return 20000;
  return type === "clinic" ? 10000 : 15000;
}

/**
 * 예전에 받았을 법한 보험금의 대략값. 이미 다른 창구에서 처리가 끝난 건의 "결과"를 그럴듯하게 지어내는 용도다.
 * 판별 자기부담 구조만 흉내 낸 모의 규칙이며(같은 날 묶음·한도·누적 상한은 보지 않는다),
 * 청구이음이 새 청구에 쓰는 정확한 산식은 rules 모듈에 있다.
 */
export function pastPayout(policy: Policy | undefined, hospitalType: HospitalType, visit: Visit, items: VisitItem[]): number {
  if (!policy) return 0;
  const plan = policy.plan;
  // 3·4세대는 3대 비급여(도수·주사·MRI)가 특약으로 떨어져 있고, 유병력자 실손에는 그 특약이 없다
  const hasRiders = plan === "gen3" || plan === "gen4";
  let excluded = 0, riderPaid = 0;
  for (const i of items) {
    if (!i.tag || i.noncovered <= 0) continue;
    const rider = RIDER_OF[i.tag];
    if (EXCLUDED_TAGS.includes(i.tag)) excluded += i.noncovered;
    // 상급병실료 차액은 절반만 보상 대상으로 본다
    else if (i.tag === "upper_room") excluded += i.noncovered / 2;
    else if (rider && plan === "simple") excluded += i.noncovered;
    else if (rider && hasRiders) {
      if (policy[rider] === 1) riderPaid += i.noncovered;
      else excluded += i.noncovered;
    }
  }
  // 전액본인부담도 급여 쪽 본인부담으로 친다
  const covered = visit.coveredSelf + visit.fullSelf;
  const noncovered = Math.max(0, visit.noncovered - excluded - riderPaid);
  const base = covered + noncovered;
  const inpatient = visit.kind === "inpatient";
  const flat = flatDeductible(hospitalType);
  const standard = policy.variant === "standard";

  let main: number;
  switch (plan) {
    case "gen2a": // 2009.10~2013.3: 입원 10%, 통원은 정액 공제
      main = inpatient ? base * 0.9 : base - flat;
      break;
    case "gen2b": // 2013.4~2015.8: 표준형 20% / 선택형 10%. 통원은 표준형 max(정액, 20%), 선택형 정액
      main = inpatient ? base * (standard ? 0.8 : 0.9) : base - Math.max(flat, standard ? base * 0.2 : 0);
      break;
    case "gen2c":
    case "gen3": { // 급여 10%(선택형)·20%(표준형), 비급여 20%. 통원은 max(정액, 비율 합)
      const share = covered * (standard ? 0.2 : 0.1) + noncovered * 0.2;
      main = base - (inpatient ? share : Math.max(flat, share));
      break;
    }
    case "gen4": // 급여 20% / 비급여 30%. 통원 최소 공제: 급여 1만(종합·상급종합 2만), 비급여 3만
      if (inpatient) main = covered * 0.8 + noncovered * 0.7;
      // 약국 조제는 같은 날 외래와 합쳐 한 번만 공제하므로 조제분에는 비율만 적용한다
      else if (hospitalType === "pharmacy") main = covered * 0.8;
      else {
        const min = hospitalType === "general" || hospitalType === "tertiary" ? 20000 : 10000;
        main = Math.max(0, covered - Math.max(min, covered * 0.2)) + Math.max(0, noncovered - Math.max(30000, noncovered * 0.3));
      }
      break;
    case "senior": { // 노후실손: 입원 30만·통원 3만원을 먼저 빼고 남은 급여의 80%·비급여의 70%
      const first = inpatient ? 300000 : 30000;
      const fromCovered = Math.min(covered, first);
      main = (covered - fromCovered) * 0.8 + Math.max(0, noncovered - (first - fromCovered)) * 0.7;
      break;
    }
    case "simple": // 유병력자: 30%, 최소 입원 10만·통원 2만원. 처방조제는 보장하지 않는다
      main = hospitalType === "pharmacy" ? 0 : base - Math.max(inpatient ? 100000 : 20000, base * 0.3);
      break;
    case "gen5": // (6차 A18) 아직 계산하지 않는 판(5세대) — 지난 지급액을 지어내지 않는다 (시연 인물에는 이 판이 없다)
      main = 0;
      break;
  }
  // 3·4세대 특약의 자기부담: max(2만원, 30%)
  const rider = riderPaid > 0 ? riderPaid - Math.max(20000, riderPaid * 0.3) : 0;
  return floor10(Math.max(0, main) + Math.max(0, rider));
}
