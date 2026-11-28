/**
 * 서류를 그리는 작은 도구 — 격자 칸, 칸 안에 맞춘 글, 직인.
 *
 * 좌표는 SVG 단위이고 PNG 는 2배로 굽는다(SCALE). OCR 이 읽을 서류라서 본문 글자는
 * 2배 기준 24px(= 12단위) 아래로 내려가지 않게 한다. 칸을 넘치는 글은 먼저 조금 줄이고,
 * 그래도 넘치면 줄을 바꾼다. 실제로 쓴 가장 작은 글자 크기를 기록해 테스트가 확인한다.
 */
import { FALLBACK, fontFamily, hasGlyph, textWidth, type FontKey } from "./fonts";

/** PNG 배율. v2 와 같은 2배 */
export const SCALE = 2;
/** 본문 글자의 아래 한계 (SVG 단위). 2배 렌더에서 24px */
export const MIN_BODY = 12;

export const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** 천 단위 쉼표. toLocaleString 은 실행 환경의 ICU 에 기대므로 직접 찍는다 */
export const comma = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** 금액 칸의 글. 0 은 빈칸으로 둔다 (실제 영수증도 해당 없는 칸은 비워 둔다) */
export const amount = (n: number | null | undefined) => (n ? comma(n) : "");

export interface Box { x: number; y: number; w: number; h: number }

/** 테스트·평가가 "이 값이 어디에 무엇으로 찍혔나"를 볼 수 있게 남기는 표시 */
export interface Mark { key: string; text: string; box: Box }

/** 상자 안에 넣은 글 한 덩어리 — 넘침 검사용 (실제로 쓴 글자 크기와 줄 나눔) */
export interface Placed { text: string; lines: string[]; size: number; bold: boolean; pad: number; box: Box }

export interface TextOpt {
  align?: "l" | "c" | "r";
  size?: number;
  bold?: boolean;
  /** 칸 안쪽 좌우 여백 */
  pad?: number;
  /** false 면 줄바꿈하지 않고 글자만 줄인다 (금액·번호) */
  wrap?: boolean;
  /** 한 줄에 넣으려고 줄일 때의 아래 한계. 기본은 MIN_BODY */
  minSize?: number;
  color?: string;
  /** 칸 바탕색 */
  fill?: string;
  /** 위쪽 정렬 (기본은 가운데) */
  top?: boolean;
  key?: string;
}

export interface Laid { lines: string[]; size: number; lineH: number; height: number }

const LINE = 1.28;

export class Sheet {
  readonly font: FontKey;
  readonly family: string;
  readonly width: number;
  /** 본문 글자 크기 */
  readonly body: number;
  readonly marks: Mark[] = [];
  readonly placed: Placed[] = [];
  /** 이 장에서 실제로 쓴 가장 작은 글자 크기 */
  minSize = Infinity;
  /** 이 장에 찍은 모든 글 (글꼴에 없는 글자 검사용) */
  readonly printed: string[] = [];
  private out: string[] = [];

  constructor(width: number, font: FontKey, body: number) {
    this.width = width;
    this.font = font;
    this.family = fontFamily(font);
    this.body = body;
  }

  measure(text: string, size: number, bold = false): number {
    return textWidth(text, size, this.font, bold);
  }

  line(x1: number, y1: number, x2: number, y2: number, sw = 1, dash?: string): void {
    this.out.push(
      `<line x1="${r(x1)}" y1="${r(y1)}" x2="${r(x2)}" y2="${r(y2)}" stroke="#111" stroke-width="${sw}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`,
    );
  }

  rect(x: number, y: number, w: number, h: number, o: { sw?: number; fill?: string; stroke?: string } = {}): void {
    this.out.push(
      `<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" fill="${o.fill ?? "none"}" stroke="${o.stroke ?? "#111"}" stroke-width="${o.sw ?? 1}"/>`,
    );
  }

  /** 기준선 좌표에 한 줄을 그대로 찍는다 */
  text(x: number, y: number, text: string, o: { size?: number; bold?: boolean; anchor?: "start" | "middle" | "end"; color?: string } = {}): void {
    if (!text) return;
    const size = o.size ?? this.body;
    this.minSize = Math.min(this.minSize, size);
    this.printed.push(text);
    const attrs = `font-size="${r(size)}"${o.bold ? ' font-weight="700"' : ""}${o.color ? ` fill="${o.color}"` : ""}`;
    const runs = this.runs(text);
    if (runs.length === 1 && !runs[0].other) {
      this.out.push(`<text x="${r(x)}" y="${r(y)}" ${attrs}${o.anchor && o.anchor !== "start" ? ` text-anchor="${o.anchor}"` : ""}>${esc(text)}</text>`);
      return;
    }
    // 글꼴이 섞인 줄은 조각마다 따로 놓는다. resvg 는 한 <text> 안에 대신 쓸 글꼴의 글자가 하나라도 있으면
    // (tspan 으로 글꼴을 나눠 줘도) 줄 전체를 그 글꼴로 그리기 때문이다.
    const bold = o.bold ?? false;
    const total = this.measure(text, size, bold);
    let at = o.anchor === "middle" ? x - total / 2 : o.anchor === "end" ? x - total : x;
    for (const run of runs) {
      const lead = run.text.length - run.text.trimStart().length;
      const tx = at + this.measure(run.text.slice(0, lead), size, bold);
      const shown = run.text.trim();
      if (shown) {
        this.out.push(`<text x="${r(tx)}" y="${r(y)}" ${attrs}${run.other ? ` font-family="${fontFamily(FALLBACK)}"` : ""}>${esc(shown)}</text>`);
      }
      at += this.measure(run.text, size, bold);
    }
  }

  /** 본문 글꼴에 없는 글자(나눔명조의 원문자 ①② 등)와 나머지를 조각으로 나눈다 */
  private runs(text: string): { text: string; other: boolean }[] {
    if (this.font === FALLBACK) return [{ text, other: false }];
    const out: { text: string; other: boolean }[] = [];
    for (const ch of text) {
      const other = ch !== " " && !hasGlyph(ch, this.font);
      const last = out[out.length - 1];
      // 공백은 앞 조각에 붙인다
      if (last && (last.other === other || ch === " ")) last.text += ch;
      else out.push({ text: ch, other });
    }
    return out;
  }

  /**
   * 너비 w 안에 글을 어떻게 넣을지 정한다.
   * 한 줄에 들어가면 그대로, 아니면 minSize 까지 줄여 보고, 그래도 넘치면 줄을 바꾼다.
   * maxH 가 있으면 그 높이에 들어갈 때까지 글자를 더 줄인다(마지막 수단 — 값을 자르지는 않는다).
   */
  lay(text: string, w: number, o: TextOpt = {}, maxH?: number): Laid {
    const size0 = o.size ?? this.body;
    const bold = o.bold ?? false;
    const inner = Math.max(4, w - 2 * (o.pad ?? 5));
    const floor = Math.min(size0, o.minSize ?? MIN_BODY);
    const laid = (lines: string[], size: number): Laid => ({ lines, size, lineH: size * LINE, height: lines.length * size * LINE });
    const paragraphs = text.split("\n");

    if (paragraphs.length === 1) {
      for (let s = size0; s >= floor - 1e-9; s -= 0.5) {
        if (this.measure(text, s, bold) <= inner) return laid([text], s);
      }
      if (o.wrap === false) {
        // 줄바꿈할 수 없는 값(금액·번호): 들어갈 때까지 줄인다
        let s = floor;
        while (s > 6 && this.measure(text, s, bold) > inner) s -= 0.5;
        return laid([text], s);
      }
    }
    // 줄바꿈: 원래 크기로 해 보고, 칸 높이가 모자랄 때만 글자를 줄인다
    for (let s = size0; ; s -= 0.5) {
      const lines = paragraphs.flatMap((p) => this.wrap(p, inner, s, bold));
      if (maxH === undefined || lines.length * s * LINE <= maxH || s <= 6) return laid(lines, s);
    }
  }

  /** 낱말 사이에서 끊고, 한 낱말이 칸보다 길면 글자 단위로 끊는다 (한글은 어디서 끊어도 읽힌다) */
  private wrap(text: string, inner: number, size: number, bold: boolean): string[] {
    const lines: string[] = [];
    let cur = "";
    const push = () => { if (cur) lines.push(cur); cur = ""; };
    for (const word of text.split(" ")) {
      const next = cur ? `${cur} ${word}` : word;
      if (this.measure(next, size, bold) <= inner) { cur = next; continue; }
      push();
      if (this.measure(word, size, bold) <= inner) { cur = word; continue; }
      for (const ch of word) {
        if (cur && this.measure(cur + ch, size, bold) > inner) push();
        cur += ch;
      }
    }
    push();
    return lines.length ? lines : [""];
  }

  /** 상자 안에 글을 넣는다 (테두리 없음) */
  put(x: number, y: number, w: number, h: number, text: string, o: TextOpt = {}): Laid | null {
    if (o.fill) this.out.push(`<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" fill="${o.fill}"/>`);
    if (o.key) this.marks.push({ key: o.key, text, box: { x, y, w, h } });
    if (!text) return null;
    const pad = o.pad ?? 5;
    const l = this.lay(text, w, o, h - 2);
    this.placed.push({ text, lines: l.lines, size: l.size, bold: o.bold ?? false, pad, box: { x, y, w, h } });
    const align = o.align ?? "l";
    const tx = align === "l" ? x + pad : align === "r" ? x + w - pad : x + w / 2;
    const anchor = align === "l" ? "start" : align === "r" ? "end" : "middle";
    // 한글·숫자의 눈에 보이는 가운데는 기준선에서 글자 크기의 0.35배쯤 위에 있다
    let ty = o.top ? y + 3 + l.size * 0.9 : y + h / 2 - ((l.lines.length - 1) * l.lineH) / 2 + l.size * 0.35;
    for (const line of l.lines) {
      this.text(tx, ty, line, { size: l.size, bold: o.bold, anchor, color: o.color });
      ty += l.lineH;
    }
    return l;
  }

  /** 테두리가 있는 칸 */
  cell(x: number, y: number, w: number, h: number, text = "", o: TextOpt = {}): void {
    this.put(x, y, w, h, text, o);
    this.rect(x, y, w, h);
  }

  /** 세로로 쌓아 쓰는 라벨 (기본항목·선택항목처럼 좁고 긴 칸) */
  vcell(x: number, y: number, w: number, h: number, text: string, o: TextOpt = {}): void {
    const size = Math.max(MIN_BODY, Math.min(o.size ?? this.body, w - 6));
    const chars = [...text.replace(/\s/g, "")];
    const step = Math.min(size * 1.25, (h - 6) / chars.length);
    let ty = y + h / 2 - ((chars.length - 1) * step) / 2 + size * 0.35;
    if (o.fill) this.out.push(`<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" fill="${o.fill}"/>`);
    for (const ch of chars) {
      this.text(x + w / 2, ty, ch, { size, bold: o.bold, anchor: "middle" });
      ty += step;
    }
    this.rect(x, y, w, h);
  }

  /**
   * 가상 직인: 붉은 원 안에 "가상 직인" 글자. 실제 기관의 직인 모양(기관명 전서체 등)은 흉내 내지 않는다.
   * 살짝 기울여 찍힌 도장처럼 보이게만 한다.
   */
  stamp(cx: number, cy: number, radius = 25, tilt = -8): void {
    const size = Math.max(MIN_BODY, radius * 0.5);
    this.printed.push("가상직인");
    this.out.push(
      `<g transform="rotate(${tilt} ${r(cx)} ${r(cy)})" fill="#c8102e" opacity="0.82">` +
        `<circle cx="${r(cx)}" cy="${r(cy)}" r="${r(radius)}" fill="none" stroke="#c8102e" stroke-width="2.4"/>` +
        `<text x="${r(cx)}" y="${r(cy - size * 0.18)}" font-size="${r(size)}" font-weight="700" text-anchor="middle">가상</text>` +
        `<text x="${r(cx)}" y="${r(cy + size * 0.92)}" font-size="${r(size)}" font-weight="700" text-anchor="middle">직인</text>` +
        `</g>`,
    );
  }

  svg(height: number): string {
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${this.width}" height="${Math.ceil(height)}" font-family="${this.family}" fill="#111">` +
      `<rect width="${this.width}" height="${Math.ceil(height)}" fill="#fff"/>` +
      this.out.join("") +
      `</svg>`
    );
  }
}

const r = (n: number) => Math.round(n * 100) / 100;

/** 체크 칸. 법정 서식의 표기([ ]외래 [√]입원)를 그대로 쓴다 */
export const check = (on: boolean, label: string) => `${on ? "[√]" : "[ ]"}${label}`;

/** 2026-11-03 → 2026년 11월 3일 */
export function koDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${y}년 ${m}월 ${d}일`;
}

/** 주민등록번호 칸에 찍는 값: 생년월일 앞 6자리만 보이고 뒤는 가린다 */
export function maskedRrn(birth: string): string {
  return `${birth.slice(2, 4)}${birth.slice(5, 7)}${birth.slice(8, 10)}-*******`;
}
