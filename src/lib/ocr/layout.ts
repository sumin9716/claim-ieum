/**
 * 배치 — 종이를 "칸"으로 나눈다. 글자는 칸마다 따로 읽는다(read.ts).
 *
 * 법정 서식은 거의 다 격자 표라서, 전처리에서 지운 괘선의 좌표가 곧 칸의 경계다. 글자 조각(어두운 덩어리)마다
 * 위·아래·왼쪽·오른쪽에서 가장 가까운 괘선을 찾아, 같은 네 선에 둘러싸인 조각을 한 칸으로 묶는다.
 * 빈칸이 많은 표에서 값이 옆 열로 밀리는 오류는 이렇게 칸을 선으로 정하면 생기지 않는다.
 * 괘선이 없는 글(제목, 확인서의 아래쪽, 카드 전표)은 가까운 조각끼리 이어 한 줄의 덩어리로 만들고,
 * 넓은 틈(라벨 … 값)에서는 끊는다.
 *
 * 장 전체를 한 번에 읽히지 않는 까닭: 줄 높이가 다른 칸이 나란히 있는 서식(항목 표 옆의 금액산정내용)에서는
 * Tesseract 가 줄을 겹쳐 잡아 같은 글자를 두 번 읽거나 짧은 한글을 라틴 문자로 읽는다(실측). 칸 하나씩 읽으면
 * 그런 오류가 없고, 칸마다 20~30ms 라 장 전체를 읽는 것보다 느리지도 않다.
 */
import type { BBox, OcrLine, OcrWord } from "../types";
import type { Blob, Seg } from "./preprocess";

/** 글자를 읽기 전의 칸: 어디에 글자가 있는가 */
export interface Region {
  /** 칸의 범위. 괘선으로 둘러싸인 칸은 괘선 좌표, 아니면 글자 범위 */
  box: BBox;
  /** 네 변이 모두 괘선인 칸 */
  bounded: boolean;
  /** 글자가 실제로 차지한 범위 */
  ink: BBox;
  /** 글줄마다의 글자 범위 (세로로 떨어진 띠, 위 → 아래) */
  bands: BBox[];
}

export interface Cell extends Region {
  id: number;
  /** 칸 안의 줄 (위 → 아래). 줄 안의 단어는 왼쪽 → 오른쪽 */
  lines: OcrLine[];
  /** 줄을 줄바꿈으로 이은 글 */
  text: string;
  /** 글자 조각은 있는데 읽어 내지 못한 칸 */
  unread: boolean;
}

export interface Layout {
  cells: Cell[];
  /** 본문 글자 높이(px) */
  charH: number;
  width: number;
  height: number;
  hLines: Seg[];
  vLines: Seg[];
}

const LINE_TOL = 6;
/** 괘선을 지우고 남은 부스러기를 피하려고 칸 안쪽으로 들여 보는 폭 */
const INSET = 4;

/**
 * 괘선·종이 가장자리가 글자로 읽힌 찌꺼기인가.
 * 글자·숫자가 하나도 없는 단어('|', '_', '—', 'ㅣ', 'ㅡ')와 확신도 낮은 한 글자 영문 조각을 버린다.
 */
export function isJunk(w: OcrWord): boolean {
  const t = w.text;
  // 괄호는 글의 일부다 ("본태성(원발성) 고혈압") — 따로 떨어져 읽혀도 남긴다
  if (/^[()]+$/.test(t)) return false;
  if (!/[0-9A-Za-z가-힣]/.test(t)) return true;
  if (/^[A-Za-z]$/.test(t) && w.confidence < 60) return true;
  return false;
}

export const cxOf = (b: BBox) => (b.x0 + b.x1) / 2;
export const cyOf = (b: BBox) => (b.y0 + b.y1) / 2;

export function median(a: number[]): number {
  if (!a.length) return 0;
  const s = [...a].sort((p, q) => p - q);
  return s[s.length >> 1];
}

export function unionBox(bs: BBox[]): BBox {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of bs) { if (b.x0 < x0) x0 = b.x0; if (b.y0 < y0) y0 = b.y0; if (b.x1 > x1) x1 = b.x1; if (b.y1 > y1) y1 = b.y1; }
  return { x0, y0, x1, y1 };
}

/**
 * 단어들을 이어 한 줄의 글로. 한글은 OCR 이 한 글자씩 끊어 내는 일이 많아(계·산·서), 글자 사이 틈이 좁으면 붙여 쓴다.
 * 틈이 글자 높이의 gap 배보다 넓으면 띄어쓰기로 본다.
 */
export function joinWords(words: OcrWord[], gap = 0.22): string {
  let s = "";
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (i) {
      const p = words[i - 1];
      const h = Math.max(w.bbox.y1 - w.bbox.y0, p.bbox.y1 - p.bbox.y0);
      if (w.bbox.x0 - p.bbox.x1 > h * gap) s += " ";
    }
    s += w.text;
  }
  return s;
}

/**
 * 단어들을 한 줄로. keepOrder: 인식기가 준 순서를 그대로 둔다 — 한 줄만 읽힌 결과는 이미 읽는 순서이고,
 * 한 글자씩 끊긴 한글은 상자가 겹쳐 나와 x 좌표로 다시 세우면 글자 순서가 뒤바뀔 수 있다.
 */
export function toLine(words: OcrWord[], keepOrder = false): OcrLine {
  const ws = keepOrder ? [...words] : [...words].sort((a, b) => a.bbox.x0 - b.bbox.x0);
  return {
    text: joinWords(ws),
    confidence: ws.reduce((s, w) => s + w.confidence, 0) / ws.length,
    bbox: unionBox(ws.map((w) => w.bbox)),
    words: ws,
  };
}

/** 단어를 y 중심으로 묶어 줄을 세운다 (글자 높이의 0.6배 안이면 같은 줄) */
export function clusterRows(words: OcrWord[], charH: number): OcrWord[][] {
  const sorted = [...words].sort((a, b) => cyOf(a.bbox) - cyOf(b.bbox));
  const rows: { yc: number; words: OcrWord[] }[] = [];
  for (const w of sorted) {
    const yc = cyOf(w.bbox);
    const last = rows[rows.length - 1];
    if (last && Math.abs(yc - last.yc) < charH * 0.6) {
      last.words.push(w);
      last.yc = last.words.reduce((s, x) => s + cyOf(x.bbox), 0) / last.words.length;
    } else rows.push({ yc, words: [w] });
  }
  return rows.map((r) => r.words.sort((a, b) => a.bbox.x0 - b.bbox.x0));
}

interface Around { t: number; b: number; l: number; r: number }

function around(x: number, y: number, hLines: Seg[], vLines: Seg[]): Around {
  let t = -1, b = -1, l = -1, r = -1;
  for (let i = 0; i < hLines.length; i++) {
    const s = hLines[i];
    if (x < s.a - LINE_TOL || x > s.b + LINE_TOL) continue;
    if (s.at <= y) { if (t < 0 || s.at > hLines[t].at) t = i; }
    else if (b < 0 || s.at < hLines[b].at) b = i;
  }
  for (let i = 0; i < vLines.length; i++) {
    const s = vLines[i];
    if (y < s.a - LINE_TOL || y > s.b + LINE_TOL) continue;
    if (s.at <= x) { if (l < 0 || s.at > vLines[l].at) l = i; }
    else if (r < 0 || s.at < vLines[r].at) r = i;
  }
  return { t, b, l, r };
}

/** 한 점을 둘러싼 괘선 칸의 범위. 네 변이 다 있지 않으면 null */
export function gridCellAt(hLines: Seg[], vLines: Seg[], x: number, y: number): BBox | null {
  const a = around(x, y, hLines, vLines);
  if (a.t < 0 || a.b < 0 || a.l < 0 || a.r < 0) return null;
  return { x0: vLines[a.l].at, x1: vLines[a.r].at, y0: hLines[a.t].at, y1: hLines[a.b].at };
}

/**
 * 세로로 떨어진 글줄 띠로 나눈다. 띠 하나가 글 한 줄이다 — 한 줄씩 읽히는 편이 여러 줄을 한꺼번에 읽히는 것보다 훨씬 정확하다(실측).
 * 높이가 minH 에 못 미치는 띠(쉼표·점만 있는 줄)는 가까운 띠에 붙인다.
 */
function bandsOf(blobs: Blob[], minH: number): BBox[] {
  const big = blobs.filter((b) => b.y1 - b.y0 >= 4).sort((p, q) => p.y0 - q.y0);
  if (!big.length) return [unionBox(blobs)];
  const groups: { y0: number; y1: number; blobs: Blob[] }[] = [];
  for (const b of big) {
    const last = groups[groups.length - 1];
    if (last && b.y0 <= last.y1 + 2) { last.blobs.push(b); if (b.y1 > last.y1) last.y1 = b.y1; }
    else groups.push({ y0: b.y0, y1: b.y1, blobs: [b] });
  }
  // 낮은 띠는 가장 가까운 이웃 띠에 합친다
  const merged: typeof groups = [];
  for (const g of groups) {
    const last = merged[merged.length - 1];
    if (last && (g.y1 - g.y0 < minH || last.y1 - last.y0 < minH)) {
      last.blobs.push(...g.blobs);
      last.y1 = Math.max(last.y1, g.y1);
    } else merged.push({ ...g, blobs: [...g.blobs] });
  }
  // 작은 조각(점·쉼표)은 세로 가운데가 드는 띠에 넣는다
  for (const b of blobs) {
    if (b.y1 - b.y0 >= 4) continue;
    const cy = (b.y0 + b.y1) / 2;
    const g = merged.find((m) => cy >= m.y0 - 2 && cy <= m.y1 + 2);
    if (g) g.blobs.push(b);
  }
  return merged.map((g) => unionBox(g.blobs));
}

/**
 * 글자 조각(blob)과 괘선에서 칸을 만든다.
 * charH: 본문 글자 높이(px). 잡음과 글자를 가르고, 줄을 잇는 틈의 기준이 된다.
 */
export function findRegions(blobs: Blob[], hLines: Seg[], vLines: Seg[], charH: number): Region[] {
  // 점 하나짜리 잡음과, 지워지지 않은 괘선 조각(아주 길고 얇은 것)은 뺀다
  const ink = blobs.filter((b) => {
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    if (w < 2 || h < 2 || (w < 4 && h < 4)) return false;
    if ((w > charH * 6 && h <= 4) || (h > charH * 4 && w <= 4)) return false;
    return true;
  });

  const grid = new Map<string, { box: BBox; blobs: Blob[] }>();
  const free: Blob[] = [];
  for (const b of ink) {
    const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    const a = around(cx, cy, hLines, vLines);
    if (a.t < 0 || a.b < 0 || a.l < 0 || a.r < 0) { free.push(b); continue; }
    const box = { x0: vLines[a.l].at, x1: vLines[a.r].at, y0: hLines[a.t].at, y1: hLines[a.b].at };
    // 칸 테두리에 붙은 조각은 괘선을 지우고 남은 부스러기다
    if (cx < box.x0 + INSET || cx > box.x1 - INSET || cy < box.y0 + INSET || cy > box.y1 - INSET) continue;
    const key = `${a.t}|${a.b}|${a.l}|${a.r}`;
    const g = grid.get(key);
    if (g) g.blobs.push(b);
    else grid.set(key, { box, blobs: [b] });
  }

  const out: Region[] = [];
  for (const g of grid.values()) {
    // 글자다운 조각(높이나 너비가 글자의 0.4배 이상)이 하나도 없으면 잡음뿐인 빈칸이다
    if (!g.blobs.some((b) => b.y1 - b.y0 >= charH * 0.4 || b.x1 - b.x0 >= charH * 0.4)) continue;
    out.push({ box: g.box, bounded: true, ink: unionBox(g.blobs), bands: bandsOf(g.blobs, charH * 0.4) });
  }

  // ── 괘선 밖의 글: 가까운 조각끼리 이어 줄 덩어리를 만든다 ──
  const n = free.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const order = free.map((_, i) => i).sort((p, q) => free[p].x0 - free[q].x0);
  for (let oi = 0; oi < n; oi++) {
    const i = order[oi], a = free[i];
    const ha = a.y1 - a.y0;
    for (let oj = oi + 1; oj < n; oj++) {
      const j = order[oj], b = free[j];
      const hb = b.y1 - b.y0;
      if (b.x0 - a.x1 > charH * 3) break;
      // 낱말 사이 띄어쓰기는 글자 높이의 0.3~0.5배다. 그보다 훨씬 넓은 틈(라벨 … 값)에서는 끊는다
      const reach = Math.min(charH * 3, Math.max(charH, ha, hb) * 1.1);
      if (b.x0 - a.x1 > reach) continue;
      const ov = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      // 같은 줄: 세로로 충분히 겹친다 (작은 조각 — 받침, 쉼표 — 은 큰 조각의 범위 안에 들면 된다)
      if (ov < Math.min(ha, hb) * 0.5) continue;
      // 두 줄에 걸친 큰 덩어리(위아래 줄의 글자가 붙은 것)를 매개로 두 줄이 합쳐지지 않게 한다
      if (Math.max(ha, hb) > charH * 2.6 && Math.min(ha, hb) < charH * 1.3) continue;
      parent[find(i)] = find(j);
    }
  }
  // 한 글자 안에서 위아래로 떨어진 조각(주 = ㅈ + ㅜ)을 잇는다: 가로로 겹치고 세로 틈이 아주 좁다
  const byY = free.map((_, i) => i).sort((p, q) => free[p].y0 - free[q].y0);
  for (let oi = 0; oi < n; oi++) {
    const i = byY[oi], a = free[i];
    for (let oj = oi + 1; oj < n; oj++) {
      const j = byY[oj], b = free[j];
      const gap = b.y0 - a.y1;
      if (gap > charH) break;
      const lim = Math.max(a.y1 - a.y0, b.y1 - b.y0, charH * 0.5) * 0.25;
      if (gap > lim) continue;
      const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      if (ox < Math.min(a.x1 - a.x0, b.x1 - b.x0) * 0.5) continue;
      parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, Blob[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(free[i]);
    else groups.set(r, [free[i]]);
  }
  for (const g of groups.values()) {
    if (!g.some((b) => b.y1 - b.y0 >= charH * 0.4)) continue;
    const box = unionBox(g);
    // 글자 한 개 크기도 안 되는 외딴 조각은 잡음으로 본다
    if (box.x1 - box.x0 < charH * 0.5 && box.y1 - box.y0 < charH * 0.9) continue;
    out.push({ box, bounded: false, ink: box, bands: bandsOf(g, charH * 0.4) });
  }
  out.sort((p, q) => p.box.y0 - q.box.y0 || p.box.x0 - q.box.x0);
  return out;
}

// ───────────────────────── 칸 찾기 ─────────────────────────

const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0);

/** 오른쪽 이웃 칸: 세로로 겹치고 왼쪽 변이 이 칸의 오른쪽 변 뒤에 있는 칸 가운데 가장 가까운 것 */
export function rightOf(layout: Layout, cell: Cell, maxGap = Infinity): Cell | null {
  const ref = cell.box;
  let best: Cell | null = null;
  for (const c of layout.cells) {
    if (c === cell) continue;
    if (c.box.x0 < ref.x1 - LINE_TOL) continue;
    // 값 칸의 글자 줄이 라벨 칸의 세로 범위 안에 있어야 한다
    const ov = overlap(ref.y0, ref.y1, c.ink.y0, c.ink.y1);
    if (ov < Math.min(ref.y1 - ref.y0, c.ink.y1 - c.ink.y0) * 0.5) continue;
    if (c.box.x0 - ref.x1 > maxGap) continue;
    if (!best || c.box.x0 < best.box.x0) best = c;
  }
  return best;
}

/** 아래 이웃 칸: 가로로 겹치고 바로 아래에 있는 칸 */
export function below(layout: Layout, cell: Cell, maxGap: number): Cell | null {
  const ref = cell.box;
  let best: Cell | null = null;
  for (const c of layout.cells) {
    if (c === cell) continue;
    if (c.box.y0 < ref.y1 - LINE_TOL || c.box.y0 - ref.y1 > maxGap) continue;
    const ov = overlap(ref.x0, ref.x1, c.ink.x0, c.ink.x1);
    if (ov < Math.min(ref.x1 - ref.x0, c.ink.x1 - c.ink.x0) * 0.5) continue;
    if (!best || c.box.y0 < best.box.y0) best = c;
  }
  return best;
}

/** 글자 범위의 중심이 영역 안에 있는 칸 */
export function cellsIn(layout: Layout, r: BBox): Cell[] {
  return layout.cells.filter((c) => {
    const x = cxOf(c.ink), y = cyOf(c.ink);
    return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
  });
}

/** 칸의 모든 단어 */
export const wordsOf = (c: Cell): OcrWord[] => c.lines.flatMap((l) => l.words);

/** 장 전체를 y 좌표로 다시 세운 줄 (표의 한 행이 한 줄) — 화면에 읽은 글을 보여 줄 때 쓴다 */
export function pageRows(layout: Layout): OcrLine[] {
  return clusterRows(layout.cells.flatMap(wordsOf), layout.charH).map((ws) => toLine(ws));
}
