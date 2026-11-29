/**
 * 항목 찾기의 공통 도구 — "라벨을 찾고, 그 옆·아래·같은 줄에서 값을 읽는다".
 *
 * 값의 위치는 서식마다 다르다: 법정 영수증의 식별란은 라벨 아래(같은 칸의 둘째 줄), 요양기관 정보는 라벨 오른쪽 칸,
 * 세부내역서 아래쪽은 "발급일: 2026년 1월 4일" 처럼 같은 줄. 그래서 후보를 모두 모은 뒤 그 항목의 모양(금액·날짜·번호)에
 * 맞는 첫 후보를 고른다. 모양이 맞지 않는 글자는 값이 될 수 없으므로 옆 칸의 산식 "(①+②+③+④)" 같은 것을 금액으로 잘못 읽지 않는다.
 */
import sharp from "sharp";
import type { BBox, FieldOrigin, OcrField, OcrLine, OcrWord } from "../types";
import { below, cellsIn, rightOf, unionBox, wordsOf, type Cell, type Layout } from "./layout";
import { matchLabel, matchLabelPrefix, type LabelKey } from "./lexicon";
import { parseMoney } from "./normalize";
import { cropPng, type Gray } from "./preprocess";
import { recognize, type Lang } from "./engine";
import { rereadCell, SCALE_THIRD } from "./read";

export interface Ctx {
  layout: Layout;
  /** 괘선을 지운 그림 — 칸을 다시 읽을 때 쓴다 */
  clean: Gray;
  charH: number;
}

/** 라벨이 있는 자리 */
export interface LabelHit {
  key: LabelKey;
  score: number;
  cell: Cell;
  /** 라벨이 있는 줄 */
  line: number;
  /** 같은 줄에서 라벨 뒤에 남은 글 */
  rest: string;
  restWords: OcrWord[];
}

/** 줄의 글자 위치 end 뒤에 오는 단어들 (joinWords 와 같은 규칙으로 글자 수를 센다) */
function wordsAfter(words: OcrWord[], text: string, end: number): OcrWord[] {
  let pos = 0;
  const out: OcrWord[] = [];
  for (let i = 0; i < words.length; i++) {
    const at = text.indexOf(words[i].text, pos);
    const start = at < 0 ? pos : at;
    const stop = start + words[i].text.length;
    if (stop > end) {
      // 라벨이 단어 중간에서 끝나면 남은 글자만 값으로 본다 ("영수증번호202601-73752")
      out.push(start >= end ? words[i] : { ...words[i], text: words[i].text.slice(end - start) });
    }
    pos = stop;
  }
  return out;
}

/** 라벨이 있는 칸·줄을 모두 찾는다 (점수 높은 순) */
export function findLabels(ctx: Ctx, keys: readonly LabelKey[]): LabelHit[] {
  const hits: LabelHit[] = [];
  for (const cell of ctx.layout.cells) {
    cell.lines.forEach((ln, i) => {
      const m = matchLabelPrefix(ln.text, keys);
      if (!m) return;
      const tail = ln.text.slice(m.end);
      const rest = tail.replace(/^[\s:：;.,·\-)\]]+/, "").trim();
      // 라벨 뒤에 한글이 그대로 이어지면 라벨이 아니라 문장의 앞머리일 수 있다("요양기관의 특성에 따라 …" ≈ 요양기관명).
      // 쌍점이나 숫자로 이어지지 않는 한, 그런 줄은 라벨과 거의 같을 때만 받는다
      if (m.score < 0.9 && /^\s*[가-힣]/.test(tail)) return;
      hits.push({ key: m.key, score: m.score, cell, line: i, rest, restWords: wordsAfter(ln.words, ln.text, m.end) });
    });
  }
  return hits.sort((a, b) => b.score - a.score || a.cell.box.y0 - b.cell.box.y0);
}

/** 칸 전체가 그 라벨인 칸 (표의 머리 칸, '합계' 칸) */
export function findLabelCells(ctx: Ctx, keys: readonly LabelKey[]): { key: LabelKey; score: number; cell: Cell }[] {
  const out: { key: LabelKey; score: number; cell: Cell }[] = [];
  for (const cell of ctx.layout.cells) {
    if (!cell.lines.length) continue;
    const m = matchLabel(cell.lines.map((l) => l.text).join(""), keys);
    if (m) out.push({ key: m.key, score: m.score, cell });
  }
  return out.sort((a, b) => b.score - a.score);
}

export type Where = "inline" | "next" | "right" | "under";

export interface Candidate { text: string; words: OcrWord[]; cell: Cell; where: Where }

const cellText = (c: Cell) => c.lines.map((l) => l.text).join(" ");

/** 라벨 하나에 딸린 값 후보 */
export function candidates(ctx: Ctx, hit: LabelHit, order: readonly Where[]): Candidate[] {
  const out: Candidate[] = [];
  for (const where of order) {
    if (where === "inline") {
      if (hit.rest) out.push({ text: hit.rest, words: hit.restWords, cell: hit.cell, where });
    } else if (where === "next") {
      // 라벨 아래 줄. 값이 두 줄로 내려 쓰였으면 이어 붙인 것도 후보로 둔다
      const after = hit.cell.lines.slice(hit.line + 1);
      if (after.length) {
        out.push({ text: after[0].text, words: after[0].words, cell: hit.cell, where });
        if (after.length > 1) out.push({ text: after.map((l) => l.text).join(" "), words: after.flatMap((l) => l.words), cell: hit.cell, where });
      }
    } else if (where === "right") {
      // 카드 전표처럼 라벨은 왼쪽 끝, 값은 오른쪽 끝에 있는 서류가 있어 멀리까지 본다
      const c = rightOf(ctx.layout, hit.cell, ctx.layout.width * 0.85);
      if (c && c.lines.length) out.push({ text: cellText(c), words: wordsOf(c), cell: c, where });
    } else {
      const c = below(ctx.layout, hit.cell, ctx.charH * 2.5);
      if (c && c.lines.length) out.push({ text: cellText(c), words: wordsOf(c), cell: c, where });
    }
  }
  return out;
}

export interface Found<T> {
  value: T;
  /** 0~100: 값 단어의 최소 확신도에 라벨 일치도를 곱한 것 */
  confidence: number;
  bbox: BBox | null;
  raw: string;
  cell: Cell;
  where: Where;
  labelScore: number;
}

const minConf = (ws: OcrWord[]) => (ws.length ? Math.min(...ws.map((w) => w.confidence)) : 0);

/**
 * 값의 확신도: 값을 이루는 단어의 최소 확신도.
 * 숫자로 된 값(날짜·번호·금액)은 숫자가 든 단어만 본다 — "2025-09-20 부터 2025-09-20 까지" 의 '부터'·'까지',
 * "제 20260407-00426 호" 의 '제'·'호' 가 흐리게 읽혀도 값은 멀쩡하다.
 */
function valueConf(words: OcrWord[], value: unknown): number {
  const isNum = (v: unknown): boolean =>
    typeof v === "number" || (typeof v === "string" && /\d/.test(v) && !/[가-힣]{2}/.test(v)) ||
    (typeof v === "object" && v !== null && "value" in v && typeof (v as { value: unknown }).value === "number");
  const numeric = Array.isArray(value) ? value.every(isNum) : isNum(value);
  const digits = words.filter((w) => /\d/.test(w.text));
  if (numeric && digits.length) return minConf(digits);
  // 여러 낱말로 된 긴 글(병명·주소)은 낱말 하나가 흐려도 전체가 틀린 것은 아니다 — 글자 수로 무게를 준 평균을 쓴다
  if (words.length >= 3) {
    const n = words.reduce((s, w) => s + w.text.length, 0);
    return n ? words.reduce((s, w) => s + w.confidence * w.text.length, 0) / n : 0;
  }
  return minConf(words);
}

/** 라벨 일치도가 낮으면(0.74~1) 값의 확신도도 조금 깎는다 */
const withLabel = (conf: number, score: number) => Math.round(conf * (0.7 + 0.3 * Math.min(1, score)));

/**
 * 라벨로 값을 찾는다. keys 의 라벨이 있는 곳마다 order 순서로 후보를 보고, parse 가 받아들이는 첫 값을 돌려준다.
 */
export function pick<T>(
  ctx: Ctx, keys: readonly LabelKey[], parse: (text: string) => T | null, order: readonly Where[],
  accept?: (hit: LabelHit) => boolean,
): Found<T> | null {
  for (const hit of findLabels(ctx, keys)) {
    if (accept && !accept(hit)) continue;
    for (const c of candidates(ctx, hit, order)) {
      // 다른 라벨이 값 자리에 걸린 것은 값이 아니다 (라벨 아래 칸이 또 다른 라벨인 서식)
      if (c.where !== "inline" && matchLabel(c.text) !== null) continue;
      const value = parse(c.text);
      if (value === null) continue;
      return {
        value, confidence: withLabel(valueConf(c.words, value), hit.score),
        bbox: c.words.length ? unionBox(c.words.map((w) => w.bbox)) : null,
        raw: c.text, cell: c.cell, where: c.where, labelScore: hit.score,
      };
    }
  }
  return null;
}

/**
 * 처음 읽은 글자가 값의 모양에 맞지 않을 때의 두 번째 길: 라벨 옆·아래 칸을 다른 크기로 다시 읽어 모양이 맞는 값을 찾는다.
 * (숫자 하나가 겹쳐 읽힌 영수증번호 "2022609-00925", 첫 글자가 숫자로 읽힌 질병분류기호 "611.9" 같은 경우)
 * 두 배율이 같은 값을 내면 72, 한쪽만 값을 내면 55 — 처음 읽기가 틀렸던 칸이므로 높게 주지 않는다.
 */
export async function pickByReread<T>(
  ctx: Ctx, keys: readonly LabelKey[], parse: (text: string) => T | null, order: readonly Where[],
  same: (a: T, b: T) => boolean = (a, b) => a === b, lang?: Lang, scales: [number, number] = [1, SCALE_THIRD],
): Promise<Found<T> | null> {
  const seen = new Set<Cell>();
  for (const hit of findLabels(ctx, keys).slice(0, 2)) {
    for (const c of candidates(ctx, hit, order)) {
      if (seen.has(c.cell)) continue;
      seen.add(c.cell);
      const [a, b] = await Promise.all([rereadCell(ctx.clean, c.cell, ctx.charH, scales[0], lang), rereadCell(ctx.clean, c.cell, ctx.charH, scales[1], lang)]);
      const va = valuesIn(a.lines, parse), vb = valuesIn(b.lines, parse);
      const both = va.find((v) => vb.some((w) => same(v.value, w.value)));
      const got = both ?? va[0] ?? vb[0];
      if (!got) continue;
      return {
        value: got.value, confidence: both ? 72 : 55, bbox: c.cell.ink,
        raw: c.text, cell: c.cell, where: c.where, labelScore: hit.score,
      };
    }
  }
  return null;
}

export function toField<T extends string | number>(f: Found<T> | null, origin: FieldOrigin = "ocr"): OcrField<T> {
  if (!f) return { value: null, confidence: 0, bbox: null, raw: null, origin: "ocr" };
  return { value: f.value, confidence: f.confidence, bbox: f.bbox, raw: f.raw, origin };
}

export const emptyField = <T extends string | number>(raw: string | null = null): OcrField<T> =>
  ({ value: null, confidence: 0, bbox: null, raw, origin: "ocr" });

interface Reread<T> { value: T; conf: number }

/** 다시 읽은 칸의 글에서 값 후보를 모두 뽑는다 (줄마다, 줄을 이은 것, 라벨 뒤). conf 는 그 값을 이루는 단어의 확신도 */
function valuesIn<T>(lines: OcrLine[], parse: (text: string) => T | null): Reread<T>[] {
  const texts: { text: string; words: OcrWord[] }[] = lines.map((l) => ({ text: l.text, words: l.words }));
  if (lines.length > 1) texts.push({ text: lines.map((l) => l.text).join(" "), words: lines.flatMap((l) => l.words) });
  // 라벨과 값이 한 줄에 있던 칸은 라벨 뒤만 다시 본다
  for (const l of lines) {
    const i = l.text.search(/[:：]/);
    if (i >= 0) texts.push({ text: l.text.slice(i + 1), words: l.words });
    const d = l.text.search(/\d/);
    if (d > 0) texts.push({ text: l.text.slice(d), words: l.words });
    const sp = l.text.indexOf(" ");
    if (sp > 0) texts.push({ text: l.text.slice(sp + 1), words: l.words });
  }
  const out: Reread<T>[] = [];
  for (const t of texts) {
    // 라벨 줄은 값이 아니다 ('환자 성명' 은 이름 모양이지만 이름이 아니다)
    if (matchLabel(t.text) !== null) continue;
    const value = parse(t.text.trim());
    if (value !== null) out.push({ value, conf: valueConf(t.words, value) });
  }
  return out;
}

/** 다른 언어 모델로 한 번 더 읽을 때의 배율 */
const CROSS_SCALE = 1.5;

/**
 * 값 자리를 '다른 전처리'로 몇 번 더 읽는 설정. 이름 칸의 한 글자 오독(빛 → 빚, 돌 → 들·놀, 튼 → 톤, 경 → 빠짐)은
 * 같은 그림·같은 엔진으로는 두 번, 세 번 같게 되풀이됐지만(실측: 확신도 72~99), 이진화(문턱 150)하거나 선명하게 한 그림에서는
 * 다른 글자로 읽히는 일이 많았다. 깨끗하게 찍힌 이름은 이 변형들에서도 대개 같게 읽혔다. 그래서 '변형에서도 같은가'를 흔들림의 신호로 쓴다.
 * 변형의 종류·여백·문턱은 평가 집합(docs/ocr-eval.md)의 이름 칸 약 590개를 보고 골랐다 — 같은 집합으로 잰 성능은 낙관적이다.
 */
const VARIANTS: { scale: number; op: "thr" | "sharp"; pad: number }[] = [
  { scale: 2, op: "thr", pad: 8 }, { scale: 2, op: "sharp", pad: 4 }, { scale: 1.5, op: "sharp", pad: 8 },
];
/** 변형 읽기에서 이보다 흐린 결과는 견주지 않는다 (확신도가 낮은 잡음 'Moi', 'YN' 같은 것) */
const VARIANT_MIN_CONF = 70;

/**
 * 값이 있는 자리(box)를 다른 전처리로 읽어 처음 값과 견준다. 하나라도 다른 값(또는 같은 수 이상의 한글이 든, 값 모양이 아닌 글)이
 * 또렷하게 읽히면 "other" — 처음 값을 그대로 믿을 수 없다. 여백에 걸린 옆 칸 글자의 조각(가로로 절반 넘게 상자 밖)은 뺀다.
 */
export async function variantCheck<T>(
  ctx: Ctx, box: BBox, value: T, parse: (text: string) => T | null, same: (a: T, b: T) => boolean = (a, b) => a === b,
): Promise<{ result: "same" | "other"; alt: string | null }> {
  const hangulOf = (t: string) => (t.match(/[가-힣]/g) ?? []).length;
  const want = hangulOf(String(value));
  const tall = box.y1 - box.y0 > ctx.charH * 2.4;
  // 자르는 여백도 바꿔 가며 읽는다 — 몇 화소의 차이로 같은 글자가 달리 읽혔다(실측)
  const around = (p: number) => ({ x0: box.x0 - p, y0: box.y0 - p, x1: box.x1 + p, y1: box.y1 + p });
  const reads = await Promise.all(VARIANTS.map(async (v) => {
    const crop = await cropPng(ctx.clean, around(v.pad), { scale: v.scale });
    if (!crop) return null;
    const img = sharp(crop.png);
    const png = await (v.op === "thr" ? img.threshold(150) : img.sharpen({ sigma: 1.2 })).png().toBuffer();
    const r = await recognize(png, { psm: tall ? "6" : "7" });
    const inside = (w: { bbox: BBox }) => {
      const x0 = crop.left + w.bbox.x0 / crop.k, x1 = crop.left + w.bbox.x1 / crop.k;
      const overlap = Math.min(x1, box.x1) - Math.max(x0, box.x0);
      return x1 > x0 && overlap >= (x1 - x0) * 0.5;
    };
    return r.words.filter(inside);
  }));
  for (const ws of reads) {
    if (!ws || !ws.length) continue;
    const conf = Math.min(...ws.map((w) => w.confidence));
    if (conf < VARIANT_MIN_CONF) continue;
    const text = ws.map((w) => w.text).join(" ");
    const got = parse(text.trim());
    if (got !== null ? !same(got, value) : want > 0 && hangulOf(text) >= want) return { result: "other", alt: text };
  }
  return { result: "same", alt: null };
}

export interface ConfirmOpts {
  /** 두 번 같게 읽혀도 값 자리를 다른 전처리로 더 읽어 견준다 (환자 성명·기관 이름) */
  variants?: boolean;
  /**
   * 두 번 같게 읽혀도 한 번 더, 다른 언어 모델로 읽어 견준다 (한글 이름은 "kor", 질병분류기호는 "eng").
   * 같은 엔진·같은 그림으로는 같은 오독이 되풀이될 수 있다(이순돌 → 이순들, 가상한빛병원 → 가상한빚병원이 두 번 같게 읽혀 통과한 일이 있었다).
   */
  cross?: Lang;
  /** 이 값은 다른 모델로 읽어 같은 값이 나와야만 믿는다 (모양이 의심스러운 질병분류기호) */
  needCross?: boolean;
  /** 다른 모델이 읽은 글을 견줄 때 쓸 해석 (없으면 parse) */
  crossParse?: (text: string) => unknown;
}

/**
 * 다른 언어 모델로 같은 칸을 읽어 본다. same: 같은 값이 나옴 / other: 다른 값이 나옴 / none: 값 모양이 안 나옴
 */
export async function crossCheck<T>(
  ctx: Ctx, cell: Cell, value: T, parse: (text: string) => T | null, same: (a: T, b: T) => boolean, lang: Lang,
): Promise<{ result: "same" | "other" | "none"; alt: T | null }> {
  const got = valuesIn((await rereadCell(ctx.clean, cell, ctx.charH, CROSS_SCALE, lang)).lines, parse);
  if (got.some((v) => same(v.value, value))) return { result: "same", alt: null };
  return got.length ? { result: "other", alt: got[0].value } : { result: "none", alt: null };
}

/**
 * 같은 칸을 다른 크기로 한 번 더 읽어 값을 확인한다 (한 글자만 틀려도 안 되는 번호·날짜·이름·금액).
 * - 두 번 읽은 값이 같으면 확신도를 조금 올린다. opts.cross 가 있으면 다른 언어 모델로 한 번 더 읽어, 다른 값이 나오면 60 미만으로 내린다.
 * - 두 번 읽은 값이 다르면 60 미만으로 내려 사람이 보게 한다 — '두 번 읽어 같을 때만 믿는다'.
 *   세 번째로 읽어 다수결로 값은 고르되(사람에게 먼저 보여 줄 값), 확신도는 문턱 아래에 둔다. 달리 읽힌 값은 alt 로 돌려준다(검산의 후보).
 * - 다시 읽은 쪽이 아무 값도 못 내면 확인하지 못한 것이다 — 이것도 60 미만.
 */
export async function confirm<T>(
  ctx: Ctx, f: Found<T>, parse: (text: string) => T | null, same: (a: T, b: T) => boolean = (a, b) => a === b, opts: ConfirmOpts = {},
): Promise<{ value: T; confidence: number; alt: T | null }> {
  const values = valuesIn((await rereadCell(ctx.clean, f.cell, ctx.charH)).lines, parse);
  let agree = values.find((v) => same(v.value, f.value));
  let third: Reread<T>[] | null = null;
  if (!agree) {
    third = valuesIn((await rereadCell(ctx.clean, f.cell, ctx.charH, SCALE_THIRD)).lines, parse);
    // 두 번째 읽기가 값을 내지 못했을 뿐(다른 값을 낸 것이 아니다)이고 세 번째가 처음과 같으면, 두 번 같게 읽힌 것이다
    if (!values.length) agree = third.find((v) => same(v.value, f.value));
  }
  if (agree) {
    // 두 번 같게 읽혔어도 두 번 다 글자가 흐렸다면 믿기 어렵다 — 한글은 같은 모양으로 되풀이해 틀리는 일이 있다(돌 → 들).
    // 그래서 무조건 올리지 않는다: 높은 쪽 확신도를 주로 보되 낮은 쪽도 섞고, 두 번 같았던 만큼만 조금 더한다.
    // (Tesseract 는 맞게 읽고도 확신도를 한 자리 수로 내는 일이 가끔 있어 낮은 쪽만 보면 멀쩡한 값이 걸린다.)
    const hi = Math.max(f.confidence, agree.conf), lo = Math.min(f.confidence, agree.conf);
    const conf = Math.min(99, Math.round(0.7 * hi + 0.3 * lo) + 5);
    if (opts.variants) {
      // 값이 자기 칸에 따로 있으면(오른쪽·아래 칸) 그 칸의 잉크 전체를 본다 — 처음 읽기에서 버려진 글자(서미경의 '경')까지 들어가게
      const box = f.where === "right" || f.where === "under" ? f.cell.ink : f.bbox ?? f.cell.ink;
      const v = await variantCheck(ctx, box, f.value, parse, same);
      if (v.result === "other") return { value: f.value, confidence: Math.min(conf, 55), alt: null };
    }
    if (!opts.cross) return { value: f.value, confidence: conf, alt: null };
    const x = await crossCheck(ctx, f.cell, f.value, (opts.crossParse as typeof parse | undefined) ?? parse, same, opts.cross);
    if (x.result === "same") return { value: f.value, confidence: conf, alt: null };
    if (x.result === "other") return { value: f.value, confidence: Math.min(conf, 55), alt: x.alt };
    return { value: f.value, confidence: opts.needCross ? Math.min(conf, 55) : conf, alt: null };
  }
  const t3 = third ?? [];
  // 두 번째가 다른 값을 냈다: 2 대 1 이어도 '두 번 같게' 읽힌 것이 아니다 — 값은 다수결로 고르되 확신도는 문턱 아래
  if (t3.some((v) => same(v.value, f.value))) return { value: f.value, confidence: Math.min(Math.max(f.confidence, 50), 58), alt: values[0]?.value ?? null };
  const other = values.find((v) => t3.some((t) => same(t.value, v.value)));
  if (other) return { value: other.value, confidence: 56, alt: f.value };
  // 다시 읽은 두 번이 모두 값을 내지 못했으면 확인하지 못한 것이다
  if (!values.length && !t3.length) return { value: f.value, confidence: Math.min(f.confidence, 58), alt: null };
  return { value: f.value, confidence: Math.min(f.confidence, 50), alt: (values[0] ?? t3[0])?.value ?? null };
}

// ───────────────────────── 금액 칸 ─────────────────────────

export interface MoneyRead {
  /** 읽은 금액. 읽지 못했으면 null */
  value: number | null;
  confidence: number;
  bbox: BBox | null;
  raw: string | null;
  origin: FieldOrigin;
  /** 같은 값을 달리 읽은 결과(다시 읽기, 계 행 등) — 검산이 어긋날 때 후보로 쓴다 */
  alts: number[];
}

export const noMoney = (raw: string | null = null): MoneyRead => ({ value: null, confidence: 0, bbox: null, raw, origin: "ocr", alts: [] });

/** 빈칸으로 인쇄된 금액 = 0원 */
export const blankMoney = (bbox: BBox | null, confidence: number): MoneyRead =>
  ({ value: 0, confidence, bbox, raw: "", origin: "derived", alts: [] });

/** 칸 하나를 금액으로 읽는다. 다른 크기로 다시 읽어 견주고, 다르게 읽힌 값은 후보(alts)로 남긴다 */
export async function moneyOfCell(ctx: Ctx, cell: Cell, check = true): Promise<MoneyRead> {
  const text = cellText(cell);
  const words = wordsOf(cell);
  const m = parseMoney(text);
  const base: MoneyRead = {
    value: m ? m.value : null,
    confidence: m ? (m.clean ? minConf(words) : Math.min(minConf(words), 65)) : 0,
    bbox: cell.ink, raw: text || null, origin: "ocr", alts: [],
  };
  if (!check) return base;
  const read = async (scale?: number) => {
    const r = await rereadCell(ctx.clean, cell, ctx.charH, scale);
    return { m: parseMoney(r.lines.map((l) => l.text).join(" ")), r };
  };
  const second = await read();
  if (m && second.m && m.value === second.m.value) {
    base.confidence = Math.min(99, Math.max(base.confidence, 90));
    return base;
  }
  const third = await read(SCALE_THIRD);
  const votes = [m?.value, second.m?.value, third.m?.value].filter((v): v is number => v !== undefined && v !== null);
  const alts = [...new Set(votes)];
  if (!votes.length) return base;
  // 세 번 가운데 두 번 같은 값이 있으면 그 값을, 없으면 처음 읽힌 값을 쓴다. 어느 쪽이든 달리 읽힌 값은 후보로 남긴다
  const majority = alts.find((v) => votes.filter((x) => x === v).length >= 2);
  const value = majority ?? base.value ?? votes[0];
  base.raw = base.raw ?? second.r.text ?? third.r.text;
  base.value = value;
  base.alts = alts.filter((v) => v !== value);
  base.confidence = majority !== undefined ? (votes.length === 3 && alts.length === 1 ? 90 : 72) : 50;
  return base;
}

/**
 * 표의 한 칸(열 범위 × 행 범위)의 금액. 그 자리에 글자 조각이 없으면 빈칸(0원)이다.
 * 조각은 있는데 숫자로 읽히지 않으면 null — 0 으로 치지 않는다.
 */
export async function moneyAt(ctx: Ctx, area: BBox, gridded: boolean, check = true): Promise<MoneyRead> {
  const cells = cellsIn(ctx.layout, area);
  if (!cells.length) return blankMoney(area, gridded ? 95 : 75);
  if (cells.length === 1) return moneyOfCell(ctx, cells[0], check);
  // 한 칸에 덩어리가 여럿이면(괘선이 없어 글자가 떨어져 잡힌 경우) 이어서 읽는다
  const sorted = [...cells].sort((a, b) => a.ink.x0 - b.ink.x0);
  const text = sorted.map(cellText).join("");
  const m = parseMoney(text);
  return {
    value: m ? m.value : null, confidence: m ? Math.min(60, minConf(sorted.flatMap(wordsOf))) : 0,
    bbox: unionBox(sorted.map((c) => c.ink)), raw: text, origin: "ocr", alts: [],
  };
}

export function moneyField(m: MoneyRead): OcrField<number> {
  return { value: m.value, confidence: Math.round(m.confidence), bbox: m.bbox, raw: m.raw, origin: m.origin };
}

/** 금액 값을 라벨로 찾는다 (금액산정내용의 진료비 총액·환자부담 총액 등). 값 칸은 한 번 더 읽어 확인한다 */
export async function pickMoney(ctx: Ctx, keys: readonly LabelKey[], order: readonly Where[] = ["right", "inline", "under"]): Promise<MoneyRead> {
  const f = pick(ctx, keys, (t) => parseMoney(t), order);
  if (!f) {
    // 처음 읽은 글자가 금액 모양이 아니면 값 칸을 다른 크기로 다시 읽어 본다
    const again = await pickByReread(ctx, keys, (t) => parseMoney(t), order.filter((w) => w !== "inline"), (a, b) => a.value === b.value);
    if (!again) return noMoney();
    return { value: again.value.value, confidence: Math.min(again.confidence, 65), bbox: again.bbox, raw: again.raw, origin: "ocr", alts: [] };
  }
  const m: MoneyRead = {
    value: f.value.value, confidence: f.value.clean ? f.confidence : Math.min(f.confidence, 65),
    bbox: f.bbox, raw: f.raw, origin: "ocr", alts: [],
  };
  // 값이 라벨과 다른 칸에 있을 때만 그 칸을 통째로 다시 읽어 견준다
  if (f.where === "right" || f.where === "under") {
    const c = await confirm(ctx, f, (t) => parseMoney(t), (a, b) => a.value === b.value);
    m.value = c.value.value;
    m.confidence = c.value.clean ? c.confidence : Math.min(c.confidence, 65);
    if (c.alt && c.alt.value !== m.value) m.alts.push(c.alt.value);
  }
  return m;
}
