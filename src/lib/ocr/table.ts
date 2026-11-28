/**
 * 표 읽기 — 열은 머리 라벨의 x 범위로, 행은 '합계' 같은 행 라벨의 y 범위로 정한다.
 * 빈칸이 많은 금액 표에서 값이 옆 열로 밀리는 오류(급여 ↔ 비급여)를 막는 방법이다: 값이 "몇 번째 숫자인가"가 아니라
 * "어느 머리 칸 아래에 있는가"로 열을 정한다.
 */
import type { BBox } from "../types";
import { findLabelCells, type Ctx } from "./fields";
import { cxOf, cyOf, type Cell } from "./layout";
import type { LabelKey } from "./lexicon";

export interface Column {
  key: LabelKey;
  x0: number;
  x1: number;
  cell: Cell;
  /** 괘선으로 정해진 열인가 (아니면 머리 글자의 위치로 어림한 범위) */
  gridded: boolean;
  score: number;
}

/** 머리 칸을 찾아 열 범위를 정한다. 같은 라벨이 여러 번 나오면 점수가 높고 위에 있는 것을 쓴다 */
export function findColumns(ctx: Ctx, keys: readonly LabelKey[], within?: BBox): Column[] {
  const best = new Map<LabelKey, { score: number; cell: Cell }>();
  for (const h of findLabelCells(ctx, keys)) {
    if (within && (cyOf(h.cell.ink) < within.y0 || cyOf(h.cell.ink) > within.y1)) continue;
    const cur = best.get(h.key);
    if (!cur || h.score > cur.score + 1e-9 || (Math.abs(h.score - cur.score) < 1e-9 && h.cell.box.y0 < cur.cell.box.y0)) best.set(h.key, h);
  }
  const cols: Column[] = [...best.entries()].map(([key, h]) => ({
    key, cell: h.cell, score: h.score, gridded: h.cell.bounded,
    x0: h.cell.box.x0, x1: h.cell.box.x1,
  }));
  cols.sort((a, b) => cxOf(a.cell.ink) - cxOf(b.cell.ink));
  // 괘선이 없는 머리: 이웃 머리와의 가운데를 경계로 삼는다. 값은 오른쪽 정렬이라 머리 글자보다 넓게 퍼진다
  cols.forEach((c, i) => {
    if (c.gridded) return;
    const cx = cxOf(c.cell.ink);
    const prev = cols[i - 1], next = cols[i + 1];
    const half = Math.min(
      prev ? (cx - cxOf(prev.cell.ink)) / 2 : Infinity,
      next ? (cxOf(next.cell.ink) - cx) / 2 : Infinity,
      ctx.charH * 6,
    );
    c.x0 = cx - half;
    c.x1 = cx + half;
  });
  return cols;
}

/**
 * 머리 글자를 읽지 못한 열을 자리로 채운다.
 * 서식의 열 순서(order)는 정해져 있으므로, 읽힌 두 머리 사이에 읽히지 않은 머리 칸이 빠진 열의 수만큼만 있으면
 * 그 칸이 빠진 열이다. 수가 맞지 않으면 짐작하지 않는다.
 * 머리 칸은 "괘선 칸이고, 아래 변이 머리 줄의 아래 변과 같은 칸"으로 본다(급여·일부본인부담 같은 묶음 머리는 아래 변이 더 위에 있다).
 */
export function inferColumns(ctx: Ctx, cols: Column[], order: readonly LabelKey[]): Column[] {
  const found = new Map(cols.map((c) => [c.key, c]));
  const gridded = cols.filter((c) => c.gridded);
  if (gridded.length < 2 || order.every((k) => found.has(k))) return cols;
  const bottom = Math.max(...gridded.map((c) => c.cell.box.y1));
  const top = Math.min(...gridded.map((c) => c.cell.box.y0));
  const used = new Set(cols.map((c) => c.cell));
  const heads = ctx.layout.cells.filter((c) =>
    c.bounded && !used.has(c) && Math.abs(c.box.y1 - bottom) < ctx.charH * 0.5 && c.box.y0 >= top - ctx.charH * 0.5);
  const out = [...cols];
  let i = 0;
  while (i < order.length) {
    if (found.has(order[i])) { i++; continue; }
    // 빠진 열이 이어진 구간 [i, j)
    let j = i;
    while (j < order.length && !found.has(order[j])) j++;
    const prev = i > 0 ? found.get(order[i - 1]) : undefined;
    const next = j < order.length ? found.get(order[j]) : undefined;
    if (prev && next) {
      const between = heads.filter((c) => c.box.x0 >= prev.x1 - 6 && c.box.x1 <= next.x0 + 6).sort((a, b) => a.box.x0 - b.box.x0);
      if (between.length === j - i) {
        between.forEach((cell, n) => out.push({ key: order[i + n], cell, x0: cell.box.x0, x1: cell.box.x1, gridded: true, score: 0.5 }));
      }
    }
    i = j;
  }
  return out.sort((a, b) => a.x0 - b.x0);
}

export interface RowBand { y0: number; y1: number; cell: Cell; gridded: boolean }

/** 행 라벨 칸의 세로 범위 */
export function bandOf(ctx: Ctx, cell: Cell): RowBand {
  if (cell.bounded) return { y0: cell.box.y0, y1: cell.box.y1, cell, gridded: true };
  const pad = ctx.charH * 0.35;
  return { y0: cell.ink.y0 - pad, y1: cell.ink.y1 + pad, cell, gridded: false };
}

/** 열 × 행이 만나는 자리 */
export const areaOf = (col: Column, row: RowBand): BBox => ({ x0: col.x0 + 1, x1: col.x1 - 1, y0: row.y0 + 1, y1: row.y1 - 1 });
