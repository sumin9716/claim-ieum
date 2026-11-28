import { body, handler } from "@/lib/http";
import { claimView, discardDraft, draftClaim } from "@/lib/claims";
import { AppError } from "@/lib/core";
import { cleanCaseIds, cleanId } from "../../_lib";

/**
 * 보내지 못한 진료만 빼고 청구서를 다시 만든다 (병원이 응답하지 않을 때 나머지를 먼저 보내려고).
 * 본체에는 청구서를 고치는 함수가 없어서, 지우고(discardDraft) 남은 건으로 다시 만든다(draftClaim).
 * 다시 만들기가 실패하면 처음 건들로 되돌려 청구서가 사라지지 않게 한다.
 */
export const POST = handler(async (ctx, req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = cleanId((await params).id);
  const b = await body<{ exclude?: unknown }>(req);
  const exclude = new Set(cleanCaseIds(b?.exclude));
  const old = claimView(ctx, id);
  if (!old.waitingForOwner) throw new AppError("이미 보낸 청구서는 고칠 수 없어요.", 409);
  if (![...exclude].every((x) => old.caseIds.includes(x))) throw new AppError("청구서에 없는 진료예요.");
  const rest = old.caseIds.filter((x) => !exclude.has(x));
  if (!rest.length) throw new AppError("뺄 진료를 빼면 남는 진료가 없어요. 청구서를 지우거나 나중에 다시 보내 주세요.", 409);

  discardDraft(ctx, id);
  try {
    return { claim: draftClaim(ctx, rest), removed: [...exclude] };
  } catch (e) {
    try {
      draftClaim(ctx, old.caseIds);
    } catch (again) {
      console.error("청구서를 되돌리지 못했어요", id, again);
      throw new AppError("청구서를 다시 만들지 못했어요. ‘받을 돈’에서 진료를 다시 골라 주세요.", 409);
    }
    throw e;
  }
});
