import { NextResponse } from "next/server";
import { resetDemo } from "@/lib/db";
import { ACTING, SID } from "@/lib/session";

/** 시연 데이터를 처음 상태로 되돌린다 */
export async function POST() {
  resetDemo();
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SID);
  res.cookies.delete(ACTING);
  return res;
}
