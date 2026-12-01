/**
 * 읽어 주기(음성 합성)에 넘기기 전에 글을 말로 다듬는다 (6차 A03 · 어르신 검토 S9).
 * 서버·클라이언트 어디서나 쓰는 순수 함수다 — 화면의 글은 그대로 두고 소리로 낼 때만 바꾼다.
 *
 *  - 큰 금액은 만 단위로: '936,140원' → '93만 6,140원', '1,668,900원' → '166만 8,900원', '10,000원' → '1만원'
 *    (브라우저의 한국어 음성은 '구십삼만 육천백사십'을 잘 읽지만, 쉼표 숫자는 '구백삼십육 쉼표 백사십'처럼 끊어 읽기도 한다)
 *  - 범위의 물결표 '~' → '에서'  ('약 458,580~764,090원' → '약 45만 8,580에서 76만 4,090원')
 *  - 'D-46' → '46일 남음', '46일 남음이에요' → '46일 남았어요'
 *  - 좁은 칸용 줄바꿈 자리(U+200B)와 그림 글자는 뺀다
 */

/** 쉼표가 들어간 숫자 하나를 만 단위 말로 (1만 미만은 그대로) */
export function manWords(n: number): string {
  if (!Number.isFinite(n) || n < 10_000) return n.toLocaleString("ko-KR");
  const eok = Math.floor(n / 100_000_000);
  const man = Math.floor((n % 100_000_000) / 10_000);
  const rest = n % 10_000;
  const parts: string[] = [];
  if (eok) parts.push(`${eok.toLocaleString("ko-KR")}억`);
  if (man) parts.push(`${man.toLocaleString("ko-KR")}만`);
  if (rest) parts.push(rest.toLocaleString("ko-KR"));
  return parts.join(" ");
}

/** 소리로 읽을 글로 다듬는다 */
export function spokenText(text: string): string {
  return String(text ?? "")
    .replace(/\u200b/g, "")
    // 그림 글자(이모지)는 읽지 않는다 — 음성이 '자명종 시계'처럼 이름을 읽는다
    .replace(/[\u{1F300}-\u{1FAFF}\u{2300}-\u{23FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu, "")
    .replace(/D-(\d+)/g, "$1일 남음")
    .replace(/(\d+)일 남음이에요/g, "$1일 남았어요")
    .replace(/\d{1,3}(?:,\d{3})+(?=\s*(원|~|에서|\s|$|[.,)]))/g, (m) => manWords(Number(m.replace(/,/g, ""))))
    .replace(/(\d)\s*~\s*/g, "$1에서 ")
    .replace(/\s{2,}/g, " ")
    .trim();
}
