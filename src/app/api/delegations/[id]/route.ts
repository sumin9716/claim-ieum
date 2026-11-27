import { body, handler } from "@/lib/http";
import { decideDelegation } from "@/lib/service";

// 허락·거절·해제는 대리 화면이 아니라 로그인한 본인(me) 자격으로만 한다
export const PATCH = handler(async (ctx, req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { action } = await body<{ action: string }>(req);
  decideDelegation(ctx.me, (await params).id, action);
});
