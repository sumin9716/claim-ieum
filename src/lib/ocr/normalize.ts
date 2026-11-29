/**
 * 값 정규화 — OCR 이 읽은 글자를 금액·날짜·번호로 바꾼다. 모양이 맞지 않으면 null (억지로 맞추지 않는다).
 */

/** 숫자 자리에 흔히 섞여 나오는 글자를 숫자로 (숫자가 와야 하는 값에만 쓴다) */
export function digitFix(s: string): string {
  return s
    .replace(/[oOㅇ○]/g, "0")
    .replace(/[lI|ㅣ!]/g, "1")
    .replace(/[sS]/g, "5")
    .replace(/B/g, "8")
    .replace(/[‐‑‒–—―ㅡ~_]/g, "-");
}

export interface Money {
  value: number;
  /** 천 단위 묶음(쉼표)까지 온전한 모양이었는가. 아니면 자리가 빠지거나 덧붙었을 수 있다 */
  clean: boolean;
  /** 값을 만든 숫자 글자 (검산 교정에서 OCR 글자와 견준다) */
  digits: string;
}

/**
 * 금액. 쉼표·마침표·작은따옴표·공백이 천 단위 구분으로 섞여 나오는 것을 정리한다.
 * - "15,800 원", "15.800", "15 800", "15800" → 15800
 * - 금액 뒤의 '원' 이 8 로 읽혀 붙는 일이 있다("15,800 원" → "15,800 8"). 공백 뒤에 숫자 한 자리만 따라오면 금액에 붙이지 않는다.
 * - 쉼표 뒤 묶음이 네 자리면("15,8008") 끝자리는 덧붙은 글자로 보고 떼되 clean = false 로 표시한다.
 * 숫자가 아닌 글자가 섞여 있으면 null.
 */
export function parseMoney(text: string): Money | null {
  // 글자를 숫자로 바꿔 읽는 것은 진짜 숫자가 둘 이상 있을 때만 한다 — 'lo', 'SO' 같은 잡음이 금액이 되면 안 된다
  let t = text.trim();
  if ((t.match(/\d/g) ?? []).length >= 2) t = t.replace(/[oO○]/g, "0").replace(/[lI|]/g, "1");
  t = t.replace(/^[₩\\\s]+/, "");
  // 끝의 '원' 과 마침표·쉼표 찌꺼기
  t = t.replace(/\s*원\s*$/, "").replace(/[\s.,'’`:;]+$/, "").replace(/^[\s.,'’`:;]+/, "");
  if (!t) return null;
  // 공백 뒤 한 자리 숫자('원' 의 오독)는 버린다. 앞부분이 천 단위 묶음으로 끝났을 때만
  const tail = /^(.*\d{3})\s+\d$/.exec(t);
  let clean = true;
  if (tail && /[,.'’ ]\d{3}$/.test(tail[1])) { t = tail[1]; clean = false; }
  if (!/^\d[\d,.'’ ]*$/.test(t)) return null;
  const groups = t.split(/[,.'’ ]+/).filter(Boolean);
  if (groups.length === 1) {
    const digits = groups[0].replace(/^0+(?=\d)/, "");
    // 쉼표 없이 네 자리 이상이면 쉼표가 빠진 것 — 값은 같다
    if (digits.length > 10) return null;
    return { value: Number(digits), clean: true, digits };
  }
  // 쉼표가 하나 빠지면 묶음이 길어진다("1542,790"). 값은 같으므로 받되 온전한 모양은 아니다.
  // 3의 배수가 아닌 묶음이 가운데 있으면 자리가 빠지거나 덧붙은 것이라 받지 않는다
  if (groups[0].length > 3) clean = false;
  for (let i = 1; i < groups.length; i++) {
    const last = i === groups.length - 1;
    if (groups[i].length === 3) continue;
    if (groups[i].length === 6 || groups[i].length === 9) { clean = false; continue; }
    if (last && groups[i].length === 4) { groups[i] = groups[i].slice(0, 3); clean = false; continue; }
    return null;
  }
  const digits = groups.join("").replace(/^0+(?=\d)/, "");
  if (digits.length > 10) return null;
  return { value: Number(digits), clean, digits };
}

const pad2 = (n: number) => String(n).padStart(2, "0");

function validDate(y: number, m: number, d: number): string | null {
  if (y < 1990 || y > 2099 || m < 1 || m > 12 || d < 1) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > last) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

/**
 * 글 안의 날짜를 모두 찾아 YYYY-MM-DD 로. "2026-11-03", "2026.11.03", "2026. 11. 3.", "2026년 11월 3일", "20261103" 을 읽는다.
 * 달력에 없는 날짜(13월, 2월 30일)는 버린다.
 */
export function parseDates(text: string): string[] {
  return dateShapes(text).map((d) => d.date).filter((d): d is string => d !== null);
}

/**
 * 글 안의 '날짜 모양'을 모두 찾는다. date 는 달력에 있는 날짜면 YYYY-MM-DD, 없으면(13월, 2월 30일) null.
 * 모양은 있는데 달력에 없는 날짜는 한 글자가 잘못 읽힌 것일 수 있다 — 버렸다는 사실을 부르는 쪽이 알 수 있게 남긴다.
 */
function dateShapes(text: string): { date: string | null }[] {
  const t = digitFix(text);
  const out: { date: string | null }[] = [];
  // 셋째 갈래: 날짜와 시각이 붙어 읽힌 것 ("2026-09-2117:29:53")
  const re = /(?<!\d)((?:19|20)\d{2})\s*(?:[-./,]|년)\s*(\d{1,2})\s*(?:[-./,]|월)\s*(\d{1,2})(?!\d)|(?<!\d)((?:19|20)\d{2})(\d{2})(\d{2})(?!\d)|(?<!\d)((?:19|20)\d{2})[-./](\d{2})[-./](\d{2})(?=\d{1,2}:\d{2})/g;
  for (const m of t.matchAll(re)) {
    const d = m[1] ? validDate(Number(m[1]), Number(m[2]), Number(m[3]))
      : m[4] ? validDate(Number(m[4]), Number(m[5]), Number(m[6]))
      : validDate(Number(m[7]), Number(m[8]), Number(m[9]));
    out.push({ date: d });
  }
  return out;
}

export const parseDate = (text: string): string | null => parseDates(text)[0] ?? null;

/**
 * 기간 "2026-11-03 부터 2026-11-07 까지" → [시작, 종료]. 날짜가 하나뿐이면 그날 하루.
 * 날짜 모양이 둘 이상인데 달력에 있는 날짜가 하나만 남으면(끝 날짜 "2026-83-28" 처럼 한 글자가 잘못 읽힘) null —
 * 남은 하나로 '하루짜리 기간'을 만들면 퇴원일이 입원일로 바뀐 채 통과한다. null 이면 다시 읽기로 넘어간다.
 */
export function parsePeriod(text: string): [string, string] | null {
  const shapes = dateShapes(text);
  const ds = shapes.map((d) => d.date).filter((d): d is string => d !== null);
  if (!ds.length) return null;
  if (shapes.length >= 2 && ds.length < 2) return null;
  if (ds.length < 2) {
    // 끝 날짜가 다음 줄로 넘어가 이 줄에는 앞부분만 있다 ("2026-02-24 부터 2026-") — 하루짜리로 읽으면 퇴원일을 잃는다.
    // '부터' 가 있거나 끝에 연도 조각이 매달려 있으면 이 글만으로는 기간이 아니다(두 줄을 이은 후보가 따로 있다)
    if (/부\s*터/.test(text) || /(?:^|\D)(?:19|20)\d{2}\s*(?:[-./,]|년)?\s*$/.test(digitFix(text))) return null;
  }
  return [ds[0], ds[1] ?? ds[0]];
}

/** 숫자만 남긴 값이 정해진 자릿수일 때만 받는다 */
export function parseDigits(text: string, min: number, max = min): string | null {
  const d = digitFix(text).replace(/[\s\-.,]/g, "");
  return new RegExp(`^\\d{${min},${max}}$`).test(d) ? d : null;
}

/** 영수증번호 "연월-일련번호" (예: 202509-51103) */
export function parseReceiptNo(text: string): string | null {
  const t = digitFix(text).replace(/\s/g, "");
  const m = /(?<!\d)((?:19|20)\d{2}(?:0[1-9]|1[0-2]))-?(\d{5})(?!\d)/.exec(t);
  return m ? `${m[1]}-${m[2]}` : null;
}

/** 사업자등록번호 000-00-00000 */
export function parseBizNo(text: string): string | null {
  const d = parseDigits(text, 10);
  return d ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : null;
}

/**
 * 처방전 교부번호. 서식에는 "제 20260104-00012 호" 처럼 찍힌다.
 * 병원 시스템이 번호 자체에 '제…호'를 넣어 두면("20260104-제00012호") 그 모양을 살린다.
 */
export function parseRxNo(text: string): string | null {
  const t = text.replace(/\s/g, "");
  const m = /(?<!\d)((?:19|20)\d{6})[-‐‑‒–—―ㅡ~_.]?(제?)(\d{5})(호?)(호?)(?!\d)/.exec(digitFixKeepHangul(t));
  if (!m) return null;
  if (!validDate(Number(m[1].slice(0, 4)), Number(m[1].slice(4, 6)), Number(m[1].slice(6, 8)))) return null;
  // 번호 안에 '제' 가 또 있거나 '호' 가 두 번 나오면 번호 자체에 제…호 가 들어 있는 것
  const inner = m[2] === "제" || (m[4] === "호" && m[5] === "호");
  return inner ? `${m[1]}-제${m[3]}호` : `${m[1]}-${m[3]}`;
}

function digitFixKeepHangul(s: string): string {
  return s.replace(/[oO○]/g, "0").replace(/[lI|!]/g, "1");
}

/**
 * 질병분류기호 (KCD): 영문 한 글자 + 숫자 두 자리 + (마침표 + 한두 자리). 예: I10, M17.0, S72.00
 *
 * 형식을 엄격히 본다 — 틀린 기호가 통과하는 것보다 못 읽는 편이 낫다(못 읽으면 다시 읽거나 사람이 본다).
 *  - 첫 글자는 영문이어야 한다. 숫자로 읽힌 첫 글자(1·0·5·8)를 영문(I·O·S·B)으로 바꾸지 않는다:
 *    'M17.9' 가 '14179' 로 읽힌 것을 'I41.79' 로 만들어 받은 일이 있었다(알려진 문제 K1). 숫자만 읽힌 것에서 영문자를 지어내지 않는다.
 *    (예외: '$' 와 ']' 는 숫자가 아니라 S·J 의 흔한 오독이라 S·J 로 본다 — 깨끗한 처방전에서도 J18.9 가 ']18.9' 로 읽혔다.
    이렇게 바꾼 값은 isLooseKcd 가 '의심스러운 모양'으로 알려, 다른 모델로 같은 값이 나와야만 믿는다.)
 *  - 소수 두 자리(S72.00)는 마침표가 읽혔을 때만 받는다. 마침표 없이 숫자가 넷 이어지면('I4179') 어디서 끊을지 모른다.
 *    마침표 없이 숫자 셋('M179')은 소수 한 자리로 보되, 마침표가 빠진 것이라 isLooseKcd 로 '의심스러운 모양'임을 알린다.
 */
export function parseKcd(text: string): string | null {
  // 첫 글자 S 는 $ 로, 가운뎃점·쉼표는 마침표로 읽히는 일이 있다
  const t = text.replace(/\s/g, "").replace(/[,·]/g, ".").replace(/^\$/, "S").replace(/^\]/, "J");
  const m = /^([A-Za-z])([0-9OoIlSB|!]{2})(?:(\.)([0-9OoIlSB|!]{1,2})|([0-9OoIlSB|!]))?$/.exec(t);
  if (!m) return null;
  const letter = m[1].toUpperCase();
  const num = (s: string) => s.toUpperCase().replace(/O/g, "0").replace(/[IL|!]/g, "1").replace(/S/g, "5").replace(/B/g, "8");
  const tail = m[4] ?? m[5];
  const out = letter + num(m[2]) + (tail ? `.${num(tail)}` : "");
  return /^[A-Z]\d{2}(\.\d{1,2})?$/.test(out) ? out : null;
}

/**
 * 읽은 글자가 질병분류기호의 모양에서 조금 벗어났는가 — 숫자 자리에 영문(O·I·l·S·B)이 섞였거나, 마침표가 빠졌거나, 첫 글자가 '$'.
 * parseKcd 가 받아들여도 이런 값은 그 칸을 다른 설정으로 다시 읽어 같은 값이 나올 때만 믿는다.
 */
export function isLooseKcd(raw: string): boolean {
  const t = raw.replace(/\s/g, "").replace(/[,·]/g, ".");
  if (/^[$\]]/.test(t)) return true;
  // 첫 글자가 소문자면(l → I 인지 L 인지) 모양이 흔들린 것이다
  const m = /^[A-Z](.*)$/.exec(t);
  if (!m) return true;
  if (/[^0-9.]/.test(m[1])) return true;
  return !/^\d{2}(\.\d{1,2})?$/.test(m[1]);
}

/** 사람 이름: 한글 2~5자. 가려진 표기(홍*동)는 읽을 수 없는 것으로 본다 */
export function parseName(text: string): string | null {
  const t = text.replace(/\s/g, "");
  return /^[가-힣]{2,5}$/.test(t) ? t : null;
}

/** 작은 정수 (횟수·일수). "30일" 처럼 단위가 붙어도 된다 */
export function parseCount(text: string): number | null {
  const m = /^(\d{1,3})\s*(?:일|회|정)?$/.exec(digitFix(text.trim()));
  return m ? Number(m[1]) : null;
}
