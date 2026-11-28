/**
 * 처방전(의료법 시행규칙 별지 제9호) 추출.
 * 영수증에는 없는 요양기관기호와 질병분류기호가 여기에 있다. 읽는 것: 요양기관기호, 교부번호, 의료기관 명칭,
 * 환자 성명, 질병분류기호, 발급일, 처방 의약품(명칭·1일 투여횟수·총 투약일수).
 */
import { confirm, emptyField, findLabelCells, pick, toField, type Ctx } from "./fields";
import { idField, newDraft, parseOrgName, type Draft } from "./extract-receipt";
import { cxOf, cyOf, rightOf, type Cell } from "./layout";
import { hangul } from "./lexicon";
import { parseCount, parseDate, parseDigits, parseKcd, parseName, parseRxNo } from "./normalize";
import { findColumns } from "./table";

export async function extractPrescription(ctx: Ctx): Promise<Draft> {
  const d = newDraft();
  const [hospitalCode, patientName, kcd] = await Promise.all([
    idField(ctx, ["hospitalCode"], (t) => parseDigits(t, 8), ["right", "inline", "next", "under"]),
    idField(ctx, ["patientName"], parseName, ["right", "inline", "next", "under"]),
    idField(ctx, ["kcd"], parseKcd, ["right", "inline", "next", "under"]),
  ]);
  d.fields.hospitalCode = hospitalCode;
  d.fields.patientName = patientName;
  d.fields.kcd = kcd;

  // ── 발급 연월일 및 번호: 한 칸에 날짜와 "제 ○○ 호" 가 두 줄로 들어 있다 ──
  const each = <T,>(parse: (t: string) => T | null) => (text: string): T | null => parse(text);
  let rx = pick(ctx, ["rxNo"], each(parseRxNo), ["right", "inline", "next", "under"]);
  let issued = pick(ctx, ["rxNo"], each(parseDate), ["right", "inline", "next", "under"]);
  if (!rx) {
    // 라벨(두 줄짜리 좁은 칸)을 못 읽었으면 "제 … 호" 모양의 글이 있는 칸을 찾는다
    for (const cell of ctx.layout.cells) {
      const text = cell.lines.map((l) => l.text).join(" ");
      // "제 ○○ 호" 의 '제' 가 다른 글자로 읽혀도 여덟 자리-다섯 자리 번호 모양이면 받는다
      const no = /\d{8}\s*[-‐‑‒–—―ㅡ~_.]?\s*제?\s*\d{5}/.test(text) ? parseRxNo(text) : null;
      if (!no) continue;
      const words = cell.lines.flatMap((l) => l.words);
      const conf = Math.round(Math.min(...words.map((w) => w.confidence)) * 0.9);
      rx = { value: no, confidence: conf, bbox: cell.ink, raw: text, cell, where: "right", labelScore: 0.8 };
      const date = parseDate(text.replace(no.slice(0, 8), ""));
      if (date && !issued) issued = { value: date, confidence: conf, bbox: cell.ink, raw: text, cell, where: "right", labelScore: 0.8 };
      break;
    }
  }
  if (rx) {
    const c = await confirm(ctx, rx, parseRxNo);
    d.fields.rxNo = { ...toField(rx), value: c.value, confidence: c.confidence };
    rx = { ...rx, value: c.value };
  } else d.fields.rxNo = emptyField<string>();
  if (issued) {
    // 교부번호 앞 여덟 자리가 발급일이다 — 날짜를 한 번 더 확인해 준다
    const fromNo = rx ? parseDate(rx.value.slice(0, 8)) : null;
    const c = fromNo && fromNo === issued.value ? { value: issued.value, confidence: Math.max(issued.confidence, 92) } : await confirm(ctx, issued, parseDate);
    const f = { ...toField(issued), value: c.value, confidence: c.confidence };
    d.fields.periodStart = f;
    d.fields.periodEnd = { ...f };
  } else {
    d.fields.periodStart = emptyField<string>();
    d.fields.periodEnd = emptyField<string>();
  }

  // ── 의료기관 명칭: '명칭' 칸의 오른쪽 (처방 의약품의 명칭·조제기관의 명칭 칸은 글이 달라 걸리지 않는다) ──
  const nameCells = findLabelCells(ctx, ["colName"]).map((h) => h.cell).sort((a, b) => a.box.y0 - b.box.y0);
  let org: { cell: Cell; value: string } | null = null;
  for (const c of nameCells) {
    const r = rightOf(ctx.layout, c, ctx.layout.width * 0.3);
    const v = r ? parseOrgName(r.lines.map((l) => l.text).join("")) : null;
    if (r && v) { org = { cell: r, value: v }; break; }
  }
  if (org) {
    const words = org.cell.lines.flatMap((l) => l.words);
    const found = { value: org.value, confidence: Math.round(Math.min(...words.map((w) => w.confidence))), bbox: org.cell.ink, raw: org.cell.text, cell: org.cell, where: "right" as const, labelScore: 1 };
    const c = await confirm(ctx, found, parseOrgName);
    d.fields.hospitalName = { ...toField(found), value: c.value, confidence: c.confidence };
  } else {
    d.fields.hospitalName = await idField(ctx, ["hospitalName"], parseOrgName, ["right", "inline", "next"]);
  }

  // ── 처방 의약품 표 ──
  const cols = findColumns(ctx, ["colDrug", "colDose", "colPerDay", "colRxDays", "colUsage"]);
  const drug = cols.find((c) => c.key === "colDrug"), perDay = cols.find((c) => c.key === "colPerDay"), days = cols.find((c) => c.key === "colRxDays");
  if (drug) {
    const top = Math.max(...cols.map((c) => c.cell.ink.y1));
    // 표의 끝: '사용기간' 줄이나 '의약품 조제 명세'
    const endCell = ctx.layout.cells.find((c) => cyOf(c.ink) > top && /사\s*용\s*기\s*간|조\s*제\s*명\s*세/.test(c.text));
    const bottom = endCell ? endCell.ink.y0 : ctx.layout.height;
    const names = ctx.layout.cells
      .filter((c) => cyOf(c.ink) > top && cyOf(c.ink) < bottom && cxOf(c.ink) >= drug.x0 && cxOf(c.ink) <= drug.x1 && c.lines.length)
      .sort((a, b) => a.ink.y0 - b.ink.y0);
    for (const cell of names) {
      const name = cell.lines.map((l) => l.text).join(" ").trim();
      if (/이\s*하\s*여\s*백/.test(name) || hangul(name).length < 2) continue;
      const y0 = cell.bounded ? cell.box.y0 : cell.ink.y0 - ctx.charH * 0.3, y1 = cell.bounded ? cell.box.y1 : cell.ink.y1 + ctx.charH * 0.3;
      const inRow = (col: typeof perDay) => {
        if (!col) return null;
        const hit = ctx.layout.cells.find((c) => cyOf(c.ink) > y0 && cyOf(c.ink) < y1 && cxOf(c.ink) >= col.x0 && cxOf(c.ink) <= col.x1);
        return hit ? parseCount(hit.lines.map((l) => l.text).join("")) : null;
      };
      d.drugs.push({ name: drugName(name), perDay: inRow(perDay), days: inRow(days) });
    }
  }
  if (!d.drugs.length) d.checks.push({ id: "drugs", label: "처방 의약품", ok: false, detail: "처방 의약품 표를 읽지 못했어요" });
  return d;
}

/**
 * 의약품 이름 다듬기: 한글 사이에 OCR 이 넣은 띄어쓰기를 없애고, 이름과 함량 사이는 한 칸 띄운다.
 * 함량 단위 mg 는 작은 글씨라 '08'·'09' 로 읽히는 일이 많다(실측). 숫자 뒤에 붙은 그런 꼬리는 mg 로 본다.
 */
export function drugName(text: string): string {
  let t = text.replace(/\s+/g, "");
  t = t.replace(/(\d)(?:m[g9q]|rn[g9]|[mn]9|0[89]|48|ng)$/i, "$1mg");
  return t.replace(/([가-힣)])(\d)/, "$1 $2");
}
