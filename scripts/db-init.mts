/**
 * npm run db:init — PostgreSQL 스키마를 만들고 시연 자료를 시드한다. 이미 같은 판이 있으면 그대로 둔다 (STACK-SPEC §4 · B03).
 * npm run db:reset — 지우고 다시 만든다. DB_ALLOW_RESET=1 이 있어야 한다(이 스키마의 표와 자료를 모두 지운다).
 *
 *   DATABASE_URL=postgres://… [DATABASE_SCHEMA=public] npm run db:init [-- --grant <앱 계정>] [-- --json]
 *   DATABASE_URL=postgres://… DB_ALLOW_RESET=1 npm run db:reset
 *
 * 표를 만드는 일(DDL)은 이 명령만 한다 — 마이그레이션 계정(표 주인)으로 돌린다. 앱(web)은 DML 만 하는 계정으로 붙을 수 있다:
 *   --grant <계정>  그 계정에 스키마의 USAGE 와 표의 SELECT·INSERT·UPDATE·DELETE(시드 사본 seed__* 포함),
 *                   자동 번호(시퀀스)의 USAGE·SELECT·UPDATE 를 준다 (CREATE·TRUNCATE 는 주지 않는다 — 앱이 요청 중에 표를 만들 수 없다).
 *                   infra/sql/roles.sql 의 claim_app 과 같은 권한이다
 * 판이 다르면(코드가 새 판) db:init 은 멈추고 db:reset 을 하라고 말한다(시연 DB 라 옮기지 않고 새로 만든다).
 * DATABASE_URL 이 없으면 SQLite(DB_PATH, 기본 .data/app.db)를 열어 같은 일을 한다(판이 다르면 SQLite 는 늘 새로 만든다).
 *
 * 실행: node --experimental-transform-types --no-warnings --import ./scripts/lib/ts-register.mjs scripts/db-init.mts [--reset]
 * 끝나면 한 줄 JSON: {ok, driver, schema, version, created, reset, tables, ms}
 */
import process from "node:process";
import { all, closeDb, db, dbDriver, openPostgres, resetDemo, SCHEMA_VERSION } from "../src/lib/db.ts";
import { qi } from "../src/lib/db/schema.ts";
import { schemaName } from "../src/lib/db/pg.ts";

const args = process.argv.slice(2);
const reset = args.includes("--reset");
const gi = args.indexOf("--grant");
const grant = gi >= 0 ? args[gi + 1] : undefined;
const t0 = Date.now();

function main(): Record<string, unknown> {
  const driver = dbDriver();
  if (driver === "sqlite") {
    // SQLite 는 판이 다르면 열 때 늘 새로 만든다(DB_ALLOW_RESET 이 필요 없다). --reset 은 자료를 처음으로 되돌린다(resetDemo)
    db();
    if (reset) resetDemo();
    return { driver, path: process.env.DB_PATH ?? ".data/app.db", version: SCHEMA_VERSION, reset };
  }
  if (reset && process.env.DB_ALLOW_RESET !== "1") {
    throw new Error("db:reset 은 DB_ALLOW_RESET=1 일 때만 해요 — 이 스키마의 표와 자료를 모두 지웁니다.");
  }
  const schema = schemaName();
  const { created } = openPostgres({ forceReset: reset });
  const tables = all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
  if (grant) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(grant)) throw new Error(`--grant 계정 이름이 이상해요: ${grant}`);
    const role = qi(grant);
    db().exec(
      [
        `GRANT USAGE ON SCHEMA ${qi(schema)} TO ${role}`,
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${qi(schema)} TO ${role}`,
        `GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA ${qi(schema)} TO ${role}`,
      ].join(";\n"),
    );
  }
  return { driver, schema, version: SCHEMA_VERSION, created, reset, tables: tables.length, granted: grant ?? null };
}

try {
  const out = main();
  console.log(JSON.stringify({ ok: true, ...out, ms: Date.now() - t0 }));
  closeDb();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  console.log(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e), ms: Date.now() - t0 }));
  try { closeDb(); } catch { /* 이미 닫힘 */ }
  process.exitCode = 1;
}
