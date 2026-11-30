import { NextResponse } from "next/server";
import { dbStats, today } from "@/lib/db";
import { logRequest } from "@/lib/http";
import { bearerMatches, consolesEnabled } from "@/lib/limits/config";
import { metrics } from "@/lib/obs";

export const dynamic = "force-dynamic";

/**
 * 살아 있는가 (6차 A16 · ENG-11). 로드 밸런서·감시가 부르는 곳 — 입구 화면(/)을 쓰지 않는다.
 * 쓰기 0: DB 는 읽기(PRAGMA)만 한다. 로그인이 없다.
 *   200 { ok: true, status: "ok", time, today, db: { journal }, consoles }
 *   503 { ok: false, status: "db_error" }   DB 를 읽지 못함
 * ?detail=1 이면 지표(요청 상태·지연, 판독 대기, 받은 서류 검토 실패, DB 빈 쪽)를 더한다 — 사람 정보는 없다.
 *   INTERNAL_TICK_TOKEN 이 있으면 'Authorization: Bearer <토큰>' 이 맞을 때만 준다(내부 호출과 같은 토큰).
 */
export async function GET(req: Request) {
  const started = performance.now();
  let res: NextResponse;
  try {
    const s = dbStats();
    const out: Record<string, unknown> = {
      ok: true, status: "ok", time: new Date().toISOString(), today: today(), db: { journal: s.journal }, consoles: consolesEnabled(),
    };
    if (new URL(req.url).searchParams.get("detail") === "1") {
      const token = process.env.INTERNAL_TICK_TOKEN?.trim();
      if (!token || bearerMatches(req.headers, token)) out.metrics = metrics();
      else out.metrics = null;
    }
    res = NextResponse.json(out);
  } catch (e) {
    console.error("health: DB 를 읽지 못했어요", e);
    res = NextResponse.json({ ok: false, status: "db_error" }, { status: 503 });
  }
  res.headers.set("Cache-Control", "no-store");
  logRequest(req, res.status, started);
  return res;
}
