import { body, handler } from "@/lib/http";
import { AppError, delegationsOf, requestDelegation } from "@/lib/core";

/** 내가 요청했거나 나에게 들어온 가족 연결 (기다리는 것과 연결된 것) */
export const GET = handler((ctx) => delegationsOf(ctx.me.id));

/**
 * 가족이 어르신께 연결을 요청한다. 본문: { phone, relation, scope: "view" | "claim" }
 * 요청은 언제나 로그인한 본인(ctx.me) 이름으로 간다.
 */
export const POST = handler(async (ctx, req: Request) => {
  const b = await body<{ phone?: unknown; relation?: unknown; scope?: unknown }>(req);
  const phone = String(b?.phone ?? "").trim();
  const relation = String(b?.relation ?? "").trim();
  if (!/^[0-9-]{9,13}$/.test(phone)) throw new AppError("휴대전화 번호를 010-0000-0000 처럼 적어 주세요.");
  if (!relation || relation.length > 10) throw new AppError("관계를 골라 주세요.");
  if (b?.scope !== "view" && b?.scope !== "claim") throw new AppError("어디까지 도울지 골라 주세요.");
  return { id: requestDelegation(ctx.me, phone, relation, b.scope) };
});
