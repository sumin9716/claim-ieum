/**
 * ops(Django)의 검색 API 부르기 — 서버 쪽(web → ops)에서만 부른다. 브라우저는 ops 를 모른다(CSP connect-src 를 넓히지 않는다).
 *
 *   GET  {SEARCH_API_URL}/ops/api/search?q=&subject=&types=&limit=   Authorization: Bearer {SEARCH_API_TOKEN}
 *   POST {SEARCH_API_URL}/ops/api/index/sync  {"subject": …}
 *   GET  {SEARCH_API_URL}/ops/healthz                                (토큰 없음)
 *
 * 시간 제한이 짧다(검색 1.5초 · 맞추기 0.5초 · 헬스 2초). 답이 없거나 5xx·401·모양이 다르면 SearchUnavailable — 부르는 쪽이 내장 검색으로 대신한다.
 * 400(질의가 이상함)도 내장 검색으로 대신한다: web 이 먼저 거른 질의라 ops 와 web 의 규칙이 어긋난 경우뿐이고, 어르신에게는 결과가 낫다.
 */
import type { FallbackReason, SearchHit, SearchType } from "./types";

export const SEARCH_TIMEOUT_MS = 1500;
export const SYNC_TIMEOUT_MS = 500;
export const HEALTH_TIMEOUT_MS = 2000;

export interface RemoteConfig { url: string; token: string }

/** SEARCH_API_URL 과 SEARCH_API_TOKEN 이 둘 다 있을 때만 ops 를 쓴다 (하나만 있으면 내장 검색 — startupCheck 가 경고) */
export function remoteConfig(): RemoteConfig | null {
  const url = process.env.SEARCH_API_URL?.trim().replace(/\/+$/, "");
  const token = process.env.SEARCH_API_TOKEN?.trim();
  if (!url || !token) return null;
  return { url, token };
}

export class SearchUnavailable extends Error {
  constructor(public readonly reason: FallbackReason, message: string) {
    super(message);
    this.name = "SearchUnavailable";
  }
}

async function call(cfg: RemoteConfig, method: "GET" | "POST", path: string, timeoutMs: number, body?: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(cfg.url + path, {
      method,
      headers: { authorization: `Bearer ${cfg.token}`, accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch (e) {
    const name = (e as Error)?.name;
    if (name === "TimeoutError" || name === "AbortError") throw new SearchUnavailable("timeout", `ops ${path}: ${timeoutMs}ms 안에 답이 없음`);
    throw new SearchUnavailable("unreachable", `ops ${path}: 연결 실패`);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* 아래에서 모양을 본다 */
  }
  if (res.status === 401 || res.status === 403) throw new SearchUnavailable("unauthorized", `ops ${path}: ${res.status} — SEARCH_API_TOKEN 과 OPS_SERVICE_TOKEN 이 같은지`);
  if (!res.ok) {
    const code = (data as { error?: { code?: string } } | null)?.error?.code ?? String(res.status);
    throw new SearchUnavailable(res.status >= 500 ? "unavailable" : "bad_response", `ops ${path}: ${res.status} ${code}`);
  }
  return data;
}

interface OpsSearch { engine: string; took: number; total: number; counts: Record<string, number>; hits: Omit<SearchHit, "href">[] }

const isHit = (h: unknown): h is Omit<SearchHit, "href"> => {
  const x = h as Record<string, unknown> | null;
  return !!x && typeof x.type === "string" && typeof x.id === "string" && typeof x.title === "string" && typeof x.snippet === "string"
    && typeof x.fields === "object" && x.fields !== null;
};

export async function remoteSearch(cfg: RemoteConfig, subjectId: string, q: string, types: readonly SearchType[], limit: number): Promise<OpsSearch> {
  const qs = new URLSearchParams({ q, subject: subjectId, types: types.join(","), limit: String(limit) });
  const data = (await call(cfg, "GET", `/ops/api/search?${qs}`, SEARCH_TIMEOUT_MS)) as OpsSearch | null;
  if (!data || typeof data !== "object" || !Array.isArray(data.hits) || !data.hits.every(isHit) || typeof data.counts !== "object") {
    throw new SearchUnavailable("bad_response", "ops 검색 응답의 모양이 다름");
  }
  // 사람별 자료는 ops 가 subject 로 거른다. 그래도 모르는 종류는 버린다(화면이 그릴 수 없다)
  data.hits = data.hits.filter((h) => types.includes(h.type as SearchType));
  return data;
}

/** 그 사람의 색인을 지금 맞춘다. 실패는 던진다(부르는 쪽이 삼킨다) */
export async function remoteSync(cfg: RemoteConfig, subjectId: string, timeoutMs = SYNC_TIMEOUT_MS): Promise<{ indexed: number; deleted: number; took: number }> {
  return (await call(cfg, "POST", "/ops/api/index/sync", timeoutMs, { subject: subjectId })) as { indexed: number; deleted: number; took: number };
}

/** ops 의 /ops/healthz — 토큰 없음. search.ok 가 true 여야 쓸 수 있다 */
export async function remoteHealth(cfg: RemoteConfig): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${cfg.url}/ops/healthz`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS), cache: "no-store" });
    const j = (await res.json().catch(() => null)) as { search?: { ok?: boolean } } | null;
    if (!res.ok) return { ok: false, error: `http_${res.status}` };
    return j?.search?.ok ? { ok: true } : { ok: false, error: "search_down" };
  } catch (e) {
    const name = (e as Error)?.name;
    return { ok: false, error: name === "TimeoutError" || name === "AbortError" ? "timeout" : "unreachable" };
  }
}
