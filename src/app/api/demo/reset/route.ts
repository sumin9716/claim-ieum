import { NextResponse } from "next/server";
import { resetDemo } from "@/lib/db";
import { ACTING, SID } from "@/lib/session";
import { sameOriginProblem } from "../_lib/origin";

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
