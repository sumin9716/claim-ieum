import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { settleDueClaims } from "@/lib/claims";

/**
 * 내부 tick — '때가 된 일'(지급·담당자 확인 알림, 멈춘 검토·보내기·올리기, 기한 D-30/14/7, 미전송 재알림)을 지금 한다 (6차 A04).
 * 서버 안 30초 주기(src/instrumentation.ts)와 같은 일이다. 바깥 스케줄러(운영이라면 EventBridge Scheduler 등)가 부르는 자리.
 * 몇 번 불러도 같은 알림을 두 번 보내지 않는다(claims.settleDueClaims).
 *
 * 누가 부를 수 있나:
 *   INTERNAL_TICK_TOKEN 이 있으면 'Authorization: Bearer <토큰>' 이 맞아야 한다(없거나 틀리면 401). 같은 토큰이 /api/health?detail=1 의 지표도 지킨다.
 *   없으면 같은 출처만 — 다른 사이트의 페이지가 브라우저로 부르지 못하게(Sec-Fetch-Site·Origin 확인). Origin 이 없는 도구(curl 등)는 받는다.
 * 응답: { ok: true, paid, notified, resumed }
 */
function json(data: unknown, status = 200): NextResponse {
  const res = NextResponse.json(data, { status });
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

function sameToken(got: string, want: string): boolean {
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** 같은 출처가 아니면 그 까닭 (src/app/api/demo/reset 과 같은 규칙) */
function crossOrigin(req: Request): string | null {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return `cross-site (${site})`;
  const origin = req.headers.get("origin");
  if (origin) {
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    let originHost = "";
    try {
      originHost = new URL(origin).host;
    } catch {
      return "bad origin";
    }
    if (!host || originHost !== host) return `origin ${origin}`;
  }
  return null;
}

export async function POST(req: Request) {
  const token = process.env.INTERNAL_TICK_TOKEN;
  if (token) {
    const got = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    if (!got || !sameToken(got, token)) return json({ error: "내부 호출 토큰이 맞지 않아요." }, 401);
  } else {
    const problem = crossOrigin(req);
    if (problem) {
      console.warn("내부 tick 을 거부했어요:", problem);
      return json({ error: "같은 서버에서만 부를 수 있어요." }, 403);
    }
  }
  try {
    return json({ ok: true, ...settleDueClaims() });
  } catch (e) {
    console.error("내부 tick 실패", e);
    return json({ error: "때가 된 일을 처리하지 못했어요." }, 500);
  }
}
