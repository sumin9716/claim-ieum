/**
 * 공용 타입(계약). 모듈 사이에 오가는 모든 자료의 모양을 여기서 정한다.
 *
 * 시스템 경계 (모두 한 앱 안의 가상 시스템):
 *   hospital/  병원 자체 시스템   — 수납 기록과 서류 발급
 *   docs/      서류 렌더링        — DocModel → 이미지
 *   silson24/  실손24 중계        — 진료내역 조회, 요청한 건의 서류 전송
 *   mydata/    마이데이터·신용정보원 — 카드 결제내역, 청구·지급 이력
 *   insurer/   우체국보험         — 접수·심사·지급
 *   ocr/       서류 판독          — 이미지 → ParsedDoc
 *   (그 밖)    청구이음           — 미청구 탐지, 청구서, 가족, 알림
 */

// ───────────────────────── 사람 · 계약 ─────────────────────────

export interface User {
  id: string;
  name: string;
  birth: string;
  sex: "F" | "M";
  phone: string;
  role: "senior" | "family";
  /** 보험금 받을 본인 명의 계좌 (가려진 표기) */
  account: string;
  /** 1: 조회 동의를 마치고 미청구 찾기를 한 번이라도 했음 */
  linked: number;
  lastSyncAt: string | null;
  /** 지정대리청구인으로 등록된 가족 User.id (없으면 null) */
  designatedProxyId: string | null;
}

/**
 * 실손 약관 판. 가입 시기와 상품으로 정해진다.
 * gen2a 2009.10~2013.3 / gen2b 2013.4~2015.8 / gen2c 2015.9~2017.3 /
 * gen3 2017.4~2021.6 / gen4 2021.7~ / senior 노후실손 / simple 유병력자 간편실손
 * gen5 5세대 실손 — (6차 A18) 청구이음이 아직 계산하지 않는 판. 이 계약의 건은 SkipReason "plan_not_modeled"('아직 계산하지 않아요')로
 * 청구 대상 밖에 서고 사유가 보인다(조용히 빠지지 않게). 출시 시기·산식은 확인하지 않았다 — rules/plans.ts isModeledPlan
 */
export type PlanKey = "gen2a" | "gen2b" | "gen2c" | "gen3" | "gen4" | "senior" | "simple" | "gen5";

export interface Policy {
  id: string;
  userId: string;
  insurer: string;
  product: string;
  plan: PlanKey;
  /** 표준형(자기부담 20%) / 선택형(10%). 해당 없는 판은 null */
  variant: "standard" | "select" | null;
  /** 3대 비급여 특약 가입 여부 (gen3·gen4 에서만 의미가 있다) */
  riderManual: number;
  riderInjection: number;
  riderMri: number;
  startDate: string;
  status: "active" | "lapsed";
  /** 해지일 (status 가 lapsed 일 때) */
  endDate: string | null;
}

export interface Delegation {
  id: string;
  seniorId: string;
  delegateId: string;
  relation: string;
  /** view: 내역 확인만 / claim: 청구서 작성까지 (최종 전송은 언제나 본인) */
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

// ───────────────────────── 병원 자체 시스템 ─────────────────────────

/** 의원 / 병원 / 종합병원 / 상급종합병원 / 약국 */
export type HospitalType = "clinic" | "hospital" | "general" | "tertiary" | "pharmacy";

/** linked 연계 완료 / in_progress 연계 절차 진행 중 / unlinked 미연계 */
export type LinkStatus = "linked" | "in_progress" | "unlinked";

export interface Hospital {
  /** 요양기관기호 8자리 (가상) */
  id: string;
  name: string;
  type: HospitalType;
  /** 대표 진료과목 */
  dept: string;
  bizNo: string;
  ceo: string;
  phone: string;
  address: string;
  emrVendor: string;
  linkStatus: LinkStatus;
  /** 실손24 연계일. 이 날짜 이후 진료분만 전산 청구할 수 있다 */
  linkedSince: string | null;
  /** 외래 영수증 서식. 의원 가운데 일부는 간이 외래 영수증을 쓴다 */
  receiptForm: "standard" | "simple";
  /** 1: 환자용 자체 앱에서 서류 이미지를 내려받을 수 있음 */
  hasApp: number;
  /** 0: 운영시간 외·점검 중이라 실손24 조회·전송에 응답하지 않음 (시연용 스위치) */
  online: number;
}

export type VisitKind = "outpatient" | "inpatient" | "pharmacy";

/** 진료비 계산서·영수증의 항목 분류 (법정 서식의 행) */
export type FeeCategory =
  | "진찰료" | "입원료" | "식대" | "투약 및 조제료" | "주사료" | "마취료" | "처치 및 수술료"
  | "검사료" | "영상진단료" | "치료재료대" | "재활 및 물리치료료"
  | "CT 진단료" | "MRI 진단료" | "초음파 진단료" | "보철·교정료" | "제증명수수료" | "기타"
  // 약제비 계산서·영수증의 행
  | "약품비" | "조제기본료" | "복약지도료" | "조제료" | "관리료";

/**
 * 실손 보상 판단에 쓰는 세부 항목 꼬리표. null 이면 일반 치료 항목.
 * manual 도수·체외충격파·증식치료 / injection 비급여 주사 / mri 비급여 MRI·MRA (3대 비급여)
 * 그 밖은 보상 제외 추정 항목.
 */
export type ItemTag =
  | "manual" | "injection" | "mri"
  | "nutrition" | "cosmetic" | "checkup" | "vaccine" | "dental_noncovered" | "oriental_noncovered"
  | "certificate" | "upper_room";

/** 세부산정내역의 한 줄 */
export interface VisitItem {
  visitId: string;
  seq: number;
  date: string;
  category: FeeCategory;
  code: string;
  name: string;
  /** 금액(단가) · 횟수 · 일수 · 총액 = 금액×횟수×일수 */
  unitPrice: number;
  qty: number;
  days: number;
  total: number;
  /** 급여 일부본인부담: 본인부담금 / 공단부담금, 급여 전액본인부담, 비급여. 넷의 합 = total */
  coveredSelf: number;
  coveredInsurer: number;
  fullSelf: number;
  noncovered: number;
  tag: ItemTag | null;
}

export interface RxDrug {
  visitId: string;
  seq: number;
  name: string;
  /** 1회 투약량 · 1일 투여횟수 · 총 투약일수 */
  dose: string;
  perDay: number;
  days: number;
  usage: string;
}

/** 병원 시스템에 쌓인 한 번의 수납(통원 1회 · 입원 1건 · 조제 1건) */
export interface Visit {
  id: string;
  hospitalId: string;
  /** 영수증번호 (연월-일련번호). 병원 안에서만 유일하다 */
  receiptNo: string;
  /** 환자등록번호 */
  chartNo: string;
  patientName: string;
  patientBirth: string;
  /** 진료기간. 통원·조제는 date 와 endDate 가 같다 */
  date: string;
  endDate: string;
  kind: VisitKind;
  dept: string;
  doctor: string;
  /** 질병분류기호 · 병명 (영수증에는 없고 처방전·확인서에 나온다) */
  kcd: string;
  diagnosis: string;
  /** 세부 항목의 합계 */
  coveredSelf: number;
  coveredInsurer: number;
  fullSelf: number;
  noncovered: number;
  paidBy: "card" | "cash";
  /** 처방전 교부번호. 약 처방이 있는 진료와 그 처방으로 조제한 약국 수납에 같은 값이 들어간다 */
  rxNo: string | null;
}

/** 환자가 실제로 낸 돈 = 본인부담금 + 전액본인부담 + 비급여 */
export const patientTotal = (v: Pick<Visit, "coveredSelf" | "fullSelf" | "noncovered">) =>
  v.coveredSelf + v.fullSelf + v.noncovered;

// ───────────────────────── 서류 ─────────────────────────

/**
 * receipt          진료비 계산서·영수증 (외래 / 입원 퇴원·중간, 법정 서식형)
 * simple_receipt   간이 외래 진료비계산서·영수증 (의원)
 * pharmacy_receipt 약제비 계산서·영수증
 * detail           진료비 세부내역서 (세부산정내역)
 * prescription     처방전 (환자보관용)
 * admission_cert   입·퇴원확인서      ─┐ 실손24 로 전송되지 않아
 * visit_cert       통원확인서          ─┘ 가입자가 사진으로 첨부하는 추가 서류
 * card_slip        카드 매출전표 (청구에 쓸 수 없는 서류 — 걸러 내는지 보는 용도)
 */
export type DocType =
  | "receipt" | "simple_receipt" | "pharmacy_receipt" | "detail" | "prescription"
  | "admission_cert" | "visit_cert" | "card_slip";

/** 실손24 가 전자 전송하는 서류 (보험업감독규정상 3종 + 약제비 영수증) */
export const TRANSMITTABLE: readonly DocType[] = ["receipt", "simple_receipt", "pharmacy_receipt", "detail", "prescription"];

export const DOC_LABEL: Record<DocType, string> = {
  receipt: "진료비 계산서·영수증",
  simple_receipt: "간이 외래 영수증",
  pharmacy_receipt: "약제비 계산서·영수증",
  // 6차 A02: 서류 이름은 '진료비 세부내역서' 하나 (병원 창구에서 쓰는 말 — rules/docs.ts DETAIL_LABEL 과 같다)
  detail: "진료비 세부내역서",
  prescription: "처방전",
  admission_cert: "입·퇴원확인서",
  visit_cert: "통원확인서",
  card_slip: "카드 매출전표",
};

/** OCR 이 읽어 내야 하는 정답. 평가 스크립트가 ParsedDoc 과 견준다. 서류에 없는 값은 null */
export interface DocTruth {
  docType: DocType;
  hospitalName: string;
  /** 요양기관기호 — 처방전에만 인쇄된다 */
  hospitalCode: string | null;
  bizNo: string | null;
  receiptNo: string | null;
  patientName: string;
  chartNo: string | null;
  periodStart: string;
  periodEnd: string;
  kind: VisitKind | null;
  dept: string | null;
  coveredSelf: number | null;
  coveredInsurer: number | null;
  fullSelf: number | null;
  noncovered: number | null;
  /** 진료비(약제비) 총액 = 네 금액의 합 */
  totalAmount: number | null;
  /** 환자부담 총액 = 본인부담금 + 전액본인부담 + 비급여 */
  patientTotal: number | null;
  kcd: string | null;
  diagnosis: string | null;
  rxNo: string | null;
  /** 세부산정내역의 줄 (detail 에서만) */
  rows: Pick<VisitItem, "date" | "category" | "code" | "name" | "total" | "coveredSelf" | "coveredInsurer" | "fullSelf" | "noncovered">[] | null;
  /** 처방 의약품 (prescription 에서만) */
  drugs: Pick<RxDrug, "name" | "perDay" | "days">[] | null;
}

/** 서류 한 장을 그리는 데 필요한 모든 것 */
export interface DocModel {
  docType: DocType;
  /**
   * 영수증 서식 판. "2020": 비급여가 선택진료료/선택진료료 이외 두 열 (2024-12-31 이전 발급분),
   * "2024": 비급여 단일 열 + 공단부담 총액 (2025-01-01 이후 발급분). 영수증이 아니면 null
   */
  formVersion: "2020" | "2024" | null;
  hospital: Hospital;
  visit: Visit;
  items: VisitItem[];
  drugs: RxDrug[];
  issuedAt: string;
  /** 병원마다 다른 겉모습 */
  style: { font: "gothic" | "myeongjo"; stamp: boolean; dense: boolean };
  truth: DocTruth;
}

// ───────────────────────── OCR ─────────────────────────

export interface BBox { x0: number; y0: number; x1: number; y1: number }

export interface OcrWord { text: string; confidence: number; bbox: BBox }
export interface OcrLine { text: string; confidence: number; bbox: BBox; words: OcrWord[] }

/**
 * ocr      글자를 읽은 그대로
 * repaired 검산식으로 오독을 바로잡음
 * derived  다른 값에서 계산 (예: 합계에서 한 항목을 역산)
 * user     사람이 고침
 */
export type FieldOrigin = "ocr" | "repaired" | "derived" | "user";

export interface OcrField<T> {
  value: T | null;
  /** 0~100. 60 미만이면 사람이 확인해야 한다 */
  confidence: number;
  /** 전처리된 이미지 좌표 (ParsedDoc.width/height 기준). 위치를 모르면 null */
  bbox: BBox | null;
  raw: string | null;
  origin: FieldOrigin;
}

export type FieldKey =
  | "hospitalName" | "hospitalCode" | "bizNo" | "receiptNo" | "patientName" | "chartNo"
  | "periodStart" | "periodEnd" | "dept" | "kcd" | "diagnosis" | "rxNo"
  | "coveredSelf" | "coveredInsurer" | "fullSelf" | "noncovered" | "totalAmount" | "patientTotal";

export interface ParsedRow {
  date: string | null;
  category: string | null;
  code: string | null;
  name: string | null;
  total: number | null;
  coveredSelf: number | null;
  coveredInsurer: number | null;
  fullSelf: number | null;
  noncovered: number | null;
  confidence: number;
}

export interface OcrCheck {
  /** 예: "sum_total", "sum_patient", "rows_sum", "date_order" */
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface ParsedDoc {
  docType: DocType | "unknown";
  /** 서류 종류 판정의 확신도 0~100 */
  typeConfidence: number;
  kind: VisitKind | null;
  fields: Partial<Record<FieldKey, OcrField<string | number>>>;
  rows: ParsedRow[];
  drugs: { name: string; perDay: number | null; days: number | null }[];
  checks: OcrCheck[];
  /** 장 전체 평균 확신도 */
  confidence: number;
  /** 전처리된 이미지 크기와 보정한 기울기(도) */
  width: number;
  height: number;
  angle: number;
  lines: OcrLine[];
  ms: number;
}

// ───────────────────────── 실손24 · 마이데이터 · 우체국보험 ─────────────────────────

/** 실손24 진료내역 조회가 돌려주는 한 건 (금액은 환자부담 총액만) */
export interface VisitRef {
  visitId: string;
  hospitalId: string;
  hospitalName: string;
  hospitalType: HospitalType;
  receiptNo: string;
  date: string;
  endDate: string;
  kind: VisitKind;
  dept: string;
  patientTotal: number;
  docTypes: DocType[];
}

/**
 * 전산 청구를 할 수 없는 사유.
 * NOT_LINKED 미연계 기관 / LINK_IN_PROGRESS 연계 절차 중 / BEFORE_LAUNCH 실손24 시행(병원 2024-10-25,
 * 의원·약국 2025-10-25) 전 진료 / BEFORE_LINK 기관 연계일 전 진료 / HOSPITAL_OFFLINE 운영시간 외·점검 중
 */
export type S24Block = "NOT_LINKED" | "LINK_IN_PROGRESS" | "BEFORE_LAUNCH" | "BEFORE_LINK" | "HOSPITAL_OFFLINE";

export interface CardPayment {
  id: string;
  userId: string;
  date: string;
  /** 가맹점명 = 요양기관 상호 */
  merchant: string;
  amount: number;
}

/** 신용정보원에 모인 실손 청구·지급 이력 한 건 */
export interface ClaimRecord {
  id: string;
  userId: string;
  hospitalName: string;
  /** 진료일 */
  date: string;
  claimedAt: string;
  paidAmount: number;
  channel: string;
}

// ───────────────────────── 청구이음: 미청구 건 · 청구 ─────────────────────────

/**
 * 미청구 건의 진행 단계.
 * found   결제·진료내역에서 찾음. 금액은 낸 돈 기준의 대략값
 * reading 서류를 받아 OCR 로 읽는 중
 * review  읽었지만 사람이 확인할 항목이 있음
 * ready   서류 확인 끝. 예상 보험금 확정, 청구할 수 있음
 * drafted 청구서 작성됨 (가족이 작성했으면 본인 전송 대기)
 * claimed 접수됨
 * skipped 청구 대상이 아님 (skipReason 참고)
 */
export type CaseStage = "found" | "reading" | "review" | "ready" | "drafted" | "claimed" | "skipped";

/** 서류를 구하는 길. s24: 실손24 전자 전송 / paper: 병원 앱 이미지·종이 사진 */
export type DocRoute = "s24" | "paper";

/**
 * 청구 대상이 아닌 까닭 (예상 보험금 0 의 사유).
 * (6차 A18) plan_not_modeled: 청구이음이 아직 계산하지 않는 계약(5세대 실손 — PlanKey gen5)의 진료. 보험사에 직접 확인한다.
 * (6차 A18) claimed_elsewhere: 본인(또는 작성 허락 가족)이 '이미 다른 곳에서 청구했어요'로 표시한 진료 — 받을 돈 합계·기한 알림에서 빠지고 되돌릴 수 있다
 * (claims.markClaimedElsewhere, POST /api/cases/{id}/elsewhere)
 */
export type SkipReason =
  | "claimed" | "expired" | "no_policy" | "below_deductible" | "excluded_item"
  | "rider_missing" | "over_limit" | "pharmacy_not_covered" | "plan_not_modeled" | "claimed_elsewhere";

export interface GapCase {
  id: string;
  userId: string;
  /** 병원 시스템의 Visit.id. 종이 사진만으로 만든 건은 null */
  visitId: string | null;
  hospitalId: string | null;
  hospitalName: string;
  hospitalType: HospitalType | null;
  date: string;
  endDate: string;
  kind: VisitKind;
  dept: string | null;
  /** 어디서 찾았나: card 카드 결제 / s24 실손24 조회 / upload 올린 서류 (쉼표로 여러 개) */
  foundBy: string;
  route: DocRoute;
  /** route 가 paper 인 까닭 (실손24 로 못 보내는 사유). s24 면 null */
  blocked: S24Block | null;
  stage: CaseStage;
  skipReason: SkipReason | null;
  /** 낸 돈(환자부담 총액). found 단계에서는 결제금액, 서류 확인 뒤에는 영수증 값 */
  paid: number;
  /** 서류 확인 뒤 채워지는 금액 */
  coveredSelf: number | null;
  fullSelf: number | null;
  noncovered: number | null;
  /** 보상 제외로 본 금액과 3대 비급여 금액 (세부내역 기준) */
  excluded: number;
  manual: number;
  injection: number;
  mri: number;
  kcd: string | null;
  /** 같은 날 같은 질병의 외래·약국 묶음 번호 */
  groupKey: string;
  createdAt: string;
}

export interface CaseDoc {
  id: string;
  caseId: string | null;
  userId: string;
  uploadedBy: string;
  /** s24: 실손24 가 전송 / app: 병원 앱에서 받은 이미지 / photo: 종이를 찍은 사진 */
  source: "s24" | "app" | "photo";
  docType: DocType | "unknown";
  /** ok 검증 통과 / review 사람 확인 필요 / rejected 쓸 수 없음 */
  status: "ok" | "review" | "rejected";
  issues: string[];
  confidence: number;
  createdAt: string;
}

/** 예상 보험금 계산의 한 줄 — 화면에 근거로 그대로 보여 준다 */
export interface EstimateLine {
  label: string;
  amount: number;
}

export interface Estimate {
  /** 예상 보험금 */
  amount: number;
  /** found 단계처럼 급여·비급여를 모를 때의 범위. 확정이면 low = high = amount */
  low: number;
  high: number;
  exact: boolean;
  lines: EstimateLine[];
  /** "약관 확인 필요" 같은 주의 문구 */
  notes: string[];
  /**
   * (선택, v3 2차 검토 R2-13) 어림(exact=false)인 이유 — 청구이음의 건 계산(claims/board)이 채운다.
   *  - "own_docs": 이 건의 서류를 아직 읽지 않았다(또는 다 확인하지 않았다)
   *  - "group_partner": 이 건의 서류는 다 확인했지만, 공제를 함께 나누는 같은 날 묶음의 다른 건(waitingFor)이 아직 어림이다
   *  - "held": (v3 4차 검토 R4-6) 사람이 고친 영수증 금액이 찾을 때의 낸 돈과 달라 보험사 담당자가 병원 기록으로 산정한다 —
   *    범위는 찾을 때의 낸 돈(카드 결제액 등)으로 어림한 것이다
   * 확정이면 없다.
   */
  roughReason?: "own_docs" | "group_partner" | "held";
  /** (선택) roughReason 이 group_partner 일 때, 서류를 읽으면 이 건의 금액이 정해지는 묶음 상대 건 */
  waitingFor?: { caseId: string; hospitalName: string; date: string }[];
}

export type ClaimStatus = "received" | "reviewing" | "paid";

export interface Claim {
  id: string;
  userId: string;
  policyId: string;
  caseIds: string[];
  /** draft: 작성됨(본인 전송 전) / sent: 접수됨 */
  state: "draft" | "sent";
  draftedBy: string;
  sentBy: string | null;
  /** 실손24 전송번호 · 우체국보험 접수번호 */
  transmissionNo: string | null;
  receiptNo: string | null;
  estAmount: number;
  account: string;
  createdAt: string;
  sentAt: string | null;
  paidNotified: number;
}
