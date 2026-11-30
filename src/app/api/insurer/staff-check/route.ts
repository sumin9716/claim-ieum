import { NextResponse } from "next/server";
import { AppError } from "@/lib/core";
import { logRequest } from "@/lib/http";
import { confirmByStaff } from "@/lib/insurer";

/**
 * 우체국보험(가상) 화면의 '담당자 확인 완료(모의)'. 본문: { receiptNo }.
 * 받은 서류를 읽지 못한 청구를, 담당자가 원본 기록으로 확인했다고 치고 그 기록으로 산정해 지급한다.
 * 가상 기관 화면이라 로그인이 없다(머리띠에 밝힘). 청구이음 쪽 API 가 아니다.
 */
export async function POST(req: Request): Promise<Response> {
  const started = performance.now();
  const res = await staffCheck(req);
  logRequest(req, res.status, started);
  return res;
}

async function staffCheck(req: Request): Promise<Response> {
  let receiptNo = "";
  try {
    const b: unknown = await req.json();
    if (b && typeof b === "object" && typeof (b as { receiptNo?: unknown }).receiptNo === "string") receiptNo = (b as { receiptNo: string }).receiptNo.trim();
  } catch {
    // 아래에서 형식 오류로 답한다
  }
  if (!receiptNo) return NextResponse.json({ error: "접수번호를 보내 주세요." }, { status: 400 });
  try {
    const claim = confirmByStaff(receiptNo);
    return NextResponse.json({ ok: true, claim });
  } catch (e) {
    if (e instanceof AppError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error(e);
    return NextResponse.json({ error: "우체국보험(가상)에서 문제가 생겼어요. 잠시 뒤 다시 해 주세요." }, { status: 500 });
  }
}
