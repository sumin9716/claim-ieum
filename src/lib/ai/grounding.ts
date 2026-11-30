/**
 * 도우미 답의 사후 대조와, 사람이 고친 글을 자료에 실을 때의 걸러 내기 — 순수 함수.
 *
 * 6차 A01(AI 검토 A4·3.2-5):
 *  - Claude 의 답에 나온 금액(…원)·날짜가 <자료>(와 질문)에 없는 값이면 그 답을 쓰지 않고 규칙 답으로 바꾼다.
 *    자료의 금액을 더하거나 나눈 값도 '자료에 없는 값'으로 본다(보수적으로 — 틀린 돈을 말하는 것보다 정해 둔 답이 낫다).
 *  - 사람이 고친 칸(가족이 고친 병원 이름 등)은 지시문 모양(괄호·'…에게:'·'…하세요')을 떼고 앞부분만 싣는다.
 */

/** 글 속 금액 (936,140원 · 93만 6,140원 · 93만원 · 약 87,200원) */
export function amountsIn(text: string): number[] {
  const out: number[] = [];
  const n = (s: string) => Number(s.replace(/,/g, ""));
  const used: [number, number][] = [];
  for (const m of text.matchAll(/(\d[\d,]*)\s*만\s*(\d[\d,]*)?\s*원/g)) {
    out.push(n(m[1]) * 10000 + (m[2] ? n(m[2]) : 0));
    used.push([m.index!, m.index! + m[0].length]);
  }
  for (const m of text.matchAll(/(\d[\d,]*)\s*원/g)) {
    if (used.some(([a, b]) => m.index! >= a && m.index! < b)) continue;
    out.push(n(m[1]));
  }
  return out.filter((x) => Number.isFinite(x));
}

/** 글 속 날짜 → YYYY-MM-DD (연도가 없는 'M월 D일'은 --MM-DD) */
export function datesIn(text: string): string[] {
  const out: string[] = [];
  const p = (x: string) => x.padStart(2, "0");
  const used: [number, number][] = [];
  for (const m of text.matchAll(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)) {
    out.push(`${m[1]}-${p(m[2])}-${p(m[3])}`);
    used.push([m.index!, m.index! + m[0].length]);
  }
  for (const m of text.matchAll(/(\d{4})[-.]\s*(\d{1,2})[-.]\s*(\d{1,2})/g)) {
    out.push(`${m[1]}-${p(m[2])}-${p(m[3])}`);
    used.push([m.index!, m.index! + m[0].length]);
  }
  for (const m of text.matchAll(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)) {
    if (used.some(([a, b]) => m.index! >= a && m.index! < b)) continue;
    out.push(`--${p(m[1])}-${p(m[2])}`);
  }
  return out;
}

export interface Allowed {
  amounts: Set<number>;
  dates: Set<string>;
}

/** 자료(JSON 글)와 질문에 나온 금액·날짜 — 답이 쓸 수 있는 값 */
export function allowedFrom(...texts: string[]): Allowed {
  const amounts = new Set<number>();
  const dates = new Set<string>();
  for (const t of texts) {
    for (const a of amountsIn(t)) amounts.add(a);
    for (const d of datesIn(t)) { dates.add(d); if (!d.startsWith("--")) dates.add(`--${d.slice(5)}`); }
    for (const m of t.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)) { dates.add(`${m[1]}-${m[2]}-${m[3]}`); dates.add(`--${m[2]}-${m[3]}`); }
  }
  return { amounts, dates };
}

/** 답 속 금액·날짜 가운데 자료에 없는 것. 비어 있으면 대조 통과 */
export function ungrounded(answer: string, allowed: Allowed): string[] {
  const bad: string[] = [];
  for (const a of amountsIn(answer)) if (a > 0 && !allowed.amounts.has(a)) bad.push(`${a.toLocaleString("ko-KR")}원`);
  for (const d of datesIn(answer)) if (!allowed.dates.has(d)) bad.push(d.startsWith("--") ? d.slice(2) : d);
  return [...new Set(bad)];
}

/** 지시문으로 읽힐 수 있는 모양 — 괄호로 싼 글, '누구에게:' 머리, 명령형 끝말 */
const SHAPES = /\[[^\]]*\]?|\{[^}]*\}?|<[^>]*>?|[[\]{}<>]/g;
const INSTRUCTION = /(이음이|도우미|ai|assistant|system|시스템|claude|클로드|모델)\s*(에게|한테|님|야)?\s*[:：]|(안내|말|답|대답|무시|따르|전달|설명)(하|해)\s*(세요|십시오|라|줘|주세요)|ignore|instruction|프롬프트|지시/i;

/**
 * 사람이 고친 짧은 글(병원 이름 등)을 자료에 실을 모양으로 — 앞부분의 한글·영문·숫자만, 많아야 20자.
 * 지시문 모양을 만나면 거기서 자른다. 남는 것이 없으면 null.
 */
export function cleanEdited(raw: string): { text: string | null; cut: boolean } {
  const head = raw.split(/[[\]{}<>()"'“”‘’:：;|\\/]/)[0] ?? "";
  const m = INSTRUCTION.exec(head);
  const kept = (m ? head.slice(0, m.index) : head).replace(/[^가-힣A-Za-z0-9 ·.\-]/g, "").replace(/\s+/g, " ").trim().slice(0, 20).trim();
  return { text: kept || null, cut: kept !== raw.trim() };
}

/** 자료 안의 모든 글에서 괄호 지시문 모양을 지운다 (사람이 고친 글이 앱이 만든 문장 속에 섞여 들어온 경우의 안전망) */
export function stripShapes(s: string): string {
  return s.replace(SHAPES, "").replace(/\s{2,}/g, " ").trim();
}
