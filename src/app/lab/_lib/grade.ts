/**
 * 채점 — OCR 이 읽은 값(ParsedDoc)을 서류의 정답(DocTruth)과 견준다.
 * 실험실 화면(/lab)과 평가 도구(npm run eval:ocr)가 같은 기준을 쓰도록 한곳에 둔다. 순수 함수만 둔다(서버 전용 코드 없음).
 *
 * 채점 원칙
 *  - 금액은 원 단위까지 같아야 맞다.
 *  - 글자 값은 띄어쓰기만 무시한다(OCR 의 띄어쓰기는 흔들리고, 청구이음도 공백을 빼고 견준다). 그 밖에는 한 글자도 봐주지 않는다.
 *  - '틀림(wrong)'과 '못 읽음(missing)'을 가른다. 못 읽은 값은 사람에게 넘어가지만, 틀린 값은 그대로 청구에 쓰일 수 있다.
 *  - 서식에 인쇄되지 않는 항목은 채점하지 않는다(예: 영수증의 질병분류기호).
 */
import type { DocTruth, DocType, FieldKey, FieldOrigin, ParsedDoc } from "@/lib/types";

export const MONEY_KEYS = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"] as const satisfies readonly FieldKey[];

/** 식별 항목: 서류의 주인·진료·기관을 가리는 값. 틀리면 다른 진료·다른 사람의 서류로 묶인다 */
export const ID_KEYS = [
  "patientName", "periodStart", "periodEnd", "receiptNo", "hospitalName", "bizNo", "hospitalCode", "rxNo", "kcd",
] as const satisfies readonly FieldKey[];

/** 보조 항목: 판정(assessDoc)이 지키지 않는 값. 참고로만 센다 */
export const EXTRA_KEYS = ["chartNo", "dept", "diagnosis"] as const satisfies readonly FieldKey[];

/** 채점 항목의 이름. kind 는 ParsedDoc.kind(외래·입원·약국)로, 보장 산식이 갈리는 값이라 식별 항목과 함께 본다 */
export type GradeKey = FieldKey | "kind";

export const GRADE_LABEL: Record<GradeKey, string> = {
  hospitalName: "병원(약국) 이름", hospitalCode: "요양기관기호", bizNo: "사업자등록번호", receiptNo: "영수증번호",
  patientName: "환자 성명", chartNo: "환자등록번호", periodStart: "진료 시작일", periodEnd: "진료 종료일", dept: "진료과목",
  kcd: "질병분류기호", diagnosis: "병명", rxNo: "처방전 교부번호",
  coveredSelf: "본인부담금", coveredInsurer: "공단부담금", fullSelf: "전액본인부담", noncovered: "비급여",
  totalAmount: "진료비 총액", patientTotal: "환자부담 총액", kind: "진료 구분(외래·입원·약국)",
};

/**
 * 서식에 실제로 인쇄되는 식별·보조 항목 (src/lib/docs/templates 기준).
 * 간이 영수증·약제비 영수증은 진료일(조제일) 하나만 찍히고 그것이 시작일이자 종료일이다.
 * 처방전은 교부일, 통원확인서는 통원일 하나만 찍힌다 — 종료일은 채점하지 않는다.
 */
const PRINTED: Record<DocType, readonly FieldKey[]> = {
  receipt: ["patientName", "periodStart", "periodEnd", "receiptNo", "hospitalName", "bizNo", "chartNo", "dept"],
  simple_receipt: ["patientName", "periodStart", "periodEnd", "receiptNo", "hospitalName", "bizNo", "chartNo"],
  pharmacy_receipt: ["patientName", "periodStart", "periodEnd", "receiptNo", "hospitalName", "bizNo"],
  detail: ["patientName", "periodStart", "periodEnd", "receiptNo", "hospitalName", "chartNo"],
  prescription: ["patientName", "periodStart", "hospitalName", "hospitalCode", "rxNo", "kcd"],
  admission_cert: ["patientName", "periodStart", "periodEnd", "hospitalName", "kcd", "diagnosis", "chartNo", "dept"],
  visit_cert: ["patientName", "periodStart", "hospitalName", "kcd", "diagnosis", "chartNo", "dept"],
  // 카드 전표는 청구에 쓸 수 없는 서류다. 걸러지는지만 보고 항목은 참고로만 견준다
  card_slip: ["patientName", "hospitalName", "bizNo"],
};

/** match 정답과 같음 / wrong 읽었지만 다름 / missing 읽지 못함(null) */
export type Outcome = "match" | "wrong" | "missing";

export interface FieldGrade {
  key: GradeKey;
  group: "money" | "id" | "extra";
  truth: string | number;
  value: string | number | null;
  outcome: Outcome;
  confidence: number | null;
  origin: FieldOrigin | null;
}

export interface RowsGrade {
  /** 정답 줄 수 · 읽은 줄 수 */
  truth: number;
  read: number;
  /** 정답 줄 가운데 금액 다섯 칸(총액·본인부담금·공단부담금·전액본인부담·비급여)이 모두 맞은 줄 */
  money: number;
  /** 짝지은 줄 가운데 일자·명칭·코드가 맞은 줄 */
  date: number;
  name: number;
  code: number;
}

export interface DrugsGrade {
  truth: number;
  read: number;
  name: number;
  perDay: number;
  days: number;
}

export interface DocGrade {
  /** 서류 종류를 맞혔는가 */
  typeOk: boolean;
  fields: FieldGrade[];
  rows: RowsGrade | null;
  drugs: DrugsGrade | null;
  /** 금액 여섯 항목 가운데 맞지 않은 것 (틀림 + 못 읽음) */
  moneyBad: GradeKey[];
  /** 식별 항목 가운데 틀리게 읽은 것 · 읽지 못한 것 */
  idWrong: GradeKey[];
  idMissing: GradeKey[];
  extraWrong: GradeKey[];
  /** 세부내역 줄·의약품 줄이 모두 맞았는가 (해당 없으면 true) */
  linesOk: boolean;
}

/** 견주기 전에 다듬기: 띄어쓰기를 빼고(전각 공백 포함), 영문은 대문자로 */
export function norm(v: unknown): string | number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return v;
  const s = String(v).normalize("NFC").replace(/\s+/g, "").toUpperCase();
  return s === "" ? null : s;
}

function outcomeOf(truth: string | number, value: unknown): Outcome {
  const got = norm(value);
  if (got === null) return "missing";
  return got === norm(truth) ? "match" : "wrong";
}

/**
 * 두 줄 목록을 차례를 지키며 짝짓는다 (한 줄을 빠뜨리거나 더 읽어도 뒤의 줄이 모두 어긋나지 않게).
 * same(i, j) 가 참인 짝을 가장 많이 만드는 정렬을 찾고, 정답 i 번째 줄의 짝(없으면 -1)을 돌려준다.
 */
export function align(n: number, m: number, same: (i: number, j: number) => boolean): number[] {
  // cost[i][j]: 정답 i 줄과 읽은 j 줄까지의 최소 비용 (어긋난 짝 1, 빠진 줄 1)
  const cost: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 0; i <= n; i++) cost[i][0] = i;
  for (let j = 0; j <= m; j++) cost[0][j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      cost[i][j] = Math.min(cost[i - 1][j - 1] + (same(i - 1, j - 1) ? 0 : 1), cost[i - 1][j] + 1, cost[i][j - 1] + 1);
    }
  }
  const pair = new Array<number>(n).fill(-1);
  let i = n, j = m;
  while (i > 0 && j > 0) {
    if (cost[i][j] === cost[i - 1][j - 1] + (same(i - 1, j - 1) ? 0 : 1)) { pair[i - 1] = j - 1; i--; j--; }
    else if (cost[i][j] === cost[i - 1][j] + 1) i--;
    else j--;
  }
  return pair;
}

const ROW_MONEY = ["total", "coveredSelf", "coveredInsurer", "fullSelf", "noncovered"] as const;

function gradeRows(truth: NonNullable<DocTruth["rows"]>, read: ParsedDoc["rows"]): RowsGrade {
  const moneySame = (i: number, j: number) => ROW_MONEY.every((k) => read[j][k] === truth[i][k]);
  const pair = align(truth.length, read.length, moneySame);
  const g: RowsGrade = { truth: truth.length, read: read.length, money: 0, date: 0, name: 0, code: 0 };
  pair.forEach((j, i) => {
    if (j < 0) return;
    if (moneySame(i, j)) g.money++;
    if (read[j].date === truth[i].date) g.date++;
    if (norm(read[j].name) === norm(truth[i].name)) g.name++;
    if (norm(read[j].code) === norm(truth[i].code)) g.code++;
  });
  return g;
}

function gradeDrugs(truth: NonNullable<DocTruth["drugs"]>, read: ParsedDoc["drugs"]): DrugsGrade {
  const same = (i: number, j: number) => read[j].perDay === truth[i].perDay && read[j].days === truth[i].days;
  const pair = align(truth.length, read.length, same);
  const g: DrugsGrade = { truth: truth.length, read: read.length, name: 0, perDay: 0, days: 0 };
  pair.forEach((j, i) => {
    if (j < 0) return;
    if (norm(read[j].name) === norm(truth[i].name)) g.name++;
    if (read[j].perDay === truth[i].perDay) g.perDay++;
    if (read[j].days === truth[i].days) g.days++;
  });
  return g;
}

/** 서류 한 장을 채점한다 */
export function gradeDoc(truth: DocTruth, parsed: ParsedDoc): DocGrade {
  const fields: FieldGrade[] = [];
  const t = truth as unknown as Record<string, string | number | null>;
  const add = (key: GradeKey, group: FieldGrade["group"], want: string | number, got: unknown, f?: { confidence: number; origin: FieldOrigin }) => {
    fields.push({
      key, group, truth: want, value: (got ?? null) as string | number | null, outcome: outcomeOf(want, got),
      confidence: f ? f.confidence : null, origin: f ? f.origin : null,
    });
  };
  if (truth.docType !== "card_slip") {
    for (const key of MONEY_KEYS) {
      if (t[key] === null) continue;
      const f = parsed.fields[key];
      add(key, "money", t[key] as number, f?.value, f);
    }
  }
  const printed = PRINTED[truth.docType];
  for (const key of [...ID_KEYS, ...EXTRA_KEYS]) {
    if (!printed.includes(key) || t[key] === null) continue;
    const f = parsed.fields[key];
    add(key, (EXTRA_KEYS as readonly string[]).includes(key) ? "extra" : "id", t[key] as string, f?.value, f);
  }
  if (truth.kind !== null) add("kind", "id", truth.kind, parsed.kind);

  const rows = truth.rows ? gradeRows(truth.rows, parsed.rows) : null;
  const drugs = truth.drugs ? gradeDrugs(truth.drugs, parsed.drugs) : null;
  const pick = (group: FieldGrade["group"], ...o: Outcome[]) => fields.filter((f) => f.group === group && o.includes(f.outcome)).map((f) => f.key);
  return {
    typeOk: parsed.docType === truth.docType,
    fields, rows, drugs,
    moneyBad: pick("money", "wrong", "missing"),
    idWrong: pick("id", "wrong"),
    idMissing: pick("id", "missing"),
    extraWrong: pick("extra", "wrong"),
    linesOk: (!rows || (rows.read === rows.truth && rows.money === rows.truth))
      && (!drugs || (drugs.read === drugs.truth && drugs.perDay === drugs.truth && drugs.days === drugs.truth)),
  };
}

/** 값을 화면·보고서에 찍을 글로 */
export function showValue(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return "(못 읽음)";
  // toLocaleString 은 실행 환경의 ICU 에 기대므로 쉼표를 직접 찍는다
  return typeof v === "number" ? String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ",") : String(v);
}
