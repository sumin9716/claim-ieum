/**
 * PostgreSQL 드라이버의 '여러 프로세스' 성질을 자식 프로세스로 확인한다 (tests/db.pg.test.ts 가 부른다 · STACK-SPEC §4 · B01 · B03).
 * 한 프로세스 안에서는 연결이 하나(주 스레드가 답을 기다리며 멈춘다)라 프로세스 사이의 부딪힘은 자식으로만 만들 수 있다.
 *
 *   --mode open      스키마를 연다(비었으면 만들고 시드). {created, users} 를 적는다 — 셋이 동시에 열어도 만든 것은 하나여야 한다
 *   --mode race      tx() 안에서 '읽고 하나 더해 쓰기'를 N 번 (--n). 둘이 동시에 돌아도 잃는 쓰기가 없어야 한다(advisory lock)
 *   --mode app       앱 계정(DDL 권한 없음)으로: 읽기·찾기·되돌리기가 되고, 표 만들기는 거부된다
 *   --mode version   판을 다르게 적은 스키마를 열어 본다 — DB_ALLOW_RESET 이 없으면 거부, 있으면 다시 만든다
 *   --mode outage    DB 가 잠시 내려갔다 돌아온다(검증 VDB-1): 이 스크립트가 띄운 TCP 중계(자식 프로세스)를 거쳐 붙고, 중계를 죽였다가 같은 포트로
 *                    다시 띄운다. 내려간 동안의 호출은 곧바로(연결 시간 제한 안에) 실패하고, 돌아온 뒤에는 다시 띄우지 않아도 성공해야 한다
 *
 * 실행: node --experimental-transform-types --no-warnings --import ./scripts/lib/ts-register.mjs scripts/db-pg-check.mts --mode … [--start <epoch ms>]
 * 끝나면 마지막 줄에 JSON 한 줄.
 */
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import process from "node:process";
import { all, closeDb, db, get, openPostgres, resetDemo, run, tx } from "../src/lib/db.ts";

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const mode = opt("--mode", "open");
const start = Number(opt("--start", "0"));
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (start > Date.now()) sleepSync(start - Date.now());

function main(): Record<string, unknown> {
  if (mode === "open") {
    const { created } = openPostgres();
    return { created, users: get<{ n: number }>("SELECT COUNT(*) AS n FROM users")!.n, visits: get<{ n: number }>("SELECT COUNT(*) AS n FROM hosp_visits")!.n };
  }
  if (mode === "race") {
    const n = Number(opt("--n", "50"));
    db();
    for (let i = 0; i < n; i++) {
      tx(() => {
        const cur = get<{ tokens: number }>("SELECT tokens FROM rate_buckets WHERE k = 'race'")?.tokens ?? 0;
        sleepSync(1); // 읽고 쓰는 사이에 다른 프로세스가 끼어들 틈
        run("INSERT INTO rate_buckets (k, tokens, at) VALUES ('race', ?, 0) ON CONFLICT(k) DO UPDATE SET tokens = excluded.tokens", cur + 1);
      });
    }
    return { done: n };
  }
  if (mode === "app") {
    db();
    const users = get<{ n: number }>("SELECT COUNT(*) AS n FROM users")!.n;
    run("INSERT INTO audit (at, actorId, subjectId, action, detail) VALUES ('t', 'u_kim', 'u_kim', 'probe', '{}')");
    resetDemo();
    const audit = get<{ n: number }>("SELECT COUNT(*) AS n FROM audit")!.n;
    let ddl = "allowed";
    try {
      db().exec("CREATE TABLE app_should_not_create (a TEXT)");
    } catch (e) {
      ddl = (e as { code?: string }).code === "42501" ? "denied" : `other: ${(e as Error).message}`;
    }
    return { users, auditAfterReset: audit, ddl, visits: all("SELECT id FROM hosp_visits").length };
  }
  if (mode === "version") {
    try {
      const { created } = openPostgres();
      return { opened: true, created };
    } catch (e) {
      return { opened: false, error: (e as Error).message };
    }
  }
  throw new Error(`모르는 --mode: ${mode}`);
}

/** TCP 중계: 127.0.0.1:<port> → DATABASE_URL 의 호스트·포트. 자식 프로세스라 주 스레드가 답을 기다리며 멈춰 있어도 돈다 */
const RELAY = `const net=require("node:net");const [lp,th,tp]=process.argv.slice(1);
net.createServer((c)=>{const u=net.connect(+tp,th);const k=()=>{c.destroy();u.destroy();};c.pipe(u);u.pipe(c);
for(const s of [c,u]){s.on("error",k);s.on("close",k);}}).listen(+lp,"127.0.0.1",()=>console.log("ready"));`;
async function startRelay(port: number, target: URL): Promise<ChildProcess> {
  const p = spawn(process.execPath, ["-e", RELAY, String(port), target.hostname, target.port || "5432"], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    p.stdout!.on("data", (b) => String(b).includes("ready") && resolve());
    p.on("exit", (c) => reject(new Error(`중계가 끝났어요 (${c})`)));
  });
  return p;
}
const stopRelay = (p: ChildProcess) => new Promise<void>((resolve) => {
  p.once("exit", () => resolve());
  p.kill("SIGKILL");
});
async function outage(): Promise<Record<string, unknown>> {
  const target = new URL(process.env.DATABASE_URL!);
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const a = s.address() as net.AddressInfo;
      s.close(() => resolve(a.port));
    });
  });
  let relay = await startRelay(port, target);
  const via = new URL(target);
  via.hostname = "127.0.0.1";
  via.port = String(port);
  process.env.DATABASE_URL = via.toString();
  const count = () => get<{ n: number }>("SELECT COUNT(*) AS n FROM users")!.n;
  const attempt = () => {
    const t0 = Date.now();
    try {
      return { ok: true, n: count(), ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: (e as Error).message, ms: Date.now() - t0 };
    }
  };
  try {
    db();
    const before = count();
    await stopRelay(relay); // DB 가 내려갔다 (연결이 끊기고, 새 연결도 거부된다)
    const during = attempt();
    const during2 = attempt();
    relay = await startRelay(port, target); // 돌아왔다
    const after = count();
    run("INSERT INTO audit (at, actorId, subjectId, action, detail) VALUES ('t','a','s','outage-tx','{}')");
    tx(() => run("UPDATE audit SET detail = '{\"x\":1}' WHERE action = 'outage-tx'"));
    const txAfter = get<{ n: number }>("SELECT COUNT(*) AS n FROM audit WHERE action = 'outage-tx'")!.n;
    return { before, during: { ok: during.ok, error: during.error }, during2: { ok: during2.ok }, duringMs: Math.max(during.ms, during2.ms), after, txAfter };
  } finally {
    try { closeDb(); } catch { /* 이미 닫힘 */ }
    await stopRelay(relay);
  }
}

if (mode === "outage") {
  try {
    console.log(JSON.stringify({ ok: true, mode, ...(await outage()) }));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, mode, error: e instanceof Error ? e.message : String(e) }));
    process.exitCode = 1;
  }
} else try {
  const out = main();
  closeDb();
  console.log(JSON.stringify({ ok: true, mode, ...out }));
} catch (e) {
  console.log(JSON.stringify({ ok: false, mode, error: e instanceof Error ? e.message : String(e), code: (e as { code?: string }).code }));
  process.exitCode = 1;
}
