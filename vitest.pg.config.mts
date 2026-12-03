/**
 * npm run test:pg — 기존 시험 전체를 PostgreSQL 드라이버로 돌린다 (STACK-SPEC §4).
 *   DATABASE_URL=postgres://… npx vitest run -c vitest.pg.config.mts
 * 시험 파일마다 임시 스키마(t_<pid>_<난수>)를 만들고 끝나면 지운다(tests/db.pg-setup.ts). 시드 사본 스키마(<스키마>__seed)도 함께.
 * SQLite 에서만 뜻이 있는 시험은 여기서만 뺀다(지우지 않는다) — 아래 SQLITE_ONLY 와 그 까닭.
 */
import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.mts";

if (!process.env.DATABASE_URL) {
  console.error("test:pg 는 DATABASE_URL 이 있어야 해요 (예: postgres://postgres@127.0.0.1:5432/claimieum)");
  process.exit(2);
}

/** SQLite 에서만 뜻이 있는 시험 (PostgreSQL 실행에서만 뺀다) */
export const SQLITE_ONLY = [
  // 파일 DB 의 WAL·busy_timeout·VACUUM·VACUUM INTO 백업·두 프로세스의 파일 잠금(scripts/repro-locked.mts) — PostgreSQL 에는 없는 개념이다.
  // PostgreSQL 의 같은 성질(여러 프로세스의 쓰기 묶음, 초기화 한 번)은 tests/db.pg.test.ts 가 본다
  "tests/core.dbfile.test.ts",
];

export default mergeConfig(base, defineConfig({
  test: {
    env: { DATABASE_URL: process.env.DATABASE_URL },
    setupFiles: ["./tests/db.pg-setup.ts"],
    exclude: [...SQLITE_ONLY],
  },
}));
