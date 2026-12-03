/**
 * 요청 수 제한 — DB 토큰 통 (6차 A13 · ENG-07). 서버 프로세스가 여럿이어도(같은 DB) 한 사람의 몫을 함께 센다.
 *
 * 통 하나 = (묶음, 사람). 통에는 burst 개까지 차고, 분당 perMin 개씩 다시 찬다. 요청 하나가 한 개를 쓴다.
 * 쓰기 한 문장(INSERT … ON CONFLICT … WHERE)으로 '남았으면 하나 빼기'를 하므로 프로세스가 둘이어도 두 번 세지 않는다.
 * 표(rate_buckets)는 core 모듈의 것이다(schema-core.ts) — 시연 자료 되돌리기 때 함께 비운다.
 */
import { get, run } from "../db";
import type { RateConfig } from "./config";

export type RateVerdict = { ok: true } | { ok: false; retryAfterSec: number };

let warned = false;

/**
 * 하나를 쓴다. 남은 것이 없으면 { ok: false, retryAfterSec }.
 * 표가 없는 옛 DB(스키마를 바꾸기 전 파일)면 제한하지 않고 한 번만 경고한다 — 시연 자료 되돌리기로는 표가 생기지 않으니 .data 를 지우고 다시 띄운다.
 */
export function takeToken(key: string, who: string, cfg: RateConfig, now: number = Date.now()): RateVerdict {
  const k = `${key}:${who}`;
  const perMs = cfg.perMin / 60_000;
  try {
    const changed = Number(
      run(
        // 지금 줄의 열은 표 이름을 붙여 적는다(rate_buckets.tokens) — PostgreSQL 은 붙이지 않으면 EXCLUDED 와 헷갈린다고 거부한다. SQLite 도 같은 뜻
        `INSERT INTO rate_buckets (k, tokens, at) VALUES (?1, ?2 - 1, ?3)
         ON CONFLICT(k) DO UPDATE SET tokens = MIN(?2, rate_buckets.tokens + MAX(0, ?3 - rate_buckets.at) * ?4) - 1, at = ?3
         WHERE MIN(?2, rate_buckets.tokens + MAX(0, ?3 - rate_buckets.at) * ?4) >= 1`,
        k, cfg.burst, now, perMs,
      ).changes,
    );
    if (changed > 0) return { ok: true };
    const row = get<{ tokens: number; at: number }>("SELECT tokens, at FROM rate_buckets WHERE k = ?", k);
    const have = row ? Math.min(cfg.burst, row.tokens + Math.max(0, now - row.at) * perMs) : 0;
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((1 - have) / perMs / 1000)) };
  } catch (e) {
    if (e instanceof Error && /no such table: rate_buckets/.test(e.message)) {
      if (!warned) {
        warned = true;
        console.warn("요청 수 제한 표(rate_buckets)가 없는 옛 DB 예요 — 제한 없이 처리합니다. .data 폴더를 지우고 다시 띄우면 생깁니다.");
      }
      return { ok: true };
    }
    throw e;
  }
}
