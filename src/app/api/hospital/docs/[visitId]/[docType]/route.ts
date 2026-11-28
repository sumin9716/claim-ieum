import type { NextRequest } from "next/server";
import sharp from "sharp";
import { renderDoc, simulatePhoto } from "@/lib/docs";
import { buildDoc } from "@/lib/hospital";
import { hashSeed } from "@/lib/prng";
import { DOC_LABEL, type DocType } from "@/lib/types";
import { fail, guarded } from "../../../_lib/http";

/** 정수 쿼리 값. 없으면 undefined, 범위를 벗어나거나 숫자가 아니면 null */
function intParam(raw: string | null, min: number, max: number): number | undefined | null {
  if (raw === null || raw === "") return undefined;
  if (!/^\d{1,10}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= min && n <= max ? n : null;
}

/**
 * 서류 발급 (병원 자체 시스템, 가상): 그 진료의 서류 한 장을 이미지로 돌려준다.
 *   기본            원본 PNG
 *   ?photo=1~3      종이를 휴대전화로 찍은 사진 흉내(JPEG). seed 를 주면 그 난수로, 없으면 진료·서류마다 정해진 값으로 — 시연용
 *   ?w=폭           미리보기용으로 줄인 그림
 *   ?download=1     파일로 내려받기
 * 이 진료에서 뗄 수 없는 서류면 404. 서류에는 개인정보가 담기므로 응답을 캐시에 남기지 않는다.
 */
export const GET = guarded(async (req: NextRequest, { params }: { params: Promise<{ visitId: string; docType: string }> }) => {
  const { visitId, docType } = await params;
  if (!Object.hasOwn(DOC_LABEL, docType)) return fail("없는 서류 종류예요.", 404);
  const model = buildDoc(visitId, docType as DocType);
  if (!model) return fail("이 진료에서는 뗄 수 없는 서류예요.", 404);

  const q = req.nextUrl.searchParams;
  const photo = intParam(q.get("photo"), 1, 3);
  if (photo === null) return fail("사진 단계(photo)는 1~3 가운데 하나여야 해요.");
  const seed = intParam(q.get("seed"), 0, 0xffffffff);
  if (seed === null) return fail("seed 는 0 이상의 정수여야 해요.");
  const width = intParam(q.get("w"), 120, 2400);
  if (width === null) return fail("폭(w)은 120~2400 사이여야 해요.");

  let image: Buffer = renderDoc(model);
  let type = "image/png";
  if (photo) {
    image = await simulatePhoto(image, photo as 1 | 2 | 3, seed ?? hashSeed(`${visitId}:${docType}`));
    type = "image/jpeg";
  }
  if (width) {
    const small = sharp(image).resize({ width, withoutEnlargement: true });
    image = await (photo ? small.jpeg({ quality: 80 }) : small.png()).toBuffer();
  }

  const ext = photo ? "jpg" : "png";
  const name = `${model.hospital.id}_${model.visit.receiptNo}_${docType}${photo ? `_photo${photo}` : ""}.${ext}`.replace(/[^\w.-]/g, "_");
  return new Response(new Uint8Array(image), {
    headers: {
      "Content-Type": type,
      "Content-Length": String(image.length),
      "Cache-Control": "no-store",
      "Content-Disposition": `${q.get("download") === "1" ? "attachment" : "inline"}; filename="${name}"`,
    },
  });
});
