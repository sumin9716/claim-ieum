import { body, handler } from "@/lib/http";
import { removeFromDraft } from "@/lib/claims";
import { cleanCaseIds, cleanId } from "../../_lib";

/**
 * 보내지 못한 진료만 빼고 청구서를 남긴다 (병원이 응답하지 않을 때 나머지를 먼저 보내려고).
 * 본체의 removeFromDraft 로 같은 청구서에서 그 건만 뺀다 — 전에는 지우고(discardDraft) 다시 만들어(draftClaim),
 * 가족이 준비한 청구서를 본인이 고치면 '청구서가 지워졌어요' 알림이 가고 준비한 사람이 본인으로 바뀌었다.
 *   본문 { exclude: 진료 건 id[] } → { claim, removed }
 *   404 없는 청구서 · 403 권한 없음 · 409 이미 보냄 / 다 빼면 남는 진료가 없음 / 뺀 진료 때문에 서류가 모자람 · 400 청구서에 없는 진료
 */
export const POST = handler(async (ctx, req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = cleanId((await params).id);
  const b = await body<{ exclude?: unknown }>(req);
  const exclude = cleanCaseIds(b?.exclude);
  return { claim: removeFromDraft(ctx, id, exclude), removed: exclude };
});
