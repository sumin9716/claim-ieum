/**
 * 보안 응답 머리 (6차 A13 · ENG-06). src/proxy.ts 가 모든 응답(화면·API)에 붙인다.
 *
 *   1. Content-Security-Policy            운영 빌드(next start — 개발 서버가 아닐 때)는 아래 전체 정책을 **강제**한다(6차 검증 P4).
 *                                         빌드 서버에서 Report-Only 로 먼저 걸어 화면 전체(scripts/check-csp.mjs, 카메라 대신 사진 고르기·미리 보기,
 *                                         말로 묻기)를 돌려 어긋남 0 을 확인한 뒤 옮겼다.
 *   1'. (개발 서버만) 강제는 깨질 일이 없는 네 가지(frame-ancestors 'none'·base·object·form) + 나머지 전체는
 *                                         Content-Security-Policy-Report-Only — React 개발 도구가 eval·HMR 웹소켓을 쓴다(Next 문서)
 *   2. X-Frame-Options: DENY              frame-ancestors 를 모르는 옛 브라우저용
 *   3. X-Content-Type-Options: nosniff
 *   4. Referrer-Policy: same-origin       다른 사이트로 나가는 링크에 우리 주소(건 번호 등)를 싣지 않는다
 *   5. Permissions-Policy                 카메라(서류 사진)·마이크(말로 묻기)는 이 사이트만, 위치·결제·USB 등은 쓰지 않는다
 *   (HTTPS 일 때만) Strict-Transport-Security
 *
 * 남은 한계: script-src 'unsafe-inline'(nonce 는 모든 화면을 동적 렌더로 바꿔 미룸), 위반 보고(report-to) 받는 곳 없음(쓰기 경로가 하나 늘어 미룸).
 * 순수 함수 — proxy 에서 쓴다.
 */

/** 개발 서버에서 강제하는 CSP: 어떤 화면도 깨뜨리지 않는 것만 */
export const CSP_ENFORCED = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'";

/** CSP 전체 — 운영 빌드는 강제, 개발 서버는 알리기만 (dev 는 React 가 eval 과 HMR 웹소켓을 쓴다 — Next 문서) */
export function cspPolicy(dev: boolean): string {
  return [
    "default-src 'self'",
    // Next 는 화면마다 인라인 스크립트(self.__next_f)를 쓴다. nonce 를 쓰면 모든 화면이 동적 렌더가 되어(비판 검토) 정적 정책에 'unsafe-inline' 을 둔다
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    // 서류 사진 미리보기(blob:)·작은 그림(data:)
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${dev ? " ws: wss:" : ""}`,
    "media-src 'self' blob: mediastream:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export const PERMISSIONS_POLICY =
  "camera=(self), microphone=(self), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), browsing-topics=()";

/** 요청이 HTTPS 로 왔는가 (앞단 프록시가 붙인 X-Forwarded-Proto 포함) */
export function isHttps(url: string, h: Headers): boolean {
  const fwd = h.get("x-forwarded-proto")?.split(",")[0].trim().toLowerCase();
  if (fwd) return fwd === "https";
  return url.startsWith("https:");
}

/** 붙일 머리 목록 */
export function securityHeaders(opts: { https: boolean; dev: boolean }): [string, string][] {
  const csp: [string, string][] = opts.dev
    ? [["Content-Security-Policy", CSP_ENFORCED], ["Content-Security-Policy-Report-Only", cspPolicy(true)]]
    : [["Content-Security-Policy", cspPolicy(false)]];
  const out: [string, string][] = [
    ...csp,
    ["X-Frame-Options", "DENY"],
    ["X-Content-Type-Options", "nosniff"],
    ["Referrer-Policy", "same-origin"],
    ["Permissions-Policy", PERMISSIONS_POLICY],
  ];
  if (opts.https) out.push(["Strict-Transport-Security", "max-age=15552000"]);
  return out;
}
