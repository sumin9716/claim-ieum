/**
 * 검색 (STACK-SPEC §7) — 화면(/search)과 API(GET /api/search)는 이 파일만 본다.
 *
 *   search(ctx, q, opts)   SEARCH_API_URL·SEARCH_API_TOKEN 이 있으면 ops(Elasticsearch)에 묻고, 없거나 답이 없으면 내장 검색으로 대신한다.
 *                          돌려주는 모양은 같고 engine(builtin | elasticsearch)·fallback(대신한 까닭)만 다르다.
 *                          언제나 ctx.subject 의 자료만 — 가족이 대신 볼 때는 ctx 가 이미 보기 권한을 확인했다.
 *   syncSoon(subjectId)    쓰기 뒤 그 사람의 색인을 맞춰 달라고 ops 에 알린다(기다리지 않음, 실패해도 본 흐름에 영향 없음). ops 를 안 쓰면 아무 일도 안 함
 *   searchHealth()         /api/health 의 search 칸 { engine, ok[, error] } (10초 기억)
 *   checkQuery(q)          화면·API 가 같은 말로 거르는 질의 검사
 *
 * 색인이 늦을 수 있는 것: 쓰기 뒤 맞추기(syncSoon)는 기다리지 않고, 판독·지급처럼 요청 밖에서 바뀌는 것도 있다.
 * 그래서 ops 로 찾을 때는 **찾기 직전에 그 사람의 색인을 한 번 맞춘다**(0.5초 제한 — 바뀐 것이 없으면 수십 ms).
 * 그래도 ops 의 색인이 늦어 지금 없는 건·서류가 나오면, 그 사람의 지금 행과 견줘 없는 것은 결과에서 뺀다(지운 것이 보이지 않게).
 */
import type { Ctx } from "@/lib/core";
import { AppError } from "@/lib/core";
import { all } from "@/lib/db";
import { log } from "@/lib/obs/log";
import { builtinSearch, hrefOf } from "./builtin";
import { MAX_Q, parseQuery } from "./query";
import { remoteConfig, remoteHealth, remoteSearch, remoteSync, SearchUnavailable, SYNC_TIMEOUT_MS } from "./remote";
import { SEARCH_TYPES, type SearchHit, type SearchOptions, type SearchResult, type SearchType } from "./types";
import { today } from "@/lib/db";

export { exampleQueries } from "./builtin";
export { markParts, snippetParts } from "./query";
export { SEARCH_TYPES, type SearchHit, type SearchResult, type SearchType, type SearchOptions, type FallbackReason } from "./types";

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 50;
export const EMPTY_TEXT = "찾을 말을 넣어 주세요.";
export const TOO_LONG_TEXT = `찾을 말은 ${MAX_Q}자까지 넣을 수 있어요.`;
export const NO_WORDS_TEXT = "병원 이름, 병명, 날짜처럼 찾을 말을 넣어 주세요.";

/** 지금 쓰는 엔진 (설정만 본다 — 실제로 답하는지는 searchHealth) */
export const searchEngine = (): "builtin" | "elasticsearch" => (remoteConfig() ? "elasticsearch" : "builtin");

/** 질의 검사 — 비었거나 100자를 넘거나 찾을 낱말·날짜가 없으면 400 의 글 */
export function checkQuery(raw: unknown): string {
  const q = typeof raw === "string" ? raw.trim() : "";
  if (!q) throw new AppError(EMPTY_TEXT, 400);
  if (q.length > MAX_Q) throw new AppError(TOO_LONG_TEXT, 400);
  const pq = parseQuery(q, today());
  if (!pq.words.length && !pq.dates.length) throw new AppError(NO_WORDS_TEXT, 400);
  return q;
}

/** 'cases,claims' 같은 글 → 종류 목록. 모르는 것이 있으면 400 */
export function parseTypes(raw: string | null | undefined): SearchType[] {
  if (!raw) return [...SEARCH_TYPES];
  const want = raw.split(",").map((s) => s.trim()).filter(Boolean);
  const bad = want.filter((t) => !(SEARCH_TYPES as readonly string[]).includes(t));
  if (bad.length || !want.length) throw new AppError(`types 는 ${SEARCH_TYPES.join(",")} 가운데에서 골라요.`, 400);
  return [...new Set(want)] as SearchType[];
}

const clampLimit = (n: number | undefined) => Math.max(1, Math.min(MAX_LIMIT, Math.floor(Number.isFinite(n) ? (n as number) : DEFAULT_LIMIT)));

/** ops 결과 가운데 그 사람의 지금 행에 없는 건·청구서·서류(색인이 늦은 것)를 뺀다 — 지운 서류가 결과에 남지 않게 */
function keepLive(subjectId: string, hits: Omit<SearchHit, "href">[]): Omit<SearchHit, "href">[] {
  const ids = (type: SearchType) => hits.filter((h) => h.type === type).map((h) => h.id);
  const live = new Set<string>();
  const check = (type: SearchType, sql: string) => {
    const want = ids(type);
    if (!want.length) return;
    for (const r of all<{ id: string }>(`${sql} AND id IN (${want.map(() => "?").join(", ")})`, subjectId, ...want)) live.add(`${type}:${r.id}`);
  };
  check("cases", "SELECT id FROM ci_cases WHERE userId = ?");
  check("claims", "SELECT id FROM ci_claims WHERE userId = ?");
  check("docs", "SELECT id FROM ci_docs WHERE userId = ? AND status <> 'rejected'");
  return hits.filter((h) => h.type === "hospitals" || live.has(`${h.type}:${h.id}`));
}

/**
 * 찾기. q 는 checkQuery 를 거친 글이어야 한다(아니면 여기서 거른다).
 * ops 를 쓰도록 설정됐는데 답이 없으면 내장 검색으로 대신하고 fallback 에 까닭을 적는다(화면은 작게 알린다).
 */
export async function search(ctx: Ctx, rawQ: string, opts: SearchOptions = {}): Promise<SearchResult> {
  const q = checkQuery(rawQ);
  const types = opts.types?.length ? [...new Set(opts.types)] : [...SEARCH_TYPES];
  const limit = clampLimit(opts.limit);
  const subjectId = ctx.subject.id;
  const cfg = remoteConfig();
  if (!cfg) return builtinSearch(subjectId, q, types, limit);

  const t0 = performance.now();
  try {
    // 찾기 직전에 그 사람의 색인을 맞춘다 (판독·지급처럼 요청 밖에서 바뀐 것까지). 연결이 안 되면 찾기도 안 될 테니 바로 내장 검색으로
    try {
      await remoteSync(cfg, subjectId, SYNC_TIMEOUT_MS);
    } catch (e) {
      if (e instanceof SearchUnavailable && e.reason === "unreachable") throw e;
    }
    const r = await remoteSearch(cfg, subjectId, q, types, limit);
    const kept = keepLive(subjectId, r.hits);
    const counts = { ...r.counts } as Partial<Record<SearchType, number>>;
    for (const t of types) {
      const dropped = r.hits.filter((h) => h.type === t).length - kept.filter((h) => h.type === t).length;
      if (dropped) counts[t] = Math.max(0, (counts[t] ?? 0) - dropped);
    }
    return {
      q, engine: "elasticsearch", fallback: null, took: Math.round(performance.now() - t0),
      total: Object.values(counts).reduce((a, b) => a + (b ?? 0), 0), counts,
      hits: kept.map((h) => ({ ...h, date: h.date ?? null, href: hrefOf(h.type, h.id, h.fields) })),
    };
  } catch (e) {
    const reason = e instanceof SearchUnavailable ? e.reason : "unavailable";
    log({ ev: "search.fallback", lvl: "warn", reason, detail: e instanceof Error ? e.message : String(e) });
    return { ...builtinSearch(subjectId, q, types, limit), fallback: reason };
  }
}

// ───────────────────────── 쓰기 뒤 색인 맞추기 ─────────────────────────

const inflight = new Map<string, Promise<void>>();
const again = new Set<string>();
/** 맞추기의 시간 제한 — 찾기 직전 맞추기보다 넉넉하다(요청을 기다리게 하지 않으므로) */
export const SYNC_SOON_TIMEOUT_MS = 5000;

/**
 * 쓰기 뒤 그 사람의 색인을 맞춰 달라고 알린다 — 기다리지 않는다. 같은 사람의 맞추기가 돌고 있으면 끝난 뒤 한 번만 더 한다.
 * ops 를 쓰지 않으면(SEARCH_API_URL 없음) 아무것도 하지 않는다 — 기본 실행의 동작은 그대로다.
 */
export function syncSoon(subjectId: string): void {
  const cfg = remoteConfig();
  if (!cfg || !subjectId) return;
  if (inflight.has(subjectId)) {
    again.add(subjectId);
    return;
  }
  const run = async (): Promise<void> => {
    try {
      await remoteSync(cfg, subjectId, SYNC_SOON_TIMEOUT_MS);
    } catch (e) {
      log({ ev: "search.sync", lvl: "warn", reason: e instanceof SearchUnavailable ? e.reason : "error" });
    }
    if (again.delete(subjectId)) return run();
  };
  const p = run().finally(() => inflight.delete(subjectId));
  inflight.set(subjectId, p);
}

/** 시험용: 돌고 있는 맞추기를 기다린다 */
export async function flushSearchSync(): Promise<void> {
  while (inflight.size) await Promise.all([...inflight.values()]);
}

// ───────────────────────── 헬스 ─────────────────────────

const HEALTH_TTL_MS = 10_000;
let healthCache: { at: number; ok: boolean; error?: string } | null = null;

/** /api/health 의 search 칸. 내장 검색이면 언제나 ok. ops 면 /ops/healthz 의 search.ok (2초 제한, 10초 기억, 쓰기 없음) */
export async function searchHealth(): Promise<{ engine: "builtin" | "elasticsearch"; ok: boolean; error?: string }> {
  const cfg = remoteConfig();
  if (!cfg) return { engine: "builtin", ok: true };
  const now = Date.now();
  if (!healthCache || now - healthCache.at >= HEALTH_TTL_MS) healthCache = { at: now, ...(await remoteHealth(cfg)) };
  return { engine: "elasticsearch", ok: healthCache.ok, ...(healthCache.error ? { error: healthCache.error } : {}) };
}

/** 시험용: 헬스 기억을 비운다 */
export function forgetSearchHealth(): void {
  healthCache = null;
}
