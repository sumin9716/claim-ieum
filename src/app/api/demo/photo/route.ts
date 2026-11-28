import { demoPhoto, demoPhotoOfVisit } from "@/lib/claims";
import { AppError } from "@/lib/core";
import { body, handler } from "@/lib/http";
import { asDocType, asId, asLevel } from "../_lib/input";

/**
 * [시연 도우미 — 실제 서비스 기능이 아님] 창구에서 받은 종이 서류를 휴대전화로 찍은 사진을 흉내 내어 올린다.
 * 본문 { caseId, docType, level? }  그 진료 건의 서류로 올린다
 *   또는 { visitId, docType, level? } 목록에 없는 진료(현금·미연결 병원)의 서류를 올린다 — 새 건이 생긴다
 * level: 0 깨끗함 / 1 잘 찍음 / 2 흔한 사진 / 3 어두운 곳에서 급히 찍음
 */
export const POST = handler(async (ctx, req: Request) => {
  const b = await body<{ caseId?: unknown; visitId?: unknown; docType?: unknown; level?: unknown }>(req);
  const docType = asDocType(b.docType);
  const level = asLevel(b.level);
  if (b.caseId !== undefined) return demoPhoto(ctx, asId(b.caseId, "진료 건"), docType, level);
  if (b.visitId !== undefined) return demoPhotoOfVisit(ctx, asId(b.visitId, "진료"), docType, level);
  throw new AppError("어느 진료의 서류인지 골라 주세요.");
});
