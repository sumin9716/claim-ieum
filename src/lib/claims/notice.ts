/**
 * 알림 문구 규칙 (6차 A14r) — 청구이음의 알림에는 링크·단축 주소·전화번호·계좌번호·주민등록번호를 넣지 않는다.
 *
 * 까닭: 어르신께 '청구이음 알림에는 누를 주소도, 걸 번호도, 계좌번호도 없어요 — 있으면 사칭이에요'라고 한 줄로 알려 드릴 수 있어야 한다.
 * 알림은 '청구이음을 직접 열어 확인해 주세요'로 끝낸다. 화면 이동(href)은 앱 안의 경로라 알림 글이 아니다.
 * 가린 번호(010-****-5678, 7014**-02-***123)도 번호로 본다 — 숫자 모양만 보고도 헷갈리지 않게.
 * 실제 알림 채널(알림톡·문자)을 붙이면 발신 규칙과 이 검사를 함께 고친다(PLAN C08).
 *
 * claims 의 알림은 모두 이 파일의 notify 를 거친다. 규칙을 어긴 글은 개발·시험에서는 오류로 멈추고(고치라고), 운영에서는 기록만 남기고 보낸다.
 */
import { notify as coreNotify } from "../core";

const RULES: { re: RegExp; what: string; keep?: (hit: string) => boolean }[] = [
  { re: /https?:\/\/|\bwww\.|\btel:|\bsms:/gi, what: "링크" },
  // 도메인 모양 (bit.ly/…, claim-ieum.app …) — 금액의 소수점(1.5)이나 '…요.'와 헷갈리지 않게 영문 꼬리만 본다
  { re: /\b[a-z0-9][a-z0-9-]*\.(?:com|net|org|kr|co|io|me|ly|app|link|info|biz|site|xyz|shop|page|to|gl)\b/gi, what: "주소" },
  // 휴대전화·지역번호 (가린 것 포함)
  { re: /(?<![\d-])0\d{1,2}[-.\s]?[\d*]{3,4}[-.\s]?[\d*]{4}(?![\d-])/g, what: "전화번호" },
  // 대표번호 (1588-1900 등)
  { re: /(?<![\d-])1[5-9]\d{2}-\d{4}(?![\d-])/g, what: "전화번호" },
  // 계좌번호: 가린 번호(7014**-02-***123)
  { re: /\d+\*+[\d*-]*|\*+\d+/g, what: "계좌번호(가린 번호 포함)" },
  // 계좌번호: 하이픈으로 이은 세 묶음 이상의 숫자이고 숫자가 10자리 이상(110-123-456789). 날짜(2024-01-12, 8자리)는 아니다
  { re: /(?<![\w-])\d{2,6}(?:-\d{2,8}){2,3}(?![\w-])/g, what: "계좌번호", keep: (hit) => hit.replace(/\D/g, "").length >= 10 },
  // 주민등록번호
  { re: /(?<!\d)\d{6}-?[1-4]\d{6}(?!\d)/g, what: "주민등록번호" },
];

/** 알림 글이 규칙을 어기면 무엇을 어겼는지(예: '링크: https://'), 지키면 null */
export function noticeProblem(text: string): string | null {
  const s = String(text ?? "");
  for (const { re, what, keep } of RULES) {
    for (const m of s.matchAll(re)) if (!keep || keep(m[0])) return `${what}: ${m[0]}`;
  }
  return null;
}

/**
 * core.notify 와 같지만 보내기 전에 문구 규칙을 본다. at: 알림에 적을 시각(시연 시계) — 지급 알림은 실제 지급 시각을 적는다 (A04)
 */
export function notify(userId: string, kind: string, title: string, body: string, href: string, at?: string): void {
  const problem = noticeProblem(`${title} ${body}`);
  if (problem) {
    const message = `알림 문구 규칙 위반(${problem}) — ${kind}: ${title}`;
    if (process.env.NODE_ENV !== "production") throw new Error(message);
    console.warn(message);
  }
  coreNotify(userId, kind, title, body, href, at);
}
