import { NextResponse } from "next/server";
import { blobHealth } from "@/lib/blob";
import { dbDriver, dbStats, today } from "@/lib/db";
import { logRequest } from "@/lib/http";
import { bearerMatches, consolesEnabled } from "@/lib/limits/config";
import { metrics } from "@/lib/obs";
import { searchHealth } from "@/lib/search";

export const dynamic = "force-dynamic";

/**
 * 살아 있는가 (6차 A16 · ENG-11). 로드 밸런서·감시가 부르는 곳 — 입구 화면(/)을 쓰지 않는다.
 * 쓰기 0: DB 는 읽기(PRAGMA)만 한다. 로그인이 없다.
 *   200 { ok: true, status: "ok", time, today, db: { journal, driver, ok }, blob: { driver, ok }, search: { engine, ok }, consoles }
 *       db.driver   sqlite | postgres (DATABASE_URL)
 *       blob.driver db | s3 (BLOB_STORE) — s3 면 접두사 아래를 한 건만 나열해 본다(쓰기 없음, 2초 제한, 10초 기억).
 *       S3 가 답하지 않으면 blob.ok false · status "degraded" 이지만 200·ok true 다: ok 와 HTTP 상태는 '이 인스턴스가 요청을 받을 수 있는가'(DB)이고,
 *       S3 장애는 인스턴스를 바꿔도 낫지 않으므로 로드 밸런서가 모든 인스턴스를 빼지 않게 한다 — 경보는 blob.ok 로 건다
 *       search.engine builtin | elasticsearch (SEARCH_API_URL·SEARCH_API_TOKEN) — elasticsearch 면 ops 의 /ops/healthz 를 본다(2초 제한, 10초 기억).
 *       ops·Elasticsearch 가 답하지 않으면 search.ok false · status "degraded" (200 — 검색은 내장 검색으로 대신하므로 blob 과 같은 까닭)
 *   503 { ok: false, status: "db_error" }   DB 를 읽지 못함
 * ?detail=1 이면 지표(요청 상태·지연, 판독 대기, 받은 서류 검토 실패, DB 빈 쪽)를 더한다 — 사람 정보는 없다.
 *   INTERNAL_TICK_TOKEN 이 있으면 'Authorization: Bearer <토큰>' 이 맞을 때만 준다(내부 호출과 같은 토큰).
 */
export async function GET(req: Request) {
  const started = performance.now();
  let res: NextResponse;
  try {
    const s = dbStats();
    const [blob, search] = await Promise.all([blobHealth(), searchHealth()]);
    const out: Record<string, unknown> = {
      ok: true, status: blob.ok && search.ok ? "ok" : "degraded", time: new Date().toISOString(), today: today(),
      db: { journal: s.journal, driver: dbDriver(), ok: true }, blob, search, consoles: consolesEnabled(),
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
