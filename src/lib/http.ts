import { NextResponse } from "next/server";
import { getCtx } from "./session";
import { AppError, type Ctx } from "./service";

/** 로그인 확인과 오류 변환을 한곳에서 처리하는 API 핸들러 래퍼 */
export function handler<A extends unknown[]>(fn: (ctx: Ctx, ...args: A) => Promise<unknown> | unknown) {
  return async (...args: A) => {
    try {
      const ctx = await getCtx();
      if (!ctx) return NextResponse.json({ error: "먼저 들어와 주세요." }, { status: 401 });
      return NextResponse.json((await fn(ctx, ...args)) ?? { ok: true });
    } catch (e) {
      if (e instanceof AppError) return NextResponse.json({ error: e.message }, { status: e.status });
      console.error(e);
      return NextResponse.json({ error: "잠시 문제가 생겼어요. 다시 해 주세요." }, { status: 500 });
    }
  };
}

export async function body<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new AppError("요청 형식이 올바르지 않아요.");
  }
}
