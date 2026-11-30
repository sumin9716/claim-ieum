/**
 * 실손 약관 판(PlanKey)별 보장 규격 — 순수 자료.
 *
 * ※ 모의 산식이다. 수치는 금융위 보도자료·손해보험협회 실손 공시·보험사 안내의 '검색 요약'을 교차해 정리한
 *   조사(research_coverage.md)를 따른 것이고, 약관 원문과 대조하지 못했다. 그래서 판마다 확신도(confidence)와
 *   주의 문구(notes)를 두고, 확신이 낮은 판은 화면에 "약관 확인 필요"로 드러낸다.
 *   실제 지급액은 약관과 심사 결과에 따라 달라진다.
 *
 * v2(커밋 69fdca8 의 src/lib/rules.ts)와 달라진 점:
 *  - 세대당 자기부담률 하나·공제 하나가 아니라, 판마다 통원 공제 '방식'이 다르다
 *    (정액만 / max(정액, 비율) / 급여·비급여 따로 / 정액을 먼저 빼고 남은 금액에 비율).
 *  - 종합병원을 따로 둔다. 2·3세대는 병원과 같은 1만5천원, 4세대는 상급종합과 같은 2만원 칸에 들어간다.
 *  - 약국(처방조제)은 2·3세대에서 외래와 따로 공제하고, 4세대·노후실손은 외래와 합쳐 한 번만 공제하며,
 *    유병력자 실손은 보장하지 않는다.
 *  - 3대 비급여(도수·체외충격파·증식 / 비급여 주사 / 비급여 MRI·MRA)는 3·4세대에서 특약 가입자만 보상한다.
 */
import type { HospitalType, PlanKey, Policy } from "../types";

export type Confidence = "high" | "medium" | "low";
export type Variant = "standard" | "select";

/** 3대 비급여 특약 */
export type RiderKey = "manual" | "injection" | "mri";
export const RIDER_KEYS: readonly RiderKey[] = ["manual", "injection", "mri"];
export const RIDER_LABEL: Record<RiderKey, string> = {
  manual: "도수·체외충격파·증식치료",
  injection: "비급여 주사",
  mri: "비급여 MRI·MRA",
};

export const HOSPITAL_TYPE_LABEL: Record<HospitalType, string> = {
  clinic: "의원", hospital: "병원", general: "종합병원", tertiary: "상급종합병원", pharmacy: "약국",
};

/**
 * 보험금 절사 단위(원). 근거를 찾지 못한 모의 규칙이다
 * (v2 는 100원 단위로 잘랐는데 그것도 근거가 없었다. 영수증 금액이 10원 단위라 10원으로 맞췄다).
 */
export const ROUND_UNIT = 10;

export interface OutpatientRule {
  /**
   * flat   본인부담 의료비 − 정액
   * max    본인부담 의료비 − max(정액, 급여×급여율 + 비급여×비급여율)
   * split  급여 − max(정액, 급여×급여율) 와 비급여 − max(비급여 정액, 비급여×비급여율) 을 따로 (4세대)
   * first  정액을 먼저 빼고(급여에서 먼저), 남은 금액에서 급여율·비급여율만큼 더 뺀다 (노후실손)
   */
  method: "flat" | "max" | "split" | "first";
  /** 의료기관 종별 정액 공제 */
  flat: Record<HospitalType, number>;
  /** split 에서 비급여 쪽 최소 공제. 다른 방식에서는 0 */
  flatNoncovered: number;
  /** 자기부담률(%) — 급여 / 비급여 */
  pctCovered: number;
  pctNoncovered: number;
  /** 통원 1회 한도. split 은 급여·비급여 각각에 건다 */
  perVisitLimit: number;
  /** 연간 통원 횟수 한도. 없으면 null */
  annualCount: number | null;
  /** 횟수 한도가 걸리는 범위. noncovered: 비급여 통원에만 (4세대 연 100회) */
  annualCountScope: "all" | "noncovered";
}

export interface PharmacyRule {
  /**
   * separate 처방전 1건마다 외래와 따로 공제 (2·3세대)
   * merged   같은 날 외래와 합쳐 통원 1회로 보고 한 번만 공제 (4세대·노후실손)
   * none     처방조제비를 보장하지 않음 (유병력자 실손)
   */
  mode: "separate" | "merged" | "none";
  /** separate 일 때: 처방 1건 정액 공제 · 건당 한도 · 연간 건수 한도 */
  flat: number;
  perFillLimit: number;
  annualCount: number | null;
}

export interface InpatientRule {
  /**
   * rate  급여×(1−급여율) + 비급여×(1−비급여율)
   * max   본인부담 의료비 − max(정액, 비율)
   * first 정액을 먼저 빼고(급여에서 먼저), 남은 금액에서 비율만큼 더 뺀다
   */
  method: "rate" | "max" | "first";
  flat: number;
  pctCovered: number;
  pctNoncovered: number;
  /** 연간 입원 자기부담 상한. scope covered: 급여 자기부담에만 (4세대) */
  selfPayCap: { amount: number; scope: "all" | "covered" } | null;
  /** 연간 입원 보상 한도. split 이면 급여·비급여 각각 */
  annualLimit: number;
  /** true: 급여(주계약)와 비급여(특약)를 따로 계산하고 한도도 따로 센다 (4세대) */
  split: boolean;
}

export interface RiderRule {
  /**
   * rider  특약에 가입했을 때만 보상, 미가입이면 보상 제외 (3·4세대)
   * none   상품에 3대 비급여 보장이 없음 (유병력자 실손)
   * basic  일반 비급여와 똑같이 계산 (2세대·노후실손)
   */
  mode: "rider" | "none" | "basic";
  /** 1회 자기부담 = max(flat, 의료비×pct%) */
  flat: number;
  pct: number;
  /** 연간 보상 한도(원)와 횟수. 횟수 제한이 없으면 count 는 null */
  limits: Record<RiderKey, { amount: number; count: number | null }>;
  /** 이 특약 산식이 조사로 확인되지 않았을 때, 특약 항목을 계산한 예상 보험금에 함께 보여 줄 주의 문구 */
  caveat?: string;
}

export interface PlanSpec {
  plan: PlanKey;
  /** 표준형/선택형. 구분이 없는 판은 null */
  variant: Variant | null;
  /** 화면에 보이는 이름 (가입 시기 설명 포함) */
  label: string;
  /** 자기부담을 한 줄로 */
  selfPay: string;
  outpatient: OutpatientRule;
  pharmacy: PharmacyRule;
  inpatient: InpatientRule;
  rider: RiderRule;
  /** 이 규격을 얼마나 믿을 수 있나 — 조사에서 원문 대조를 하지 못한 정도 */
  confidence: Confidence;
  /** 상품 설명 화면에 보여 주는 주의 문구 전부 (caveats 포함) */
  notes: string[];
  /** 예상 보험금마다 꼭 함께 보여 줄 주의 문구 — "약관 확인 필요"처럼 산식 자체가 불확실한 경우 */
  caveats: string[];
}

export const PLAN_LABEL: Record<PlanKey, string> = {
  gen2a: "2세대 초기 실손 (2009년 10월~2013년 3월 가입)",
  gen2b: "2세대 중기 실손 (2013년 4월~2015년 8월 가입)",
  gen2c: "2세대 후기 실손 (2015년 9월~2017년 3월 가입)",
  gen3: "3세대 착한실손 (2017년 4월~2021년 6월 가입)",
  gen4: "4세대 실손 (2021년 7월 이후 가입)",
  senior: "노후실손",
  simple: "유병력자 간편실손",
  gen5: "5세대 실손 (청구이음이 아직 계산하지 않아요)",
};

/**
 * (6차 A18) 청구이음이 계산하는 판인가. 5세대 실손(gen5)은 산식을 확인하지 않아 계산하지 않는다 — 그 계약의 진료는
 * SkipReason "plan_not_modeled"('아직 계산하지 않아요 — 보험사에 확인')로 보인다. 1세대(2009년 9월 이전)는 계약 자료에 판이 없어 여기 오지 않는다
 */
export const isModeledPlan = (plan: PlanKey): boolean => plan !== "gen5";
/** 계산하지 않는 판의 규격에 붙는 말 */
export const NOTE_NOT_MODELED = "5세대 실손은 청구이음이 아직 계산하지 않아요. 받을 보험금은 보험사에 확인해 주세요.";

/** 표준형/선택형으로 갈리는 판 */
export const hasVariant = (plan: PlanKey) => plan === "gen2b" || plan === "gen2c" || plan === "gen3";

// ───────────────────────── 수치 ─────────────────────────

/** 2·3세대 통원 외래 정액 공제: 의원 1만 / 병원·종합병원 1만5천 / 상급종합 2만원 (삼성화재 안내·표준약관 사본) */
const FLAT_GEN23: Record<HospitalType, number> = {
  clinic: 10_000, hospital: 15_000, general: 15_000, tertiary: 20_000,
  // 약국 수납은 처방조제 공제(8천원)를 쓰므로 이 칸은 '약국이 외래로 잘못 분류된 건'에만 쓰인다 — 의원과 같게 둔다
  pharmacy: 10_000,
};
/** 4세대 급여 통원 정액 공제: 병·의원 1만 / 종합병원·상급종합 2만원 (금융위 2021.6.29 보도자료) */
const FLAT_GEN4: Record<HospitalType, number> = {
  clinic: 10_000, hospital: 10_000, general: 20_000, tertiary: 20_000,
  // 약국만 따로 청구할 때의 공제는 처방한 기관의 종별을 따르지만 약제비 영수증만으로는 알 수 없다 → 병·의원 1만원으로 본다(모의 규칙)
  pharmacy: 10_000,
};
const flatAll = (won: number): Record<HospitalType, number> =>
  ({ clinic: won, hospital: won, general: won, tertiary: won, pharmacy: won });

/** 2·3세대 통원 한도의 대표 조합: 외래 회당 25만원 + 처방 건당 5만원 (합쳐서 1일 30만원), 연 180회·180건 */
const LIMIT_OUT_GEN23 = 250_000;
const LIMIT_RX_GEN23 = 50_000;
const COUNT_GEN23 = 180;
/** 처방조제 1건 정액 공제 */
const FLAT_RX = 8_000;
/** 입원 연간 한도 5천만원, 2·3세대 입원 자기부담 연 200만원 상한(급여+비급여) */
const INPATIENT_LIMIT = 50_000_000;
const SELF_CAP_200 = 2_000_000;

/** 3대 비급여 특약 연간 한도: 도수 등 350만원·50회 / 비급여 주사 250만원·50회 / MRI·MRA 300만원(횟수 제한 없음) */
const RIDER_LIMITS: RiderRule["limits"] = {
  manual: { amount: 3_500_000, count: 50 },
  injection: { amount: 2_500_000, count: 50 },
  mri: { amount: 3_000_000, count: null },
};
/** 특약이 따로 없는 판: 3대 비급여도 일반 비급여로 계산한다 */
const RIDER_BASIC: RiderRule = { mode: "basic", flat: 0, pct: 0, limits: RIDER_LIMITS };

const PCT_TEXT = (c: number, n: number) => (c === n ? `자기부담 ${c}%` : `자기부담 급여 ${c}% · 비급여 ${n}%`);

/** 2·3세대(통원은 외래·처방 따로 공제) 규격 만들기 */
function gen23(o: {
  plan: PlanKey; variant: Variant | null; method: "flat" | "max"; pctCovered: number; pctNoncovered: number;
  rider: RiderRule; confidence: Confidence; notes: string[]; caveats?: string[];
}): PlanSpec {
  return {
    plan: o.plan,
    variant: o.variant,
    label: PLAN_LABEL[o.plan] + (o.variant ? ` · ${o.variant === "standard" ? "표준형" : "선택형"}` : ""),
    selfPay: PCT_TEXT(o.pctCovered, o.pctNoncovered),
    outpatient: {
      method: o.method, flat: FLAT_GEN23, flatNoncovered: 0,
      pctCovered: o.pctCovered, pctNoncovered: o.pctNoncovered,
      perVisitLimit: LIMIT_OUT_GEN23, annualCount: COUNT_GEN23, annualCountScope: "all",
    },
    pharmacy: { mode: "separate", flat: FLAT_RX, perFillLimit: LIMIT_RX_GEN23, annualCount: COUNT_GEN23 },
    inpatient: {
      method: "rate", flat: 0, pctCovered: o.pctCovered, pctNoncovered: o.pctNoncovered,
      selfPayCap: { amount: SELF_CAP_200, scope: "all" }, annualLimit: INPATIENT_LIMIT, split: false,
    },
    rider: o.rider,
    confidence: o.confidence,
    notes: [...(o.caveats ?? []), ...o.notes],
    caveats: o.caveats ?? [],
  };
}

export const NOTE_LIMIT_COMBO = "통원 한도는 흔한 조합(외래 1회 25만원 · 처방 1건 5만원)으로 계산했어요. 가입한 상품에 따라 다를 수 있어요.";
const NOTE_RIDER = "도수치료·비급여 주사·MRI는 특약에 가입했을 때만, 항목마다 따로 자기부담을 빼고 연간 한도 안에서 보상해요.";
/** 4세대 3대 비급여 1회 자기부담은 조사 파일에 없다 (research_coverage.md 에는 한도만) — v3 검토 money-13 */
const NOTE_GEN4_RIDER = "약관 확인 필요: 4세대 도수치료·비급여 주사·MRI의 1회 자기부담은 비급여 통원 공제식(3만원과 30% 가운데 큰 금액)으로 계산했어요.";
const NOTE_SENIOR_ORDER = "약관 확인 필요: 먼저 빼는 금액(통원 3만원 · 입원 30만원)을 급여에서 먼저 뺀다고 보고 계산했어요.";
const NOTE_SENIOR_RIDER = "도수치료·비급여 주사·MRI도 다른 비급여와 똑같이 계산했어요. 가입한 상품에 따라 따로 한도가 있을 수 있어요.";
const NOTE_VARIANT_UNKNOWN = "표준형인지 선택형인지 몰라 자기부담이 큰 표준형(20%)으로 계산했어요. 보험증권에서 확인해 주세요.";

function build(plan: PlanKey, variant: Variant | null): PlanSpec {
  switch (plan) {
    case "gen2a":
      // 2009.10~2013.3: 자기부담 10%, 통원은 정액만 공제 (비율 공제 없음), 입원 90%
      return gen23({
        plan, variant: null, method: "flat", pctCovered: 10, pctNoncovered: 10, rider: RIDER_BASIC,
        confidence: "medium", notes: [NOTE_LIMIT_COMBO],
      });
    case "gen2b":
      // 2013.4~2015.8: 표준형 20% → 통원 max(정액, 20%) / 선택형 10% → 통원 정액. 2차 자료 기준이라 확신이 낮다
      return gen23({
        plan, variant, method: variant === "select" ? "flat" : "max",
        pctCovered: variant === "select" ? 10 : 20, pctNoncovered: variant === "select" ? 10 : 20, rider: RIDER_BASIC,
        confidence: "low",
        caveats: ["약관 확인 필요: 2013~2015년 가입 상품의 통원 공제 방식은 약관 원문으로 확인하지 못했어요."],
        notes: [NOTE_LIMIT_COMBO],
      });
    case "gen2c":
      // 2015.9~2017.3: 비급여 자기부담이 20%로 올랐다. 통원 max(정액, 공제기준금액)
      //   공제기준금액 = 선택형: 급여×10% + 비급여×20% / 표준형: 합계×20% (NH농협손보 상품설명)
      return gen23({
        plan, variant, method: "max", pctCovered: variant === "select" ? 10 : 20, pctNoncovered: 20, rider: RIDER_BASIC,
        confidence: "medium", notes: [NOTE_LIMIT_COMBO],
      });
    case "gen3":
      // 2017.4~2021.6 기본형: 공제식은 gen2c 와 같고, 3대 비급여는 특약으로 떼어 냈다
      //   특약 자기부담 = max(2만원, 30%) (금융위 착한실손 보도자료)
      return gen23({
        plan, variant, method: "max", pctCovered: variant === "select" ? 10 : 20, pctNoncovered: 20,
        rider: { mode: "rider", flat: 20_000, pct: 30, limits: RIDER_LIMITS },
        confidence: "medium", notes: [NOTE_LIMIT_COMBO, NOTE_RIDER],
      });
    case "gen4":
      // 2021.7~: 급여(주계약)와 비급여(특약)를 따로 계산한다. 통원 1회 = 외래 + 처방조제 합산
      return {
        plan, variant: null, label: PLAN_LABEL.gen4, selfPay: PCT_TEXT(20, 30),
        outpatient: {
          method: "split", flat: FLAT_GEN4, flatNoncovered: 30_000, pctCovered: 20, pctNoncovered: 30,
          perVisitLimit: 200_000, annualCount: 100, annualCountScope: "noncovered",
        },
        pharmacy: { mode: "merged", flat: 0, perFillLimit: 0, annualCount: null },
        inpatient: {
          method: "rate", flat: 0, pctCovered: 20, pctNoncovered: 30,
          // 연 200만원 상한은 급여 입원 자기부담에만 걸리고 비급여에는 상한이 없다 (비즈워치 2024.11.8 — 약관 원문 미확인)
          selfPayCap: { amount: SELF_CAP_200, scope: "covered" }, annualLimit: INPATIENT_LIMIT, split: true,
        },
        // 4세대 3대 비급여의 1회 자기부담은 조사 파일에 따로 적혀 있지 않아 비급여 통원 공제식 max(3만원, 30%)을
        // 항목군마다 적용하고, 회당 20만원 한도 대신 연간 한도만 건다 (모의 규칙 — 약관 확인 필요)
        rider: { mode: "rider", flat: 30_000, pct: 30, limits: RIDER_LIMITS, caveat: NOTE_GEN4_RIDER },
        // 급여·비급여 공제와 한도는 금융위 보도자료로 확인했다. 3대 비급여 1회 자기부담만 확인하지 못해 그 항목에만 문구를 붙인다
        confidence: "high",
        notes: [NOTE_RIDER, NOTE_GEN4_RIDER],
        caveats: [],
      };
    case "senior":
      // 노후실손: 통원 3만원·입원 30만원을 먼저 빼고 남은 금액의 급여 80%·비급여 70% (손해보험협회 노후실손 공시)
      return {
        plan, variant: null, label: PLAN_LABEL.senior, selfPay: "먼저 통원 3만원 · 입원 30만원을 빼고, 남은 금액의 급여 20% · 비급여 30%",
        outpatient: {
          method: "first", flat: flatAll(30_000), flatNoncovered: 0, pctCovered: 20, pctNoncovered: 30,
          perVisitLimit: 1_000_000, annualCount: null, annualCountScope: "all",
        },
        // 통원 3만원 공제가 외래+처방조제 합산 1회에 걸린다고 보았다 (4세대와 같은 묶음 — 미검증, 모의 규칙)
        pharmacy: { mode: "merged", flat: 0, perFillLimit: 0, annualCount: null },
        inpatient: {
          method: "first", flat: 300_000, pctCovered: 20, pctNoncovered: 30,
          // 입원 자기부담 연 500만원 상한, 한도는 입·통원 합산 연 1억원(여기서는 입원에만 건다 — 모의 규칙)
          selfPayCap: { amount: 5_000_000, scope: "all" }, annualLimit: 100_000_000, split: false,
        },
        // 노후실손에도 3대 비급여 특약이 따로 있다는 자료가 있으나 수치를 확인하지 못했고, 계약(Policy)의 특약 칸은
        // 3·4세대에서만 쓰기로 했으므로 일반 비급여와 똑같이 계산한다 (모의 규칙 — 약관 확인 필요)
        rider: RIDER_BASIC,
        confidence: "medium",
        notes: [NOTE_SENIOR_ORDER, NOTE_SENIOR_RIDER],
        caveats: [NOTE_SENIOR_ORDER],
      };
    case "gen5":
      // (6차 A18) 계산하지 않는 판 — 화면(계약 이름)·도우미가 규격을 물어도 멈추지 않게 4세대의 숫자를 자리만 채워 둔다.
      // 이 판의 진료는 board 가 plan_not_modeled 로 건너뛰므로 이 숫자로 예상 보험금을 내지 않는다(estimateCases 도 막는다)
      return { ...build("gen4", null), plan, label: PLAN_LABEL.gen5, confidence: "low", notes: [NOTE_NOT_MODELED], caveats: [NOTE_NOT_MODELED] };
    case "simple":
      // 유병력자 실손: 자기부담 30%, 입원 max(10만원, 30%), 통원 max(2만원, 30%), 처방조제 미보장 (금융위 보도자료)
      return {
        plan, variant: null, label: PLAN_LABEL.simple, selfPay: PCT_TEXT(30, 30),
        outpatient: {
          method: "max", flat: flatAll(20_000), flatNoncovered: 0, pctCovered: 30, pctNoncovered: 30,
          perVisitLimit: 200_000, annualCount: 180, annualCountScope: "all",
        },
        pharmacy: { mode: "none", flat: 0, perFillLimit: 0, annualCount: null },
        inpatient: {
          method: "max", flat: 100_000, pctCovered: 30, pctNoncovered: 30,
          // 연간 자기부담 상한이 있는지 확인하지 못해 두지 않았다. 한도는 같은 질병당 5천만원을 연간으로 본다(모의 규칙)
          selfPayCap: null, annualLimit: INPATIENT_LIMIT, split: false,
        },
        rider: { mode: "none", flat: 0, pct: 0, limits: RIDER_LIMITS },
        confidence: "high",
        notes: ["약국에서 낸 약값과 도수치료·비급여 주사·MRI는 이 상품이 보장하지 않아요."],
        caveats: [],
      };
  }
}

const cache = new Map<string, PlanSpec>();

/**
 * 계약에 적용할 규격. 표준형/선택형이 갈리는 판인데 variant 가 없으면
 * 자기부담이 큰 표준형으로 계산하고(예상 보험금을 부풀리지 않으려고) 주의 문구를 붙인다.
 */
export function planSpec(policy: Pick<Policy, "plan" | "variant">): PlanSpec {
  const variant: Variant | null = hasVariant(policy.plan) ? (policy.variant ?? "standard") : null;
  const key = `${policy.plan}:${variant}:${hasVariant(policy.plan) && !policy.variant ? "?" : ""}`;
  let spec = cache.get(key);
  if (!spec) {
    spec = build(policy.plan, variant);
    if (hasVariant(policy.plan) && !policy.variant) {
      spec = { ...spec, notes: [NOTE_VARIANT_UNKNOWN, ...spec.notes], caveats: [NOTE_VARIANT_UNKNOWN, ...spec.caveats] };
    }
    cache.set(key, spec);
  }
  return spec;
}

/**
 * 가입일로 본 약관 판 (노후실손·유병력자 실손은 상품이 달라 가입일로는 알 수 없다).
 * 2009년 9월 이전(1세대)은 상품마다 내용이 달라 이 서비스가 다루지 않는다 → null.
 * ※ 2013.4 이후 가입 계약은 재가입 주기가 지나면 그때 팔던 상품 조건으로 바뀌지만 여기서는 반영하지 않는다.
 */
export function planKeyByStartDate(startDate: string): PlanKey | null {
  const d = startDate.slice(0, 10);
  if (d < "2009-10-01") return null;
  if (d < "2013-04-01") return "gen2a";
  if (d < "2015-09-01") return "gen2b";
  if (d < "2017-04-01") return "gen2c";
  if (d < "2021-07-01") return "gen3";
  return "gen4";
}
