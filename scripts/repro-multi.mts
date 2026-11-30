/**
 * 다중 인스턴스 재현 — 같은 DB 를 쓰는 서버 두 개 (엔지니어링 검토 ENG-01 → 6차 A04 끝 기준 ④).
 *
 * 원래 재현(원자료 SC/improve/eng/multi.json): 같은 DB 로 서버 두 개(3303·3313). 정만복의 실손24 건 13개(서류 26장)를 3303 에서 보내고
 * 250ms 마다 두 서버를 번갈아 GET /api/claims/{id}. 두 서버가 화면 조회마다 같은 청구를 다시 줄 세워 같은 서류를 함께 읽었다 —
 * review.done 이 total 을 넘어(26장 중 31~46) 'failed'('database is locked'), 서류 2장이 pending 으로 남았다.
 *
 * 이 스크립트가 하는 일: 임시 DB 하나로 개발 서버(또는 빌드된 서버) 두 개를 띄우고 같은 흐름을 돌린 뒤 판정한다.
 *   통과 = done 이 한 번도 total 을 넘지 않음 · 검토가 done(또는 partial)로 끝남 · 두 서버 기록에 'database is locked' 0.
 *   ('database is locked' 0 은 SQLite 의 WAL·busy_timeout(PLAT 담당 db.ts)과 함께 볼 기준이다 — 그 전에는 잠김이 남을 수 있다)
 *
 * 실행 (프로젝트 폴더에서):
 *   node --experimental-strip-types scripts/repro-multi.mts            개발 서버 두 개 (처음 화면을 그리는 데 몇십 초씩 걸린다)
 *   node --experimental-strip-types scripts/repro-multi.mts --webpack  node_modules 가 심볼릭 링크인 작업 폴더에서
 *   node --experimental-strip-types scripts/repro-multi.mts --start    빌드된 서버 (먼저 NEXT_DIST_DIR=.next-repro npx next build)
 *   --ports 3303,3313  --who u_jung  --cases 13  --timeout 300  --out 결과.json  --keep(산출물 폴더·DB 를 남김)
 * 판독은 진짜 OCR 이라 서류 26장에 1~3분 걸린다. 끝나면 서버를 끄고 임시 DB·산출물 폴더를 지운다. 판정이 실패면 종료 코드 1.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const opt = (name: string, fallback: string) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback;
};
const [PORT_A, PORT_B] = opt("--ports", "3303,3313").split(",").map(Number);
const WHO = opt("--who", "u_jung");
const CASES = Number(opt("--cases", "13"));
const TIMEOUT_S = Number(opt("--timeout", "300"));
const OUT = opt("--out", "");
const MODE = flag("--start") ? "start" : "dev";
const STAMP = `${process.pid}`;
const DB = path.join(os.tmpdir(), `claim-ieum-repro-${STAMP}.db`);
const LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "claim-ieum-repro-"));
const DEMO_TODAY = "2026-11-27";

type Server = { name: string; port: number; proc: ChildProcess; log: string; dist: string };

function start(name: string, port: number): Server {
  const dist = MODE === "start" ? ".next-repro" : `.next-repro-${name.toLowerCase()}`;
  const log = path.join(LOG_DIR, `server-${name}.log`);
  const out = fs.openSync(log, "w");
  const cmd = MODE === "start" ? ["next", "start", "-p", String(port)] : ["next", "dev", ...(flag("--webpack") ? ["--webpack"] : []), "-p", String(port)];
  const proc = spawn("npx", cmd, {
    env: { ...process.env, DB_PATH: DB, DEMO_TODAY, NEXT_DIST_DIR: dist, PORT: String(port), NEXT_TELEMETRY_DISABLED: "1" },
    stdio: ["ignore", out, out], detached: true,
  });
  return { name, port, proc, log, dist };
}

async function waitUp(s: Server): Promise<void> {
  const until = Date.now() + 240_000;
  for (;;) {
    if (s.proc.exitCode !== null) throw new Error(`서버 ${s.name} 가 끝났습니다 (기록 ${s.log})`);
    try {
      const r = await fetch(`http://localhost:${s.port}/`, { signal: AbortSignal.timeout(120_000) });
      if (r.status < 500) return;
    } catch { /* 아직 */ }
    if (Date.now() > until) throw new Error(`서버 ${s.name} 가 4분 안에 뜨지 않았습니다 (기록 ${s.log})`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const cookie = `sid=${WHO}`;
async function call(s: Server, method: string, p: string, body?: unknown): Promise<{ status: number; json: any }> {
  const r = await fetch(`http://localhost:${s.port}${p}`, {
    method, headers: { cookie, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(180_000),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

function stop(s: Server) {
  try { if (s.proc.pid) process.kill(-s.proc.pid, "SIGTERM"); } catch { /* 이미 끝남 */ }
}

const servers: Server[] = [];
async function main() {
  console.log(`DB ${DB} · 기록 ${LOG_DIR} · ${MODE}`);
  servers.push(start("A", PORT_A));
  await waitUp(servers[0]);
  // 첫 서버가 DB 를 만든 뒤 둘째를 띄운다 (빈 DB 를 동시에 만들지 않게 — db.ts 가 잠금 안에서 만들지만 시간을 아낀다)
  servers.push(start("B", PORT_B));
  await waitUp(servers[1]);
  const [A, B] = servers;
  // 두 서버가 한 번씩 화면을 그려 둔다 (개발 서버는 첫 요청에 경로를 만든다)
  for (const s of servers) await call(s, "GET", "/api/claims");

  if ((await call(A, "POST", "/api/demo/reset", {})).status !== 200) throw new Error("시연 자료 되돌리기 실패");
  const found = await call(A, "POST", "/api/gaps", { consents: ["card", "history", "s24"] });
  if (found.status !== 200) throw new Error(`찾기 실패 ${found.status} ${JSON.stringify(found.json)}`);
  const gaps = await call(A, "GET", "/api/gaps");
  const pick = (gaps.json.cases as any[]).filter((c) => c.open && c.route === "s24" && c.nextAction === "send").slice(0, CASES).map((c) => c.id);
  const drafted = await call(A, "POST", "/api/claims", { caseIds: pick });
  if (!drafted.json?.ok) throw new Error(`청구서 만들기 실패 ${JSON.stringify(drafted.json)}`);
  const id = drafted.json.claim.id as string;
  const sent = await call(A, "POST", `/api/claims/${id}/send`);
  if (!sent.json?.sent) throw new Error(`보내기 실패 ${JSON.stringify(sent.json)}`);
  console.log(`청구서 ${id} · ${pick.length}건 · 읽을 서류 ${sent.json.docsToRead}장 · 접수 ${sent.json.receiptNo}`);

  const t0 = Date.now();
  const seen: { t: number; via: string; status: number; done: number; total: number; state: string }[] = [];
  let stable = 0;
  for (let i = 0; Date.now() - t0 < TIMEOUT_S * 1000; i++) {
    const s = servers[i % 2];
    const r = await call(s, "GET", `/api/claims/${id}`).catch(() => ({ status: 0, json: null }));
    const rv = r.json?.claim?.review ?? {};
    seen.push({ t: Date.now() - t0, via: s.name, status: r.status, done: rv.done ?? -1, total: rv.total ?? -1, state: rv.state ?? "?" });
    if (["done", "partial", "failed"].includes(rv.state)) { if (++stable >= 4) break; } else stable = 0;
    await new Promise((r) => setTimeout(r, 250));
  }
  const final = (await call(A, "GET", `/api/claims/${id}`)).json?.claim;
  const logs = servers.map((s) => fs.readFileSync(s.log, "utf8")).join("\n");
  // 잠김 한 번은 'Error: database is locked' 한 줄로 센다 (같은 오류의 errstr·code 줄은 세지 않는다)
  const locked = (logs.match(/Error: database is locked|SQLITE_BUSY/g) ?? []).length;
  const http500 = seen.filter((x) => x.status >= 500).length;
  const overTotal = seen.filter((x) => x.total >= 0 && x.done > x.total);
  const pendingDocs = (final?.review?.result?.docs ?? []).filter((d: any) => d.status === "pending").length;
  const report = {
    claim: id, receipt: sent.json.receiptNo, cases: pick.length, docs: sent.json.docsToRead, mode: MODE,
    finalReview: { state: final?.review?.state, done: final?.review?.done, total: final?.review?.total, error: final?.review?.error ?? null },
    maxDone: Math.max(...seen.map((x) => x.done)), overTotal: overTotal.length, pendingDocs, lockedErrors: locked, http500,
    viaA: seen.filter((x) => x.via === "A").length, viaB: seen.filter((x) => x.via === "B").length, seconds: Math.round((Date.now() - t0) / 1000),
    seen,
  };
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(report, null, 1));
  const ok = overTotal.length === 0 && (report.finalReview.state === "done" || report.finalReview.state === "partial") && pendingDocs === 0;
  console.log(JSON.stringify({ ...report, seen: undefined }, null, 1));
  console.log(ok ? "통과: done ≤ total, 검토가 끝났고 읽지 않은 서류가 없다" : "실패: 위 판정을 보세요");
  if (locked) console.log(`서버 기록에 SQLite 잠김 ${locked}번(조회 500 ${http500}번 포함) — WAL·busy_timeout(PLAT db.ts) 뒤에 다시 재 보세요`);
  return ok && locked === 0;
}

let code = 1;
try {
  code = (await main()) ? 0 : 1;
} catch (e) {
  console.error(e);
} finally {
  for (const s of servers) stop(s);
  await new Promise((r) => setTimeout(r, 1500));
  if (!flag("--keep")) {
    for (const ext of ["", "-wal", "-shm", "-journal"]) fs.rmSync(DB + ext, { force: true });
    if (MODE === "dev") for (const s of servers) fs.rmSync(s.dist, { recursive: true, force: true });
  }
}
process.exit(code);
