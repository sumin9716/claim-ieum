/**
 * 기존 시험 전체를 S3 보관(BLOB_STORE=s3)으로 돌린다 (STACK-SPEC §6) — S3 에뮬레이터(moto 등)에 붙는다.
 *   S3_ENDPOINT=http://127.0.0.1:55000 [S3_BUCKET=claimieum-blob-test] npx vitest run -c vitest.s3.config.mts
 *   DATABASE_URL 도 주면 PostgreSQL 드라이버와 함께(파일마다 임시 스키마 — tests/db.pg-setup.ts, SQLite 전용 시험은 뺌)
 * 시험 파일마다 접두사 t/<pid>-<난수>/ 를 쓰고 끝나면 비운다(tests/blob.s3-setup.ts). 버킷이 없으면 만든다(에뮬레이터).
 * 에뮬레이터는 아무 열쇠나 받는다 — AWS_ACCESS_KEY_ID 가 없으면 'test' 를 준다(실제 AWS 에는 쓰지 않는다).
 */
import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.mts";

/** vitest.pg.config.mts 의 SQLITE_ONLY 와 같다 (그 파일을 읽으면 DATABASE_URL 이 없을 때 멈추므로 여기 다시 적는다) */
const SQLITE_ONLY = ["tests/core.dbfile.test.ts"];

if (!process.env.S3_ENDPOINT) {
  console.error("S3 시험은 S3_ENDPOINT(에뮬레이터 주소)가 있어야 해요 (예: http://127.0.0.1:55000 — moto_server -p 55000)");
  process.exit(2);
}
const pg = !!process.env.DATABASE_URL;

export default mergeConfig(base, defineConfig({
  test: {
    env: {
      BLOB_STORE: "s3", S3_ENDPOINT: process.env.S3_ENDPOINT, S3_BUCKET: process.env.S3_BUCKET || "claimieum-blob-test",
      AWS_REGION: process.env.AWS_REGION || "ap-northeast-2",
      AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID || "test", AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY || "test",
      // tests/blob.flow.test.ts 의 s3 시나리오도 같은 에뮬레이터로
      S3_TEST_ENDPOINT: process.env.S3_ENDPOINT, S3_TEST_BUCKET: process.env.S3_BUCKET || "claimieum-blob-test",
      ...(pg ? { DATABASE_URL: process.env.DATABASE_URL } : {}),
    },
    setupFiles: [...(pg ? ["./tests/db.pg-setup.ts"] : []), "./tests/blob.s3-setup.ts"],
    exclude: pg ? [...SQLITE_ONLY] : [],
  },
}));
