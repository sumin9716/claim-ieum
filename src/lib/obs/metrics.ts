/**
 * 운영 지표 (6차 A16 · ENG-11 · 운영 전환 B06 의 경보 재료): 요청(상태·지연), 판독 대기, 받은 서류 검토 실패, DB 빈 쪽.
 * 모두 읽기만 한다(쓰기 0). 한 프로세스의 값이다 — 서버가 여럿이면 서버마다 따로 센다(DB 에서 세는 검토 수는 같다).
 *
 * 모듈 경계 예외(관측성): 판독 대기는 claims/gate 의 readGateStats()(시험·점검용으로 이미 내보낸 함수), 검토 상태 수는 ci_claims 를
 * 읽기 전용으로 센다. 본체가 claims.opsStats() 같은 공개 함수를 내면 이 파일은 그것만 부르게 바꾼다(보고서 계약 참고).
 */
import { readGateStats } from "../claims/gate";
import { all, dbStats } from "../db";

const WINDOW = 500;
interface ReqStats {
  total: number;
  byClass: Record<"2xx" | "3xx" | "4xx" | "5xx", number>;
  rejected: Record<string, number>;
  /** 최근 WINDOW 개의 걸린 시간(ms) */
  recent: number[];
}
const g = globalThis as unknown as { __claimIeumReqStats?: ReqStats; __claimIeumStartedAt?: number };
const started = (g.__claimIeumStartedAt ??= Date.now());

function stats(): ReqStats {
  return (g.__claimIeumReqStats ??= { total: 0, byClass: { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0 }, rejected: {}, recent: [] });
}

/** 요청 하나를 센다 (handler 가 부른다). reason 은 입구에서 막은 까닭(413·415·429 등) */
export function recordRequest(status: number, ms: number, reason?: string): void {
  const s = stats();
  s.total++;
  const cls = status >= 500 ? "5xx" : status >= 400 ? "4xx" : status >= 300 ? "3xx" : "2xx";
  s.byClass[cls]++;
  if (reason) s.rejected[reason] = (s.rejected[reason] ?? 0) + 1;
  s.recent.push(ms);
  if (s.recent.length > WINDOW) s.recent.splice(0, s.recent.length - WINDOW);
}

function pct(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]);
}

export interface ReviewCounts {
  /** 보낸 청구의 받은 서류 검토: 기다림 / 읽는 중 / 일부만 확정 / 실패 */
  queued: number;
  running: number;
  partial: number;
  failed: number;
}

/** 판독 대기 (올린 사진의 판독 문 — 이 프로세스) */
export function ocrQueue(): { active: number; waiting: number; peak: number } {
  return readGateStats();
}

/** 받은 서류 검토 상태 수 (DB 전체, 읽기 전용) */
export function reviewCounts(): ReviewCounts {
  const out: ReviewCounts = { queued: 0, running: 0, partial: 0, failed: 0 };
  for (const r of all<{ s: string; n: number }>(
    "SELECT reviewState AS s, COUNT(*) AS n FROM ci_claims WHERE state = 'sent' AND reviewState IN ('queued','running','partial','failed') GROUP BY reviewState",
  )) {
    if (r.s in out) out[r.s as keyof ReviewCounts] = r.n;
  }
  return out;
}

export interface Metrics {
  uptimeSec: number;
  process: { pid: number; rssMB: number; heapMB: number };
  requests: { total: number; byClass: ReqStats["byClass"]; rejected: Record<string, number>; p50ms: number | null; p95ms: number | null };
  ocr: { active: number; waiting: number; peak: number } | null;
  reviews: ReviewCounts | null;
  db: { journal: string; pages: number; freePages: number; freeRatio: number } | null;
}

/** 지금 지표. 한 부분이 실패해도 나머지는 준다(그 부분은 null) */
export function metrics(): Metrics {
  const s = stats();
  const mem = process.memoryUsage();
  const safe = <T>(fn: () => T): T | null => {
    try {
      return fn();
    } catch {
      return null;
    }
  };
  return {
    uptimeSec: Math.round((Date.now() - started) / 1000),
    process: { pid: process.pid, rssMB: Math.round(mem.rss / 1048576), heapMB: Math.round(mem.heapUsed / 1048576) },
    requests: { total: s.total, byClass: { ...s.byClass }, rejected: { ...s.rejected }, p50ms: pct(s.recent, 50), p95ms: pct(s.recent, 95) },
    ocr: safe(ocrQueue),
    reviews: safe(reviewCounts),
    db: safe(dbStats),
  };
}
