import { NextResponse } from "next/server";
import { addVisit } from "@/lib/hospital";

/** 병원 자체 앱(모의): 수납 등록 → 영수증번호 발급 */
export async function POST(req: Request) {
  const input = await req.json().catch(() => ({}));
  const res = addVisit(input);
  if (typeof res !== "string") return NextResponse.json(res, { status: 400 });
  return NextResponse.json({ id: res });
}
