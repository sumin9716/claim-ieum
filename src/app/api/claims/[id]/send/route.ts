import { handler } from "@/lib/http";
import { sendClaim } from "@/lib/claims";
import { cleanId } from "../../_lib";

/**
 * 청구서를 보낸다 — 계약자 본인만(가족은 본체가 403 으로 막는다).
 * 병원이 응답하지 않는 것 같은 전송 실패는 오류가 아니라 { sent: false, reason, blocked } 로 돌아오고 청구서는 그대로 남는다.
 */
export const POST = handler(async (ctx, _req: Request, { params }: { params: Promise<{ id: string }> }) =>
  sendClaim(ctx, cleanId((await params).id)));
