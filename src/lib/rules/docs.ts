/**
 * 청구에 필요한 서류 요건 — 순수 함수.
 *
 * 근거: 손해보험협회 '실손의료보험금 청구서류 표준화'(통원·영수금액 기준)와 보험사 안내를 정리한 조사
 * (research_forms.md, research_coverage.md). 우체국보험 전용 기준표는 확인하지 못해 이 표준을 따른다고 가정했다.
 *
 *   통원 3만원 이하            진료비 영수증
 *   통원 3만원 초과~10만원 이하  + 질병분류기호가 적힌 처방전
 *   통원 10만원 초과           + 진단명 확인 서류(통원확인서 등)
 *   입원                      영수증 + 세부내역서 + 진단서(50만원 이하는 입·퇴원확인서로 대신)
 *   약국                      약제비 영수증 (+ 처방전)
 *   비급여가 있으면             세부내역서
 *
 * 이 시연의 가상 설정:
 *  - 서류 종류(DocType)에 진단서가 없다. 입원은 금액과 상관없이 입·퇴원확인서로, 통원의 진단명 확인은 통원확인서로 받는다.
 *  - 처방전이 없는 진료(약 처방이 없었던 날)는 질병분류기호가 적힌 통원확인서로 대신할 수 있다(우체국 구비서류 안내).
 *  - 약국은 3만원 이하면 약제비 영수증만, 넘으면 처방전도 받는다(통원 소액 기준을 약국에 그대로 옮긴 모의 규칙).
 */
import { TRANSMITTABLE, type DocType, type VisitKind } from "../types";

/** 통원 서류 기준 금액 (영수금액 = 환자가 낸 돈) */
export const DOC_TIER_RECEIPT_ONLY = 30_000;
export const DOC_TIER_PRESCRIPTION = 100_000;
/** 입원: 이 금액 이하면 진단서를 입·퇴원확인서로 대신할 수 있다 (일부 안내 기준 — 보험사마다 다를 수 있다) */
export const DOC_TIER_ADMISSION_CERT = 500_000;

/** 지급 제외 사유가 많아 금액과 상관없이 진단명 확인 서류를 요구할 수 있는 진료과 (손해보험협회 표준의 예외) */
export const DIAGNOSIS_CHECK_DEPTS = ["산부인과", "항문외과", "비뇨기과", "비뇨의학과", "피부과"] as const;

export type DocRequirementId = "receipt" | "detail" | "kcd" | "diagnosis" | "admission";

export interface DocRequirement {
  id: DocRequirementId;
  /** 이 가운데 하나만 있으면 된다 */
  anyOf: DocType[];
  /** 서류 이름 */
  label: string;
  /** 왜 필요한지 쉬운 말로 */
  why: string;
  /** true: 실손24 로 전송되지 않아 병원에서 받아 사진으로 올려야만 하는 서류 */
  paperOnly: boolean;
}

export interface DocRequirements {
  required: DocRequirement[];
  /** 덧붙이는 안내 (예: 진단명 서류를 더 요구할 수 있는 진료과) */
  notes: string[];
}

export interface DocInput {
  kind: VisitKind;
  /** 낸 돈(환자부담 총액). 같은 날 묶음이면 묶음의 합을 넘겨도 된다 */
  paid: number;
  /** 비급여 금액. 아직 모르면 null */
  noncovered: number | null;
  dept: string | null;
}

const req = (id: DocRequirementId, anyOf: DocType[], label: string, why: string): DocRequirement =>
  ({ id, anyOf, label, why, paperOnly: !anyOf.some((t) => TRANSMITTABLE.includes(t)) });

/** 서류 이름 '진료비 세부내역서' 하나로 부른다 (6차 A02 — 전에는 '세부산정내역'·'세부내역서'·'세부내역'이 섞였다. 병원 창구에서 쓰는 말) */
export const DETAIL_LABEL = "진료비 세부내역서";
const DETAIL = () => req("detail", ["detail"], DETAIL_LABEL,
  "비급여 진료가 있어서, 어떤 치료에 얼마가 들었는지 적힌 내역서가 필요해요.");

export function requiredDocs(input: DocInput): DocRequirements {
  const { kind, paid } = input;
  const required: DocRequirement[] = [];
  const notes: string[] = [];

  if (kind === "inpatient") {
    required.push(
      req("receipt", ["receipt"], "진료비 계산서·영수증", "입원해서 낸 돈을 확인하는 기본 서류예요."),
      req("detail", ["detail"], DETAIL_LABEL, "입원은 어떤 치료에 얼마가 들었는지 적힌 내역서를 함께 내야 해요."),
      req("admission", ["admission_cert"], "입·퇴원확인서",
        "병명과 입원한 기간을 확인하는 서류예요. 병원 창구에서 받아 사진으로 올려 주세요."),
    );
    notes.push(paid > DOC_TIER_ADMISSION_CERT
      ? "입원비가 50만원을 넘으면 보험사가 진단서를 따로 달라고 할 수 있어요. 이 시연에서는 입·퇴원확인서로 대신해요."
      : "입원비가 50만원 이하라 진단서 대신 입·퇴원확인서를 내면 돼요.");
  } else if (kind === "pharmacy") {
    required.push(req("receipt", ["pharmacy_receipt"], "약제비 계산서·영수증", "약국에서 낸 약값을 확인하는 서류예요."));
    if (paid > DOC_TIER_RECEIPT_ONLY) {
      required.push(req("kcd", ["prescription", "visit_cert"], "처방전",
        "약값이 3만원을 넘으면 어떤 병으로 처방받았는지 적힌 처방전이 필요해요. 진료받은 병원에서 받을 수 있어요."));
    }
    if ((input.noncovered ?? 0) > 0) notes.push("비급여 약값은 보험사가 내역을 더 물어볼 수 있어요.");
  } else {
    required.push(req("receipt", ["receipt", "simple_receipt"], "진료비 계산서·영수증", "병원에서 낸 돈을 확인하는 기본 서류예요."));
    if (paid > DOC_TIER_RECEIPT_ONLY) {
      required.push(req("kcd", ["prescription", "visit_cert"], "처방전 (없으면 통원확인서)",
        "낸 돈이 3만원을 넘으면 병의 분류기호가 적힌 처방전이 필요해요. 처방전이 없으면 통원확인서로 대신할 수 있어요."));
    }
    if (paid > DOC_TIER_PRESCRIPTION) {
      required.push(req("diagnosis", ["visit_cert"], "통원확인서",
        "낸 돈이 10만원을 넘으면 병명을 확인하는 서류가 필요해요. 병원 창구에서 받아 사진으로 올려 주세요."));
    }
    if ((input.noncovered ?? 0) > 0) required.push(DETAIL());
    else if (input.noncovered == null) notes.push(`비급여 진료가 들어 있으면 ${DETAIL_LABEL}도 필요해요.`);
  }

  const dept = (input.dept ?? "").replace(/\s/g, "");
  const checked = kind === "pharmacy" ? undefined : DIAGNOSIS_CHECK_DEPTS.find((d) => dept.includes(d));
  if (checked) {
    notes.push(`${checked}는 금액이 적어도 보험사가 병명을 확인하는 서류(통원확인서 등)를 더 달라고 할 수 있어요.`);
  }
  if (required.some((r) => r.paperOnly)) notes.push(CERT_FEE_TEXT);
  return { required, notes };
}

// ───────────────────────── 서류값 (6차 A02) ─────────────────────────

/**
 * 발급 수수료 상한 — 보건복지부 '의료기관의 제증명수수료 항목 및 금액에 관한 기준'(2017 고시)의 상한으로 알려진 값.
 * 확인서(통원확인서·입퇴원확인서 등) 3,000원, 일반 진단서 20,000원. 원문 대조와 현행 여부는 확인하지 못했다(확인 필요).
 * 이 시연의 서류 종류에는 진단서가 없어(입원도 입·퇴원확인서로 대신) 견주기는 확인서 값으로만 한다.
 * (6차 검증 O1) 출처를 확인하지 못한 값이라 화면 글에는 쓰지 않는다(docs/SOURCES.md 4절 '쓰지 않음') — 서류값과 받을 돈을 견주는
 * 문턱(모의 규칙)으로만 쓰고, 화면은 '금액은 병원마다 달라 창구에서 물어보세요'라고 말한다.
 */
export const CERT_FEE_MAX = 3_000;
export const DIAGNOSIS_FEE_MAX = 20_000;
export const CERT_FEE_TEXT = "통원확인서·입퇴원확인서는 병원에서 발급 수수료를 받을 수 있어요 — 금액은 병원마다 달라 창구에서 물어보세요.";

/** 발급 수수료가 드는 서류(통원확인서·입퇴원확인서)로만 채울 수 있는 요건인가 — 처방전으로도 되는 요건은 아니다 */
export const isFeeRequirement = (r: Pick<DocRequirement, "anyOf">) =>
  r.anyOf.length > 0 && r.anyOf.every((t) => t === "visit_cert" || t === "admission_cert");

/**
 * 서류값과 받을 돈 견주기 (모의 규칙). 수수료가 드는 서류 n 장의 값(확인서 상한 × n)이 받을 돈의 큰 쪽(high)보다 크면 그 말, 아니면 null.
 * 서류를 떼기 전에 '떼는 값이 더 들 수 있다'를 알려, 받을 돈보다 비싼 서류를 떼지 않게 한다.
 * (6차 검증 O1) 서류값의 금액(확인서 상한 — 출처 미확인)은 글에 쓰지 않는다. 받을 돈은 이 시연이 계산한 값이라 쓴다
 */
export function certFeeNote(n: number, high: number): string | null {
  const fee = Math.max(0, Math.floor(n)) * CERT_FEE_MAX;
  if (fee <= 0 || high >= fee) return null;
  return `받을 돈(많게는 ${high.toLocaleString("ko-KR")}원)보다 서류값(확인서 ${n}장의 발급 수수료)이 더 들 수 있어요(모의 규칙). `
    + "서류를 떼기 전에 병원에 발급 수수료를 물어보세요.";
}

/** 아직 채워지지 않은 요건. haveDocTypes 는 지금 가진(쓸 수 있는) 서류 종류들 — 같은 날 묶음이면 묶음 전체의 서류를 넘긴다 */
export function missingDocs(
  required: readonly DocRequirement[] | DocRequirements, haveDocTypes: Iterable<DocType | "unknown">,
): DocRequirement[] {
  const list: readonly DocRequirement[] = "required" in required ? required.required : required;
  const have = new Set<string>(haveDocTypes);
  return list.filter((r) => !r.anyOf.some((t) => have.has(t)));
}

/** 요건을 채우려면 실손24 전송 말고 사진으로 올려야 하는 서류가 있는가 */
export const needsPaperDoc = (required: readonly DocRequirement[]) => required.some((r) => r.paperOnly);

/** 영수증 말고 더 필요한 서류가 있는가 (위험도 계산의 '추가 서류 필요') */
export const needsExtraDoc = (required: readonly DocRequirement[]) => required.some((r) => r.id !== "receipt");
