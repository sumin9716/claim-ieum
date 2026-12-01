import { NextResponse } from "next/server";
import { findGaps } from "@/lib/claims";
import { audit, getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { ACTING, SID } from "@/lib/session";
import { sameOriginProblem } from "../_lib/origin";

/** 시연 준비에서 미리 찾아 둘 인물 — 대본의 '찾은 뒤' 장면(이순돌·한옥분). 김영자는 처음 동의 장면을 위해 찾기 전으로 둔다 */
const PREPARE = ["u_lee", "u_han"] as const;

/**
 * [시연 도우미] 입구의 '시연 준비' (6차 A19): 시연 자료를 처음으로 되돌린 뒤 이순돌·한옥분을 미리 찾아 둔다(본인 동의로 찾은 것으로 친다 — 모의).
 * 되돌리기(/api/demo/reset)와 같은 규칙: 같은 출처에서 온 요청만, DEMO_OPERATOR_TOKEN 이 있으면 proxy 가 운영자 토큰을 요구하고 입구는 단추를 숨긴다,
 * DEMO_CONSOLES=off 면 404.
 */
export async function POST(req: Request) {
  const problem = sameOriginProblem(req);
  if (problem) {
    console.warn("시연 준비를 거부했어요:", problem);
    return NextResponse.json({ error: "청구이음 화면에서만 시연을 준비할 수 있어요." }, { status: 403 });
  }
  resetDemo();
  const prepared = PREPARE.map((id) => {
    const u = getUser(id)!;
    const ctx: Ctx = { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
    audit(u.id, u.id, "consent.give", "card,history,s24");
    const r = findGaps(ctx);
    return { name: u.name, open: r.summary.open };
  });
  const res = NextResponse.json({ ok: true, prepared });
  res.cookies.delete(SID);
  res.cookies.delete(ACTING);
  return res;
}
