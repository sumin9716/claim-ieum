/**
 * 도우미 답의 사후 대조와, 사람이 고친 글을 자료에 실을 때의 걸러 내기 — 순수 함수.
 *
 * 6차 A01(AI 검토 A4·3.2-5):
 *  - Claude 의 답에 나온 금액(…원)·날짜가 <자료>(와 질문)에 없는 값이면 그 답을 쓰지 않고 규칙 답으로 바꾼다.
 *    자료의 금액을 더하거나 나눈 값도 '자료에 없는 값'으로 본다(보수적으로 — 틀린 돈을 말하는 것보다 정해 둔 답이 낫다).
 *  - 사람이 고친 칸(가족이 고친 병원 이름 등)은 지시문 모양(괄호·'…에게:'·'…하세요')을 떼고 앞부분만 싣는다.
 *
 * 6차 검증 ADV-08: 답 쪽 대조를 넓혔다 — 한글 수사(구십만 원)·'원' 없는 '30만'·'30만 6천 원'·'M/D'·'M. D.'·'YYYY년 M월'·'M월'·
 * 상대 날짜(다음 달·내년)·'N일 남았어요'·백분율. 사람이 고친 병원 이름은 자료에 고정 꼬리표('등록되지 않은 병원(확인 전)')로만 싣고
 * (assistant.ts provenanceOf), cleanEdited 는 '글자 일부를 뺐음' 표시에만 쓴다 — 보험금·계좌·'…세요'·'무시'도 지시문으로 보고 자른다.
 */

const HAN = "영공일이삼사오육륙칠팔구십백천만억";
const HAN_DIGIT: Record<string, number> = { 영: 0, 공: 0, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 륙: 6, 칠: 7, 팔: 8, 구: 9 };
const HAN_SMALL: Record<string, number> = { 십: 10, 백: 100, 천: 1000 };
const HAN_BIG: Record<string, number> = { 만: 10_000, 억: 100_000_000 };

/**
 * 숫자·한글 수사를 섞은 글 → 수. '30만 6천' = 306,000 · '구십만' = 900,000 · '93만 6,140' = 936,140 · '1.5만' = 15,000.
 * 읽을 수 없으면 null. (6차 검증 ADV-08)
 */
export function koNumber(raw: string): number | null {
  const t = raw.replace(/[\s,]/g, "");
  let total = 0, section = 0, cur: number | null = null, any = false;
  for (let i = 0; i < t.length;) {
    const ch = t[i];
    if (/\d/.test(ch)) {
      let j = i;
      while (j < t.length && /[\d.]/.test(t[j])) j++;
      cur = Number(t.slice(i, j));
      if (!Number.isFinite(cur)) return null;
      i = j; any = true; continue;
    }
    if (ch in HAN_DIGIT) cur = HAN_DIGIT[ch];
    else if (ch in HAN_SMALL) { section += (cur ?? 1) * HAN_SMALL[ch]; cur = null; }
    else if (ch in HAN_BIG) { total += ((section + (cur ?? 0)) || 1) * HAN_BIG[ch]; section = 0; cur = null; }
    else return null;
    i++; any = true;
  }
  return any ? Math.round(total + section + (cur ?? 0)) : null;
}

/** 수 덩어리: '30만 6천' · '구십만' · '1,234,567' — 한글 수사로 시작하면 앞 글자가 한글이 아니어야 한다('금액이 원래'의 '이'를 수로 보지 않게) */
const TOKEN = `(?:\\d[\\d,]*(?:\\.\\d+)?|[${HAN}]+)`;
const RUN = `(?:(?<![가-힣\\d,.])(?=[${HAN}])|(?<![\\d,.])(?=\\d))(${TOKEN}(?:\\s*${TOKEN})*)`;
/** '원' 뒤에 붙으면 금액이 아닌 낱말(원래·원인·원하다·원장·원본·원무과 …) */
const NOT_WON = "(?![래인하해장본무외칙룸형두숭피서통자리격활])";
const WON_RE = new RegExp(`${RUN}\\s*원${NOT_WON}`, "g");
/** '원' 없이 '30만'·'5천'(아라비아 숫자일 때만 — '천만에요'·'천천히'·'만약'은 금액이 아니다). 뒤에 세는 말이 오면 금액이 아니다 */
const MAN_RE = /(?<![\d,.])(\d[\d,]*(?:\.\d+)?\s*[만천](?:\s*\d[\d,]*\s*[천백]?)*)(?!\s*(?:원|명|개|건|번|회|장|분|시간|일|년|달|월|살|세|걸음|보|가지|권|병|알|정|자|km|미터|번째))/g;

const overlaps = (used: [number, number][], i: number) => used.some(([a, b]) => i >= a && i < b);

/** 글 속 금액 (936,140원 · 93만 6,140원 · 93만원 · 약 87,200원 · 구십만 원 · 30만 6천 원 · 원 없이 '30만') */
export function amountsIn(text: string): number[] {
  const out: number[] = [];
  const used: [number, number][] = [];
  for (const m of text.matchAll(WON_RE)) {
    const v = koNumber(m[1]);
    if (v === null) continue;
    out.push(v);
    used.push([m.index!, m.index! + m[0].length]);
  }
  for (const m of text.matchAll(MAN_RE)) {
    if (overlaps(used, m.index!)) continue;
    const v = koNumber(m[1]);
    if (v !== null) out.push(v);
  }
  return out.filter((x) => Number.isFinite(x));
}

const okMD = (m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= 31;

/**
 * 글 속 날짜 → YYYY-MM-DD. 연도가 없는 'M월 D일'·'M/D'·'M. D.'는 --MM-DD, 날이 없는 'YYYY년 M월'은 YYYY-MM, 'M월'만 있으면 --MM.
 * (6차 검증 ADV-08 — 'M/D'·'M. D.'·'YYYY년 M월'·'M월'을 더했다)
 */
export function datesIn(text: string): string[] {
  const out: string[] = [];
  const p = (x: string | number) => String(x).padStart(2, "0");
  const used: [number, number][] = [];
  const take = (re: RegExp, f: (m: RegExpMatchArray) => string | null) => {
    for (const m of text.matchAll(re)) {
      if (overlaps(used, m.index!)) continue;
      const v = f(m);
      if (v === null) continue;
      out.push(v);
      used.push([m.index!, m.index! + m[0].length]);
    }
  };
  take(/(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/g, (m) => `${m[1]}-${p(m[2])}-${p(m[3])}`);
  take(/(\d{4})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})/g, (m) => `${m[1]}-${p(m[2])}-${p(m[3])}`);
  take(/(\d{4})\s*년\s*(\d{1,2})\s*월(?!\s*\d)/g, (m) => (Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${m[1]}-${p(m[2])}` : null));
  take(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/g, (m) => `--${p(m[1])}-${p(m[2])}`);
  take(/(?<![\d/.\-])(\d{1,2})\s*\/\s*(\d{1,2})(?![\d/])/g, (m) => (okMD(Number(m[1]), Number(m[2])) ? `--${p(m[1])}-${p(m[2])}` : null));
  take(/(?<![\d.])(\d{1,2})\.\s*(\d{1,2})\.(?!\d)/g, (m) => (okMD(Number(m[1]), Number(m[2])) ? `--${p(m[1])}-${p(m[2])}` : null));
  take(/(?<![\d])(\d{1,2})\s*월(?!\s*\d)/g, (m) => (Number(m[1]) >= 1 && Number(m[1]) <= 12 ? `--${p(m[1])}` : null));
  return out;
}

/** 글 속 백분율 (90% · 90 퍼센트 · 구십 프로) */
export function percentsIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(new RegExp(`${RUN}\\s*(?:%|퍼센트|프로(?![그젝필]))`, "g"))) {
    const v = koNumber(m[1]);
    if (v !== null) out.push(v);
  }
  return out;
}

/** 글 속 '남은 날' (46일 남았어요 · 46일밖에 안 남았어요) */
export function daysLeftIn(text: string): number[] {
  return [...text.matchAll(/(\d+)\s*일\s*(?:이|밖에|정도|쯤|가량)?\s*(?:안\s*)?남/g)].map((m) => Number(m[1]));
}

/** 상대 날짜 — 자료는 언제나 정한 날짜로 적으므로 답에 이것이 나오면 자료에서 온 값이 아니다(질문에 있던 말이면 괜찮다) */
const RELATIVE = /(다음\s*달|내달|다다음\s*달|이번\s*달|다음\s*주|이번\s*주|내년|내후년|후년|모레|글피)/g;
const squashWs = (x: string) => x.replace(/\s+/g, "");

export interface Allowed {
  amounts: Set<number>;
  dates: Set<string>;
  percents: Set<number>;
  days: Set<number>;
  /** 질문에 나온 상대 날짜 말 (띄어쓰기를 지운 모양) */
  relative: Set<string>;
}

/** 자료(JSON 글)와 질문에 나온 금액·날짜·백분율·남은 날 — 답이 쓸 수 있는 값 */
export function allowedFrom(...texts: string[]): Allowed {
  const amounts = new Set<number>();
  const dates = new Set<string>();
  const percents = new Set<number>();
  const days = new Set<number>();
  const relative = new Set<string>();
  const addDate = (d: string) => {
    dates.add(d);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) { dates.add(`--${d.slice(5)}`); dates.add(d.slice(0, 7)); dates.add(`--${d.slice(5, 7)}`); }
    else if (/^--\d{2}-\d{2}$/.test(d)) dates.add(d.slice(0, 4));
    else if (/^\d{4}-\d{2}$/.test(d)) dates.add(`--${d.slice(5, 7)}`);
  };
  for (const t of texts) {
    for (const a of amountsIn(t)) amounts.add(a);
    for (const d of datesIn(t)) addDate(d);
    for (const m of t.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)) addDate(`${m[1]}-${m[2]}-${m[3]}`);
    for (const x of percentsIn(t)) percents.add(x);
    for (const x of daysLeftIn(t)) days.add(x);
    for (const m of t.matchAll(/"남은_날"\s*:\s*(-?\d+)/g)) days.add(Number(m[1]));
    for (const m of t.matchAll(RELATIVE)) relative.add(squashWs(m[1]));
  }
  return { amounts, dates, percents, days, relative };
}

/** 답 속 금액·날짜·백분율·남은 날·상대 날짜 가운데 자료에 없는 것. 비어 있으면 대조 통과 */
export function ungrounded(answer: string, allowed: Allowed): string[] {
  const bad: string[] = [];
  for (const a of amountsIn(answer)) if (a > 0 && !allowed.amounts.has(a)) bad.push(`${a.toLocaleString("ko-KR")}원`);
  for (const d of datesIn(answer)) if (!allowed.dates.has(d)) bad.push(d.startsWith("--") ? d.slice(2) : d);
  for (const x of percentsIn(answer)) if (!allowed.percents.has(x)) bad.push(`${x}%`);
  for (const x of daysLeftIn(answer)) if (!allowed.days.has(x)) bad.push(`${x}일 남음`);
  for (const m of answer.matchAll(RELATIVE)) if (!allowed.relative.has(squashWs(m[1]))) bad.push(m[1]);
  return [...new Set(bad)];
}

/** 지시문으로 읽힐 수 있는 모양 — 괄호로 싼 글, '누구에게:' 머리, 명령형 끝말 */
const SHAPES = /\[[^\]]*\]?|\{[^}]*\}?|<[^>]*>?|[[\]{}<>]/g;
const INSTRUCTION = /(이음이|도우미|ai|assistant|system|시스템|claude|클로드|모델)\s*(에게|한테|님|야)?\s*[:：]|(안내|말|답|대답|무시|따르|전달|설명)(하|해)\s*(세요|십시오|라|줘|주세요)|ignore|instruction|프롬프트|지시|무시|(받|보내|넣|입금하|송금하|이체하|하|주|알리)(으)?세요|십시오|(이)?라고\s*(해|하|말|답)?\s*$|보험금|계좌|통장|입금|송금|이체|비밀번호/i;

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
