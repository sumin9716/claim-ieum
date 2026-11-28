import { fetchFromHospitalApp } from "@/lib/claims";
import { body, handler } from "@/lib/http";
import { asDocType, asId } from "../_lib/input";

/**
 * [시연 도우미 — 실제 서비스 기능이 아님] 병원 자체 앱에서 서류 이미지를 내려받아 올린 것처럼 한다.
 * 본문 { caseId, docType }. 앱이 없는 병원이면 400.
 */
export const POST = handler(async (ctx, req: Request) => {
  const b = await body<{ caseId?: unknown; docType?: unknown }>(req);
  return fetchFromHospitalApp(ctx, asId(b.caseId, "진료 건"), asDocType(b.docType));
});
