import { NextResponse } from "next/server";
import { AppError } from "@/lib/core";
import { logRequest } from "@/lib/http";
import { advanceDemo } from "@/lib/insurer";

/**
 * [시연 도우미 — 실제 시간이 아님] 우체국보험(가상) 화면의 '다음 단계로(시연)'. 본문: { receiptNo }. (6차 A19)
 * 접수 → 심사 중 → 지급 완료를 기다리지 않고 한 단계 넘긴다(지급 규칙은 그대로 — insurer.advanceDemo).
 * 가상 기관 화면이라 로그인이 없다(staff-check 와 같다). DEMO_CONSOLES=off 면 proxy 가 404 로 막는다.
 */
export async function POST(req: Request): Promise<Response> {
  const started = performance.now();
  const res = await advance(req);
  logRequest(req, res.status, started);
  return res;
}

async function advance(req: Request): Promise<Response> {
  let receiptNo = "";
  try {
    const b: unknown = await req.json();
    if (b && typeof b === "object" && typeof (b as { receiptNo?: unknown }).receiptNo === "string") receiptNo = (b as { receiptNo: string }).receiptNo.trim();
  } catch {
    // 아래에서 형식 오류로 답한다
  }
  if (!receiptNo) return NextResponse.json({ error: "접수번호를 보내 주세요." }, { status: 400 });
  try {
    return NextResponse.json({ ok: true, claim: advanceDemo(receiptNo) });
  } catch (e) {
    if (e instanceof AppError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error(e);
    return NextResponse.json({ error: "우체국보험(가상)에서 문제가 생겼어요. 잠시 뒤 다시 해 주세요." }, { status: 500 });
  }
}
