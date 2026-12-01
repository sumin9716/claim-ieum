import { handler } from "@/lib/http";
import { sendClaim } from "@/lib/claims";
import { AppError } from "@/lib/core";
import { cleanCaseIds, cleanId } from "../../_lib";

/**
 * 청구서를 보낸다 — 계약자 본인만(가족은 본체가 403 으로 막는다).
 * 병원이 응답하지 않는 것 같은 전송 실패는 오류가 아니라 { sent: false, reason, blocked } 로 돌아오고 청구서는 그대로 남는다.
 * (6차 검증 ADV-04) 본문 { caseIds } 에 보내기 화면이 본 청구서의 진료 건을 싣는다 — 그사이 청구서가 바뀌었으면 409
 * { error: '청구서 내용이 바뀌었어요 — 다시 확인해 주세요. …', changed: true, caseIds: 지금 담긴 건 }. 본문이 없으면 예전처럼 비교하지 않는다
 */
export const POST = handler(async (ctx, req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = cleanId((await params).id);
  const raw = await req.text();
  let seen: string[] | undefined;
  if (raw.trim()) {
    let b: unknown;
    try {
      b = JSON.parse(raw);
    } catch {
      throw new AppError("요청 형식이 올바르지 않아요.");
    }
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new AppError("요청 형식이 올바르지 않아요.");
    const ids = (b as { caseIds?: unknown }).caseIds;
    if (ids !== undefined) seen = cleanCaseIds(ids);
  }
  return sendClaim(ctx, id, seen ? { caseIds: seen } : undefined);
});
