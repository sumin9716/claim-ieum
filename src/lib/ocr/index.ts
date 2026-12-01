/**
 * 서류 판독(OCR)의 공개 함수.
 * 이미지 한 장 → 전처리 → 칸 나누기 → 칸마다 글자 인식 → 서류 분류 → 항목·표 추출 → 검산 → ParsedDoc
 *
 * 목표는 '많이 읽기'가 아니라 '틀린 값을 통과시키지 않기'다. 금액은 검산식을 통과한 것만 높은 확신도를 받고,
 * 번호·날짜·이름은 같은 칸을 두 번 읽어 같을 때만 문턱(60) 이상의 확신도를 준다(다르면 다수결로 값만 고르고 사람이 확인한다).
 * 환자 성명·기관 이름·질병분류기호는 같은 오독이 두 번 되풀이되는 일이 있어 다른 언어 모델로 한 번 더 읽고, 다른 값이 나오면 사람이 본다.
 * 그래도 틀린 값이 통과한 사례가 평가에 남아 있다(docs/ocr-eval.md). 읽지 못한 값은 null 로 드러낸다.
 */
import type { DocType, FieldKey, OcrCheck, ParsedDoc } from "../types";
import { DOC_LABEL } from "../types";
import { josa } from "../format";
import { classify } from "./classify";
import { extractCert, extractSlip } from "./extract-cert";
import { extractDetail } from "./extract-detail";
import { extractPrescription } from "./extract-prescription";
import { extractReceipt, newDraft, type Draft } from "./extract-receipt";
import type { Ctx } from "./fields";
import { findRegions, pageRows, wordsOf, type Layout } from "./layout";
import { blobsOf, preprocess } from "./preprocess";
import { readRegions } from "./read";

export { terminateOcr } from "./engine";
export { precheckPhoto, PRECHECK_LIMITS, type Precheck, type PrecheckReason } from "./precheck";

/**
 * (6차 A11 → A09) 사람이 확인할 항목이 환자 이름 하나뿐인가 — 화면이 '김영자 님 서류가 맞나요? [맞아요][아니에요]' 한 번 누르기로
 * 보낼 수 있다(자동 통과는 하지 않는다 — 형제·자매 서류 위험). 청구이음 쪽 확인 항목(등록 기관 이름 등)을 더한 뒤의 목록을 넘긴다
 */
export const isNameOnly = (reviewFields: readonly string[]) => reviewFields.length === 1 && reviewFields[0] === "patientName";

/** 판독 좌표계의 그림 (회색조). 읽은 칸의 위치(bbox)는 이 그림 기준이다 */
export interface ViewImage {
  width: number;
  height: number;
  /** 바로잡은 기울기(도) */
  angle: number;
  /** 회색조 화소(한 칸 1바이트, width × height) */
  flat: { data: Uint8Array; width: number; height: number };
  /** 전처리가 잰 본문 글자 높이(px, 확대 전). 재지 못했으면 0 */
  textHeight: number;
  /** 글자 크기에 맞춰 키운 배율 */
  scale: number;
  /** 잘라 낸 종이의 너비(배율 적용 전) */
  paperWidth: number;
}

/**
 * 판독할 때와 같은 전처리(방향·기울기 보정, 종이만 잘라 내기, 배율, 조명 평탄화)를 거친 그림 — readDocument 의 bbox 를 그 위에 그릴 수 있다.
 * 화면(실험실·서류 보기)이 전처리 모듈의 내부 함수를 직접 부르지 않게 하는 공개 창구다. 읽을 수 없는 파일이면 오류를 던진다.
 */
export async function preprocessForView(image: Buffer): Promise<ViewImage> {
  const p = await preprocess(image);
  return { width: p.width, height: p.height, angle: p.angle, flat: p.flat, textHeight: p.textHeight, scale: p.scale, paperWidth: p.paperWidth };
}

/**
 * 장 전체 확신도가 이보다 낮으면 자동으로 확정하지 않는다.
 * 실측(줄 단위 읽기 기준): 깨끗한 이미지와 사진 1~3단계 135장은 83~93 이었고, 그보다 더 나쁜 사진(해상도 0.6배·JPEG 30)은 75~84,
 * 거의 못 읽는 사진(0.45배)은 45~71 이었다. 이 문턱 아래에서는 이름이 한 글자씩 틀리게 읽히는 일이 잦았다.
 */
export const MIN_PAGE_CONFIDENCE = 82;
/**
 * 찍힌 글자의 높이(px, 본문 숫자 기준)가 이보다 작으면 해상도가 모자란 사진이다.
 * 실측: 사진 3단계(0.7배)가 13~16px 로 읽을 만했고, 12px 이하에서는 식별 항목 오독이 크게 늘었으며 10px 안팎은 거의 못 읽었다.
 */
export const MIN_TEXT_HEIGHT = 13;
/** 항목 확신도가 이보다 낮으면 사람이 확인한다 (계약: OcrField.confidence) */
export const MIN_FIELD_CONFIDENCE = 60;

export async function readDocument(image: Buffer): Promise<ParsedDoc> {
  const t0 = Date.now();
  const prep = await preprocess(image);
  // 본문 글자 높이: 전처리가 잰 값(확대 뒤 기준). 재지 못했으면 서식의 보통 크기로 둔다
  const charH = Math.min(32, Math.max(18, prep.textHeight ? prep.textHeight * prep.scale : 22));
  const regions = findRegions(blobsOf(prep.clean), prep.hLines, prep.vLines, charH);
  const cells = await readRegions(prep.clean, regions, charH);
  const layout: Layout = { cells, charH, width: prep.width, height: prep.height, hLines: prep.hLines, vLines: prep.vLines };
  const ctx: Ctx = { layout, clean: prep.clean, charH };

  // 장 전체 확신도: 글자 수로 무게를 준 단어 확신도의 평균
  let sum = 0, n = 0;
  for (const c of cells) for (const w of wordsOf(c)) { sum += w.confidence * w.text.length; n += w.text.length; }
  const confidence = n ? Math.round(sum / n) : 0;

  const tooSmall = prep.textHeight > 0 && prep.textHeight < MIN_TEXT_HEIGHT;
  const lowQuality = confidence < MIN_PAGE_CONFIDENCE || tooSmall || n < 20;
  const quality: OcrCheck = {
    id: "quality", label: "사진 품질", ok: !lowQuality,
    detail: n < 20 ? "글자를 거의 읽지 못했어요"
      : tooSmall ? `글자가 너무 작게 찍혔어요 (글자 높이 약 ${prep.textHeight}px)`
      : confidence < MIN_PAGE_CONFIDENCE ? `글자가 또렷하지 않아요 (확신도 ${confidence})`
      : `확신도 ${confidence}, 글자 높이 약 ${prep.textHeight}px`,
  };

  const cls = classify(layout);
  let draft: Draft = newDraft();
  // 낮은 품질에서는 검산식으로 글자를 고치지 않는다 — 잘못 고칠 위험이 실측에서 확인됐다
  const allowRepair = !lowQuality;
  switch (cls.docType) {
    case "receipt": case "simple_receipt": case "pharmacy_receipt":
      draft = await extractReceipt(ctx, cls.docType, allowRepair);
      break;
    case "detail": draft = await extractDetail(ctx, allowRepair); break;
    case "prescription": draft = await extractPrescription(ctx); break;
    case "admission_cert": case "visit_cert": draft = await extractCert(ctx, cls.docType); break;
    case "card_slip": draft = await extractSlip(ctx); break;
    default: break;
  }
  for (const f of Object.values(draft.fields)) if (f) f.confidence = Math.max(0, Math.min(100, Math.round(f.confidence)));

  return {
    docType: cls.docType,
    typeConfidence: cls.confidence,
    kind: draft.kind,
    fields: draft.fields,
    rows: draft.rows,
    drugs: draft.drugs,
    checks: [quality, ...draft.checks],
    confidence,
    width: prep.width,
    height: prep.height,
    angle: prep.angle,
    lines: pageRows(layout),
    ms: Date.now() - t0,
  };
}

// ───────────────────────── 평가 ─────────────────────────

const MONEY: FieldKey[] = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"];

/** 서류 종류별로 꼭 읽혀야 하는 항목 */
const REQUIRED: Record<DocType, FieldKey[]> = {
  receipt: ["patientName", "periodStart", "periodEnd", "receiptNo", "hospitalName", ...MONEY],
  simple_receipt: ["patientName", "periodStart", "periodEnd", "receiptNo", "hospitalName", ...MONEY],
  pharmacy_receipt: ["patientName", "periodStart", "periodEnd", "receiptNo", "hospitalName", ...MONEY],
  detail: ["patientName", "periodStart", "periodEnd", ...MONEY],
  // 질병분류기호는 환자가 요구하면 적지 않을 수 있어(서식 주석) 필수로 두지 않는다
  prescription: ["patientName", "hospitalCode", "rxNo", "periodStart"],
  admission_cert: ["patientName", "periodStart", "periodEnd", "kcd", "hospitalName"],
  visit_cert: ["patientName", "periodStart", "kcd", "hospitalName"],
  card_slip: [],
};

/**
 * 필수는 아니어도 틀리면 안 되는 값 (서류끼리 짝을 맞추고 중복을 가리는 데 쓰인다).
 * 기관 이름도 넣는다 — 세부내역서에는 사업자등록번호가 없어 청구이음이 이 이름으로 병원을 찾는다.
 */
const CRITICAL: FieldKey[] = ["receiptNo", "rxNo", "hospitalCode", "kcd", "bizNo", "hospitalName"];

const FIELD_LABEL: Record<FieldKey, string> = {
  hospitalName: "병원(약국) 이름", hospitalCode: "요양기관기호", bizNo: "사업자등록번호", receiptNo: "영수증번호",
  patientName: "환자 이름", chartNo: "환자등록번호", periodStart: "진료 시작일", periodEnd: "진료 종료일", dept: "진료과목",
  kcd: "질병분류기호", diagnosis: "병명", rxNo: "처방전 교부번호",
  coveredSelf: "본인부담금", coveredInsurer: "공단부담금", fullSelf: "전액본인부담", noncovered: "비급여",
  totalAmount: "진료비 총액", patientTotal: "환자부담 총액",
};

/** 실패하면 사람이 봐야 하는 검산과 그 사유 */
const BLOCKING: Record<string, string> = {
  sum_total: "금액 합계가 맞지 않아요",
  sum_patient: "환자부담 총액이 금액의 합과 맞지 않아요",
  rows_sum: "세부내역 줄의 합이 합계와 달라요",
  row_split: "세부내역에 금액이 맞지 않는 줄이 있어요",
  period_order: "진료 날짜의 앞뒤가 맞지 않아요",
  period_rows: "진료기간이 세부내역 줄의 날짜와 맞지 않아요",
  totals_row: "금액 표의 합계 줄을 찾지 못했어요",
  columns: "금액이 어느 칸(급여·비급여)인지 확실하지 않아요",
  table: "세부내역 표를 찾지 못했어요",
  kind: "외래인지 입원인지 확실하지 않아요",
  // 처방전에 의약품 줄이 하나도 없으면 일부만 찍힌 사진일 수 있다(위쪽만 찍혀 의약품 표가 없는 사진이 통과한 일이 있었다)
  drugs: "처방 의약품을 읽지 못했어요. 처방전 전체가 나오게 찍혔는지 확인해 주세요",
};

export interface Assessment {
  /** ok 검증 통과 / review 사람 확인 필요 / rejected 쓸 수 없음 */
  status: "ok" | "review" | "rejected";
  /** 쉬운 말로 쓴 사유 */
  issues: string[];
  /** 사람이 확인해야 하는 항목 */
  reviewFields: FieldKey[];
}

/**
 * 읽은 서류를 그대로 믿어도 되는지 판정한다: 서류 종류, 사진 품질, 필수 항목, 검산, 항목 확신도.
 * (본인 대조와 중복 검사는 청구이음 쪽의 일이라 여기서 하지 않는다.)
 */
export function assessDoc(parsed: ParsedDoc): Assessment {
  const issues: string[] = [];
  const review = new Set<FieldKey>();
  const check = (id: string) => parsed.checks.find((c) => c.id === id);
  const badQuality = check("quality")?.ok === false;

  if (parsed.docType === "unknown") {
    return {
      status: "rejected",
      issues: [badQuality ? "사진이 흐려서 어떤 서류인지 알아볼 수 없어요. 밝은 곳에서 다시 찍어 주세요" : "어떤 서류인지 알아볼 수 없어요. 진료비 영수증·세부내역서·처방전을 올려 주세요"],
      reviewFields: [],
    };
  }
  if (parsed.docType === "card_slip") {
    return {
      status: "rejected",
      issues: ["카드 전표는 보험금 청구에 쓸 수 없어요. 급여·비급여가 나뉘어 적힌 진료비 영수증을 올려 주세요"],
      reviewFields: [],
    };
  }

  if (badQuality) issues.push("사진이 흐리거나 글자가 작아요. 밝은 곳에서 종이가 화면에 꽉 차게 다시 찍어 주세요");
  // 조사는 앞말의 받침에 맞게 — '을(를)'·'(으)로' 표기를 화면에 남기지 않는다 (6차 A09)
  if (parsed.typeConfidence < 50) issues.push(`${josa(DOC_LABEL[parsed.docType], "으로/로")} 보이지만 확실하지 않아요`);

  const required = REQUIRED[parsed.docType];
  const missing: FieldKey[] = [];
  for (const key of required) {
    const f = parsed.fields[key];
    if (!f || f.value === null || f.value === "") { missing.push(key); review.add(key); }
  }
  const missingMoney = missing.filter((k) => MONEY.includes(k));
  if (missingMoney.length) issues.push(`금액을 읽지 못했어요 (${missingMoney.map((k) => FIELD_LABEL[k]).join(", ")})`);
  for (const key of missing) if (!MONEY.includes(key)) issues.push(`${josa(FIELD_LABEL[key], "을/를")} 읽지 못했어요`);

  let failed = 0;
  for (const c of parsed.checks) {
    if (c.ok || !(c.id in BLOCKING)) continue;
    failed++;
    issues.push(BLOCKING[c.id]);
    if (c.id === "sum_total" || c.id === "sum_patient" || c.id === "columns" || c.id === "totals_row") {
      for (const k of MONEY) if (required.includes(k)) review.add(k);
    }
    if (c.id === "period_order" || c.id === "period_rows") { review.add("periodStart"); review.add("periodEnd"); }
  }

  // 확신도가 낮은 항목: 필수 항목과 서류를 가리는 번호만 사람 확인으로 돌린다.
  // 병명·진료과목처럼 청구 판단에 쓰지 않는 긴 글은 낮은 확신도로 드러나기만 한다(OcrField.confidence)
  const critical = new Set<FieldKey>([...required, ...CRITICAL]);
  const unsure: FieldKey[] = [];
  for (const [key, f] of Object.entries(parsed.fields) as [FieldKey, NonNullable<ParsedDoc["fields"][FieldKey]>][]) {
    if (!f || f.value === null || f.confidence >= MIN_FIELD_CONFIDENCE || !critical.has(key)) continue;
    if (!review.has(key)) unsure.push(key);
    review.add(key);
  }
  if (unsure.length) issues.push(`또렷하지 않은 글자가 있어요. 맞는지 확인해 주세요 (${unsure.map((k) => FIELD_LABEL[k]).join(", ")})`);

  // 쓸 수 없는 경우: 금액 서류인데 금액을 거의 못 읽었거나, 품질이 낮은 데다 검산까지 어긋난다
  const moneyDoc = required.some((k) => MONEY.includes(k));
  const hopeless = (moneyDoc && missingMoney.length >= 4) || (badQuality && (failed > 0 || missing.length > 0)) || missing.length >= Math.max(3, required.length * 0.6);
  const status = hopeless ? "rejected" : issues.length ? "review" : "ok";
  if (status === "rejected" && !badQuality) issues.unshift("서류를 제대로 읽지 못했어요. 다시 찍어 주세요");
  return { status, issues: [...new Set(issues)], reviewFields: [...review] };
}
