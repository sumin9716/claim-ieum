/**
 * 진료비 세부산정내역 추출 — 가로로 긴 표 한 장.
 * 줄(일자·항목·코드·명칭·총액·본인부담금·공단부담금·전액본인부담·비급여)을 rows 로, 하단 '합계' 행을 fields 로 읽는다.
 * 검산: 줄마다 네 금액의 합 = 총액(row_split), 열마다 줄의 합 = 합계 행(rows_sum), 합계 행의 네 금액 합 = 총액(sum_total).
 */
import type { OcrCheck, ParsedRow } from "../types";
import { findLabelCells, moneyAt, moneyField, moneyOfCell, noMoney, type Ctx, type MoneyRead } from "./fields";
import { extractReceiptIds, idField, NAME_CHECK, type Draft, newDraft, parseOrgName, periodCheck, toMoneyIn } from "./extract-receipt";
import { cxOf, cyOf, type Cell } from "./layout";
import { hangul, matchLabel, snap, type LabelKey } from "./lexicon";
import { parseDate, parseMoney } from "./normalize";
import { areaOf, bandOf, findColumns, inferColumns, type Column } from "./table";
import { MONEY_KEYS, MONEY_LABEL, verifyMoney, won, type MoneyIn, type MoneyKey } from "./verify";

const COLS: LabelKey[] = [
  "colCategory", "colDate", "colCode", "colName", "colUnit", "colQty", "colDays", "colTotal",
  "colCoveredSelf", "colCoveredInsurer", "colFullSelf", "colNoncovered",
];

/** 영수증·세부내역의 항목 분류 (법정 서식의 행 이름) */
const CATEGORIES = [
  "진찰료", "입원료", "식대", "투약 및 조제료", "주사료", "마취료", "처치 및 수술료", "검사료", "영상진단료", "치료재료대",
  "재활 및 물리치료료", "CT 진단료", "MRI 진단료", "초음파 진단료", "보철·교정료", "제증명수수료", "기타",
  "약품비", "조제기본료", "복약지도료", "조제료", "관리료",
];
const CATEGORY_FORMS = CATEGORIES.map((c) => hangul(c));

/** 항목 분류: 사전에서 가장 가까운 이름으로 (CT·MRI 처럼 영문이 든 것은 한글 부분으로 견준다) */
function categoryOf(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  const s = snap(t, CATEGORY_FORMS, 0.75);
  if (!s) return t;
  const hits = CATEGORIES.filter((c) => hangul(c) === s.word);
  if (hits.length === 1) return hits[0];
  // '진단료' 는 CT / MRI 두 가지다 — 영문자로 가린다
  const up = t.toUpperCase();
  return hits.find((c) => up.includes(c.split(" ")[0])) ?? t;
}

/** 수가 코드: 영문 대문자와 숫자 4~6자. 공백과 기호는 뺀다 */
function codeOf(text: string): string | null {
  const t = text.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return t.length >= 4 && t.length <= 8 ? t : null;
}

const SUM_KEYS = ["total", "coveredSelf", "coveredInsurer", "fullSelf", "noncovered"] as const;
type SumKey = (typeof SUM_KEYS)[number];
const toKeyOf: Record<SumKey, MoneyKey> = { total: "totalAmount", coveredSelf: "coveredSelf", coveredInsurer: "coveredInsurer", fullSelf: "fullSelf", noncovered: "noncovered" };
const COL_OF: Record<SumKey, LabelKey> = {
  total: "colTotal", coveredSelf: "colCoveredSelf", coveredInsurer: "colCoveredInsurer", fullSelf: "colFullSelf", noncovered: "colNoncovered",
};

export async function extractDetail(ctx: Ctx, allowRepair: boolean): Promise<Draft> {
  const d = newDraft();
  await extractReceiptIds(ctx, d, { chartNo: true, dept: false, bizNo: false });

  // 요양기관 명칭은 표 아래에 "요양기관 명칭: ○○병원" 으로 찍힌다
  const cols = inferColumns(ctx, findColumns(ctx, COLS), COLS);
  const col = (k: LabelKey) => cols.find((c) => c.key === k);
  const sumCols = SUM_KEYS.map((k) => col(COL_OF[k]));
  const present = sumCols.filter((c): c is Column => !!c);
  if (present.length < 3) {
    d.checks.push({ id: "table", label: "세부내역 표 찾기", ok: false, detail: "표의 머리(총액·본인부담금·공단부담금 …)를 찾지 못했어요" });
    for (const k of MONEY_KEYS) d.fields[k] = moneyField(noMoney());
    return d;
  }
  const headBottom = Math.max(...cols.map((c) => c.cell.ink.y1));
  const left = Math.min(...present.map((c) => c.x0));
  const tableLeft = Math.min(...cols.map((c) => c.x0));
  const tableRight = Math.max(...cols.map((c) => c.x1));

  // ── 하단 합계: '합계' 행을 쓰고, '계' 행은 같은 값을 한 번 더 읽은 것으로 본다 ──
  const footers = findLabelCells(ctx, ["rowTotal", "rowSubtotal"]).filter((h) => cxOf(h.cell.ink) < left && cyOf(h.cell.ink) > headBottom);
  const totalCell = footers.filter((h) => h.key === "rowTotal").sort((a, b) => b.cell.box.y0 - a.cell.box.y0)[0]?.cell ?? null;
  const subCell = footers.filter((h) => h.key === "rowSubtotal").sort((a, b) => b.cell.box.y0 - a.cell.box.y0)[0]?.cell ?? null;
  const footCell = totalCell ?? subCell;
  const bodyBottom = Math.min(...[totalCell, subCell].filter((c): c is Cell => !!c).map((c) => (c.bounded ? c.box.y0 : c.ink.y0)), Infinity);

  const readFooter = async (cell: Cell | null, check: boolean): Promise<Record<SumKey, MoneyRead> | null> => {
    if (!cell) return null;
    const row = bandOf(ctx, cell);
    const vals = await Promise.all(sumCols.map((c) => (c ? moneyAt(ctx, areaOf(c, row), c.gridded && row.gridded, check) : Promise.resolve(noMoney()))));
    return Object.fromEntries(SUM_KEYS.map((k, i) => [k, vals[i]])) as Record<SumKey, MoneyRead>;
  };
  const [foot, sub] = await Promise.all([readFooter(footCell, true), totalCell && subCell ? readFooter(subCell, false) : Promise.resolve(null)]);

  // ── 줄 ──
  const body = ctx.layout.cells.filter((c) => {
    const y = c.bounded ? cyOf(c.box) : cyOf(c.ink);
    return y > headBottom && y < bodyBottom && cxOf(c.ink) > tableLeft && cxOf(c.ink) < tableRight && c.lines.length > 0;
  });
  // 같은 행의 칸끼리 묶는다: 괘선 칸은 칸의 세로 가운데가 같고, 괘선이 없으면 글자의 세로 가운데가 가깝다
  const yOf = (c: Cell) => (c.bounded ? cyOf(c.box) : cyOf(c.ink));
  const sorted = [...body].sort((a, b) => yOf(a) - yOf(b));
  const bands: Cell[][] = [];
  let lastY = -Infinity;
  for (const c of sorted) {
    if (yOf(c) - lastY > ctx.charH * 0.6 || !bands.length) bands.push([c]);
    else bands[bands.length - 1].push(c);
    lastY = bands[bands.length - 1].reduce((s, x) => s + yOf(x), 0) / bands[bands.length - 1].length;
  }
  const textIn = (band: Cell[], c: Column | undefined) =>
    c ? band.filter((x) => cxOf(x.ink) >= c.x0 && cxOf(x.ink) <= c.x1).sort((a, b) => a.ink.x0 - b.ink.x0).map((x) => x.lines.map((l) => l.text).join(" ")).join(" ").trim() : "";
  const moneyIn = async (band: Cell[], c: Column | undefined): Promise<MoneyRead> => {
    if (!c) return noMoney();
    const hit = band.filter((x) => cxOf(x.ink) >= c.x0 && cxOf(x.ink) <= c.x1);
    if (!hit.length) return { value: 0, confidence: 95, bbox: null, raw: "", origin: "derived", alts: [] };
    if (hit.length === 1) return moneyOfCell(ctx, hit[0], false);
    const m = parseMoney(hit.sort((a, b) => a.ink.x0 - b.ink.x0).map((x) => x.text).join(""));
    return { value: m ? m.value : null, confidence: m ? 60 : 0, bbox: null, raw: null, origin: "ocr", alts: [] };
  };

  const rows: ParsedRow[] = [];
  let splitBad = 0, unreadRows = 0;
  for (const band of bands) {
    const [total, s, i, f, n] = await Promise.all(SUM_KEYS.map((k) => moneyIn(band, col(COL_OF[k]))));
    const date = parseDate(textIn(band, col("colDate")));
    const name = textIn(band, col("colName")) || null;
    // 명칭이 두 줄로 내려 쓰여 생긴 덧줄(괘선이 없을 때)은 윗줄에 붙인다
    if (!date && total.raw === "" && rows.length && name && !textIn(band, col("colCode"))) {
      rows[rows.length - 1].name = `${rows[rows.length - 1].name ?? ""} ${name}`.trim();
      continue;
    }
    // 날짜도 코드도 명칭도 없이 금액만 있는 줄은 '계' 같은 소계 줄이다 (라벨을 읽지 못해 본문에 남은 것)
    if (!date && !textIn(band, col("colCode")) && (!name || matchLabel(name, ["rowTotal", "rowSubtotal"]))) continue;
    const conf = Math.min(...[total, s, i, f, n].map((m) => (m.value === null ? 0 : m.confidence)));
    const row: ParsedRow = {
      date, category: categoryOf(textIn(band, col("colCategory"))), code: codeOf(textIn(band, col("colCode"))), name,
      total: total.value, coveredSelf: s.value, coveredInsurer: i.value, fullSelf: f.value, noncovered: n.value,
      confidence: Math.round(conf),
    };
    if ([total, s, i, f, n].some((m) => m.value === null)) unreadRows++;
    else if ((s.value as number) + (i.value as number) + (f.value as number) + (n.value as number) !== total.value) {
      splitBad++;
      row.confidence = Math.min(row.confidence, 50);
    }
    rows.push(row);
  }
  d.rows = rows;

  // ── 한 줄의 오독을 두 식으로 바로잡기 ──
  // 줄 하나만 '네 금액의 합 ≠ 총액' 이고, 그 줄의 한 칸을 그 줄의 식으로 다시 셈한 값으로 바꾸면 그 열의 줄의 합까지 하단 합계와
  // 같아지는 경우가 정확히 하나뿐이면 바로잡는다. 서로 다른 두 식(줄의 식, 열의 합 = 따로 읽은 하단 합계)이 같은 값을 가리킬 때만이다.
  // (깨끗한 세부내역서에서 본인부담금 2,180 이 21,180 으로 읽혀 6줄 전체를 사람이 다시 봐야 했던 일이 있었다)
  const repairs: string[] = [];
  if (allowRepair && splitBad === 1 && unreadRows === 0 && foot) {
    const bad = rows.find((r) => (r.coveredSelf as number) + (r.coveredInsurer as number) + (r.fullSelf as number) + (r.noncovered as number) !== r.total);
    if (bad) {
      const footOf = (k: SumKey) => [foot[k].value, sub?.[k].value].filter((x): x is number => x !== null && x !== undefined);
      const colOf = (k: SumKey) => rows.reduce((s, r) => s + (r[k] as number), 0);
      const parts = SUM_KEYS.filter((k) => k !== "total");
      const want = (k: SumKey): number => {
        const rest = parts.filter((x) => x !== k).reduce((s, x) => s + (bad[x] as number), 0);
        return k === "total" ? rest : (bad.total as number) - rest;
      };
      const fixes = SUM_KEYS.map((k) => ({ k, value: want(k) }))
        .filter(({ k, value }) => value >= 0 && value !== bad[k] && footOf(k).includes(colOf(k) - (bad[k] as number) + value));
      if (fixes.length === 1) {
        const { k, value } = fixes[0];
        repairs.push(`${bad.name ?? "이름 없는 줄"}의 ${k === "total" ? "총액" : MONEY_LABEL[toKeyOf[k]]} ${won(bad[k] as number)} → ${won(value)} (줄의 식과 열의 합이 같은 값을 가리켜 바로잡음)`);
        bad[k] = value;
        bad.confidence = Math.min(bad.confidence, 70);
        splitBad = 0;
      }
    }
  }

  // ── 열 합 = 합계 행 ──
  const colSum: Record<SumKey, number | null> = { total: 0, coveredSelf: 0, coveredInsurer: 0, fullSelf: 0, noncovered: 0 };
  for (const k of SUM_KEYS) {
    let sum: number | null = 0;
    for (const r of rows) { const v = r[k]; if (v === null) { sum = null; break; } sum += v; }
    colSum[k] = rows.length ? sum : null;
  }

  // ── 합계 행의 검산 ──
  const toKey: Record<SumKey, MoneyKey> = { total: "totalAmount", coveredSelf: "coveredSelf", coveredInsurer: "coveredInsurer", fullSelf: "fullSelf", noncovered: "noncovered" };
  const input = Object.fromEntries(MONEY_KEYS.map((k) => [k, toMoneyIn(noMoney())])) as Record<MoneyKey, MoneyIn>;
  const anchored: Partial<Record<MoneyKey, boolean>> = {};
  const reads: Partial<Record<MoneyKey, MoneyRead>> = {};
  for (const k of SUM_KEYS) {
    const m = foot ? foot[k] : noMoney();
    reads[toKey[k]] = m;
    const inp = toMoneyIn(m);
    inp.elsewhere = [];
    // '계' 행과 줄의 합은 같은 금액이 다른 자리에서 나온 것이다
    for (const other of [sub?.[k].value, colSum[k]]) {
      if (other === null || other === undefined) continue;
      if (inp.value === null) { inp.value = other; inp.confidence = 60; inp.origin = "derived"; }
      else if (inp.value === other) anchored[toKey[k]] = true;
      else inp.elsewhere.push(other);
    }
    input[toKey[k]] = inp;
  }
  const v = verifyMoney(input, { hasPatientTotal: false, allowRepair, anchored });
  for (const k of MONEY_KEYS) {
    const src = reads[k];
    d.fields[k] = {
      value: v.fields[k].value, confidence: v.fields[k].confidence, origin: v.fields[k].origin,
      bbox: src?.bbox ?? null, raw: src?.raw ?? null,
    };
  }
  d.checks.push(...v.checks);
  if (!footCell) d.checks.push({ id: "totals_row", label: "합계 행 찾기", ok: false, detail: "표 아래의 합계 행을 찾지 못했어요" });

  const sumCheck: OcrCheck = { id: "rows_sum", label: "세부내역 줄의 합 = 하단 합계", ok: true, detail: "" };
  const bad: string[] = [];
  for (const k of SUM_KEYS) {
    const want = v.fields[toKey[k]].value;
    if (colSum[k] === null || want === null) { bad.push(`${k === "total" ? "총액" : MONEY_LABEL[toKey[k]]}: 읽지 못한 줄이 있음`); continue; }
    if (colSum[k] !== want) bad.push(`${k === "total" ? "총액" : MONEY_LABEL[toKey[k]]}: 줄의 합 ${won(colSum[k] as number)} ≠ 합계 ${won(want)}`);
  }
  sumCheck.ok = bad.length === 0 && rows.length > 0;
  sumCheck.detail = !rows.length ? "세부내역 줄을 읽지 못했어요" : bad.length ? bad.join(" / ") : `${rows.length}줄의 합이 하단 합계와 같아요`;
  d.checks.push(sumCheck);
  d.checks.push({
    id: "row_split", label: "줄마다 본인부담금 + 공단부담금 + 전액본인부담 + 비급여 = 총액",
    ok: splitBad === 0 && unreadRows === 0 && rows.length > 0,
    detail: !rows.length ? "세부내역 줄을 읽지 못했어요"
      : splitBad || unreadRows ? `${rows.length}줄 가운데 ${splitBad}줄이 맞지 않고 ${unreadRows}줄은 금액을 읽지 못했어요` : `${rows.length}줄 모두 맞아요`,
  });
  for (const r of repairs) d.checks.push({ id: "repair", label: "검산식으로 바로잡은 줄", ok: true, detail: r });
  // 줄의 합이 하단 합계와 같으면 합계 금액은 두 가지로 확인된 값이다
  if (sumCheck.ok) for (const k of MONEY_KEYS) { const f = d.fields[k]; if (f && f.value !== null && f.origin !== "repaired") f.confidence = Math.max(f.confidence, 90); }

  // 요양기관 명칭: 영수증과 같은 파서(앞의 라벨 조각·쌍점을 뗀다)를 쓰고, 같은 칸을 한 번 더 읽어 확인한다
  d.fields.hospitalName = await idField(ctx, ["hospitalName"], (t) => {
    const v = parseOrgName(t);
    return v && hangul(v).length >= 3 ? v : null;
  }, ["inline", "right", "next"], NAME_CHECK);

  const start = (d.fields.periodStart?.value as string | null) ?? null, end = (d.fields.periodEnd?.value as string | null) ?? null;
  const pc = periodCheck(start, end);
  if (pc) d.checks.push(pc);
  // 줄의 일자는 진료기간 안에 있어야 한다 — 진료기간을 따로 확인해 주는 근거다.
  // (끝 날짜가 다음 줄로 넘어가 '2026-02-24 ~ 2026-02-24' 로 읽혔는데 줄은 2월 28일까지 있었던 일이 있었다)
  if (start && end && start <= end) {
    const outside = rows.map((r) => r.date).filter((x): x is string => !!x && (x < start || x > end));
    if (outside.length) {
      const sorted = [...new Set(outside)].sort();
      d.checks.push({
        id: "period_rows", label: "세부내역 줄의 일자 ⊂ 진료기간", ok: false,
        detail: `진료기간(${start} ~ ${end}) 밖의 일자가 ${outside.length}줄 있어요 (${sorted[0]}${sorted.length > 1 ? ` ~ ${sorted[sorted.length - 1]}` : ""})`,
      });
      for (const k of ["periodStart", "periodEnd"] as const) { const f = d.fields[k]; if (f) f.confidence = Math.min(f.confidence, 55); }
    }
  }
  return d;
}
