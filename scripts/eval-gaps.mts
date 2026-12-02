/**
 * npm run eval:gaps — 미청구 탐지 평가를 돌린다 (tests/eval/gaps/gaps.eval.ts 를 묶음마다 vitest 로).
 *
 *   npm run eval:gaps                       조정 묶음(시연 인물 다섯)만. docs/gaps-eval.json · docs/gaps-eval.md 의 '최근' 판을 다시 쓴다
 *   npm run eval:gaps -- --holdout          보류 묶음 A·B 도 잰다 — 판마다 마지막에 한 번만 (규칙을 고치는 동안에는 쓰지 않는다)
 *   npm run eval:gaps -- --label "6차 후"   결과를 이 판 이름으로 적는다 (같은 이름·같은 묶음만 바뀌고 다른 판은 그대로)
 *   npm run eval:gaps -- --only holdB       한 묶음만 (tune | holdA | holdB)
 *   npm run eval:gaps -- --out DIR          json·md 를 docs/ 대신 이 폴더에 쓴다
 *   npm run eval:gaps -- --seal             보류 묶음의 지문을 tests/eval/gaps/holdout/SEAL.json 에 새로 적는다
 *                                           (생성기를 바꿨을 때만, 그리고 규칙을 고치기 전에만 — 봉인을 다시 하는 것이다)
 *
 * 묶음마다 기준일(DEMO_TODAY)이 달라 프로세스를 나눠 돌린다. 서버·HTTP 를 쓰지 않는다(내장 DB 를 메모리에 만든다) — 몇 초면 끝난다.
 * 프로젝트 루트에서 돌려야 한다.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";

const SETS = { tune: "2026-11-27", holdA: "2026-11-27", holdB: "2027-05-20" } as const;
type SetName = keyof typeof SETS;

const args = process.argv.slice(2);
const env: Record<string, string | undefined> = { ...process.env };
let holdout = false;
let only: SetName | null = null;
const need = (i: number, name: string): string => {
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) {
    console.error(`${name} 뒤에 값이 필요합니다.`);
    process.exit(2);
  }
  return v;
};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--holdout") holdout = true;
  else if (a === "--label") env.EVAL_GAPS_LABEL = need(i++, a);
  else if (a === "--out") env.EVAL_GAPS_OUT = path.resolve(need(i++, a));
  else if (a === "--seal") { env.EVAL_GAPS_SEAL = "1"; holdout = true; }
  else if (a === "--only") {
    const v = need(i++, a);
    if (!(v in SETS)) { console.error(`--only 는 ${Object.keys(SETS).join(" | ")} 가운데 하나입니다.`); process.exit(2); }
    only = v as SetName;
  } else if (a === "--help" || a === "-h") {
    console.log("사용법: npm run eval:gaps -- [--holdout] [--label 이름] [--only tune|holdA|holdB] [--out DIR] [--seal]");
    process.exit(0);
  } else {
    console.error(`모르는 옵션입니다: ${a} (--help 로 사용법을 볼 수 있습니다)`);
    process.exit(2);
  }
}

const sets: SetName[] = only ? [only] : holdout ? ["tune", "holdA", "holdB"] : ["tune"];
if (sets.some((s) => s !== "tune")) {
  console.log("※ 보류 묶음을 잽니다. 규칙(찾기·어림·순서·신호)을 고치는 담당은 이 결과를 보며 규칙을 고치지 않습니다 — 판마다 마지막에 한 번만 잽니다.");
}

const root = path.resolve(import.meta.dirname, "..");
const vitest = path.join(root, "node_modules", "vitest", "vitest.mjs");
// DATABASE_URL 이 있으면(운영 구성 — PostgreSQL) 묶음마다 새 스키마를 쓰고 끝나면 지운다. 메모리 SQLite 처럼 묶음마다 빈 DB 에서 시작해야
// 기준일이 다른 묶음(보류 B)과 보류 자료 넣기가 서로 섞이지 않는다 (STACK-SPEC C06 — 두 드라이버의 값이 같은지 견준다)
const pgSchemaOf = (s: string) => (env.DATABASE_URL ? `eval_${s.toLowerCase()}_${process.pid}` : undefined);
function dropPgSchema(schema: string) {
  const code = `const{Client}=require("pg");const c=new Client({connectionString:process.env.DATABASE_URL});`
    + `c.connect().then(async()=>{await c.query('DROP SCHEMA IF EXISTS "${schema}" CASCADE');await c.end();})`
    + `.catch(e=>{console.error(e.message);process.exit(1)})`;
  spawnSync(process.execPath, ["-e", code], { cwd: root, env, stdio: "inherit" });
}
for (const s of sets) {
  const schema = pgSchemaOf(s);
  const r = spawnSync(process.execPath, [vitest, "run", "--config", "tests/eval/gaps/vitest.config.mts"], {
    cwd: root, env: { ...env, EVAL_GAPS_SET: s, DEMO_TODAY: SETS[s], ...(schema ? { DATABASE_SCHEMA: schema } : {}) }, stdio: "inherit",
  });
  if (schema) dropPgSchema(schema);
  if (r.status !== 0) process.exit(r.status ?? 1);
}
