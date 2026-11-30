/**
 * 보안 응답 머리 (6차 A13 · ENG-06). src/proxy.ts 가 모든 응답(화면·API)에 붙인다.
 *
 *   1. Content-Security-Policy            강제하는 것은 깨질 일이 없는 네 가지뿐: 다른 사이트의 틀(iframe)에 넣지 못함(frame-ancestors 'none'),
 *                                         <base>·<object>·다른 곳으로 가는 폼 막기
 *   1'. Content-Security-Policy-Report-Only  나머지 전체 정책은 '알리기만'으로 먼저 건다(nonce 없이 정적으로 — Next 문서의 'Without Nonces').
 *                                         어긋나면 브라우저 개발자 도구에 [Report Only] 로 보인다. 화면을 다 돌아 어긋남 0 을 확인한 뒤 강제로 옮긴다
 *   2. X-Frame-Options: DENY              frame-ancestors 를 모르는 옛 브라우저용
 *   3. X-Content-Type-Options: nosniff
 *   4. Referrer-Policy: same-origin       다른 사이트로 나가는 링크에 우리 주소(건 번호 등)를 싣지 않는다
 *   5. Permissions-Policy                 카메라(서류 사진)·마이크(말로 묻기)는 이 사이트만, 위치·결제·USB 등은 쓰지 않는다
 *   (HTTPS 일 때만) Strict-Transport-Security
 *
 * 순수 함수 — proxy 에서 쓴다.
 */

/** 강제하는 CSP: 어떤 화면도 깨뜨리지 않는 것만 */
export const CSP_ENFORCED = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'";

/** 알리기만 하는 CSP 전체 (dev 는 React 가 eval 과 HMR 웹소켓을 쓴다 — Next 문서) */
export function cspReportOnly(dev: boolean): string {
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
  const out: [string, string][] = [
    ["Content-Security-Policy", CSP_ENFORCED],
    ["Content-Security-Policy-Report-Only", cspReportOnly(opts.dev)],
    ["X-Frame-Options", "DENY"],
    ["X-Content-Type-Options", "nosniff"],
    ["Referrer-Policy", "same-origin"],
    ["Permissions-Policy", PERMISSIONS_POLICY],
  ];
  if (opts.https) out.push(["Strict-Transport-Security", "max-age=15552000"]);
  return out;
}
