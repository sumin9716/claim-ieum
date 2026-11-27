import { NextResponse } from "next/server";
import { documentImage } from "@/lib/ingest";
import { getCtx } from "@/lib/session";

/** 청구이음에 보관된 영수증 이미지 — 본인 또는 허락받은 가족만 볼 수 있다 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getCtx();
  const image = ctx && documentImage((await params).id, ctx.subject.id);
  if (!image) return new NextResponse(null, { status: 404 });
  const png = image[0] === 0x89;
  return new NextResponse(Buffer.from(image), {
    headers: { "Content-Type": png ? "image/png" : "image/jpeg", "Cache-Control": "private, no-store" },
  });
}
