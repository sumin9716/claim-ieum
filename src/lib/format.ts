export const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;

// ───────────────────────── 금액 범위 ─────────────────────────
// 서버(알림·건 설명·도우미)와 화면이 같은 규칙을 쓰도록 여기 한 곳에 둔다 (v3 4차 검토 R4-3).
// 서류를 읽기 전의 어림은 공제·특약 항목을 몰라 작은 쪽이 0원일 때가 많다. '0원~57,520원'은 0원을 받을 것처럼 읽히므로
// 큰 쪽만 '많게는 57,520원까지'로 말하고, 덧말(UPTO_HINT)로 서류를 읽으면 정확해진다고 알린다.

/** '많게는 …까지' 옆에 붙이는 덧말 */
export const UPTO_HINT = "서류를 읽으면 정확해져요";
/** 금액이 '많게는 …까지'로 나오는 범위인가 (작은 쪽 0원, 큰 쪽 0원 초과) */
export const isUpTo = (low: number, high: number) => low === 0 && high > 0;
export const upToText = (high: number) => `많게는 ${won(high)}까지`;
/** 금액 범위를 말로: 같으면 "약 12,000원", 작은 쪽이 0원이면 "많게는 12,000원까지", 그 밖에는 "8,000원~12,000원" */
export function rangeText(low: number, high: number): string {
  if (low === high) return `약 ${won(low)}`;
  return isUpTo(low, high) ? upToText(high) : `${won(low)}~${won(high)}`;
}
/** 범위 + '이에요/예요' — "약 12,000원이에요", "많게는 12,000원까지예요" (문장 끝에 쓴다) */
export const rangeIs = (low: number, high: number) => josa(rangeText(low, high), "이에요/예요");

export function koDate(iso: string): string {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${y}년 ${m}월 ${d}일`;
}

/** 한 달의 평균 날 수 (365.25 / 12) */
const DAYS_PER_MONTH = 30.44;

/**
 * 남은 날을 쉬운 말로. 60일 이상은 전체를 달 수로 반올림한 뒤 연·달로 나눈다 —
 * 연과 나머지 달을 따로 반올림하면 '약 2년 12달'이 나왔다 (v3 검토 money-10).
 */
export function daysLeftText(days: number): string {
  if (days <= 0) return "오늘까지";
  if (days < 60) return `${days}일 남음`;
  const months = Math.round(days / DAYS_PER_MONTH);
  if (months < 12) return `약 ${months}달 남음`;
  const y = Math.floor(months / 12), r = months % 12;
  return r ? `약 ${y}년 ${r}달 남음` : `약 ${y}년 남음`;
}

// ───────────────────────── 조사 ─────────────────────────

type JosaPair = "은/는" | "이/가" | "을/를" | "과/와" | "으로/로" | "이에요/예요" | "이라/라";

/** 글에서 마지막 한글 글자의 받침 (없으면 0, 한글이 없으면 null). 괄호·숫자 같은 것은 건너뛴다 */
function lastJong(word: string): number | null {
  for (let i = word.length - 1; i >= 0; i--) {
    const code = word.charCodeAt(i);
    if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28;
  }
  return null;
}

function pick(jong: number | null, pair: JosaPair): string {
  const [withJong, without] = pair.split("/");
  if (jong === null) return `${withJong}(${without})`;
  // '으로/로': ㄹ 받침(8)이면 '로'
  if (pair === "으로/로") return jong !== 0 && jong !== 8 ? withJong : without;
  return jong !== 0 ? withJong : without;
}

/**
 * 앞말의 받침에 맞는 조사를 붙인다: josa("통원확인서", "이/가") → "통원확인서가".
 * 한글로 끝나지 않으면(숫자·영문) "이(가)"처럼 둘 다 적는다. 알림처럼 화면에서 다듬지 못하는 문장에 쓴다.
 */
export function josa(word: string, pair: JosaPair): string {
  return `${word}${pick(lastJong(word), pair)}`;
}

/**
 * 문장 안의 "서류은(는)" · "서류이(가)" · "을(를)" · "과(와)" · "으로(로)" 를 바로 앞 한글의 받침에 맞게 고친다.
 * (화면의 components/cases/text.ts fixJosa 와 같은 규칙 — 알림·도우미처럼 서버에서 문장을 끝내야 하는 곳이 쓴다)
 */
export function fixJosa(text: string): string {
  const map: Record<string, JosaPair> = { "은(는)": "은/는", "이(가)": "이/가", "을(를)": "을/를", "과(와)": "과/와", "으로(로)": "으로/로" };
  return text.replace(/(은\(는\)|이\(가\)|을\(를\)|과\(와\)|으로\(로\))/g, (m: string, _g: string, at: number) => {
    const jong = lastJong(text.slice(0, at));
    return jong === null ? m : pick(jong, map[m]);
  });
}
