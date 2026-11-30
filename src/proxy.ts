/**
 * 모든 요청의 첫 관문 (Next 16 proxy — 예전 이름 middleware. 6차 A13·A16). Node.js 런타임에서 돈다.
 *
 *   ① DEMO_CONSOLES=off 면 가상 기관·실험실·시연 도우미(/hospital·/silson24·/insurer·/lab·/mydata, /api/{hospital,insurer,lab,demo}/**)는 없는 주소(404).
 *      청구이음 화면과 API 는 그대로다.
 *   ② DEMO_OPERATOR_TOKEN 이 있으면 '시연 자료 되돌리기'(POST /api/demo/reset)에 'Authorization: Bearer <토큰>' 을 요구한다(없으면 403).
 *   ③ API 의 쓰기 요청: 다른 사이트 403 · 받지 않는 형식 415 · 본문 한도 413 — handler 를 거치지 않는 API(로그인·가상 기관·실험실)도 여기서 막는다.
 *      크기를 밝히지 않은 본문(chunked)도 세면서 읽다가 한도를 넘는 순간 413 (실험실 서류 읽기의 chunked 우회 — ENG-05).
 *   ④ 모든 응답에 보안 머리(src/lib/limits/headers.ts)와 요청 번호(x-request-id).
 * 한도·경로는 src/lib/limits/routes.ts 의 표 하나에서 읽는다. 요청 수 제한은 로그인한 사람을 알아야 해서 handler 가 한다.
 * (Next 는 proxy 가 있으면 본문을 복제해 두므로 next.config.ts 의 proxyClientMaxBodySize 를 가장 큰 한도보다 조금 크게 두었다)
 */
import { NextResponse, type NextRequest } from "next/server";
import { BodyTooLarge, countCapped, declaredLength, entryProblem, TOO_LARGE_TEXT } from "./lib/limits/check";
import { bearerMatches, consolesEnabled, operatorToken } from "./lib/limits/config";
import { isHttps, securityHeaders } from "./lib/limits/headers";
import { isConsolePath, isWrite, ruleFor } from "./lib/limits/routes";
import { log, reqIdOf, REQ_ID_HEADER } from "./lib/obs/log";

/** 가상 기관 화면을 껐을 때 보여 줄 없는 주소 (app/not-found.tsx 가 그려진다) */
const GONE = "/__demo-consoles-off";

function finish(res: NextResponse, req: NextRequest, reqId: string): NextResponse {
  for (const [k, v] of securityHeaders({ https: isHttps(req.url, req.headers), dev: process.env.NODE_ENV === "development" })) res.headers.set(k, v);
  res.headers.set(REQ_ID_HEADER, reqId);
  return res;
}

export async function proxy(req: NextRequest): Promise<NextResponse> {
  const { pathname } = req.nextUrl;
  const reqId = reqIdOf(req.headers);
  const api = pathname.startsWith("/api/");
  const rule = ruleFor(pathname);
  const reject = (status: number, error: string, reason: string) => {
    log({ ev: "reject", lvl: "warn", reqId, method: req.method, route: rule.name, status, reason });
    const res = NextResponse.json({ error }, { status });
    res.headers.set("Cache-Control", "private, no-store");
    return finish(res, req, reqId);
  };

  // ① 가상 기관·실험실·시연 스위치
  if (!consolesEnabled() && isConsolePath(pathname)) {
    if (api) return reject(404, "없는 주소예요.", "consoles off");
    return finish(NextResponse.rewrite(new URL(GONE, req.url)), req, reqId);
  }

  if (api && isWrite(req.method)) {
    // ② 운영자 토큰
    const token = operatorToken();
    if (rule.operator && token && !bearerMatches(req.headers, token)) {
      return reject(403, "시연 자료 되돌리기는 운영자만 할 수 있어요.", "operator token");
    }
    // ③ 입구 검사 — 머리만 보고, chunked 본문은 세면서 읽는다
    const p = entryProblem(req.headers, rule);
    if (p) return reject(p.status, p.error, p.reason);
    if (declaredLength(req.headers) === null && req.body) {
      try {
        await countCapped(req.body, rule.body.max);
      } catch (e) {
        if (e instanceof BodyTooLarge) return reject(413, rule.body.tooLarge ?? TOO_LARGE_TEXT, `chunked over ${rule.body.max}`);
        throw e;
      }
    }
  }

  // 요청 번호를 route 까지 넘긴다 (handler 의 로그 줄과 잇기)
  const headers = new Headers(req.headers);
  headers.set(REQ_ID_HEADER, reqId);
  return finish(NextResponse.next({ request: { headers } }), req, reqId);
}

export const config = {
  // 정적 파일(_next/…)과 아이콘은 빼고 모든 화면·API
  matcher: ["/((?!_next/|favicon.ico).*)"],
};
