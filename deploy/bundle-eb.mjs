#!/usr/bin/env node
/**
 * npm run bundle:eb — Elastic Beanstalk 소스 번들 두 개를 만든다 (infra 의 cdk.json 컨텍스트 webBundle·opsBundle 의 기본 자리).
 *
 *   deploy/eb/web/   Dockerfile(= deploy/web.Dockerfile) + 앱 소스(package*.json, next.config.ts, tsconfig.json, src, scripts, assets, docs/ocr-eval.json)
 *   deploy/eb/ops/   Dockerfile(= deploy/ops.Dockerfile) + ops/ + deploy/ops/{wsgi_healthz.py, entrypoint.sh}
 *   둘 다          .platform/nginx/conf.d/claim-ieum.conf (= deploy/nginx/claim-ieum.conf — 본문 한도 11m, 프록시 시간 120s)
 *
 * 번들 루트의 Dockerfile 을 EB(Amazon Linux 2023, Docker)가 인스턴스에서 빌드한다. 번들 안의 폴더 모양은 저장소와 같아서
 * 같은 Dockerfile 이 저장소 루트(compose)에서도, 번들 루트(EB)에서도 빌드된다.
 * 넣지 않는 것: node_modules, .next*, .data, .env*, 시험(tests, e2e, ops/tests), 가상환경·캐시. 번들 폴더는 저장소에 올리지 않는다(.gitignore).
 * cdk synth/deploy 가 이 폴더를 zip 해 S3 에 올린다(infra/stacks/main_stack.py _bundle_asset).
 *
 *   node deploy/bundle-eb.mjs [--only web|ops] [--json]
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "deploy", "eb");
const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;
const asJson = args.includes("--json");

/** 어느 깊이에서든 빼는 이름 */
const SKIP_NAMES = new Set(["node_modules", ".venv", "__pycache__", ".pytest_cache", "staticfiles", ".DS_Store", ".git"]);
const SKIP_RE = [/^\.next/, /^\.env/, /\.pyc$/, /\.tsbuildinfo$/];
const keep = (src) => {
  const base = path.basename(src);
  return !SKIP_NAMES.has(base) && !SKIP_RE.some((re) => re.test(base));
};

const NGINX = "deploy/nginx/claim-ieum.conf";
const BUNDLES = {
  web: {
    dockerfile: "deploy/web.Dockerfile",
    paths: ["package.json", "package-lock.json", "next.config.ts", "tsconfig.json", "src", "scripts", "assets", "docs/ocr-eval.json"],
  },
  ops: {
    dockerfile: "deploy/ops.Dockerfile",
    paths: ["ops", "deploy/ops/wsgi_healthz.py", "deploy/ops/entrypoint.sh"],
    drop: ["ops/tests"],
  },
};

/** 번들 안 .dockerignore — 번들 루트가 빌드 맥락이므로 EB 의 .platform 등은 이미지에 넣지 않는다 */
const BUNDLE_DOCKERIGNORE = [".platform", "Dockerfile", ".dockerignore", "**/node_modules", "**/.next*", "**/.env*", "**/__pycache__", ""].join("\n");

function dirSize(p) {
  const st = statSync(p);
  if (!st.isDirectory()) return { bytes: st.size, files: 1 };
  let bytes = 0, files = 0;
  for (const name of readdirSync(p)) {
    const s = dirSize(path.join(p, name));
    bytes += s.bytes; files += s.files;
  }
  return { bytes, files };
}

const results = [];
for (const [name, spec] of Object.entries(BUNDLES)) {
  if (only && only !== name) continue;
  const dest = path.join(OUT, name);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  for (const rel of spec.paths) {
    const src = path.join(ROOT, rel);
    if (!existsSync(src)) throw new Error(`번들 ${name}: ${rel} 이 없어요`);
    cpSync(src, path.join(dest, rel), { recursive: true, filter: keep });
  }
  for (const rel of spec.drop ?? []) rmSync(path.join(dest, rel), { recursive: true, force: true });
  cpSync(path.join(ROOT, spec.dockerfile), path.join(dest, "Dockerfile"));
  writeFileSync(path.join(dest, ".dockerignore"), BUNDLE_DOCKERIGNORE);
  mkdirSync(path.join(dest, ".platform", "nginx", "conf.d"), { recursive: true });
  cpSync(path.join(ROOT, NGINX), path.join(dest, ".platform", "nginx", "conf.d", "claim-ieum.conf"));
  const { bytes, files } = dirSize(dest);
  results.push({ bundle: name, dir: path.relative(ROOT, dest), files, mb: Math.round((bytes / 1048576) * 10) / 10 });
}

if (asJson) console.log(JSON.stringify({ ok: true, bundles: results }));
else for (const r of results) console.log(`${r.bundle}: ${r.dir} — 파일 ${r.files}개, ${r.mb}MB`);
