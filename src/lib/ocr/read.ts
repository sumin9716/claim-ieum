/**
 * 칸 읽기 — 배치가 찾은 칸을 글줄 하나씩 잘라 Tesseract 에 "한 줄"(PSM 7)로 넣는다.
 *
 * 실측에서 정한 것:
 *  - 여러 줄을 한 덩어리(PSM 6)로 읽히면 짧은 한글이 라틴 문자로 읽히는 일이 잦다. 한 줄씩 읽히면 거의 없다.
 *  - 이 서식들의 본문은 숫자 높이가 19px 쯤인데, 줄 하나를 1.5배로 키워 읽히면 오독이 줄었다
 *    (장 전체를 2배로 키워 읽히는 것은 해로웠지만, 줄 단위에서는 Tesseract 가 좋아하는 글자 높이 30px 쪽으로 가는 편이 낫다).
 *  - 그래도 한글이 통째로 라틴 문자로 읽히면("퇴원일" → "CEE!") 다른 배율로 다시 읽으면 바로 읽힌다.
 * 워커 풀이 일을 나눠 받으므로 모든 줄을 한꺼번에 던진다.
 */
import type { BBox, OcrLine } from "../types";
import { recognize, type Lang, type Psm, type WordEx } from "./engine";
import { clusterRows, isJunk, toLine, type Cell, type Region } from "./layout";
import { cropPng, type Gray } from "./preprocess";

export interface Reading {
  lines: OcrLine[];
  text: string;
  /** 단어 확신도의 최솟값. 읽은 것이 없으면 0 */
  confidence: number;
}

/** 처음 읽을 때의 배율과, 확인하려고 다시 읽을 때의 배율 */
export const SCALE_FIRST = 1.5;
export const SCALE_AGAIN = 1;
export const SCALE_THIRD = 1.25;

const EMPTY: Reading = { lines: [], text: "", confidence: 0 };

/** 글줄 하나를 잘라 낼 범위: 좌우는 넉넉히, 위아래는 이웃 줄이 끼지 않을 만큼만 */
function lineBox(r: Region, band: BBox, width: number, height: number): BBox {
  const my = r.bands.length > 1 ? 2 : 5;
  const b = { x0: band.x0 - 5, y0: band.y0 - my, x1: band.x1 + 5, y1: band.y1 + my };
  if (r.bounded) {
    b.x0 = Math.max(b.x0, r.box.x0 + 3); b.y0 = Math.max(b.y0, r.box.y0 + 3);
    b.x1 = Math.min(b.x1, r.box.x1 - 3); b.y1 = Math.min(b.y1, r.box.y1 - 3);
  }
  return { x0: Math.max(0, b.x0), y0: Math.max(0, b.y0), x1: Math.min(width, b.x1), y1: Math.min(height, b.y1) };
}

/** 그림의 한 영역을 읽는다. 좌표는 원래 그림 기준으로 되돌려 준다 */
export async function readBox(gray: Gray, box: BBox, psm: Psm, charH: number, scale = 1, lang?: Lang): Promise<Reading> {
  const crop = await cropPng(gray, box, { scale });
  if (!crop) return EMPTY;
  const r = await recognize(crop.png, { psm, lang });
  const back = (b: BBox): BBox => ({
    x0: crop.left + b.x0 / crop.k, y0: crop.top + b.y0 / crop.k, x1: crop.left + b.x1 / crop.k, y1: crop.top + b.y1 / crop.k,
  });
  const words: WordEx[] = r.words
    .filter((w) => !isJunk(w))
    .map((w) => ({
      text: w.text,
      confidence: w.confidence,
      bbox: back(w.bbox),
      symbols: w.symbols?.map((sym) => ({ text: sym.text, bbox: back(sym.bbox) })),
    }));
  const lines = psm === "7" ? (words.length ? [toLine(words, true)] : []) : clusterRows(words, charH).map((ws) => toLine(ws));
  return {
    lines,
    text: lines.map((l) => l.text).join("\n"),
    confidence: words.length ? Math.min(...words.map((w) => w.confidence)) : 0,
  };
}

/** 한글이나 숫자가 하나라도 읽혔는가. 한국어 서류에서 라틴 문자·기호뿐인 결과는 오독일 가능성이 높다 */
const plausible = (r: Reading) => /[가-힣0-9]/.test(r.text);

/** 글줄 하나를 읽는다. 아무것도 안 나오거나 라틴 문자뿐이면 다른 배율로 다시 읽는다 */
async function readLine(gray: Gray, r: Region, band: BBox, charH: number, scales: number[], lang?: Lang): Promise<Reading> {
  const box = lineBox(r, band, gray.width, gray.height);
  // 기울기가 남아 두 줄이 한 띠로 붙었으면(띠가 글자 높이의 두 배를 넘으면) 한 덩어리로 읽힌다
  const psm: Psm = band.y1 - band.y0 > charH * 2.4 && band.x1 - band.x0 > charH * 3 ? "6" : "7";
  let best = EMPTY;
  for (const scale of scales) {
    const got = await readBox(gray, box, psm, charH, scale, lang);
    if (plausible(got)) return got;
    if (got.lines.length && got.confidence > best.confidence) best = got;
    else if (!best.lines.length) best = got;
  }
  return best;
}

async function readAll(gray: Gray, r: Region, charH: number, scales: number[], lang?: Lang): Promise<Reading> {
  const parts = await Promise.all(r.bands.map((b) => readLine(gray, r, b, charH, scales, lang)));
  const lines = parts.flatMap((p) => p.lines);
  const words = lines.flatMap((l) => l.words);
  return {
    lines,
    text: lines.map((l) => l.text).join("\n"),
    confidence: words.length ? Math.min(...words.map((w) => w.confidence)) : 0,
  };
}

/** 세로로 한 글자씩 쌓은 좁은 칸(기본항목·선택항목)은 읽을 수 없고 쓸 데도 없다 */
const isVertical = (r: Region, charH: number) => r.bounded && r.box.x1 - r.box.x0 < charH * 2.6 && r.bands.length >= 3;

/**
 * 아무것도 읽히지 않은 칸을 마지막으로 한 번 더: 글자가 있는 자리(ink)만 잘라 3배로 키워 '낱말 하나'(PSM 8)로 읽는다.
 * 깨끗한 확인서의 '통원일' 라벨 칸이 줄 단위로는 세 배율 모두에서 빈 결과가 나와 진료 시작일을 찾지 못한 일이 있었다(알려진 문제 K3).
 * 같은 칸이 이 방식으로는 확신도 93 으로 읽혔다. 라벨 칸은 대개 낱말 하나라 이 방식이 맞는다.
 * 또렷하게(확신도 70 이상) 한글·숫자가 나올 때만 받는다 — 도장·괘선 조각에서 지어낸 글자가 라벨로 잡히지 않게.
 */
const RESCUE_SCALE = 3;
const RESCUE_MIN_CONF = 70;
async function rescue(gray: Gray, r: Region, charH: number): Promise<Reading> {
  const got = await readBox(gray, r.ink, "8", charH, RESCUE_SCALE);
  return plausible(got) && got.confidence >= RESCUE_MIN_CONF ? got : EMPTY;
}

/** 모든 칸을 읽는다 */
export async function readRegions(gray: Gray, regions: Region[], charH: number): Promise<Cell[]> {
  const cells = await Promise.all(
    regions.map(async (r): Promise<Cell> => {
      const vertical = isVertical(r, charH);
      let got = vertical ? EMPTY : await readAll(gray, r, charH, [SCALE_FIRST, SCALE_AGAIN, SCALE_THIRD]);
      if (!vertical && !got.lines.length && r.bands.length === 1) got = await rescue(gray, r, charH);
      return { ...r, id: 0, lines: got.lines, text: got.text, unread: !vertical && got.lines.length === 0 };
    }),
  );
  cells.sort((p, q) => p.box.y0 - q.box.y0 || p.box.x0 - q.box.x0);
  cells.forEach((c, i) => { c.id = i; });
  return cells;
}

/**
 * 같은 칸을 다른 크기로 한 번 더 읽는다 (금액·번호처럼 한 글자만 틀려도 안 되는 값의 확인용).
 * 두 번 읽은 결과가 같으면 믿을 만하고, 다르면 세 번째로 읽어 다수결을 보거나 검산이 가려낸다.
 */
export async function rereadCell(gray: Gray, cell: Cell, charH: number, scale = SCALE_AGAIN, lang?: Lang): Promise<Reading> {
  return readAll(gray, cell, charH, [scale], lang);
}
