import { NextResponse } from "next/server";
import { resetDemo } from "@/lib/db";
import { ACTING, SID } from "@/lib/session";

/**
 * 다른 사이트의 페이지가 이 주소로 폼을 자동 제출해 모든 시연 자료를 지우지 못하게 막는다 (v3 검토 access-10).
 * 입구 화면의 되돌리기 단추는 로그인 전에도 써야 하므로 로그인을 요구하지 않고, 대신 같은 출처에서 온 요청만 받는다.
 *   - 브라우저가 붙이는 Sec-Fetch-Site 가 same-origin(또는 주소창에서 직접 연 none)이 아니면 거부
 *   - Origin 이 있으면 이 서버의 주소(Host)와 같아야 한다
 *   - 폼으로 보낼 수 있는 본문 형식(urlencoded·multipart·text/plain)은 거부 — 다른 사이트의 폼은 이 형식만 보낼 수 있다
 * 브라우저가 아닌 도구(시연 스크립트의 fetch·curl)는 Origin 을 붙이지 않아 그대로 쓸 수 있다.
 */
function sameOriginProblem(req: Request): string | null {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return `cross-site (${site})`;
  const origin = req.headers.get("origin");
  if (origin) {
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    let originHost = "";
    try {
      originHost = new URL(origin).host;
    } catch {
      return "bad origin";
    }
    if (!host || originHost !== host) return `origin ${origin}`;
  }
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type === "application/x-www-form-urlencoded" || type === "multipart/form-data" || type === "text/plain") return `form body (${type})`;
  return null;
}

/** 시연 데이터를 처음 상태로 되돌린다 */
export async function POST(req: Request) {
  const problem = sameOriginProblem(req);
  if (problem) {
    console.warn("시연 자료 되돌리기를 거부했어요:", problem);
    return NextResponse.json({ error: "청구이음 화면에서만 시연 자료를 되돌릴 수 있어요." }, { status: 403 });
  }
  resetDemo();
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SID);
  res.cookies.delete(ACTING);
  return res;
}
