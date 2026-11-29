/**
 * 처방전(의료법 시행규칙 별지 제9호) 추출.
 * 영수증에는 없는 요양기관기호와 질병분류기호가 여기에 있다. 읽는 것: 요양기관기호, 교부번호, 의료기관 명칭,
 * 환자 성명, 질병분류기호, 발급일, 처방 의약품(명칭·1일 투여횟수·총 투약일수).
 */
import type { OcrField } from "../types";
import { confirm, CROSS_AGREED, crossCheck, emptyField, findLabelCells, pick, pickByReread, toField, votesAt, type Ctx, type Where } from "./fields";
import { idField, NAME_CHECK, newDraft, ORG_CHECK, parseOrgName, type Draft } from "./extract-receipt";
import { cxOf, cyOf, rightOf, type Cell } from "./layout";
import { hangul } from "./lexicon";
import { isLooseKcd, parseCount, parseDate, parseDigits, parseKcd, parseName, parseRxNo } from "./normalize";
import { findColumns } from "./table";

/** eng 모델로 한 칸을 다시 셀 때의 배율 (1배에서는 글자를 빠뜨리는 일이 잦아 뺐다) */
const ENG_SCALES = [1.5, 2, 3];

/** 질병분류기호를 이 확신도 아래로 읽었으면 다른 모델로 읽어 같은 값이 나와야 믿는다 */
const KCD_SURE = 90;

/**
 * eng 모델이 읽은 글을 견줄 때만 쓰는 해석: eng 모델은 J 를 숫자 7 로 읽는 일이 잦았다(실측: 깨끗한 처방전의 J18.9 → '718.9').
 * 다른 모델이 이미 J 로 읽은 기호를 '확인'하는 데만 쓰고, 이것으로 값을 만들지는 않는다.
 */
const engKcd = (t: string): string | null => parseKcd(t) ?? parseKcd(t.replace(/^\s*7/, "J"));

/**
 * 질병분류기호 칸: 라벨로 찾고, 같은 칸을 다시 읽고, 영문 단독 모델(eng)로 한 번 더 읽는다.
 * 확신도가 낮거나 모양이 흔들린 값(숫자 자리의 영문, 빠진 마침표, '$')은 eng 모델로도 같은 값이 나올 때만 믿는다.
 * (사진에서 R42 → B42, J00 → I00 처럼 첫 글자 하나가 다른 영문으로 읽혀 두 번 같게 나온 일이 있었다.)
 * 거꾸로, 두 모델이 같은 값을 냈으면 Tesseract 의 단어 확신도가 낮아도 믿는다(CROSS_AGREED) — 2차 수정(R2-4)에서 더한 것.
 * 깨끗한 서류에서 맞게 읽은 기호가 단어 확신도 16~62 때문에 사람 확인으로 넘어가던 일(K3 의 S72.00, J20.9·M75.1·E11.9)이 평가 집합에서 10장이었다.
 */
export async function kcdField(ctx: Ctx, order: readonly Where[]): Promise<OcrField<string>> {
  const same = (a: string, b: string) => a === b;
  const f = pick(ctx, ["kcd"], parseKcd, order);
  if (f) {
    const needCross = f.confidence < KCD_SURE || isLooseKcd(f.raw);
    const c = await confirm(ctx, f, parseKcd, undefined, { cross: "eng", needCross, crossParse: engKcd });
    if (c.unread) {
      // 같은 모델로 다시 읽은 두 번이 값을 내지 못했다(확인하지 못함). 다른 모델이 처음 값과 같은 값을 내면 두 모델이 맞춘 것이다
      const x = await crossCheck(ctx, f.cell, f.value, engKcd, same, "eng");
      return { ...toField(f), value: f.value, confidence: x.result === "same" ? CROSS_AGREED : Math.min(c.confidence, 55) };
    }
    return { ...toField(f), value: c.value, confidence: c.confidence };
  }
  // 처음 읽은 글자가 기호 모양이 아니다. kor+eng 모델은 첫 글자 E·J 를 숫자 6·7 로 읽는 일이 잦아(깨끗한 처방전의 E11.9 → '611.9',
  // J18.9 → '718.9') 같은 모델로 다시 읽어도 소용이 없다 — 영문 단독 모델로 두 배율에서 읽어 둘이 같을 때만 믿는다(72, 아니면 55)
  // (실측: eng 모델은 1배에서는 글자를 빠뜨리고 1.5·2배에서 바르게 읽었다)
  const eng = await pickByReread(ctx, ["kcd"], parseKcd, order, same, "eng", [1.5, 2]);
  if (eng) {
    // 한 배율에서만 읽혔으면(55) kor+eng 모델로도 읽어 본다 — 같은 값이면 두 모델이 맞춘 것이다.
    // kor+eng 가 값 모양을 내지 못하면(E → 6 으로 읽는 일이 잦다) eng 를 세 배율(1.5·2·3배)에서 읽어, 다른 값 없이 두 번 이상 같으면 믿는다
    if (eng.confidence < CROSS_AGREED) {
      const x = await crossCheck(ctx, eng.cell, eng.value, parseKcd, same, "kor+eng");
      if (x.result === "same") eng.confidence = CROSS_AGREED;
      else if (x.result === "none") {
        const v = await votesAt(ctx, eng.cell, eng.value, parseKcd, same, "eng", ENG_SCALES);
        if (v.same >= 2 && v.other === 0) eng.confidence = CROSS_AGREED;
      }
    }
    return toField(eng);
  }
  const again = await pickByReread(ctx, ["kcd"], parseKcd, order);
  if (!again) return toField(null);
  // 처음 읽기가 틀렸던 칸이다 — 다른 모델로 같은 값이 나와야만 믿는다 (나오면 두 모델이 맞춘 것이다)
  const x = await crossCheck(ctx, again.cell, again.value, engKcd, same, "eng");
  again.confidence = x.result === "same" ? Math.max(again.confidence, CROSS_AGREED) : Math.min(again.confidence, 55);
  return toField(again);
}

export async function extractPrescription(ctx: Ctx): Promise<Draft> {
  const d = newDraft();
  const [hospitalCode, patientName, kcd] = await Promise.all([
    idField(ctx, ["hospitalCode"], (t) => parseDigits(t, 8), ["right", "inline", "next", "under"]),
    idField(ctx, ["patientName"], parseName, ["right", "inline", "next", "under"], NAME_CHECK),
    kcdField(ctx, ["right", "inline", "next", "under"]),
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
    const c = await confirm(ctx, found, parseOrgName, undefined, ORG_CHECK);
    d.fields.hospitalName = { ...toField(found), value: c.value, confidence: c.confidence };
  } else {
    d.fields.hospitalName = await idField(ctx, ["hospitalName"], parseOrgName, ["right", "inline", "next"], ORG_CHECK);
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
