/**
 * 병원 가상 시스템 API 의 공통 처리. 가상 기관 화면은 로그인이 없으므로 청구이음의 handler()(로그인 확인)를 쓰지 않는다.
 */
import { NextResponse } from "next/server";
import { logRequest } from "@/lib/http";

export const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** JSON 본문을 객체로 읽는다. 객체가 아니거나 깨졌으면 null */
export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const j: unknown = await req.json();
    return j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * 예상하지 못한 오류를 한국어 500 응답으로 바꾼다 (원인은 서버 로그에 남긴다). 요청 로그 한 줄도 여기서 (6차 A16).
 * 같은 출처·형식·본문 크기는 src/proxy.ts 가 이 API 앞에서 본다(로그인이 없어 handler 를 거치지 않는다).
 */
export function guarded<A extends unknown[]>(fn: (...args: A) => Promise<Response> | Response) {
  return async (...args: A): Promise<Response> => {
    const started = performance.now();
    const req = args[0] instanceof Request ? (args[0] as Request) : null;
    let res: Response;
    try {
      res = await fn(...args);
    } catch (e) {
      console.error(e);
      res = fail("병원 전산(가상)에서 문제가 생겼어요. 잠시 뒤 다시 해 주세요.", 500);
    }
    if (req) logRequest(req, res.status, started);
    return res;
  };
}
