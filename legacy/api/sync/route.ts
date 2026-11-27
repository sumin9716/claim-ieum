import { handler } from "@/lib/http";
import { syncTreatments } from "@/lib/service";

export const POST = handler(async (ctx) => {
  const { added, unreadable, found, detection } = await syncTreatments(ctx.subject, ctx.me);
  return { added, unreadable, found, count: detection.gaps.length, total: detection.total };
});
