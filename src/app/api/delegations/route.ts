import { body, handler } from "@/lib/http";
import { delegationsOf, requestDelegation } from "@/lib/service";

export const GET = handler((ctx) => delegationsOf(ctx.me.id));

export const POST = handler(async (ctx, req: Request) => {
  const b = await body<{ phone: string; relation: string; scope: string }>(req);
  return { id: requestDelegation(ctx.me, String(b.phone ?? ""), String(b.relation ?? ""), b.scope) };
});
