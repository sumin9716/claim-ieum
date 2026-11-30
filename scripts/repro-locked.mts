/**
 * 두 프로세스가 같은 DB 파일에 동시에 쓸 때 'database is locked' 가 바로 나는가 (6차 A16 끝 기준 ③ · ENG-01/ENG-15).
 *
 * 원래 재현(SC/improve/eng/multi.json, 6차 1라운드 scripts/repro-multi.mts): 같은 DB 를 쓰는 서버 둘에서 화면 조회·서류 검토가
 * 'database is locked' 로 실패했다 — busy_timeout 이 0 이라 다른 프로세스가 쓰는 동안 기다리지 않고 곧바로 오류를 냈다.
 *
 * 이 스크립트: 임시 DB 파일 하나를 진짜 src/lib/db.ts 로 만든 뒤, 자식 프로세스 둘이 같은 순간에 시작해 WINDOW 동안
 *   ① 쓰기 잠금을 잡은 채 30ms 머무는 트랜잭션(tx — BEGIN IMMEDIATE)   ② 한 문장 쓰기(자동 커밋)   ③ 읽기
 * 를 섞어 되풀이한다(한 번마다 10~30ms 쉰다 — 요청을 처리하는 사이). 서로의 쓰기 잠금과 부딪히는 순간이 수십 번 생긴다.
 * 잠김 오류(SQLITE_BUSY·database is locked)를 센다. 기다린 가장 긴 시간도 적는다(busy_timeout 5초보다 한참 짧아야 한다).
 *   통과 = 두 프로세스 모두 잠김 0 · 쓴 행 수 = 시도한 수
 *   --no-busy 는 대조군: 자식이 연결을 연 뒤 busy_timeout 을 0 으로 되돌린다(6차 전의 설정) — 잠김이 나야 이 시험이 뜻이 있다.
 *
 * 실행 (프로젝트 폴더에서):
 *   node --experimental-transform-types --no-warnings --import ./scripts/lib/ts-register.mjs scripts/repro-locked.mts [--no-busy] [--json] [--window 2000]
 * 종료 코드: 통과 0, 실패 1 (--no-busy 일 때는 잠김이 났으면 0 — 대조군이 '실패를 보였다').
 * tests/core.dbmulti.test.ts 가 이 스크립트를 두 번(설정 그대로·대조군) 돌린다.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SELF = new URL(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const REGISTER = path.join(ROOT, "scripts", "lib", "ts-register.mjs");
const DB_MODULE = path.join(ROOT, "src", "lib", "db.ts");

const isLocked = (e: unknown) => /database is locked|SQLITE_BUSY|database table is locked/i.test(String((e as Error)?.message ?? e));
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// ── 자식: 같은 시각에 시작해 쓰기·읽기를 섞어 되풀이 ──────────────────────────────
async function child(): Promise<void> {
  const name = opt("--child", "?");
  const startAt = Number(opt("--start-at", "0"));
  const windowMs = Number(opt("--window", "2000"));
  const { db, tx, run, all } = (await import(DB_MODULE)) as typeof import("../src/lib/db");
  db();
  if (args.includes("--no-busy")) db().exec("PRAGMA busy_timeout = 0");
  const out = { name, tries: 0, wrote: 0, reads: 0, locked: 0, other: 0, firstError: "" as string, journal: "", maxWaitMs: 0 };
  out.journal = String(Object.values(db().prepare("PRAGMA journal_mode").get() ?? {})[0]);
  while (Date.now() < startAt) sleepSync(5);
  const until = Date.now() + windowMs;
  let i = 0;
  while (Date.now() < until) {
    i++;
    out.tries++;
    const t0 = Date.now();
    try {
      if (i % 3 === 1) {
        // ① 쓰기 잠금을 50ms 쥐고 있는 트랜잭션
        tx(() => {
          run("INSERT INTO audit (at,actorId,subjectId,action,detail) VALUES (?,?,?,?,?)", new Date().toISOString(), `repro-${name}`, "repro", "repro.locked", String(i));
          sleepSync(30);
        });
      } else if (i % 3 === 2) {
        // ② 한 문장 쓰기 (자동 커밋)
        run("INSERT INTO audit (at,actorId,subjectId,action,detail) VALUES (?,?,?,?,?)", new Date().toISOString(), `repro-${name}`, "repro", "repro.locked", String(i));
      } else {
        // ③ 읽기 (WAL 에서는 쓰기를 기다리지 않는다)
        all("SELECT COUNT(*) AS n FROM audit WHERE action = 'repro.locked'");
        out.reads++;
        out.tries--;
        sleepSync(10 + (i % 5) * 5);
        continue;
      }
      out.wrote++;
    } catch (e) {
      if (isLocked(e)) out.locked++;
      else out.other++;
      if (!out.firstError) out.firstError = String((e as Error)?.message ?? e).slice(0, 160);
    }
    out.maxWaitMs = Math.max(out.maxWaitMs, Date.now() - t0);
    sleepSync(10 + (i % 5) * 5);
  }
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

// ── 부모: DB 를 만들고 자식 둘을 같은 시각에 시작 ─────────────────────────────────
function spawnChild(extra: string[], env: Record<string, string>): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", "--import", REGISTER, SELF.pathname, ...extra], {
      cwd: ROOT, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, out, err }));
  });
}

async function parent(): Promise<number> {
  const noBusy = args.includes("--no-busy");
  const windowMs = opt("--window", "2000");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claim-ieum-locked-"));
  const file = path.join(dir, "app.db");
  const env = { DB_PATH: file, DEMO_TODAY: "2026-11-27" };
  try {
    // 먼저 한 프로세스가 DB 를 만들어 둔다 (시드는 시험 대상이 아니다)
    const init = await spawnChild(["--child", "init", "--start-at", "0", "--window", "0"], env);
    if (init.code !== 0) throw new Error(`DB 만들기 실패: ${init.err.slice(0, 400)}`);
    const startAt = Date.now() + 1500;
    const common = ["--start-at", String(startAt), "--window", windowMs, ...(noBusy ? ["--no-busy"] : [])];
    const [a, b] = await Promise.all([spawnChild(["--child", "A", ...common], env), spawnChild(["--child", "B", ...common], env)]);
    const rows = [a, b].map((r) => {
      const line = r.out.trim().split("\n").pop() ?? "";
      try {
        return JSON.parse(line) as { name: string; tries: number; wrote: number; locked: number; other: number; journal: string; maxWaitMs: number; firstError: string };
      } catch {
        throw new Error(`자식 결과를 읽지 못했어요: ${r.err.slice(0, 400)}`);
      }
    });
    const locked = rows.reduce((n, r) => n + r.locked, 0);
    const other = rows.reduce((n, r) => n + r.other, 0);
    const missing = rows.reduce((n, r) => n + (r.tries - r.wrote), 0);
    // 둘 다 실제로 썼어야 부딪힘을 본 것이다(한쪽이 내내 기다리기만 했으면 시험이 아니다)
    const pass = locked === 0 && other === 0 && missing === 0 && rows.every((r) => r.wrote >= 10);
    const report = { mode: noBusy ? "no-busy(대조군)" : "설정 그대로", windowMs: Number(windowMs), locked, other, missing, pass, children: rows };
    if (args.includes("--json")) process.stdout.write(`${JSON.stringify(report)}\n`);
    else {
      console.log(JSON.stringify(report, null, 1));
      console.log(noBusy ? (locked > 0 ? `대조군: 잠김 ${locked}번 — busy_timeout 이 없으면 바로 실패한다` : "대조군인데 잠김이 없었다 — 부딪힘이 생기지 않은 것") : pass ? "통과: 두 프로세스가 함께 써도 잠김 0" : "실패");
    }
    return noBusy ? (locked > 0 ? 0 : 1) : pass ? 0 : 1;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (args.includes("--child")) {
  await child();
} else {
  process.exitCode = await parent();
}
