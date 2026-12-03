#!/usr/bin/env node
/**
 * 청구이음 전 구간 시험 — 실제 화면을 브라우저로 눌러 본다.  실행: npm run e2e
 *
 * 스스로 서버를 띄우고(전용 DB·전용 산출물 폴더, 기준일 2026-11-27 고정) 시나리오 A~J 를 차례로 돌린 뒤 서버를 끈다.
 * 단계마다 기대값을 단언하고, 실패하면 어느 단계인지와 화면 갈무리(e2e/shots/FAIL-*.png, 접근성 트리 .txt)를 남기고
 * 종료 코드 1 로 끝난다.
 *
 * 환경변수 (모두 선택)
 *   E2E_WEBPACK=1     next dev 에 --webpack 을 붙인다 (node_modules 가 심볼릭 링크인 작업 폴더에서는 Turbopack 이 실패한다)
 *   E2E_SERVER=start  개발 서버 대신 빌드된 서버(next start)를 쓴다 — 먼저 `NEXT_DIST_DIR=.next-e2e npx next build` 로 같은 폴더에
 *                     빌드해 둔다 (빌드는 NEXT_DIST_DIR 만 읽는다. E2E_DIST_DIR 를 바꿨다면 NEXT_DIST_DIR 에도 그 값을 준다)
 *   E2E_PORT          포트 (기본 3217)
 *   E2E_DIST_DIR      산출물 폴더 (기본 .next-e2e — 개발 중인 .next 와 겹치지 않게)
 *   E2E_DB_PATH       시험용 DB 파일 (기본: 임시 폴더에 새로 만들고 끝나면 지운다)
 *   DATABASE_URL      있으면 서버가 PostgreSQL 을 쓴다(운영 구성 — docs/STACK.md). 시험용 스키마 e2e_<pid> 를 새로 만들고 끝나면 지운다
 *   E2E_DB_SCHEMA     DATABASE_URL 일 때 그 스키마를 쓴다(만들거나 지우지 않는다 — 이미 떠 있는 서버를 쓸 때)
 *   E2E_BASE_URL      이미 떠 있는 서버를 쓴다 (서버를 띄우지 않는다. 그 서버의 자료를 처음으로 되돌리니 주의)
 *   E2E_ONLY=A,C      고른 시나리오만 돌린다 (시험을 고칠 때)
 *   E2E_HEADED=1      브라우저 창을 보이게 한다
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeRunner, scenarios } from "./lib.mjs";
import "./scenarios.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SHOTS = path.join(HERE, "shots");
/** 가상 데이터의 날짜가 모두 이 날에서 거꾸로 세어진다 — 시나리오의 기대값(46일 남음 등)이 이 날에 묶여 있다 */
const DEMO_TODAY = "2026-11-27";

const env = process.env;
const PORT = Number(env.E2E_PORT || 3217);
const DIST = env.E2E_DIST_DIR || ".next-e2e";
const OWN_DB = !env.E2E_DB_PATH;
const DB_PATH = env.E2E_DB_PATH || path.join(os.tmpdir(), `claim-ieum-e2e-${process.pid}.db`);
const EXTERNAL = env.E2E_BASE_URL?.replace(/\/$/, "") || null;
const BASE = EXTERNAL || `http://localhost:${PORT}`;
const MODE = env.E2E_SERVER === "start" ? "start" : "dev";
const SERVER_LOG = path.join(SHOTS, "server.log");

const log = (line) => console.log(line);
// 시나리오가 시험용 DB 를 직접 열 때 쓴다 (J: 접수 시계를 앞당기기). 이미 떠 있는 서버(E2E_BASE_URL)면 E2E_DB_PATH 를 준 때만
if (!EXTERNAL || env.E2E_DB_PATH) process.env.E2E_DB_FILE = DB_PATH;
const rmDb = () => { for (const ext of ["", "-wal", "-shm", "-journal"]) fs.rmSync(DB_PATH + ext, { force: true }); };
// DATABASE_URL 이면 SQLite 파일 대신 PostgreSQL 의 시험용 스키마 (서버·시나리오가 같은 것을 본다 — scenarios.mjs openTestDb)
const PG_SCHEMA = env.DATABASE_URL ? (env.E2E_DB_SCHEMA || (EXTERNAL ? env.DATABASE_SCHEMA || "public" : `e2e_${process.pid}`)) : null;
const OWN_SCHEMA = !!PG_SCHEMA && !env.E2E_DB_SCHEMA && !EXTERNAL;
if (PG_SCHEMA) process.env.E2E_PG_SCHEMA = PG_SCHEMA;
async function dropPgSchema() {
  if (!OWN_SCHEMA) return;
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: env.DATABASE_URL });
  await c.connect();
  try {
    await c.query(`DROP SCHEMA IF EXISTS "${PG_SCHEMA}" CASCADE`);
  } finally {
    await c.end();
  }
}

/** playwright 는 package.json 에 넣지 않았다(시험할 때만 쓴다). 프로젝트 → NODE_PATH → 전역 순으로 찾는다 */
function loadPlaywright() {
  const require = createRequire(path.join(ROOT, "package.json"));
  const tries = ["playwright"];
  for (const dir of (env.NODE_PATH || "").split(path.delimiter).filter(Boolean)) tries.push(path.join(dir, "playwright"));
  tries.push(path.join(path.dirname(process.execPath), "..", "lib", "node_modules", "playwright"));
  for (const id of tries) {
    try { return require(id); } catch { /* 다음 자리를 본다 */ }
  }
  console.error("playwright 를 찾지 못했습니다. 한 번만 설치해 주세요:\n  npm install --no-save playwright && npx playwright install chromium");
  process.exit(2);
}

async function waitForServer(server) {
  const until = Date.now() + 180_000;
  let errors = 0;
  for (;;) {
    if (server && server.exitCode !== null) throw new Error(`서버가 시작하지 못하고 끝났습니다(코드 ${server.exitCode}). 기록: ${SERVER_LOG}`);
    let status = 0;
    try {
      status = (await fetch(BASE + "/", { signal: AbortSignal.timeout(90_000) })).status;
    } catch { /* 아직 포트가 열리지 않았다 */ }
    if (status >= 200 && status < 400) return;
    // Turbopack 이 패키지를 못 찾으면 모든 경로가 500 이다 — 기다려도 낫지 않으니 몇 번 보고 바로 알린다
    if (status >= 500 && ++errors >= 5) {
      throw new Error(`서버가 계속 ${status} 로 답합니다. node_modules 가 심볼릭 링크라면 E2E_WEBPACK=1 로 돌려 보세요. 기록: ${SERVER_LOG}`);
    }
    if (Date.now() > until) throw new Error(`서버가 3분 안에 뜨지 않았습니다. 기록: ${SERVER_LOG}`);
    await new Promise((r) => setTimeout(r, 700));
  }
}

function startServer() {
  const require = createRequire(path.join(ROOT, "package.json"));
  const nextBin = require.resolve("next/dist/bin/next");
  const args = [nextBin, MODE, "-p", String(PORT)];
  if (MODE === "dev" && env.E2E_WEBPACK === "1") args.push("--webpack");
  const out = fs.openSync(SERVER_LOG, "w");
  // 서류 글꼴과 OCR 언어 데이터를 현재 폴더 기준으로 찾으므로 반드시 프로젝트 뿌리에서 띄운다
  const server = spawn(process.execPath, args, {
    cwd: ROOT,
    env: { ...env, PORT: String(PORT), NEXT_DIST_DIR: DIST, DB_PATH, DEMO_TODAY, NEXT_TELEMETRY_DISABLED: "1", ...(PG_SCHEMA ? { DATABASE_SCHEMA: PG_SCHEMA } : {}) },
    stdio: ["ignore", out, out],
    // 자식(빌드 워커)까지 한꺼번에 끄려고 프로세스 묶음을 따로 만든다
    detached: process.platform !== "win32",
  });
  return server;
}

function stopServer(server) {
  if (!server || server.exitCode !== null) return;
  try {
    if (process.platform === "win32") server.kill();
    else process.kill(-server.pid, "SIGTERM");
  } catch { /* 이미 꺼졌다 */ }
}

/** 개발 서버는 경로를 처음 열 때 컴파일한다. 시나리오 도중의 기다림이 들쭉날쭉하지 않게 주요 경로를 미리 한 번씩 연다 */
async function warmUp() {
  const login = await fetch(BASE + "/api/session", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: "u_kim" }),
  });
  const cookie = (login.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const paths = [
    "/home", "/gaps", "/gaps/gc_00000", "/upload", "/claim", "/claim/cl_none", "/claims", "/claims/cl_none", "/family", "/alerts",
    "/hospital", "/hospital/37300015", "/silson24", "/insurer", "/insurer/EP-00000000-00000", "/api/docs/progress?ticket=warmup-ticket",
    "/api/gaps", "/api/claims", "/api/cases/gc_00000", "/api/docs/d_none", "/api/docs/d_none/image", "/api/delegations", "/api/notifications",
    "/search", "/search?q=%EC%A0%95%ED%98%95%EC%99%B8%EA%B3%BC", "/api/search?q=%EC%A0%95%ED%98%95%EC%99%B8%EA%B3%BC",
  ];
  // 한꺼번에 열면 컴파일이 서로 밀려 오히려 느려져, 셋씩 나눠 연다
  for (let i = 0; i < paths.length; i += 3) {
    await Promise.all(paths.slice(i, i + 3).map((p) =>
      fetch(BASE + p, { headers: { cookie }, redirect: "manual", signal: AbortSignal.timeout(120_000) }).then((r) => r.arrayBuffer()).catch(() => {})));
  }
}

async function main() {
  fs.rmSync(SHOTS, { recursive: true, force: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  const { chromium } = loadPlaywright();
  const started = Date.now();

  let server = null;
  let browser = null;
  let code = 1;
  const cleanup = () => {
    stopServer(server);
    if (!EXTERNAL && OWN_DB) rmDb();
  };
  process.on("SIGINT", () => { cleanup(); process.exit(130); });
  process.on("SIGTERM", () => { cleanup(); process.exit(143); });

  try {
    if (EXTERNAL) {
      log(`이미 떠 있는 서버를 씁니다: ${BASE} (자료를 처음으로 되돌립니다)`);
    } else {
      rmDb();
      if (OWN_SCHEMA) await dropPgSchema();
      log(`서버를 띄웁니다: next ${MODE}${MODE === "dev" && env.E2E_WEBPACK === "1" ? " --webpack" : ""} · 포트 ${PORT} · 산출물 ${DIST} · 기준일 ${DEMO_TODAY}${PG_SCHEMA ? ` · PostgreSQL 스키마 ${PG_SCHEMA}` : ""}`);
      server = startServer();
    }
    await waitForServer(server);
    const reset = await fetch(BASE + "/api/demo/reset", { method: "POST" });
    if (!reset.ok) throw new Error(`시연 자료를 처음으로 되돌리지 못했습니다 (HTTP ${reset.status})`);
    if (MODE === "dev") {
      log("주요 경로를 미리 엽니다(개발 서버의 첫 컴파일)…");
      await warmUp();
      await fetch(BASE + "/api/demo/reset", { method: "POST" });
    }
    log(`서버 준비 ${((Date.now() - started) / 1000).toFixed(0)}초`);

    browser = await chromium.launch({ headless: env.E2E_HEADED !== "1" });
    const runner = makeRunner({ base: BASE, browser, shotsDir: SHOTS, log });
    const only = env.E2E_ONLY ? new Set(env.E2E_ONLY.split(",").map((s) => s.trim().toUpperCase())) : null;
    const picked = scenarios.filter((s) => !only || only.has(s.key.toUpperCase()));
    if (!picked.length) throw new Error(`E2E_ONLY 에 맞는 시나리오가 없습니다: ${env.E2E_ONLY}`);
    for (const sc of picked) await runner.runScenario(sc);

    // 화면 예외·서버 5xx 는 어느 단계에서 났든 실패로 친다
    const { results, problems } = runner;
    log("\n■ 화면 예외와 서버 오류");
    if (problems.length) {
      results.push({ id: "Z-01", scenario: "Z", name: "화면 예외·HTTP 5xx 가 없어야 한다", status: "fail", message: problems.join("\n      ") });
      log(`  ✗ Z-01 화면 예외·HTTP 5xx 가 없어야 한다\n      ${problems.join("\n      ")}`);
    } else {
      results.push({ id: "Z-01", scenario: "Z", name: "화면 예외·HTTP 5xx 가 없어야 한다", status: "pass" });
      log("  ✓ Z-01 화면 예외·HTTP 5xx 가 없어야 한다");
    }

    const pass = results.filter((r) => r.status === "pass").length;
    const fail = results.filter((r) => r.status === "fail");
    const blocked = results.filter((r) => r.status === "blocked").length;
    const secs = Math.round((Date.now() - started) / 1000);
    log(`\n결과: 통과 ${pass} · 실패 ${fail.length} · 앞 단계 실패로 실행 못 함 ${blocked} (전체 ${results.length}단계, ${Math.floor(secs / 60)}분 ${secs % 60}초)`);
    for (const f of fail) log(`  ✗ ${f.id} ${f.name}\n      ${f.message}`);
    log(`갈무리: ${path.relative(process.cwd(), SHOTS) || "."}/`);
    fs.writeFileSync(path.join(SHOTS, "result.json"), JSON.stringify({ base: BASE, mode: EXTERNAL ? "external" : MODE, seconds: secs, pass, fail: fail.length, blocked, results }, null, 2));
    code = fail.length || blocked ? 1 : 0;
  } catch (e) {
    console.error(`\n시험을 끝까지 돌리지 못했습니다: ${e?.message ?? e}`);
    code = 1;
  } finally {
    await browser?.close().catch(() => {});
    cleanup();
    await dropPgSchema().catch((e) => console.error(`시험용 PostgreSQL 스키마를 지우지 못했습니다: ${e?.message ?? e}`));
  }
  process.exit(code);
}

main();
