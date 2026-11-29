import { body, handler } from "@/lib/http";
import { AppError, decideDelegation } from "@/lib/core";

const ACTIONS = ["approve", "reject", "revoke"];

/**
 * 가족 연결을 허락·거절·해제한다. 대리 화면이 아니라 로그인한 본인(ctx.me) 자격으로만 한다.
 * 본문: { action: "approve" | "reject" | "revoke", scope?: "view" | "claim" }
 * scope 는 허락할 때만 쓴다: 가족이 요청한 권한과 다르게(대개 더 좁게) 허락하려는 경우다 (core.decideDelegation 이 처리한다).
 */
export const PATCH = handler(async (ctx, req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const b = await body<{ action?: unknown; scope?: unknown }>(req);
  const action = String(b?.action ?? "");
  if (!ACTIONS.includes(action)) throw new AppError("알 수 없는 요청이에요.");
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,60}$/.test(id)) throw new AppError("요청 번호가 올바르지 않아요.");

  const scope = b?.scope;
  if (scope !== undefined && scope !== "view" && scope !== "claim") throw new AppError("권한 범위가 올바르지 않아요.");
  decideDelegation(ctx.me, id, action, scope);
});
