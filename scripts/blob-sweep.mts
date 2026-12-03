/**
 * npm run blob:sweep — S3 보관(BLOB_STORE=s3)의 고아 객체(DB 의 서류 행이 가리키지 않는 객체)를 지운다 (STACK-SPEC §6 · B04).
 *
 *   BLOB_STORE=s3 S3_BUCKET=… [S3_PREFIX=docs/] [S3_ENDPOINT=…] [DATABASE_URL=…] npm run blob:sweep [-- --dry-run] [-- --grace-min 60]
 *
 *   --dry-run      지우지 않고 셈만 한다
 *   --grace-min N  마지막으로 쓴 지 N분이 안 된 객체는 남긴다(기본 60 — 쓰고 아직 가리킴을 붙이지 않은 객체를 지우지 않게)
 * 끝나면 한 줄 JSON: {ok, driver, prefix, scanned, kept, young, foreign, orphans, deleted, dangling, sample, danglingSample, ms}
 * 정기적으로(예: 하루 한 번) 돌리면 된다. 여러 번 돌려도 안전하다(가리키는 객체·grace 안의 객체는 건드리지 않는다).
 *
 * 실행: node --experimental-transform-types --no-warnings --import ./scripts/lib/ts-register.mjs scripts/blob-sweep.mts
 */
import process from "node:process";
import { closeBlob } from "../src/lib/blob/index.ts";
import { DEFAULT_GRACE_MS, sweepOrphans } from "../src/lib/blob/sweep.ts";
import { closeDb, db } from "../src/lib/db.ts";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const gi = args.indexOf("--grace-min");
const graceMs = gi >= 0 ? Number(args[gi + 1]) * 60_000 : DEFAULT_GRACE_MS;
const t0 = Date.now();

try {
  if (!Number.isFinite(graceMs) || graceMs < 0) throw new Error("--grace-min 은 0 이상의 분이어야 해요");
  db();
  const out = await sweepOrphans({ graceMs, dryRun });
  console.log(JSON.stringify({ ok: true, dryRun, graceMin: graceMs / 60_000, ...out, ms: Date.now() - t0 }));
  closeBlob();
  closeDb();
} catch (e) {
  console.log(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e), ms: Date.now() - t0 }));
  closeBlob();
  closeDb();
  process.exitCode = 1;
}
