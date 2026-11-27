import { handler } from "@/lib/http";
import { markAllRead, notificationsFor } from "@/lib/service";

export const GET = handler((ctx) => notificationsFor(ctx.me.id));
export const POST = handler((ctx) => {
  markAllRead(ctx.me.id);
});
