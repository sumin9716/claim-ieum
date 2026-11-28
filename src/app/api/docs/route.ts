import { uploadDoc } from "@/lib/claims";
import { AppError } from "@/lib/core";
import { handler } from "@/lib/http";

/** 화면에서 받는 사진 한 장의 한도 (본체의 한도 20MB 보다 좁게 잡는다 — 휴대전화 사진은 보통 2~8MB) */
const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = ["image/png", "image/jpeg", "image/webp"];

/** 파일 머리의 표식으로 실제 형식을 본다 (확장자·Content-Type 은 믿지 않는다) */
function sniff(b: Buffer): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/**
 * 서류 사진 한 장 올리기 (multipart/form-data).
 *   image   사진 파일 (PNG·JPEG·WebP, 10MB 이하)
 *   caseId  어느 진료 건의 서류인지 (없으면 서류에 적힌 병원·날짜로 맞는 건을 찾거나 새 건을 만든다)
 *   source  "photo"(기본, 종이를 찍은 사진) | "app"(병원 앱에서 받은 이미지)
 * 남의 서류·중복·카드 전표·읽지 못한 사진은 오류가 아니라 doc.status "rejected" 와 사유로 돌아온다.
 */
export const POST = handler(async (ctx, req: Request) => {
  const form = await req.formData().catch(() => null);
  if (!form) throw new AppError("사진을 올리는 형식이 올바르지 않아요.");
  const file = form.get("image");
  if (!(file instanceof File)) throw new AppError("올릴 사진을 골라 주세요.");
  if (file.size === 0) throw new AppError("빈 파일이에요. 사진을 다시 골라 주세요.");
  if (file.size > MAX_BYTES) throw new AppError("사진이 너무 커요. 10MB 이하로 올려 주세요.");
  const image = Buffer.from(await file.arrayBuffer());
  const type = sniff(image);
  if (!type || !TYPES.includes(type)) throw new AppError("사진 파일(JPG·PNG·WebP)만 올릴 수 있어요. PDF 는 화면을 찍어 올려 주세요.");

  const source = form.get("source") ?? "photo";
  if (source !== "photo" && source !== "app") throw new AppError("서류의 출처가 올바르지 않아요.");
  const caseId = form.get("caseId");
  if (caseId !== null && (typeof caseId !== "string" || !/^[\w-]{1,40}$/.test(caseId))) throw new AppError("진료 건 번호가 올바르지 않아요.");
  return uploadDoc(ctx, image, source, caseId ? { caseId } : {});
});
