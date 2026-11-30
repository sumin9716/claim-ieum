import { NextResponse } from "next/server";
import { activeDelegation, audit } from "@/lib/core";
import { logRequest } from "@/lib/http";
import { isHttps } from "@/lib/limits/headers";
import { ACTING, getCtx } from "@/lib/session";

/** 가족(대리인)이 어르신 화면으로 전환하거나 내 화면으로 돌아온다 */
export async function POST(req: Request) {
  const started = performance.now();
  const ctx = await getCtx();
  if (!ctx) {
    logRequest(req, 401, started);
    return NextResponse.json({ error: "먼저 들어와 주세요." }, { status: 401 });
  }
  const { seniorId } = (await req.json().catch(() => ({}))) as { seniorId?: string | null };
  const res = NextResponse.json({ ok: true });
  if (!seniorId) {
    res.cookies.delete(ACTING);
    logRequest(req, 200, started, { actor: ctx.me.id });
    return res;
  }
  if (!activeDelegation(seniorId, ctx.me.id)) {
    logRequest(req, 403, started, { actor: ctx.me.id });
    return NextResponse.json({ error: "허락받은 가족만 볼 수 있어요." }, { status: 403 });
  }
  audit(ctx.me.id, seniorId, "acting.start", "");
  // HTTPS 로 들어온 요청이면 Secure (6차 A13)
  res.cookies.set(ACTING, seniorId, { httpOnly: true, sameSite: "lax", path: "/", secure: isHttps(req.url, req.headers) });
  logRequest(req, 200, started, { actor: ctx.me.id });
  return res;
}

/**
 * 가족 연결이 끊긴 뒤 남은 '어르신 화면' 쿠키를 지우고 가족 화면으로 보낸다 (session.requireCtx 가 여기로 보낸다).
 * 화면 그리기 중에는 쿠키를 지울 수 없어서 이 주소를 거친다. 쿠키를 지우기만 하므로 누가 불러도 해가 없다.
 */
export async function GET(req: Request) {
  const res = NextResponse.redirect(new URL("/family?acting=ended", req.url), 303);
  res.cookies.delete(ACTING);
  res.headers.set("Cache-Control", "no-store");
  return res;
}
