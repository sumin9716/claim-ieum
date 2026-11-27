import { NextResponse } from "next/server";
import { issueReceipt } from "@/lib/hospital";

/**
 * 병원 자체 앱(모의): 영수증 이미지 발급.
 * 시연용 병원 화면이라 인증이 없다. 실제 병원 시스템이라면 환자 본인확인 뒤에만 내줘야 한다.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const png = issueReceipt((await params).id);
  if (!png) return new NextResponse(null, { status: 404 });
  return new NextResponse(new Uint8Array(png), { headers: { "Content-Type": "image/png", "Cache-Control": "no-store" } });
}
