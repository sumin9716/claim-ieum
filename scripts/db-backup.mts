/**
 * npm run db:backup — 지금 DB 를 한 파일로 떠 둔다 (6차 A16 · ENG-15). SQLite 의 VACUUM INTO: 서버가 돌며 쓰는 중이어도
 * 한 시점의 일관된 사본을 빈 쪽 없이 만든다(WAL 이라 서버를 멈추지 않는다). 다 뜬 뒤 사본을 열어 무결성 검사(integrity_check)를 한다.
 *
 *   npm run db:backup                       .data/backup/app-YYYYMMDD-HHMMSS.db 에 (DB_PATH 를 따른다, 기본 .data/app.db)
 *   npm run db:backup -- --out 파일.db        이 파일에 (이미 있으면 멈춘다 — 덮어쓰지 않는다)
 *
 * 되살리기: 서버를 끄고 사본을 DB_PATH 자리에 복사한다(같은 자리의 -wal·-shm 파일은 지운다).
 * DB 파일이 없으면 새로 만들지 않고 멈춘다. 운영 전환 뒤에는 RDS 의 시점 복구(PITR)가 이 일을 한다(STACK-SPEC B08).
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
const at = args.indexOf("--out");
const src = process.env.DB_PATH ?? path.join(process.cwd(), ".data", "app.db");
if (src === ":memory:" || !fs.existsSync(src)) {
  console.error(`DB 파일이 없어요: ${src} (DB_PATH 를 확인하세요)`);
  process.exit(1);
}
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const out = path.resolve(at >= 0 && args[at + 1] ? args[at + 1] : path.join(path.dirname(src), "backup", `${path.basename(src, ".db")}-${stamp}.db`));
if (fs.existsSync(out)) {
  console.error(`이미 있는 파일이에요(덮어쓰지 않아요): ${out}`);
  process.exit(1);
}
fs.mkdirSync(path.dirname(out), { recursive: true });

const t0 = Date.now();
const d = new DatabaseSync(src);
d.exec("PRAGMA busy_timeout = 5000");
d.prepare("VACUUM INTO ?").run(out);
d.close();

const copy = new DatabaseSync(out, { readOnly: true });
const check = String(Object.values(copy.prepare("PRAGMA integrity_check").get() ?? {})[0]);
const version = Number(Object.values(copy.prepare("PRAGMA user_version").get() ?? {})[0]);
const tables = (copy.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get() as { n: number }).n;
copy.close();
const mb = (fs.statSync(out).size / 1048576).toFixed(1);
console.log(JSON.stringify({ ok: check === "ok", out, sizeMB: Number(mb), userVersion: version, tables, ms: Date.now() - t0, integrity: check }));
if (check !== "ok") process.exit(1);
