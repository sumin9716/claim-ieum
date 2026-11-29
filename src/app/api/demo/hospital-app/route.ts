import { fetchFromHospitalApp } from "@/lib/claims";
import { body, handler } from "@/lib/http";
import { asDocType, asId } from "../_lib/input";
import { asTicket } from "../_lib/ticket";

/**
 * [시연 도우미 — 실제 서비스 기능이 아님] 병원 자체 앱에서 서류 이미지를 내려받아 올린 것처럼 한다.
 * 본문 { caseId, docType, ticket? }. 앱이 없는 병원이면 400.
 * ticket: (선택) 판독 대기표 — 기다리는 동안 GET /api/docs/progress?ticket= 로 '차례를 기다려요'를 묻는다 (R3-4)
 */
export const POST = handler(async (ctx, req: Request) => {
  const b = await body<{ caseId?: unknown; docType?: unknown; ticket?: unknown }>(req);
  const ticket = asTicket(b.ticket);
  return fetchFromHospitalApp(ctx, asId(b.caseId, "진료 건"), asDocType(b.docType), ticket ? { ticket } : {});
});
