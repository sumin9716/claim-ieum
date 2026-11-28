import { handler } from "@/lib/http";
import { claimsOf, discardDraft } from "@/lib/claims";
import { AppError } from "@/lib/core";
import { cleanId } from "../_lib";

type Params = { params: Promise<{ id: string }> };

/**
 * 청구서 하나의 지금 상태. 화면이 몇 초마다 불러 서류 읽기 진행(review.done / review.total)과 심사 단계를 보여 준다.
 * claimsOf 를 거치는 까닭: 멈춘 서류 읽기를 이어 하고, 지급 완료 알림을 한 번 보내는 일을 본체가 거기서 한다.
 */
export const GET = handler(async (ctx, _req: Request, { params }: Params) => {
  const id = cleanId((await params).id);
  const claim = claimsOf(ctx.subject.id).find((c) => c.id === id);
  if (!claim) throw new AppError("그 청구서를 찾지 못했어요.", 404);
  return { claim };
});

/** 준비해 둔 청구서를 지운다 (보낸 청구서는 지울 수 없다) */
export const DELETE = handler(async (ctx, _req: Request, { params }: Params) => discardDraft(ctx, cleanId((await params).id)));
