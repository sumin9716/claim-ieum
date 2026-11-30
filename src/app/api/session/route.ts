import { NextResponse } from "next/server";
import { getUser } from "@/lib/core";
import { logRequest } from "@/lib/http";
import { isHttps } from "@/lib/limits/headers";
import { ACTING, SID } from "@/lib/session";

/** 쿠키 설정. HTTPS 로 들어온 요청이면 Secure 를 붙인다 (6차 A13 · ENG-06 — 평문 HTTP 로는 쿠키가 나가지 않게) */
const opts = (req: Request) => ({ httpOnly: true, sameSite: "lax" as const, path: "/", secure: isHttps(req.url, req.headers) });

/** 모의 본인확인: 시연용 인물을 고르면 그 사람으로 들어간다 */
export async function POST(req: Request) {
  const started = performance.now();
  const { userId } = (await req.json().catch(() => ({}))) as { userId?: string };
  const user = getUser(userId);
  if (!user) {
    logRequest(req, 404, started);
    return NextResponse.json({ error: "없는 사용자예요." }, { status: 404 });
  }
  const res = NextResponse.json({ ok: true, role: user.role });
  res.cookies.set(SID, user.id, opts(req));
  res.cookies.delete(ACTING);
  logRequest(req, 200, started, { actor: user.id });
  return res;
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SID);
  res.cookies.delete(ACTING);
  return res;
}
