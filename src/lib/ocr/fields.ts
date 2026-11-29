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
 * 한쪽만 값을 냈으면(다른 쪽은 값 모양이 아님) 세 번째 배율로 한 번 더 읽어, 같은 값이 나오면 두 번 같게 읽힌 것으로 본다(72).
 * 두 배율이 서로 다른 값을 냈으면 세 번째를 읽지 않는다 — 엇갈린 것은 엇갈린 것이다(55).
 * (2차 수정 R2-4: 사진의 확인서 날짜가 한 배율에서만 읽혀 55 로 사람 확인에 넘어가던 것)
 */
export async function pickByReread<T>(
  ctx: Ctx, keys: readonly LabelKey[], parse: (text: string) => T | null, order: readonly Where[],
  same: (a: T, b: T) => boolean = (a, b) => a === b, lang?: Lang, scales: [number, number] = [1, SCALE_THIRD],
): Promise<Found<T> | null> {
  const seen = new Set<Cell>();
  // 세 번째 배율: 두 배율보다 크게 (작은 배율에서 글자를 빠뜨리는 일이 많았다)
  const third = Math.max(...scales) >= 2 ? 3 : 2;
  for (const hit of findLabels(ctx, keys).slice(0, 2)) {
    for (const c of candidates(ctx, hit, order)) {
      if (seen.has(c.cell)) continue;
      seen.add(c.cell);
      const [a, b] = await Promise.all([rereadCell(ctx.clean, c.cell, ctx.charH, scales[0], lang), rereadCell(ctx.clean, c.cell, ctx.charH, scales[1], lang)]);
      const va = valuesIn(a.lines, parse), vb = valuesIn(b.lines, parse);
      let both = va.find((v) => vb.some((w) => same(v.value, w.value)));
      const got = both ?? va[0] ?? vb[0];
      if (!got) continue;
      if (!both && (!va.length || !vb.length)) {
        const vc = valuesIn((await rereadCell(ctx.clean, c.cell, ctx.charH, third, lang)).lines, parse);
        if (vc.some((v) => same(v.value, got.value)) && !vc.some((v) => !same(v.value, got.value))) both = got;
      }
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

/** 같은 모델로 다시 읽은 두 번이 모두 비었을 때 마지막으로 읽는 배율 */
const SCALE_UNREAD = 2;

/**
 * 값 자리를 '다른 전처리'로 몇 번 더 읽는 설정. 이름 칸의 한 글자 오독(빛 → 빚, 돌 → 들·놀, 튼 → 톤, 경 → 빠짐)은
 * 같은 그림·같은 엔진으로는 두 번, 세 번 같게 되풀이됐지만(실측: 확신도 72~99), 이진화하거나 선명하게 한 그림에서는
 * 다른 글자로 읽히는 일이 많았다. 그래서 '변형에서도 같은가'를 흔들림의 신호로 쓴다.
 *
 * 변형은 두 갈래다.
 *  - sharp: 2배로 키워 선명하게(여백 4px). 이 변형이 다른 값을 내면 하나만으로도 믿지 않는다.
 *  - thr: 2배로 키워 이진화. 문턱을 130·150·170 셋으로 바꿔 읽고, **둘 이상**이 다른 값을 낼 때만 믿지 않는다.
 * 2차 수정(R2-4)에서 바꾼 것: 전에는 문턱 150 의 이진화 하나와 선명하게 둘(2배·1.5배) 가운데 **하나라도** 다른 값을 내면 사람 확인으로 넘겼다.
 * 그런데 문턱 하나의 이진화는 어두운 사진에서 맞게 읽힌 이름도 자주 다르게 읽었다(평가 집합에서 맞는 이름 556개 가운데 20개 — 돌 → 들, 종합 → 총합,
 * 옥 → 육). 1.5배 선명하게도 맞는 이름 5개를 넘기면서 틀린 이름은 따로 잡은 것이 없었다. 문턱을 셋으로 늘려 둘 이상이 같은 쪽으로 다를 때만 세면
 * 우연한 흔들림은 걸러지고, 실제로 틀린 이름(이순놀, 서미, 수성튼톤)은 둘 이상의 문턱에서 다르게 읽혀 그대로 잡혔다.
 * 고른 근거: 평가 집합(사진 시드 101·202)의 이름 칸 570개를 변형 15가지로 읽어 견줬다 — 지금 잡는 틀린 이름 7개를 모두 잡으면서
 * 맞는 이름을 넘기는 수가 27 → 11 로 가장 적은 조합. 같은 집합으로 고른 것이라 그 집합의 숫자는 낙관적이다(다른 시드로 따로 잰다: docs/ocr-eval-heldout.md).
 * 기관 이름 칸은 이 넷에 더해 ORG_EXTRA_VARIANTS(3차 수정 R3-7)도 읽는다.
 */
type VariantSpec = { scale: number; op: "thr" | "sharp"; pad: number; thr?: number; role?: "pair" | "jong" };
const VARIANTS: VariantSpec[] = [
  { scale: 2, op: "sharp", pad: 4 },
  { scale: 2, op: "thr", pad: 8, thr: 130 }, { scale: 2, op: "thr", pad: 8, thr: 150 }, { scale: 2, op: "thr", pad: 8, thr: 170 },
];

/**
 * 기관 이름 칸에만 더 읽는 변형 셋 (3차 수정 R3-7). 2배 변형과 따로 센다.
 *  - pair: 1.5배 선명하게(여백 8)와 1.5배 이진화(문턱 150) 한 쌍. **둘 다** 처음 값과 다르게 읽을 때만 '다름'.
 *  - jong: 1.75배 선명하게(여백 8). 처음 값과 **받침 하나만** 다른 값(빛 ↔ 빚)을 읽을 때만 '다름'(jongOnlyDiff). 다른 종류의 차이는 세지 않는다.
 * 왜: 받침 하나 차이(가상한빛병원 → 가상한빚병원)는 2배 변형 넷이 모두 처음 값처럼 틀리게 읽는 사진이 있었다 — 2차 보류 집합의 견본 1번 영수증 2단계·시드 303 이
 * 2차 규칙에서 확신도 99로 통과했다. 그 사진에서 바르게 '빛'으로 읽은 것은 1.5배로 읽은 변형뿐이었다(선명하게·이진화 둘 다).
 * 확대 배율이 바뀌면 글자를 다시 표본화하는 격자가 바뀌어, 같은 배율에서 되풀이되던 받침의 오독이 풀리는 일이 있다.
 * 1차 규칙처럼 1.5배 선명하게 **하나**로 세면 깨끗한 견본(0단계)의 맞는 '빛'도 '빚'으로 읽어 넘겼다(평가 집합 101·202 에서 맞는 기관 이름 3개).
 * 고른 근거: 기관 이름 칸 조각(조정 집합 101·202 의 287칸, 2차 보류 집합 303·404 의 288칸, 조정용으로 더 찍은 시드 707·808 의 288칸)을 변형 20가지로 다시 읽어 견줬다.
 * 이 둘을 더하면 2배 변형이 놓친 틀린 기관 이름 가운데 판정이 통과(ok)였던 2장(303 의 fx01 2단계, 707 의 fx07 2단계)을 모두 잡고,
 * 맞는 기관 이름을 새로 넘기는 것은 2칸(101 의 fx07 2단계, 404 의 fx07 1단계 — 둘 다 이미 다른 까닭으로 사람 확인이던 서류)이었다.
 * 하나씩만으로 세면 깨끗한 견본까지 넘겼다(1.5배 선명하게 하나: 세 집합에서 3·5·4칸, 1.75배 하나를 받침 아닌 차이까지 세면: 세 집합 합 9칸). 같은 자료로 고른 것이라 이 숫자는 낙관적이다 — 보류 집합(시드 505·606, docs/ocr-eval-heldout2.md)으로 따로 잰다.
 * 환자 성명에는 쓰지 않는다 — 2차에서 줄인 이름 오경보를 되살리지 않으려고, 그리고 환자 성명은 청구이음의 본인 대조(이름 한 글자까지)가 한 번 더 지켜서다.
 * 기관 이름은 견본 기관처럼 등록되지 않은 곳이면 요양기관 찾기로도 바로잡히지 않아, OCR 이 받침 하나를 놓치면 그대로 청구서에 들어간다.
 */
const ORG_EXTRA_VARIANTS: VariantSpec[] = [
  { scale: 1.5, op: "sharp", pad: 8, role: "pair" }, { scale: 1.5, op: "thr", pad: 8, thr: 150, role: "pair" },
  { scale: 1.75, op: "sharp", pad: 8, role: "jong" },
];

/** 한글 음절의 [초성, 중성, 종성] 번호. 한글 음절이 아니면 null */
function jamo(ch: string): [number, number, number] | null {
  const o = ch.charCodeAt(0) - 0xac00;
  return o < 0 || o > 11171 ? null : [Math.floor(o / 588), Math.floor((o % 588) / 28), o % 28];
}

/**
 * 두 글이 한 음절의 받침(종성)만 다른가 — 가상한빛병원 ↔ 가상한빚병원(ㅊ ↔ ㅈ), 빛 ↔ 비(받침 있음 ↔ 없음).
 * 공백은 무시한다. 글자 수가 같고 다른 음절이 하나이며, 그 음절의 초성·중성이 같고 종성만 달라야 한다.
 */
export function jongOnlyDiff(a: string, b: string): boolean {
  const x = a.replace(/\s+/g, ""), y = b.replace(/\s+/g, "");
  if (x.length !== y.length) return false;
  let at = -1;
  for (let i = 0; i < x.length; i++) {
    if (x[i] === y[i]) continue;
    if (at >= 0) return false;
    at = i;
  }
  if (at < 0) return false;
  const p = jamo(x[at]), q = jamo(y[at]);
  return !!p && !!q && p[0] === q[0] && p[1] === q[1] && p[2] !== q[2];
}

/** 변형 읽기에서 이보다 흐린 결과는 견주지 않는다 (확신도가 낮은 잡음 'Moi', 'YN' 같은 것) */
const VARIANT_MIN_CONF = 70;
/** 이진화 변형 가운데 이만큼이 다른 값을 내야 '다르다'로 본다 */
const THR_DISSENT = 2;

/** 변형 읽기 하나의 결과 */
export interface VariantRead {
  op: "thr" | "sharp"; text: string; conf: number;
  /** 기관 이름 칸에만 더 읽는 변형(ORG_EXTRA_VARIANTS). pair: 한 쌍이 모두 다를 때만 센다. jong: 받침 하나만 다를 때만 센다 */
  role?: "pair" | "jong";
}

/**
 * 변형 읽기들의 판정 (순수 함수 — 시험에서 직접 부른다).
 * 다른 값(또는 값 모양은 아니지만 처음 값만큼의 한글이 든 글 — "서미:" 처럼 글자가 더 붙은 것)을 '다름'으로 센다.
 * minor(처음 값, 다른 값)가 참인 차이는 세지 않는다(기관 이름의 종별 꼬리 '종합병원' → '총합병원' 처럼 사전 낱말이 깨진 것).
 */
export function variantVerdict<T>(
  reads: readonly (VariantRead | null)[], value: T, parse: (text: string) => T | null,
  same: (a: T, b: T) => boolean = (a, b) => a === b, minor?: (value: T, other: T) => boolean,
): { result: "same" | "other"; alt: string | null } {
  const hangulOf = (t: string) => (t.match(/[가-힣]/g) ?? []).length;
  const want = hangulOf(String(value));
  const dissent: VariantRead[] = [];
  for (const r of reads) {
    if (!r || !r.text.trim() || r.conf < VARIANT_MIN_CONF) continue;
    const got = parse(r.text.trim());
    let differs = got !== null ? !same(got, value) && !(minor && minor(value, got)) : want > 0 && hangulOf(r.text) >= want;
    // 받침 확인 변형은 받침 하나만 다른 값일 때만 센다 (다른 종류의 흔들림은 2배 변형이 맡는다)
    if (r.role === "jong") differs = differs && got !== null && jongOnlyDiff(String(value), String(got));
    if (differs) dissent.push(r);
  }
  const sharpOther = dissent.find((r) => r.op === "sharp" && !r.role);
  if (sharpOther) return { result: "other", alt: sharpOther.text };
  const thrOther = dissent.filter((r) => r.op === "thr" && !r.role);
  if (thrOther.length >= THR_DISSENT) return { result: "other", alt: thrOther[0].text };
  // 1.5배 한 쌍: 쌍을 이루는 두 읽기가 모두 다를 때만 (하나가 비거나 흐리면 — 70 미만 — 세지 않는다)
  const pairOther = dissent.filter((r) => r.role === "pair");
  if (pairOther.length >= 2) return { result: "other", alt: pairOther[0].text };
  const jongOther = dissent.find((r) => r.role === "jong");
  if (jongOther) return { result: "other", alt: jongOther.text };
  return { result: "same", alt: null };
}

/**
 * 값이 있는 자리(box)를 다른 전처리로 읽어 처음 값과 견준다(판정은 variantVerdict). 여백에 걸린 옆 칸 글자의 조각(가로로 절반 넘게 상자 밖)은 뺀다.
 */
export async function variantCheck<T>(
  ctx: Ctx, box: BBox, value: T, parse: (text: string) => T | null, same: (a: T, b: T) => boolean = (a, b) => a === b,
  minor?: (value: T, other: T) => boolean, orgExtra = false,
): Promise<{ result: "same" | "other"; alt: string | null }> {
  const tall = box.y1 - box.y0 > ctx.charH * 2.4;
  // 자르는 여백도 바꿔 가며 읽는다 — 몇 화소의 차이로 같은 글자가 달리 읽혔다(실측)
  const around = (p: number) => ({ x0: box.x0 - p, y0: box.y0 - p, x1: box.x1 + p, y1: box.y1 + p });
  const reads = await Promise.all((orgExtra ? [...VARIANTS, ...ORG_EXTRA_VARIANTS] : VARIANTS).map(async (v): Promise<VariantRead | null> => {
    const crop = await cropPng(ctx.clean, around(v.pad), { scale: v.scale });
    if (!crop) return null;
    const img = sharp(crop.png);
    const png = await (v.op === "thr" ? img.threshold(v.thr ?? 150) : img.sharpen({ sigma: 1.2 })).png().toBuffer();
    const r = await recognize(png, { psm: tall ? "6" : "7" });
    const inside = (w: { bbox: BBox }) => {
      const x0 = crop.left + w.bbox.x0 / crop.k, x1 = crop.left + w.bbox.x1 / crop.k;
      const overlap = Math.min(x1, box.x1) - Math.max(x0, box.x0);
      return x1 > x0 && overlap >= (x1 - x0) * 0.5;
    };
    const ws = r.words.filter(inside);
    if (!ws.length) return null;
    const read: VariantRead = { op: v.op, text: ws.map((w) => w.text).join(" "), conf: Math.min(...ws.map((w) => w.confidence)) };
    return v.role ? { ...read, role: v.role } : read;
  }));
  return variantVerdict(reads, value, parse, same, minor);
}

/**
 * 뭉개진 글자: 값 자리의 글자 칸 가운데 잉크(밝기 128 미만)가 이 비율 이상을 덮은 칸이 있으면 획 사이가 메워진 것이다.
 * 어둡고 흐린 사진(평가의 3단계)에서 받침이 있는 이름 글자(돌·들·팔·말)는 덩어리가 되어 사람 눈으로도 가릴 수 없었고,
 * 엔진은 그런 글자를 확신도 90 넘게, 모든 변형에서 같게 틀리게 읽었다(이순돌 → 이순들, 장덕팔 → 장덕말).
 * 변형 읽기로는 잡을 수 없는 오독이라 그림에서 직접 잰다. 깨끗한 이름 글자는 0.2~0.45, 덩어리가 된 글자는 0.6 안팎이었다.
 * 문턱은 평가 집합(사진 시드 101·202)의 환자 성명 칸 약 290개를 보고 정했다(그 집합에서 맞는 이름을 새로 넘기는 것 2개).
 */
export const BLOB_INK = 0.57;

/** 값(글자)의 자리에 뭉개진 글자가 있는가 */
export function blobby(ctx: Ctx, box: BBox, value: unknown): boolean {
  const n = (String(value).match(/[가-힣]/g) ?? []).length;
  const ink = inkiestGlyph(ctx.clean, box, n);
  return ink >= BLOB_INK;
}

/** 값 자리(box)를 글자 수 n 으로 고르게 나눈 칸들 가운데 가장 잉크가 많은 칸의 잉크 비율 (한글 이름은 글자 폭이 거의 같다) */
export function inkiestGlyph(g: Gray, box: BBox, n: number, dark = 128): number {
  const x0 = Math.max(0, Math.round(box.x0)), y0 = Math.max(0, Math.round(box.y0));
  const x1 = Math.min(g.width, Math.round(box.x1)), y1 = Math.min(g.height, Math.round(box.y1));
  if (n < 1 || x1 - x0 < n || y1 - y0 < 2) return 0;
  // 잉크가 있는 범위로 좁힌다 (여백은 글자 칸이 아니다)
  let ix0 = x1, ix1 = x0 - 1, iy0 = y1, iy1 = y0 - 1;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    if (g.data[y * g.width + x] >= dark) continue;
    if (x < ix0) ix0 = x;
    if (x > ix1) ix1 = x;
    if (y < iy0) iy0 = y;
    if (y > iy1) iy1 = y;
  }
  if (ix1 < ix0) return 0;
  const w = ix1 - ix0 + 1, h = iy1 - iy0 + 1;
  let worst = 0;
  for (let k = 0; k < n; k++) {
    const a = ix0 + Math.round((k * w) / n), b = ix0 + Math.round(((k + 1) * w) / n);
    if (b <= a) continue;
    let ink = 0;
    for (let y = iy0; y <= iy1; y++) for (let x = a; x < b; x++) if (g.data[y * g.width + x] < dark) ink++;
    worst = Math.max(worst, ink / ((b - a) * h));
  }
  return worst;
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
  /** 값 자리에 뭉개진 글자(inkiestGlyph ≥ BLOB_INK)가 있으면 믿지 않는다 (환자 성명) */
  blob?: boolean;
  /** 변형 읽기에서 이 차이는 다름으로 세지 않는다 (글자 값만. variantVerdict 의 minor) */
  minor?: (value: string, other: string) => boolean;
  /** 기관 이름 칸에만 더 읽는 변형(ORG_EXTRA_VARIANTS — 1.5배 한 쌍, 1.75배 받침 확인)도 읽는다 (3차 수정 R3-7) */
  orgExtra?: boolean;
}

/**
 * 다른 모델이 값 모양을 하나도 내지 못했을 때 차례로 더 읽는 배율. eng 모델은 작은 배율에서 첫 글자를 빠뜨리거나 숫자로 읽고(J20.9 → '120.9'),
 * 2·3배에서 바르게 읽는 일이 있었다(평가 집합의 통원확인서).
 */
const CROSS_SCALES_MORE = [2, 3];

/**
 * 다른 언어 모델로 같은 칸을 읽어 본다. same: 같은 값이 나옴 / other: 다른 값이 나옴 / none: 값 모양이 안 나옴
 * 1.5배에서 값 모양이 하나도 안 나오면 2배, 3배로 더 읽는다. 값 모양이 하나라도 나오면 거기서 멈춘다 —
 * 다른 값이 나온 것은 그대로 '다름'이다(같은 값이 나올 때까지 배율을 바꿔 가며 읽지 않는다).
 */
export async function crossCheck<T>(
  ctx: Ctx, cell: Cell, value: T, parse: (text: string) => T | null, same: (a: T, b: T) => boolean, lang: Lang,
): Promise<{ result: "same" | "other" | "none"; alt: T | null }> {
  let got = valuesIn((await rereadCell(ctx.clean, cell, ctx.charH, CROSS_SCALE, lang)).lines, parse);
  for (const scale of CROSS_SCALES_MORE) {
    if (got.length) break;
    got = valuesIn((await rereadCell(ctx.clean, cell, ctx.charH, scale, lang)).lines, parse);
  }
  if (got.some((v) => same(v.value, value))) return { result: "same", alt: null };
  return got.length ? { result: "other", alt: got[0].value } : { result: "none", alt: null };
}

/**
 * 같은 모델로 여러 배율에서 읽어 값을 센다: 같은 값이 나온 배율 수와, 다른 값이 나온 배율 수.
 * (한 배율에서만 읽힌 값을 '두 번 같게 읽혔는가'로 다시 볼 때 쓴다)
 */
export async function votesAt<T>(
  ctx: Ctx, cell: Cell, value: T, parse: (text: string) => T | null, same: (a: T, b: T) => boolean, lang: Lang, scales: readonly number[],
): Promise<{ same: number; other: number }> {
  const reads = await Promise.all(scales.map(async (s) => valuesIn((await rereadCell(ctx.clean, cell, ctx.charH, s, lang)).lines, parse)));
  let agree = 0, other = 0;
  for (const vs of reads) {
    if (vs.some((v) => same(v.value, value))) agree++;
    else if (vs.length) other++;
  }
  return { same: agree, other };
}

/**
 * 두 모델(kor+eng 두 번 + 다른 모델 한 번)이 같은 값을 낸 값의 확신도 하한.
 * Tesseract 는 맞게 읽고도 단어 확신도를 16~52 처럼 낮게 내는 일이 있었다(깨끗한 확인서의 S72.00 — 알려진 문제 K3).
 * 서로 다른 모델이 같은 값을 낸 것은 같은 모델로 두 번 읽은 것보다 강한 근거라서, 그때는 낮은 단어 확신도로 사람 확인을 부르지 않는다.
 */
export const CROSS_AGREED = 72;

/**
 * 같은 칸을 다른 크기로 한 번 더 읽어 값을 확인한다 (한 글자만 틀려도 안 되는 번호·날짜·이름·금액).
 * - 두 번 읽은 값이 같으면 확신도를 조금 올린다. opts.cross 가 있으면 다른 언어 모델로 한 번 더 읽어, 다른 값이 나오면 60 미만으로 내린다.
 * - 두 번 읽은 값이 다르면 60 미만으로 내려 사람이 보게 한다 — '두 번 읽어 같을 때만 믿는다'.
 *   세 번째로 읽어 다수결로 값은 고르되(사람에게 먼저 보여 줄 값), 확신도는 문턱 아래에 둔다. 달리 읽힌 값은 alt 로 돌려준다(검산의 후보).
 * - 다시 읽은 쪽이 아무 값도 못 내면 확인하지 못한 것이다 — 이것도 60 미만 (unread: true — 부른 쪽이 다른 모델로 확인해 볼 수 있다).
 * - opts.cross 의 다른 모델이 같은 값을 내면 확신도를 CROSS_AGREED 아래로 두지 않는다.
 */
export async function confirm<T>(
  ctx: Ctx, f: Found<T>, parse: (text: string) => T | null, same: (a: T, b: T) => boolean = (a, b) => a === b, opts: ConfirmOpts = {},
): Promise<{ value: T; confidence: number; alt: T | null; unread?: boolean }> {
  const values = valuesIn((await rereadCell(ctx.clean, f.cell, ctx.charH)).lines, parse);
  let agree = values.find((v) => same(v.value, f.value));
  let third: Reread<T>[] | null = null;
  if (!agree) {
    third = valuesIn((await rereadCell(ctx.clean, f.cell, ctx.charH, SCALE_THIRD)).lines, parse);
    // 두 번째 읽기가 값을 내지 못했을 뿐(다른 값을 낸 것이 아니다)이고 세 번째가 처음과 같으면, 두 번 같게 읽힌 것이다
    if (!values.length) agree = third.find((v) => same(v.value, f.value));
    // 다시 읽은 두 번이 모두 값을 내지 못했으면(다른 값을 낸 것이 아니다) 2배로 한 번 더 읽어 본다 — 작은 배율에서 글자를 빠뜨리는 일이 있었다
    // (2차 수정 R2-4: 사진의 확인서 날짜가 이렇게 '확인하지 못함'으로 넘어갔다). 그래도 다른 값이 나오면 아래의 엇갈림 규칙을 따른다
    if (!agree && !values.length && !third.length) {
      third = valuesIn((await rereadCell(ctx.clean, f.cell, ctx.charH, SCALE_UNREAD)).lines, parse);
      agree = third.find((v) => same(v.value, f.value));
    }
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
      const minor = opts.minor;
      const v = await variantCheck(ctx, box, f.value, parse, same,
        minor ? (a: T, b: T) => typeof a === "string" && typeof b === "string" && minor(a, b) : undefined, !!opts.orgExtra);
      if (v.result === "other") return { value: f.value, confidence: Math.min(conf, 55), alt: null };
      if (opts.blob && blobby(ctx, box, f.value)) return { value: f.value, confidence: Math.min(conf, 55), alt: null };
    }
    if (!opts.cross) return { value: f.value, confidence: conf, alt: null };
    const x = await crossCheck(ctx, f.cell, f.value, (opts.crossParse as typeof parse | undefined) ?? parse, same, opts.cross);
    if (x.result === "same") return { value: f.value, confidence: Math.max(conf, CROSS_AGREED), alt: null };
    if (x.result === "other") return { value: f.value, confidence: Math.min(conf, 55), alt: x.alt };
    return { value: f.value, confidence: opts.needCross ? Math.min(conf, 55) : conf, alt: null };
  }
  const t3 = third ?? [];
  // 두 번째가 다른 값을 냈다: 2 대 1 이어도 '두 번 같게' 읽힌 것이 아니다 — 값은 다수결로 고르되 확신도는 문턱 아래
  if (t3.some((v) => same(v.value, f.value))) return { value: f.value, confidence: Math.min(Math.max(f.confidence, 50), 58), alt: values[0]?.value ?? null };
  const other = values.find((v) => t3.some((t) => same(t.value, v.value)));
  if (other) return { value: other.value, confidence: 56, alt: f.value };
  // 다시 읽은 두 번이 모두 값을 내지 못했으면 확인하지 못한 것이다
  if (!values.length && !t3.length) return { value: f.value, confidence: Math.min(f.confidence, 58), alt: null, unread: true };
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
