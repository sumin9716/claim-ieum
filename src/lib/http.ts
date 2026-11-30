import { NextResponse } from "next/server";
import { ACTING, getCtx } from "./session";
import { AppError, type Ctx } from "./core";

/**
 * 청구이음 API 의 응답에는 건·서류·청구서 같은 개인 자료(이름·금액·질병분류기호)가 실린다.
 * 서류 이미지 응답과 같은 정책으로, 어디에도(브라우저·중간 프록시) 저장하지 않게 한다 (v3 검토 access-11).
 */
const NO_STORE = "private, no-store";

function json(data: unknown, status = 200): NextResponse {
  const res = NextResponse.json(data, { status });
  res.headers.set("Cache-Control", NO_STORE);
  return res;
}

/** 로그인 확인과 오류 변환을 한곳에서 처리하는 API 핸들러 래퍼 */
export function handler<A extends unknown[]>(fn: (ctx: Ctx, ...args: A) => Promise<unknown> | unknown) {
  return async (...args: A) => {
    try {
      const ctx = await getCtx();
      if (!ctx) return json({ error: "먼저 들어와 주세요." }, 401);
      if (ctx.actingExpired) {
        // 가족 연결이 끊긴 뒤 남은 '어르신 화면' 쿠키: 조용히 내 계정으로 바꿔 처리하지 않는다 (v3 검토 access-2).
        // 쿠키를 지워, 다시 시도하면 내 화면으로 처리된다
        const res = json({ error: "가족 연결이 끊어져서 그분 화면을 더 볼 수 없어요. 내 화면으로 돌아갈게요.", actingEnded: true }, 403);
        res.cookies.delete(ACTING);
        return res;
      }
      return json((await fn(ctx, ...args)) ?? { ok: true });
    } catch (e) {
      if (e instanceof AppError) return json({ ...e.extra, error: e.message }, e.status);
      console.error(e);
      return json({ error: "잠시 문제가 생겼어요. 다시 해 주세요." }, 500);
    }
  };
}

/**
 * 요청 본문(JSON 객체). JSON 이 아니거나, 객체가 아니면(null·배열·숫자·글자) 400.
 * 받는 쪽이 바로 구조 분해하므로 null 이 그대로 넘어가면 500 이 났다 (v3 검토 flow-11).
 */
export async function body<T>(req: Request): Promise<T> {
  let v: unknown;
  try {
    v = await req.json();
  } catch {
    throw new AppError("요청 형식이 올바르지 않아요.");
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw new AppError("요청 형식이 올바르지 않아요.");
  return v as T;
}
