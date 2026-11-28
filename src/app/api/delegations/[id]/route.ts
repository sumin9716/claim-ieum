import { body, handler } from "@/lib/http";
import { AppError, audit, decideDelegation, delegationsOf } from "@/lib/core";
import { run, tx } from "@/lib/db";

const ACTIONS = ["approve", "reject", "revoke"];

/**
 * 가족 연결을 허락·거절·해제한다. 대리 화면이 아니라 로그인한 본인(ctx.me) 자격으로만 한다.
 * 본문: { action: "approve" | "reject" | "revoke", scope?: "view" | "claim" }
 *
 * scope 는 허락할 때만 쓴다: 가족이 요청한 권한과 다르게(대개 더 좁게) 허락하려는 경우다.
 * core.decideDelegation 에는 권한을 바꾸는 인자가 없어서, 허락 직전에 여기서 요청의 권한을 고친다
 * (본인의, 아직 기다리는 요청만 — 같은 트랜잭션 안에서).
 */
export const PATCH = handler(async (ctx, req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const b = await body<{ action?: unknown; scope?: unknown }>(req);
  const action = String(b?.action ?? "");
  if (!ACTIONS.includes(action)) throw new AppError("알 수 없는 요청이에요.");
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,60}$/.test(id)) throw new AppError("요청 번호가 올바르지 않아요.");

  const scope = b?.scope;
  if (scope !== undefined && scope !== "view" && scope !== "claim") throw new AppError("권한 범위가 올바르지 않아요.");

  tx(() => {
    if (action === "approve" && scope) {
      const mine = delegationsOf(ctx.me.id).find((d) => d.id === id && d.seniorId === ctx.me.id && d.status === "pending");
      if (!mine) throw new AppError("본인만 허락하거나 거절할 수 있어요.", 403);
      if (mine.scope !== scope) {
        run("UPDATE delegations SET scope = ? WHERE id = ? AND seniorId = ? AND status = 'pending'", scope, id, ctx.me.id);
        audit(ctx.me.id, ctx.me.id, "delegation.scope", `${id} ${mine.scope}→${scope}`);
      }
    }
    decideDelegation(ctx.me, id, action);
  });
});
