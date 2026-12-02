/**
 * 검색의 계약 (web 의 /api/search 와 화면이 보는 모양). ops 의 검색 API 응답(ops/search/views.py)과 같은 모양에
 * 화면으로 가는 주소(href)와 어느 엔진이 답했는지(engine · fallback)를 더했다.
 */
export const SEARCH_TYPES = ["cases", "claims", "docs", "hospitals"] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];
/** 사람별 자료 — 언제나 ctx.subject 의 것만 */
export const USER_TYPES: readonly SearchType[] = ["cases", "claims", "docs"];

export interface SearchHit {
  type: SearchType;
  id: string;
  /** 제목 — 사람이 고친 병원 이름이면 '(직접 고친 이름 — 확인 전)'이 붙어 있다 */
  title: string;
  /** 요약 글. HTML 이스케이프된 글이고 맞은 자리만 <em>…</em> */
  snippet: string;
  date: string | null;
  score: number;
  /** 저장된 값 (ops 색인의 필드 — 종류마다 다르다: docs/STACK.md · ops/README.md) */
  fields: Record<string, unknown>;
  /** 이 결과를 누르면 가는 청구이음 화면 */
  href: string;
}

/**
 * engine: 답한 엔진. builtin = 앱 DB 를 직접 읽는 내장 검색(SEARCH_API_URL 이 없을 때의 기본), elasticsearch = ops 의 검색 API
 * fallback: ops 를 쓰도록 설정됐는데 답을 받지 못해 내장 검색으로 대신했을 때 그 까닭(null 이면 대신하지 않음)
 */
export type FallbackReason = "timeout" | "unreachable" | "unavailable" | "unauthorized" | "bad_response";
export interface SearchResult {
  q: string;
  engine: "builtin" | "elasticsearch";
  fallback: FallbackReason | null;
  took: number;
  total: number;
  counts: Partial<Record<SearchType, number>>;
  hits: SearchHit[];
}

export interface SearchOptions {
  types?: readonly SearchType[];
  /** 종류마다 최대 몇 개 (기본 20, 1~50) */
  limit?: number;
}
