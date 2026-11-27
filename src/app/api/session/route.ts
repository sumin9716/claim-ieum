import { NextResponse } from "next/server";
import { getUser } from "@/lib/service";
import { ACTING, SID } from "@/lib/session";

const opts = { httpOnly: true, sameSite: "lax" as const, path: "/" };

/** 모의 본인확인: 시연용 인물을 고르면 그 사람으로 들어간다 */
export async function POST(req: Request) {
  const { userId } = (await req.json().catch(() => ({}))) as { userId?: string };
  const user = getUser(userId);
  if (!user) return NextResponse.json({ error: "없는 사용자예요." }, { status: 404 });
  const res = NextResponse.json({ ok: true, role: user.role });
  res.cookies.set(SID, user.id, opts);
  res.cookies.delete(ACTING);
  return res;
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SID);
  res.cookies.delete(ACTING);
  return res;
}
