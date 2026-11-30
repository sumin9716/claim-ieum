import { AppError } from "@/lib/core";
import { markClaimedElsewhere } from "@/lib/claims";
import { handler } from "@/lib/http";
import { cleanId } from "../../../claims/_lib";

/**
 * (6차 A18) '이미 다른 곳에서 청구했어요' 표시 — 본문 {} 또는 { undo: true }(되돌리기). 본문이 비어 있어도 된다(표시).
 * 응답 { ok: true, case: CaseView } — 갱신된 건 (표시하면 stage 'skipped' · skipReason 'claimed_elsewhere' · open false, 되돌리면 다시 청구 대상).
 * 본인·'청구서 작성까지' 허락받은 가족만(보기만 403). 청구서에 담긴 건 409(본문 conflictClaimId) · 보낸 건 409 · 되돌릴 표시가 없음 409.
 */
export const POST = handler(async (ctx, req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const raw = (await req.text()).trim();
  let undo = false;
  if (raw) {
    let v: unknown;
    try {
      v = JSON.parse(raw);
    } catch {
      throw new AppError("요청 형식이 올바르지 않아요.");
    }
    if (v === null || typeof v !== "object" || Array.isArray(v)) throw new AppError("요청 형식이 올바르지 않아요.");
    const u = (v as { undo?: unknown }).undo;
    if (u !== undefined && typeof u !== "boolean") throw new AppError("되돌리기(undo)는 참·거짓으로 보내 주세요.");
    undo = u === true;
  }
  return { ok: true, case: markClaimedElsewhere(ctx, cleanId(id, "진료"), undo) };
});
