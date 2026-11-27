import { handler } from "@/lib/http";
import { uploadReceipt } from "@/lib/ingest";
import { AppError } from "@/lib/service";

const MAX_BYTES = 8 * 1024 * 1024;

/** 영수증 사진을 받아 OCR 로 읽은 결과를 돌려준다. 등록은 /api/ocr/confirm 에서 따로 한다. */
export const POST = handler(async (ctx, req: Request) => {
  const form = await req.formData().catch(() => null);
  const file = form?.get("image");
  if (!(file instanceof File)) throw new AppError("영수증 사진을 골라 주세요.");
  if (!["image/png", "image/jpeg"].includes(file.type)) throw new AppError("사진(JPG·PNG) 파일만 올릴 수 있어요.");
  if (file.size === 0 || file.size > MAX_BYTES) throw new AppError("사진이 너무 커요. 8MB 이하로 올려 주세요.");
  const { docId, status, confidence, fields, hospitalName, issues } = await uploadReceipt(ctx, Buffer.from(await file.arrayBuffer()));
  return { docId, status, confidence, fields, hospitalName, issues };
});
