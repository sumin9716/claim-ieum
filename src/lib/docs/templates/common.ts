/**
 * 서식들이 함께 쓰는 것: 금액 합산, 급여·비급여 머리 칸, 요양기관 정보, 가상 서류 표시.
 */
import { hashSeed } from "../../prng";
import type { DocModel, Hospital, VisitItem } from "../../types";
import { Sheet, type Mark, type Placed } from "../svg";

export interface Rendered {
  svg: string;
  /** SVG 단위 크기. PNG 는 SCALE 배 */
  width: number;
  height: number;
  marks: Mark[];
  /** 상자에 맞춰 넣은 글 전부 (넘침 검사용) */
  placed: Placed[];
  /** 실제로 쓴 가장 작은 글자 크기 (SVG 단위) */
  minSize: number;
  /** 찍은 글 전체 */
  printed: string[];
}

/** 모든 서류 아래쪽에 넣는 문구 — 가상임을 숨기지 않는다 */
export const DEMO_NOTE = "시연용 가상 서류 - 실제 서류가 아닙니다";

export interface Sums { coveredSelf: number; coveredInsurer: number; fullSelf: number; noncovered: number }

export const zero = (): Sums => ({ coveredSelf: 0, coveredInsurer: 0, fullSelf: 0, noncovered: 0 });

export function sumItems(items: VisitItem[]): Sums {
  const s = zero();
  for (const i of items) {
    s.coveredSelf += i.coveredSelf;
    s.coveredInsurer += i.coveredInsurer;
    s.fullSelf += i.fullSelf;
    s.noncovered += i.noncovered;
  }
  return s;
}

/** 진료비 총액 = 본인부담금 + 공단부담금 + 전액본인부담 + 비급여 */
export const totalOf = (s: Sums) => s.coveredSelf + s.coveredInsurer + s.fullSelf + s.noncovered;
/** 환자부담 총액 = 본인부담금 + 전액본인부담 + 비급여 */
export const patientOf = (s: Sums) => s.coveredSelf + s.fullSelf + s.noncovered;

/**
 * 세부 항목을 서식의 행(항목 분류)별로 합친다. 영수증의 한 칸 = 그 분류에 속한 항목의 합.
 * 서식에 행이 없는 분류는 other 행으로 모은다 — 어느 항목도 빠지지 않아야 칸의 합이 합계와 맞는다.
 */
export function groupRows(items: VisitItem[], rows: readonly string[], other: string): Map<string, Sums> {
  const out = new Map<string, Sums>();
  for (const label of rows) out.set(label, zero());
  if (!out.has(other)) out.set(other, zero());
  for (const i of items) {
    const s = out.get(i.category) ?? out.get(other)!;
    s.coveredSelf += i.coveredSelf;
    s.coveredInsurer += i.coveredInsurer;
    s.fullSelf += i.fullSelf;
    s.noncovered += i.noncovered;
  }
  return out;
}

export const isEmpty = (s: Sums) => totalOf(s) === 0;

/** dense 인 병원은 글자와 줄 간격이 조금 작다 */
export function sheetFor(m: DocModel, width: number): Sheet {
  return new Sheet(width, m.style.font, m.style.dense ? 12.5 : 13);
}

export const pick = <T,>(m: DocModel, normal: T, dense: T): T => (m.style.dense ? dense : normal);

export function done(s: Sheet, height: number): Rendered {
  return { svg: s.svg(height), width: s.width, height: Math.ceil(height), marks: s.marks, placed: s.placed, minSize: s.minSize, printed: s.printed };
}

/** 아래쪽 가상 서류 표시를 찍고 종이 높이를 돌려준다 */
export function footer(s: Sheet, y: number, x0: number, w: number): number {
  s.put(x0, y, w, 22, DEMO_NOTE, { align: "c", size: 12.5, color: "#333" });
  return y + 22 + 24;
}

/** 라벨이 위, 값이 아래에 들어가는 칸 (법정 서식 상단 식별란의 모양) */
export function field(s: Sheet, x: number, y: number, w: number, h: number, label: string, value: string, key?: string): void {
  const lh = Math.min(22, h * 0.45);
  s.put(x, y + 1, w, lh, label, { align: "c", size: 12 });
  s.put(x, y + lh, w, h - lh - 1, value, { align: "c", wrap: false, key });
  s.rect(x, y, w, h);
}

/**
 * 급여·비급여 금액 열의 3단 머리.
 * xs: 금액 열의 경계. 4열(본인부담금·공단부담금·전액 본인부담·비급여)이면 5개,
 * 옛 서식처럼 비급여가 두 열이면 6개.
 */
export function moneyHead(
  s: Sheet, xs: number[], y: number, h: number,
  o: { numbered: boolean; partial: string; full: string },
): void {
  const n = (mark: string, label: string) => (o.numbered ? `${mark} ${label}` : label);
  const head = { align: "c" as const, size: Math.min(12.5, s.body), pad: 3 };
  s.cell(xs[0], y, xs[3] - xs[0], h, "급여", head);
  s.cell(xs[0], y + h, xs[2] - xs[0], h, o.partial, head);
  s.cell(xs[0], y + 2 * h, xs[1] - xs[0], h, n("①", "본인부담금"), head);
  s.cell(xs[1], y + 2 * h, xs[2] - xs[1], h, n("②", "공단부담금"), head);
  s.cell(xs[2], y + h, xs[3] - xs[2], 2 * h, n("③", o.full), head);
  if (xs.length === 6) {
    // 2024-12-31 까지 쓰인 옛 서식: 선택진료 제도는 2018년에 없어져 선택진료료 열은 늘 빈칸이다
    s.cell(xs[3], y, xs[5] - xs[3], h, "비급여", head);
    s.cell(xs[3], y + h, xs[4] - xs[3], 2 * h, n("④", "선택\n진료료"), head);
    s.cell(xs[4], y + h, xs[5] - xs[4], 2 * h, n("⑤", "선택진료료\n이외"), head);
  } else {
    s.cell(xs[3], y, xs[4] - xs[3], 3 * h, n("④", "비급여"), head);
  }
}

const HOSPITAL_CLASS: [Hospital["type"], string][] = [
  ["clinic", "의원급·보건기관"], ["hospital", "병원급"], ["general", "종합병원"], ["tertiary", "상급종합병원"],
];

/** 요양기관 종류 체크 줄 */
export function hospitalClassChecks(type: Hospital["type"]): string {
  return HOSPITAL_CLASS.map(([t, label]) => `${t === type ? "[√]" : "[ ]"}${label}`).join(" ");
}

/** 병실: 입원료 항목 이름에서 읽는다. 통원이면 빈칸 */
export function roomOf(m: DocModel): string {
  if (m.visit.kind !== "inpatient") return "";
  const bed = m.items.find((i) => i.category === "입원료");
  if (!bed) return "일반병실";
  const n = /(\d)\s*인실/.exec(bed.name);
  if (n) return `${n[1]}인실`;
  if (/중환자/.test(bed.name)) return "중환자실";
  return bed.tag === "upper_room" ? "상급병실" : "일반병실";
}

/** 병원마다 늘 같은 값이 나오는 꾸밈 숫자 (직인 기울기, 면허번호, 승인번호 등) */
export function stable(m: DocModel, label: string, min: number, max: number): number {
  return min + (hashSeed(`${m.hospital.id}:${m.visit.id}:${label}`) % (max - min + 1));
}

/** 직인을 찍거나(가상 직인) 찍지 않는다. 찍지 않는 병원은 "[인]" 글자만 남는다 */
export function seal(s: Sheet, m: DocModel, cx: number, cy: number, radius = 22): void {
  if (m.style.stamp) s.stamp(cx, cy, radius, stable(m, "tilt", 0, 20) - 10);
}

/** 납부한 금액: 카드로 냈으면 카드 칸, 현금이면 현금 칸에만 금액이 찍힌다 */
export function paidSplit(m: DocModel, paid: number): { card: number; cash: number } {
  return m.visit.paidBy === "card" ? { card: paid, cash: 0 } : { card: 0, cash: paid };
}
