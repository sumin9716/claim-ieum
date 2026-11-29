/**
 * 영수증류 추출 — 진료비 계산서·영수증(별지 제6호), 간이 외래 영수증(제12호), 약제비 계산서·영수증(제10호).
 *
 * 세 서식 모두 "식별란 + 항목×금액 표 + 총액 + 요양기관 정보" 의 뼈대가 같다. 읽는 것:
 *  - 식별란: 환자 성명, 환자등록번호, 진료기간(진료일·조제일), 진료과목, 영수증번호
 *  - 합계 행의 네 금액(본인부담금·공단부담금·전액본인부담·비급여), 진료비(약제비) 총액, 환자부담 총액
 *  - 요양기관: 상호, 사업자등록번호
 * 2024-12-31 까지 쓰인 옛 서식은 비급여가 '선택진료료 / 선택진료료 이외' 두 열이라 둘을 더해 비급여로 본다.
 */
import type { DocType, FieldKey, OcrCheck, OcrField, ParsedRow, VisitKind } from "../types";
import {
  blobby, confirm, crossCheck, emptyField, variantCheck, findLabelCells, moneyAt, moneyField, moneyOfCell, noMoney, pick, pickByReread, pickMoney, toField,
  type ConfirmOpts, type Ctx, type Found, type MoneyRead, type Where,
} from "./fields";
import { cxOf, cyOf, wordsOf, type Cell } from "./layout";
import { DEPTS, hangul, snap, type LabelKey } from "./lexicon";
import { parseBizNo, parseDigits, parseName, parsePeriod, parseReceiptNo } from "./normalize";
import type { WordEx } from "./engine";
import type { Gray } from "./preprocess";
import { areaOf, bandOf, findColumns, inferColumns } from "./table";
import { MONEY_KEYS, MONEY_LABEL, verifyMoney, won, type MoneyIn, type MoneyKey } from "./verify";

export interface Draft {
  kind: VisitKind | null;
  fields: Partial<Record<FieldKey, OcrField<string | number>>>;
  rows: ParsedRow[];
  drugs: { name: string; perDay: number | null; days: number | null }[];
  checks: OcrCheck[];
}

export const newDraft = (): Draft => ({ kind: null, fields: {}, rows: [], drugs: [], checks: [] });

/**
 * 기관 이름: 한글·영문·숫자로 된 한 줄. 띄어쓰기는 OCR 이 멋대로 넣으므로 없앤다.
 * 앞에 붙어 온 라벨 조각과 쌍점은 뗀다 — "요양기관 명칭: ○○의원" 의 라벨 일부가 값에 남아 "정:평리비뇨의학과의원",
 * "명칭:수성튼튼정형외과의원" 처럼 읽힌 일이 있었다. 기관 이름 안에 쌍점은 없으므로, 앞쪽 여섯 글자 안의 쌍점까지를 라벨로 본다.
 */
export function parseOrgName(text: string): string | null {
  const t = text.replace(/\s+/g, "").replace(/^[^:：]{0,6}[:：]/, "").replace(/^[:：;\-.,·]+/, "").replace(/(대표자|전화번호|사업자).*$/, "");
  return hangul(t).length >= 2 && t.length <= 30 ? t : null;
}

export function parseDept(text: string): string | null {
  const t = hangul(text);
  if (t.length < 2 || t.length > 10) return null;
  // 한 글자 틀리게 읽힌 과목명은 사전에서 가장 가까운 것으로 바로잡는다
  return snap(t, DEPTS, 0.8)?.word ?? t;
}

/** 번호·이름·날짜처럼 검산식이 없는 값: 라벨로 찾고, 같은 칸을 한 번 더 읽어 확인한다 */
export async function idField<T extends string | number>(
  ctx: Ctx, keys: readonly LabelKey[], parse: (t: string) => T | null, order: readonly Where[], opts: ConfirmOpts = {},
): Promise<OcrField<T>> {
  const f = pick(ctx, keys, parse, order);
  if (!f) {
    const again = await pickByReread(ctx, keys, parse, order);
    // 처음 읽기가 틀렸던 칸이다. 다른 전처리·다른 모델로도 읽어 다른 값이 나오면 믿지 않는다
    if (again && opts.variants && again.confidence >= 60) {
      const minor = opts.minor;
      const v = await variantCheck(ctx, again.cell.ink, again.value, parse, undefined,
        minor ? (a: T, b: T) => typeof a === "string" && typeof b === "string" && minor(a, b) : undefined, !!opts.orgExtra);
      if (v.result === "other" || (opts.blob && blobby(ctx, again.cell.ink, again.value))) again.confidence = Math.min(again.confidence, 55);
    }
    if (again && opts.cross && again.confidence >= 60) {
      const x = await crossCheck(ctx, again.cell, again.value, parse, (a, b) => a === b, opts.cross);
      if (x.result === "other" || (x.result === "none" && opts.needCross)) again.confidence = Math.min(again.confidence, 55);
    }
    return toField(again);
  }
  const c = await confirm(ctx, f, parse, undefined, opts);
  return { ...toField(f), value: c.value, confidence: c.confidence };
}

/**
 * 환자 성명 칸의 확인: 값 자리를 다른 전처리로 더 읽어 견주고, 뭉개진 글자(blob)가 있으면 믿지 않는다.
 * (kor 단독 모델로 다시 읽는 것도 해 봤지만, 한글만 있는 줄에서는 kor+eng 와 결과가 한 글자도 다르지 않아 확인이 되지 않았다)
 */
export const NAME_CHECK: ConfirmOpts = { variants: true, blob: true };

/** 기관 종별을 나타내는 꼬리 낱말 (일반 낱말 — 특정 기관 이름의 사전이 아니다) */
const ORG_KIND = ["대학교병원", "대학병원", "종합병원", "요양병원", "한방병원", "치과병원", "치과의원", "한의원", "의원", "병원", "약국"];
const ORG_TAIL_SRC = `(?:${[...DEPTS].sort((a, b) => b.length - a.length).join("|")})?(?:${ORG_KIND.join("|")})`;
const ORG_TAIL = new RegExp(`${ORG_TAIL_SRC}$`);
const ORG_TAIL_WORD = new RegExp(`^${ORG_TAIL_SRC}$`);

/**
 * 기관 이름에서 다른 읽기와의 차이가 '종별 꼬리'(○○과의원·종합병원·약국 같은 일반 낱말) 안에만 있고, 다른 읽기 쪽 꼬리는 낱말이 깨졌는가.
 * 예: 대구시민종합병원 ↔ 대구시민총합병원 — '총합병원'은 낱말이 아니다. 이런 차이는 이름을 의심할 근거가 아니다(변형 읽기의 흔들림).
 * 꼬리가 둘 다 낱말이면(내과의원 ↔ 외과의원) 진짜 다른 기관일 수 있으므로 차이로 센다. 앞부분(고유한 이름)이 다르면 언제나 차이로 센다.
 */
export function orgTailOnly(value: string, other: string): boolean {
  const v = value.replace(/\s+/g, ""), o = other.replace(/\s+/g, "");
  const m = ORG_TAIL.exec(v);
  if (!m || v.length !== o.length) return false;
  const stem = v.slice(0, m.index);
  // 다른 읽기에서 같은 자리(꼬리)가 낱말이 아니어야 한다 — '총합병원'은 끝의 '병원'만 보면 낱말 같지만 꼬리 전체로는 아니다
  return o.startsWith(stem) && !ORG_TAIL_WORD.test(o.slice(stem.length));
}

/**
 * 기관 이름 칸의 확인: 이름 칸처럼 변형으로 더 읽되, 종별 꼬리 낱말이 깨진 읽기는 다름으로 세지 않는다.
 * 기관 이름에만 더 읽는 변형(1.5배 한 쌍, 1.75배 받침 확인)도 읽는다 — 2배 변형이 모두 같게 틀린 받침 하나 오독(가상한빛병원 → 가상한빚병원)을 잡는다
 * (3차 수정 R3-7, fields.ts ORG_EXTRA_VARIANTS).
 */
export const ORG_CHECK: ConfirmOpts = { variants: true, minor: orgTailOnly, orgExtra: true };

/** 기간(시작·종료)을 두 항목으로 */
export async function periodFields(
  ctx: Ctx, keys: readonly LabelKey[], order: readonly Where[],
): Promise<{ start: OcrField<string>; end: OcrField<string>; found: Found<[string, string]> | null }> {
  const samePeriod = (a: [string, string], b: [string, string]) => a[0] === b[0] && a[1] === b[1];
  let f = pick(ctx, keys, parsePeriod, order);
  let c: { value: [string, string]; confidence: number };
  if (f) c = await confirm(ctx, f, parsePeriod, samePeriod);
  else {
    f = await pickByReread(ctx, keys, parsePeriod, order, samePeriod);
    if (!f) return { start: emptyField<string>(), end: emptyField<string>(), found: null };
    c = { value: f.value, confidence: f.confidence };
  }
  const base = { confidence: c.confidence, bbox: f.bbox, raw: f.raw, origin: "ocr" as const };
  return { start: { value: c.value[0], ...base }, end: { value: c.value[1], ...base }, found: f };
}

export function periodCheck(start: string | null, end: string | null): OcrCheck | null {
  if (!start || !end) return null;
  return {
    id: "period_order", label: "진료 시작일 ≤ 종료일", ok: start <= end,
    detail: start <= end ? `${start} ~ ${end}` : `시작일(${start})이 종료일(${end})보다 늦어요`,
  };
}

// ───────────────────────── 외래 / 입원 ─────────────────────────

/** 영역 안의 어두운 화소 수 */
function inkIn(g: Gray, x0: number, y0: number, x1: number, y1: number): number {
  let n = 0;
  const ax = Math.max(0, Math.floor(x0)), bx = Math.min(g.width, Math.ceil(x1));
  const ay = Math.max(0, Math.floor(y0)), by = Math.min(g.height, Math.ceil(y1));
  for (let y = ay; y < by; y++) for (let x = ax; x < bx; x++) if (g.data[y * g.width + x] < 128) n++;
  return n;
}

/**
 * 제목의 체크 칸 "[√]외래 [ ]입원([ ]퇴원 [ ]중간)" 에서 어느 쪽에 표시가 있는지 본다. 두 가지 근거를 함께 쓴다.
 *  - 잉크: 체크 기호(√)는 OCR 이 제대로 읽지 못하므로 글자가 아니라 잉크의 양을 잰다. 글자 하나하나의 위치로
 *    '외' 앞, '입' 앞, '중' 앞의 대괄호 자리를 잡고, 늘 비어 있는 '중간' 칸을 기준으로 잉크가 뚜렷이 많은 쪽이 체크된 쪽이다.
 *  - 글자: Tesseract 는 체크된 칸을 "[7]" 처럼 대괄호 안에 무언가 든 것으로 읽고, 빈 칸 "[ ]" 은 기호뿐이라 버려진다.
 * 둘이 어긋나면 모른다고 답한다(null).
 */
export function checkedKind(ctx: Ctx): { kind: VisitKind; sure: boolean } | null {
  for (const cell of ctx.layout.cells) {
    if (cell.bounded || cell.ink.y0 > ctx.layout.height * 0.3) continue;
    for (const line of cell.lines) {
      if (!/외\s*래/.test(line.text) || !/입\s*원/.test(line.text)) continue;
      const words = line.words as WordEx[];
      // 글자와 그 글자가 든 단어의 번호
      const syms = words.flatMap((w, wi) => (w.symbols ?? []).map((sym) => ({ ...sym, wi })));
      const at = (ch: string, from = 0) => syms.findIndex((x, i) => i >= from && x.text === ch);
      const iOut = at("외"), iRae = iOut >= 0 ? at("래", iOut) : -1;
      const iIn = at("입", Math.max(0, iRae)), iWon = iIn >= 0 ? at("원", iIn) : -1;
      const iToe = iWon >= 0 ? at("퇴", iWon) : -1, iWon2 = iToe >= 0 ? at("원", iToe) : -1;
      const iMid = iWon2 >= 0 ? at("중", iWon2) : -1;
      if (iOut < 0 || iIn < 0) continue;

      // ── 글자 근거: 그 글자 바로 앞에 "대괄호 + 무언가" 가 읽혔는가 ──
      const marked = (i: number): boolean => {
        if (i < 0) return false;
        const w = words[syms[i].wi];
        const before = w.text.slice(0, w.text.indexOf(syms[i].text));
        const prev = syms[i].wi > 0 ? words[syms[i].wi - 1].text : "";
        const has = (t: string) => /[[\]]/.test(t) && /[^[\]()\s가-힣]/.test(t);
        // 앞 단어가 한글로 끝나면(앞 낱말) 체크 칸이 아니다
        return has(before) || (!before && has(prev) && !/[가-힣]$/.test(prev));
      };
      const mOut = marked(iOut), mIn = marked(iIn) || marked(iToe);
      const byText: VisitKind | null = mOut && !mIn ? "outpatient" : mIn && !mOut ? "inpatient" : null;

      // ── 잉크 근거 ──
      const y0 = line.bbox.y0 - 2, y1 = line.bbox.y1 + 2;
      const inkOut = inkIn(ctx.clean, cell.ink.x0 - 2, y0, syms[iOut].bbox.x0 - 1, y1);
      const inkInn = iRae >= 0 ? inkIn(ctx.clean, syms[iRae].bbox.x1 + 1, y0, syms[iIn].bbox.x0 - 1, y1) : -1;
      const base = iMid >= 0 && iWon2 >= 0 ? inkIn(ctx.clean, syms[iWon2].bbox.x1 + 1, y0, syms[iMid].bbox.x0 - 1, y1) : -1;
      let byInk: VisitKind | null = null;
      if (inkInn >= 0 && inkOut + inkInn >= 40) {
        if (base >= 40) {
          // 빈 대괄호 한 쌍(중간 칸)에 견줘 1.25배가 넘으면 체크가 든 칸이다
          const o = inkOut > base * 1.25, n = inkInn > base * 1.25;
          byInk = o && !n ? "outpatient" : n && !o ? "inpatient" : null;
        } else if (inkOut > inkInn * 1.3) byInk = "outpatient";
        else if (inkInn > inkOut * 1.3) byInk = "inpatient";
      }
      if (byText && byInk) return byText === byInk ? { kind: byText, sure: true } : null;
      const one = byText ?? byInk;
      return one ? { kind: one, sure: false } : null;
    }
  }
  return null;
}

// ───────────────────────── 금액 ─────────────────────────

const MONEY_COLS: LabelKey[] = ["colCoveredSelf", "colCoveredInsurer", "colFullSelf", "colNoncovered", "colSelective", "colNonSelective"];

export interface TotalsRead {
  money: Record<MoneyKey, MoneyRead>;
  /** 합계 행을 찾았는가 */
  found: boolean;
  gridded: boolean;
  /** 항목 행들의 열 합 (합계 행 위의 금액 칸을 모두 더한 것). 읽지 못한 칸이 있으면 null */
  columnSums: Partial<Record<MoneyKey, number | null>>;
  /** 금액 열 전체의 가로 범위. 표를 찾지 못했으면 null */
  span: [number, number] | null;
}

/** 합계 행의 네 금액을 머리 칸의 열 범위로 읽는다 */
export async function readTotalsRow(ctx: Ctx): Promise<TotalsRead> {
  const money = Object.fromEntries(MONEY_KEYS.map((k) => [k, noMoney()])) as Record<MoneyKey, MoneyRead>;
  let cols = findColumns(ctx, MONEY_COLS);
  // 머리 글자 하나를 못 읽었으면 열 순서로 채운다. 옛 서식(선택진료료 두 열)인지 새 서식인지는 읽힌 머리로 가린다
  const old = cols.some((c) => c.key === "colSelective" || c.key === "colNonSelective");
  cols = inferColumns(ctx, old ? cols.filter((c) => c.key !== "colNoncovered") : cols,
    old ? ["colCoveredSelf", "colCoveredInsurer", "colFullSelf", "colSelective", "colNonSelective"]
      : ["colCoveredSelf", "colCoveredInsurer", "colFullSelf", "colNoncovered"]);
  const col = (k: LabelKey) => cols.find((c) => c.key === k);
  const self = col("colCoveredSelf"), insurer = col("colCoveredInsurer"), full = col("colFullSelf");
  const sel = col("colSelective"), nonSel = col("colNonSelective"), non = col("colNoncovered");
  const first = [self, insurer, full, non, nonSel, sel].filter((c): c is NonNullable<typeof c> => !!c);
  if (first.length < 2) return { money, found: false, gridded: false, columnSums: {}, span: null };
  const left = Math.min(...first.map((c) => c.x0));
  const span: [number, number] = [left, Math.max(...first.map((c) => c.x1))];
  const headBottom = Math.max(...first.map((c) => c.cell.ink.y1));

  // '합계' 행: 금액 열보다 왼쪽에 있고 머리보다 아래에 있는 칸
  const totals = findLabelCells(ctx, ["rowTotal"]).filter((h) => cxOf(h.cell.ink) < left && cyOf(h.cell.ink) > headBottom);
  if (!totals.length) return { money, found: false, gridded: false, columnSums: {}, span };
  const row = bandOf(ctx, totals.sort((a, b) => b.score - a.score || b.cell.box.y0 - a.cell.box.y0)[0].cell);

  const read = async (c: typeof self): Promise<MoneyRead> =>
    c ? moneyAt(ctx, areaOf(c, row), c.gridded && row.gridded) : noMoney();
  const [s, i, f, n1, n2] = await Promise.all([read(self), read(insurer), read(full), read(nonSel ?? non), nonSel && sel ? read(sel) : Promise.resolve(null)]);
  money.coveredSelf = s;
  money.coveredInsurer = i;
  money.fullSelf = f;
  if (n2 && n1.value !== null && n2.value !== null) {
    // 옛 서식: 선택진료료 + 선택진료료 이외 = 비급여
    money.noncovered = n2.value === 0 ? n1 : {
      value: n1.value + n2.value, confidence: Math.min(n1.confidence, n2.confidence), bbox: n1.bbox,
      raw: `${n2.raw ?? ""} + ${n1.raw ?? ""}`, origin: "ocr", alts: [],
    };
  } else money.noncovered = n2 && n2.value === null ? noMoney(n2.raw) : n1;

  // 항목 행의 열 합 — 합계 행의 값을 한 번 더 확인하는 근거로만 쓴다 (다시 읽기는 하지 않는다)
  const columnSums: Partial<Record<MoneyKey, number | null>> = {};
  let itemCells = 0;
  const sumOf = async (c: typeof self): Promise<number | null> => {
    if (!c) return null;
    let sum = 0;
    for (const cell of ctx.layout.cells) {
      const x = cxOf(cell.ink), y = cyOf(cell.ink);
      if (x < c.x0 || x > c.x1 || y <= headBottom || y >= row.y0) continue;
      const m = await moneyOfCell(ctx, cell, false);
      if (m.value === null) return null;
      sum += m.value;
      itemCells++;
    }
    return sum;
  };
  columnSums.coveredSelf = await sumOf(self);
  columnSums.coveredInsurer = await sumOf(insurer);
  columnSums.fullSelf = await sumOf(full);
  const nonSum = await sumOf(nonSel ?? non), selSum = nonSel && sel ? await sumOf(sel) : 0;
  columnSums.noncovered = nonSum === null || selSum === null ? null : nonSum + selSum;
  // 항목 행이 없는 서식(합계만 찍힌 간이 영수증)은 열 합이 모두 0 이 된다 — 그것은 확인 근거가 아니다
  if (!itemCells) for (const k of Object.keys(columnSums) as MoneyKey[]) columnSums[k] = null;
  return { money, found: true, gridded: first.every((c) => c.gridded) && row.gridded, columnSums, span };
}

export function toMoneyIn(m: MoneyRead): MoneyIn {
  return { value: m.value, raw: m.raw, confidence: m.confidence, origin: m.origin, alts: m.alts };
}

/** 영수증과 세부내역서가 함께 쓰는 식별란 읽기 */
export async function extractReceiptIds(
  ctx: Ctx, d: Draft, o: { chartNo: boolean; dept: boolean; bizNo: boolean },
): Promise<void> {
  const order: Where[] = ["next", "right", "inline", "under"];
  const [chartNo, patientName, period, dept, receiptNo, bizNo] = await Promise.all([
    o.chartNo ? idField(ctx, ["chartNo"], (t) => parseDigits(t, 5, 10), order) : Promise.resolve(null),
    idField(ctx, ["patientName"], parseName, order, NAME_CHECK),
    periodFields(ctx, ["period", "visitDate"], order),
    o.dept ? idField(ctx, ["dept"], parseDept, order) : Promise.resolve(null),
    idField(ctx, ["receiptNo"], parseReceiptNo, ["next", "inline", "right", "under"]),
    o.bizNo ? idField(ctx, ["bizNo"], parseBizNo, ["right", "inline", "next", "under"]) : Promise.resolve(null),
  ]);
  if (chartNo) d.fields.chartNo = chartNo;
  d.fields.patientName = patientName;
  d.fields.periodStart = period.start;
  d.fields.periodEnd = period.end;
  if (dept) d.fields.dept = dept;
  d.fields.receiptNo = receiptNo;
  if (bizNo) d.fields.bizNo = bizNo;
}

// ───────────────────────── 영수증 ─────────────────────────

export async function extractReceipt(ctx: Ctx, docType: DocType, allowRepair: boolean): Promise<Draft> {
  const d = newDraft();
  const pharmacy = docType === "pharmacy_receipt";

  const [, hospitalName, totals, totalAmount, patientTotal, insurerTotal, due] = await Promise.all([
    extractReceiptIds(ctx, d, { chartNo: !pharmacy, dept: docType === "receipt", bizNo: true }),
    idField(ctx, ["hospitalName"], parseOrgName, ["right", "inline", "next", "under"], ORG_CHECK),
    readTotalsRow(ctx),
    pickMoney(ctx, ["totalAmount"]),
    pickMoney(ctx, ["patientTotal"]),
    pickMoney(ctx, ["insurerTotal"]),
    pickMoney(ctx, ["due"]),
  ]);
  d.fields.hospitalName = hospitalName;
  const period = { start: d.fields.periodStart as OcrField<string>, end: d.fields.periodEnd as OcrField<string> };

  // ── 금액: 검산 ──
  const money = { ...totals.money, totalAmount, patientTotal };
  const input = Object.fromEntries(MONEY_KEYS.map((k) => [k, toMoneyIn(money[k])])) as Record<MoneyKey, MoneyIn>;
  // 같은 값이 찍힌 다른 칸은 후보이자 확인 근거다: 공단부담 총액 = 공단부담금 합계, 납부할 금액 = 환자부담 총액
  const anchored: Partial<Record<MoneyKey, boolean>> = {};
  const also = (k: MoneyKey, v: number | null | undefined) => {
    if (v === null || v === undefined) return;
    if (input[k].value === v) anchored[k] = true;
    else (input[k].elsewhere ??= []).push(v);
  };
  also("coveredInsurer", insurerTotal.value);
  also("patientTotal", due.value);
  for (const k of ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered"] as const) also(k, totals.columnSums[k]);
  const v = verifyMoney(input, { hasPatientTotal: true, allowRepair, anchored });
  for (const k of MONEY_KEYS) {
    d.fields[k] = { ...moneyField(money[k]), value: v.fields[k].value, confidence: v.fields[k].confidence, origin: v.fields[k].origin };
  }
  d.checks.push(...v.checks);
  const FOUR = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered"] as const;
  const sums = totals.columnSums;
  // 항목 행의 열 합이 모두 읽혔는데 합계 행과 다른 열이 있다. 검산식(E1·E2)은 본인부담금·전액본인부담·비급여가 서로 바뀌거나
  // +d/−d 로 상쇄되게 틀려도 통과하므로, 열 합이 다르면 괘선이 있어도 금액이 어느 열인지 믿을 수 없다 (세부내역서의 rows_sum 과 같은 원칙)
  const sumsRead = FOUR.every((k) => sums[k] !== null && sums[k] !== undefined);
  const sumsDiffer = sumsRead ? FOUR.filter((k) => sums[k] !== v.fields[k].value) : [];
  // 한 열만 다르고, 합계 행의 네 금액을 모두 그대로 읽었으며(검산으로 고치거나 채운 값이 없다) 두 검산식(진료비 총액·환자부담 총액)이 맞는 경우:
  // 바뀌어 놓인 열(본인부담금 ↔ 비급여)이나 +d/−d 로 상쇄된 열은 언제나 두 열 이상이 다르게 나온다. 한 열만 다르면서 합계 행이 따로 읽은
  // 두 총액과 맞으려면 합계 행의 그 칸과 두 총액이 같은 만큼 함께 틀려야 하는데, 그보다는 항목 행의 한 칸을 잘못 읽은 것이다
  // (2차 수정 R2-4: 평가 집합에서 이렇게 걸린 영수증 3장은 모두 항목 행의 오독이었고 합계 행의 금액은 맞았다). 이때는 사람 확인으로 넘기지 않고 사유만 남긴다.
  const sumsOk = v.checks.filter((c) => c.id === "sum_total" || c.id === "sum_patient");
  // 그대로 읽은 값: OCR 로 읽은 값이거나, 빈칸으로 인쇄된 0원(blankMoney — 출처가 derived 이지만 계산한 값이 아니다)
  const asRead = (k: MoneyKey) => v.fields[k].origin === "ocr"
    || (v.fields[k].origin === "derived" && money[k].raw === "" && money[k].value !== null && v.fields[k].value === money[k].value);
  const itemRowSlip = sumsDiffer.length === 1 && FOUR.every(asRead) && sumsOk.length === 2 && sumsOk.every((c) => c.ok);
  if (!totals.found) {
    d.checks.push({ id: "totals_row", label: "합계 행 찾기", ok: false, detail: "금액 표의 합계 행을 찾지 못했어요" });
  } else if (totals.gridded && itemRowSlip) {
    const k = sumsDiffer[0];
    d.checks.push({
      id: "columns", label: "항목 행의 열 합 = 합계 행", ok: true,
      detail: `${MONEY_LABEL[k]}: 항목 행의 합 ${won(sums[k] as number)} ≠ 합계 ${won(v.fields[k].value as number)} — 다른 열과 두 총액이 합계 행과 맞아 항목 행 한 칸의 오독으로 봤어요`,
    });
  } else if (totals.gridded && sumsDiffer.length) {
    d.checks.push({
      id: "columns", label: "항목 행의 열 합 = 합계 행", ok: false,
      detail: sumsDiffer.map((k) => `${MONEY_LABEL[k]}: 항목 행의 합 ${won(sums[k] as number)} ≠ 합계 ${v.fields[k].value === null ? "?" : won(v.fields[k].value as number)}`).join(" / "),
    });
    for (const k of sumsDiffer) {
      const f = d.fields[k];
      if (f) f.confidence = Math.min(f.confidence, 55);
    }
  } else if (!totals.gridded) {
    // 괘선을 찾지 못해 글자 위치로 열을 어림했다 — 전액본인부담과 비급여처럼 합이 같은 열끼리 바뀌어도 검산은 통과하므로 사람이 봐야 한다
    const confirmed = FOUR.every((k) => sums[k] !== null && sums[k] === v.fields[k].value);
    if (!confirmed) {
      d.checks.push({ id: "columns", label: "금액 열 구분", ok: false, detail: "표의 선이 잘 보이지 않아 금액이 어느 열인지 확실하지 않아요" });
      for (const k of ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered"] as const) {
        const f = d.fields[k];
        if (f) f.confidence = Math.min(f.confidence, 55);
      }
    }
  }

  const pc = periodCheck(period.start.value, period.end.value);
  if (pc) d.checks.push(pc);

  // ── 외래 / 입원 ──
  if (pharmacy) d.kind = "pharmacy";
  else if (docType === "simple_receipt") d.kind = "outpatient";
  else {
    // 제목의 체크 표시가 첫째 근거, 진료기간이 여러 날인지와 입원료 행에 금액이 있는지가 둘째 근거다
    const mark = checkedKind(ctx);
    const manyDays = !!period.start.value && !!period.end.value && period.start.value !== period.end.value;
    const bed = hasAmountInRow(ctx, "입원료", totals.span);
    const shape: VisitKind = manyDays || bed ? "inpatient" : "outpatient";
    if (!mark) {
      d.kind = shape;
      d.checks.push({ id: "kind_mark", label: "외래·입원 표시", ok: true, detail: "제목의 체크 표시를 읽지 못해 진료기간과 입원료로 정했어요" });
    } else {
      d.kind = mark.kind;
      // 체크 표시와 서류의 내용이 어긋나면(외래 표시인데 입원료가 있다, 입원 표시인데 하루짜리이고 입원료가 없다) 사람이 본다
      if (mark.kind !== shape) {
        d.checks.push({
          id: "kind", label: "외래·입원 구분", ok: false,
          detail: `제목의 표시는 ${mark.kind === "inpatient" ? "입원" : "외래"}인데 진료기간·입원료는 ${shape === "inpatient" ? "입원" : "외래"}에 가까워요`,
        });
      }
    }
  }
  return d;
}

/** 항목 행(예: 입원료)의 금액 열에 금액이 찍혀 있는가 */
function hasAmountInRow(ctx: Ctx, name: string, span: [number, number] | null): boolean {
  if (!span) return false;
  const label = ctx.layout.cells.find((c: Cell) => hangul(c.text) === name && cxOf(c.ink) < span[0]);
  if (!label) return false;
  const y0 = label.bounded ? label.box.y0 : label.ink.y0 - ctx.charH * 0.3, y1 = label.bounded ? label.box.y1 : label.ink.y1 + ctx.charH * 0.3;
  return ctx.layout.cells.some((c) => {
    const x = cxOf(c.ink), y = cyOf(c.ink);
    return c !== label && x > span[0] && x < span[1] && y > y0 && y < y1 && wordsOf(c).some((w) => /\d{3}/.test(w.text));
  });
}
