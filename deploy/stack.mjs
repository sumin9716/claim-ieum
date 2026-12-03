#!/usr/bin/env node
/**
 * 운영 구성을 로컬 docker compose 로 띄우고 끈다 (docker-compose.yml, docs/STACK.md).
 *
 *   npm run stack:up             deploy/.stack.env 가 없으면 무작위 비밀값으로 만들고 → docker compose up -d --build --wait
 *   npm run stack:down           docker compose down (자료 볼륨은 남는다)
 *   node deploy/stack.mjs down -v   볼륨까지 지운다 (DB·색인 자료가 사라진다)
 *   node deploy/stack.mjs ps | logs [서비스] | env
 *
 * deploy/.stack.env 는 저장소에 올리지 않는다(.gitignore). 값을 바꾸려면 그 파일을 고친다 — 이미지 주소(NODE_IMAGE,
 * PYTHON_IMAGE, ES_IMAGE, PG_IMAGE, S3_EMULATOR_IMAGE), 포트(WEB_PORT, OPS_PORT), DEMO_TODAY, INSTALL_NORI 등도 여기에 적을 수 있다.
 * 셸에 같은 이름의 변수가 있으면 그것이 먼저다(docker compose 규칙).
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENV_FILE = path.join(ROOT, "deploy", ".stack.env");
const [cmd = "up", ...rest] = process.argv.slice(2);

function ensureEnv() {
  if (existsSync(ENV_FILE)) return false;
  const hex = (n) => randomBytes(n).toString("hex");
  const lines = [
    "# npm run stack:up 이 처음 한 번 만든 로컬 전용 값 — 저장소에 올리지 않는다 (.gitignore). docs/STACK.md 참고",
    `POSTGRES_PASSWORD=${hex(16)}`,
    `OPS_SERVICE_TOKEN=${hex(24)}`,
    `DJANGO_SECRET_KEY=${hex(32)}`,
    `OPS_ADMIN_PASSWORD=${hex(12)}`,
    "OPS_ADMIN_USER=operator",
    "# 문서·시험의 건수와 금액은 이 기준일의 값이다 (비우면 오늘)",
    "DEMO_TODAY=2026-11-27",
    "# WEB_PORT=3000",
    "# OPS_PORT=8000",
    "# 로컬 http 로 운영 콘솔에 로그인하려면 1 (쿠키가 Secure 가 아니게 된다)",
    "# DJANGO_DEBUG=0",
    "# nori 플러그인을 받을 수 없는 곳이면 0 (ops 가 대체 분석기를 쓴다)",
    "# INSTALL_NORI=1",
    "",
  ];
  writeFileSync(ENV_FILE, lines.join("\n"), { mode: 0o600 });
  return true;
}

function compose(args) {
  const r = spawnSync("docker", ["compose", "--env-file", ENV_FILE, ...args], { cwd: ROOT, stdio: "inherit" });
  if (r.error) {
    console.error(`docker compose 를 부르지 못했어요: ${r.error.message}`);
    process.exit(1);
  }
  return r.status ?? 1;
}

switch (cmd) {
  case "up": {
    if (ensureEnv()) console.log(`비밀값을 만들었어요: ${path.relative(ROOT, ENV_FILE)} (운영자 계정 operator 의 비밀번호도 여기 있어요)`);
    const code = compose(["up", "-d", "--build", "--wait", ...rest]);
    if (code === 0) {
      const fromFile = /^WEB_PORT=(\d+)/m.exec(readFileSync(ENV_FILE, "utf8"))?.[1];
      const port = process.env.WEB_PORT || fromFile || "3000";
      console.log(`\n떴어요 — 화면 http://localhost:${port}  ·  상태 /api/health  ·  찾아보기 /search`);
      console.log("끄기: npm run stack:down");
    }
    process.exit(code);
  }
  case "down":
  case "ps":
  case "logs":
    if (!existsSync(ENV_FILE)) ensureEnv();
    process.exit(compose([cmd, ...rest]));
  case "env":
    ensureEnv();
    console.log(path.relative(ROOT, ENV_FILE));
    process.exit(0);
  default:
    console.error("쓰는 법: node deploy/stack.mjs up|down|ps|logs|env [docker compose 인자…]");
    process.exit(2);
}
