/**
 * test:pg 의 준비 (vitest.pg.config.mts setupFiles): 시험 파일마다 임시 스키마를 쓴다.
 *   이름: t_<프로세스>_<난수> — db() 가 처음 열 때 만들고 시드한다. 시드 사본은 <이름>__seed.
 *   끝나면 연결을 닫고 두 스키마를 지운다(남는 것이 없게). 이미 DATABASE_SCHEMA 를 준 시험은 그대로 둔다.
 */
import { randomBytes } from "node:crypto";
import { afterAll } from "vitest";
import { closeDb } from "@/lib/db";

const temp = !process.env.DATABASE_SCHEMA || process.env.DATABASE_SCHEMA.startsWith("t_");
const schema = `t_${process.pid}_${randomBytes(4).toString("hex")}`;
if (temp) process.env.DATABASE_SCHEMA = schema;

afterAll(async () => {
  closeDb();
  if (!temp) return;
  const { Client } = await import("pg");
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    await c.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await c.query(`DROP SCHEMA IF EXISTS "${schema}__seed" CASCADE`);
  } finally {
    await c.end();
  }
});
