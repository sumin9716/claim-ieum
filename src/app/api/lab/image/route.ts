import type { NextRequest } from "next/server";
import sharp from "sharp";
import { shoot } from "@/app/lab/_lib/samples";
import { fail, guarded, intOf } from "../_lib/http";
import { pickSource } from "../_lib/source";

export const dynamic = "force-dynamic";

/**
 * 견본 이미지 (실험실, 가상 서류):
 *   ?src=fixture&index=0            서식 견본 (0부터)
 *   ?src=visit&visitId=…&docType=…  가상 병원의 수납 건에서 뗀 서류
 *   &level=0~3&seed=정수            촬영 조건 (0 은 깨끗한 PNG, 1~3 은 사진 흉내 JPEG)
 *   &w=폭                           미리보기용으로 줄인 그림
 * 같은 값은 늘 같은 이미지다. 가상 인물의 서류이지만 개인정보 모양의 값이 담기므로 캐시에 남기지 않는다.
 */
export const GET = guarded(async (req: NextRequest) => {
  const q = req.nextUrl.searchParams;
  const picked = pickSource((name) => q.get(name));
  if ("error" in picked) return fail(picked.error, picked.status);
  const width = intOf(q.get("w"), 120, 2400, 0);
  if (width === null) return fail("폭(w)은 120~2400 사이여야 해요.");

  const shot = await shoot(picked.model, picked.level, picked.seed);
  let image = shot.image;
  if (width) {
    const small = sharp(image).resize({ width, withoutEnlargement: true });
    image = await (shot.mime === "image/png" ? small.png() : small.jpeg({ quality: 82 })).toBuffer();
  }
  return new Response(new Uint8Array(image), {
    headers: { "Content-Type": shot.mime, "Content-Length": String(image.length), "Cache-Control": "no-store" },
  });
});
