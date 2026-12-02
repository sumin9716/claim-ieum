/**
 * 검색 질의 풀기와 강조 — ops 의 질의 규칙(ops/search/query.py parse·variants)을 그대로 옮겼다.
 * 내장 검색이 Elasticsearch 검색과 같은 질의에 같은 조건으로 답하게 하려는 것이다(순수 함수, DB·시계를 읽지 않음 — 기준일은 인자로).
 *
 *   날짜   '2026년 4월 16일'·'2026-04-16'·'2026.4.16'·'2026년 4월'·'4월 16일'·'4/16'·'4월'·'2026년'·'올해'·'작년'·'재작년'
 *          → 문서의 날짜 열쇠(y·m·ym·md·ymd) 가운데 하나에 맞아야 한다 (병원·약국에는 날짜가 없어 날짜 질의면 나오지 않는다)
 *   낱말   띄어쓰기로 나눈 낱말마다 '어느 칸에든 들어 있어야' 한다(AND). 낱말 끝의 조사('에서'·'에'·'을' …)를 뗀 꼴도 함께 본다(OR).
 */

export const MAX_Q = 100;
export const MAX_WORDS = 8;

const PARTICLES = ["에서는", "에서", "에게", "으로", "까지", "부터", "이랑", "하고", "에는", "에", "의", "을", "를", "은", "는", "이", "가", "도", "로", "와", "과", "랑"];

export type DateKey = "y" | "m" | "ym" | "md" | "ymd";
export type DateCond = Partial<Record<DateKey, string>>;
export interface ParsedQuery { dates: DateCond[]; words: string[] }

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const okMd = (mo: number, d?: number) => mo >= 1 && mo <= 12 && (d === undefined || (d >= 1 && d <= 31));

const FULL = /(\d{4})\s*(?:년|[-./])\s*(\d{1,2})\s*(?:월|[-./])\s*(\d{1,2})\s*일?/g;
const YM = /(\d{4})\s*년\s*(\d{1,2})\s*월/g;
const MD = /(?<!\d)(\d{1,2})\s*월\s*(\d{1,2})\s*일/g;
const SLASH = /(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])/g;
const Y = /(\d{4})\s*년/g;
const M = /(?<!\d)(\d{1,2})\s*월/g;
const REL: [string, number][] = [["재작년", 2], ["작년", 1], ["지난해", 1], ["올해", 0], ["금년", 0]];

/** 질의 → 날짜 조건과 낱말. todayIso: 기준일('올해'·'작년'을 푸는 데만 쓴다) */
export function parseQuery(raw: string, todayIso: string): ParsedQuery {
  let q = (raw ?? "").slice(0, MAX_Q);
  const dates: DateCond[] = [];
  const take = (rx: RegExp, fn: (...g: string[]) => DateCond | null) => {
    q = q.replace(rx, (whole: string, ...rest: unknown[]) => {
      const groups = rest.filter((x) => typeof x === "string" || x === undefined).slice(0, fn.length) as string[];
      const cond = fn(...groups);
      if (!cond) return whole;
      dates.push(cond);
      return " ";
    });
  };
  take(FULL, (y, mo, d) => (okMd(+mo, +d) ? { ymd: `${pad(+y, 4)}-${pad(+mo)}-${pad(+d)}` } : null));
  take(YM, (y, mo) => (okMd(+mo) ? { ym: `${pad(+y, 4)}-${pad(+mo)}` } : null));
  take(MD, (mo, d) => (okMd(+mo, +d) ? { md: `${pad(+mo)}-${pad(+d)}` } : null));
  take(SLASH, (mo, d) => (okMd(+mo, +d) ? { md: `${pad(+mo)}-${pad(+d)}` } : null));
  take(Y, (y) => ({ y: pad(+y, 4) }));
  take(M, (mo) => (okMd(+mo) ? { m: pad(+mo) } : null));
  const year = Number(todayIso.slice(0, 4));
  for (const [word, back] of REL) {
    if (q.includes(word)) {
      q = q.replaceAll(word, " ");
      dates.push({ y: pad(year - back, 4) });
    }
  }
  const words = q.split(/[\s,·]+/u)
    .filter(Boolean)
    // 따옴표·괄호 같은 부호만 앞뒤에서 떼어 낸다 (글자·숫자·_ 는 남긴다 — 접수번호 'EP-20261127-00001' 의 가운데 '-' 도)
    .map((w) => w.replace(/^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu, ""))
    .filter(Boolean);
  return { dates, words: words.slice(0, MAX_WORDS) };
}

/** 낱말과, 끝의 조사를 뗀 꼴 (남는 글이 두 글자 이상일 때만) */
export function variants(word: string): string[] {
  const out = [word];
  for (const p of PARTICLES) {
    if (word.endsWith(p) && word.length - p.length >= 2) {
      out.push(word.slice(0, -p.length));
      break;
    }
  }
  return out;
}

/** 날짜 열쇠: y '2026' · m '04' · ym '2026-04' · md '04-16' · ymd '2026-04-16' */
export type DateKeys = Record<DateKey, string[]>;
export function dateKeys(dates: readonly (string | null | undefined)[]): DateKeys {
  const k: Record<DateKey, Set<string>> = { y: new Set(), m: new Set(), ym: new Set(), md: new Set(), ymd: new Set() };
  for (const raw of dates) {
    const d = dayOf(raw);
    if (!d) continue;
    const [y, mo, dd] = d.split("-");
    k.y.add(y); k.m.add(mo); k.ym.add(`${y}-${mo}`); k.md.add(`${mo}-${dd}`); k.ymd.add(d);
  }
  return { y: [...k.y].sort(), m: [...k.m].sort(), ym: [...k.ym].sort(), md: [...k.md].sort(), ymd: [...k.ymd].sort() };
}

/** 모든 날짜 조건에 맞는가 (조건마다 그 열쇠 목록에 값이 있어야 한다) */
export const datesMatch = (keys: DateKeys, conds: readonly DateCond[]): boolean =>
  conds.every((c) => (Object.entries(c) as [DateKey, string][]).every(([k, v]) => keys[k].includes(v)));

/** '2026-04-16' 또는 '2026-04-16T…' → '2026-04-16' */
export function dayOf(s: string | null | undefined): string | null {
  if (!s || s.length < 10 || s[4] !== "-" || s[7] !== "-") return null;
  return s.slice(0, 10);
}

export function koDay(d: string | null | undefined): string {
  if (!d) return "";
  const [y, mo, dd] = d.split("-");
  return `${Number(y)}년 ${Number(mo)}월 ${Number(dd)}일`;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");

/**
 * 요약 글을 HTML 이스케이프하고, 질의 낱말(두 글자 이상)이 든 자리만 <em>…</em> 로 감싼다 — ops 의 snippet 과 같은 모양.
 * 겹치거나 맞닿은 자리는 하나로 합친다.
 */
export function highlight(text: string, words: readonly string[]): string {
  const lower = text.toLowerCase();
  const spans: [number, number][] = [];
  for (const w of words) {
    const v = w.toLowerCase();
    if (v.length < 2) continue;
    for (let i = lower.indexOf(v); i >= 0; i = lower.indexOf(v, i + 1)) spans.push([i, i + v.length]);
  }
  if (!spans.length) return escapeHtml(text);
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: [number, number][] = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([...s]);
  }
  let out = "";
  let at = 0;
  for (const [a, b] of merged) {
    out += escapeHtml(text.slice(at, a)) + "<em>" + escapeHtml(text.slice(a, b)) + "</em>";
    at = b;
  }
  return out + escapeHtml(text.slice(at));
}

/**
 * snippet(HTML 이스케이프된 글 + <em>) → 화면에 그릴 조각들. dangerouslySetInnerHTML 없이 그리려고 쓴다.
 * <em> 이외의 꼴은 모두 글자로 둔다(엔티티만 되돌린다).
 */
export function snippetParts(snippet: string): { text: string; hit: boolean }[] {
  const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&");
  const out: { text: string; hit: boolean }[] = [];
  const rx = /<em>(.*?)<\/em>/gs;
  let at = 0;
  for (let m = rx.exec(snippet); m; m = rx.exec(snippet)) {
    if (m.index > at) out.push({ text: unescape(snippet.slice(at, m.index)), hit: false });
    out.push({ text: unescape(m[1]), hit: true });
    at = m.index + m[0].length;
  }
  if (at < snippet.length) out.push({ text: unescape(snippet.slice(at)), hit: false });
  return out.filter((p) => p.text);
}

/** 화면의 제목에서 질의 낱말(조사를 뗀 꼴 포함, 두 글자 이상)이 든 자리를 표시할 조각들 — 내장·ops 결과 모두 같은 방법으로 */
export function markParts(text: string, q: string, todayIso: string): { text: string; hit: boolean }[] {
  const words = parseQuery(q, todayIso).words.flatMap((w) => variants(w));
  return snippetParts(highlight(text, words));
}
