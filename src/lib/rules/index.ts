/**
 * 보장 산식 · 청구 기한 · 서류 요건 · 위험도 — 모두 순수 함수다 (DB·파일·네트워크를 쓰지 않는다).
 *
 * ※ 모의 규칙이다. 수치의 근거와 확신도는 plans.ts 에, 실제 지급액은 약관과 심사에 따른다.
 *
 * 쓰는 순서 (청구이음 쪽):
 *   1) 찾은 직후(낸 돈만 앎)      roughEstimate({ paid, kind, hospitalType, source?, split? }, policy) → 범위(low~high), exact=false
 *                               같은 날 외래+약국 묶음은 roughEstimateGroup 으로 보면 4세대 합산 공제가 반영된다
 *                               결과의 basis 는 범위의 근거(card: 카드 결제만 / s24: 실손24 조회 / split: 급여·비급여 나눔까지 앎)
 *   2) 묶음 번호                 withGroupKeys(cases) — 같은 날·같은 질병(또는 같은 처방전)의 외래·약국을 한 묶음으로
 *   3) 서류 확인 뒤              tagAmounts(세부 항목) 로 excluded·manual·injection·mri 를 채우고
 *                               estimateCases(ruleCases, policies) → 건별 Estimate 와 SkipReason
 *                               (하나씩 하려면 policyOn → groupCases → estimateGroup(group, policy, usage))
 *   4) 기한                     deadlineOf(case) · daysLeft(deadline, today) · isExpired · isUrgent
 *   5) 서류                     requiredDocs({ kind, paid, noncovered, dept }) · missingDocs(required, 가진 서류 종류)
 *   6) 위험도                   riskScore({ daysLeft, amount, paperRoute, extraDocs, age, hasFamily })
 *   7) 4세대 차등제 안내          premiumTier({ plan, received, adding })
 *   8) 받지 못할 수도 있는 건      mayNotPayOf({ dept, hospitalDepts, kind, paid, zeroPast, needsHospitalDocs }) — 6차 A02 (모의 규칙)
 */
export * from "./plans";
export * from "./deadline";
export * from "./grouping";
export * from "./items";
export * from "./estimate";
export * from "./docs";
export * from "./risk";
export * from "./premium";
export * from "./maynotpay";
