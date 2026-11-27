import { body, handler } from "@/lib/http";
import { claimsOf, submitClaims } from "@/lib/service";

export const GET = handler((ctx) => claimsOf(ctx.subject.id));

export const POST = handler(async (ctx, req: Request) => {
  const b = await body<{ treatmentIds: string[]; photos?: Record<string, string> }>(req);
  return submitClaims(ctx, b.treatmentIds, b.photos ?? {});
});
