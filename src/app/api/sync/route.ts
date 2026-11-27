import { handler } from "@/lib/http";
import { syncTreatments } from "@/lib/service";

export const POST = handler((ctx) => {
  const { added, found, detection } = syncTreatments(ctx.subject, ctx.me);
  return { added, found, count: detection.gaps.length, total: detection.total };
});
