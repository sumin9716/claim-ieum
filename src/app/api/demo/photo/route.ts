import { demoPhoto, demoPhotoOfVisit } from "@/lib/claims";
import { AppError } from "@/lib/core";
import { body, handler } from "@/lib/http";
import { asDocType, asId, asLevel } from "../_lib/input";
import { asTicket } from "../_lib/ticket";

/**
 * [시연 도우미 — 실제 서비스 기능이 아님] 창구에서 받은 종이 서류를 휴대전화로 찍은 사진을 흉내 내어 올린다.
 * 본문 { caseId, docType, level?, ticket? }  그 진료 건의 서류로 올린다
 *   또는 { visitId, docType, level?, ticket? } 목록에 없는 진료(현금·미연결 병원)의 서류를 올린다 — 새 건이 생긴다
 * level: 0 깨끗함 / 1 잘 찍음 / 2 흔한 사진 / 3 어두운 곳에서 급히 찍음
 * ticket: (선택) 화면이 만든 판독 대기표 — 기다리는 동안 GET /api/docs/progress?ticket= 로 '차례를 기다려요'를 묻는다 (R3-4)
 */
export const POST = handler(async (ctx, req: Request) => {
  const b = await body<{ caseId?: unknown; visitId?: unknown; docType?: unknown; level?: unknown; ticket?: unknown }>(req);
  const docType = asDocType(b.docType);
  const level = asLevel(b.level);
  const ticket = asTicket(b.ticket);
  const opts = ticket ? { ticket } : {};
  if (b.caseId !== undefined) return demoPhoto(ctx, asId(b.caseId, "진료 건"), docType, level, opts);
  if (b.visitId !== undefined) return demoPhotoOfVisit(ctx, asId(b.visitId, "진료"), docType, level, opts);
  throw new AppError("어느 진료의 서류인지 골라 주세요.");
});
