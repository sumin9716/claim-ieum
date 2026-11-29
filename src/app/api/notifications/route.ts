import { handler } from "@/lib/http";
import { markAllRead, markRead, notificationsFor } from "@/lib/core";

export const GET = handler((ctx) => notificationsFor(ctx.me.id));

/** 읽음 처리. 본문 { id } 가 있으면 그 알림 하나만, 없으면(본문 없음) 모두 */
export const POST = handler(async (ctx, req: Request) => {
  const b = (await req.json().catch(() => null)) as { id?: unknown } | null;
  if (b && typeof b === "object" && b.id !== undefined) {
    const id = Number(b.id);
    if (!Number.isInteger(id) || !markRead(ctx.me.id, id)) return { ok: false };
    return { ok: true };
  }
  markAllRead(ctx.me.id);
});
