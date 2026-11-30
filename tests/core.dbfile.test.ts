/**
 * 6차 A16 — DB 파일 설정 (엔지니어링 검토 ENG-15 · ENG-01): 원래 journal_mode delete · busy_timeout 0 · 되돌리기 뒤 빈 쪽 97%.
 *   ① 두 프로세스가 같은 파일에 동시에 쓸 때 바로 'database is locked' 0 — scripts/repro-locked.mts 를 자식 프로세스로 돌린다
 *      (대조군: busy_timeout 을 6차 전처럼 0 으로 되돌리면 잠김이 난다 — 이 시험이 실패를 볼 수 있다는 증거)
 *   ② 파일 DB 는 WAL · busy_timeout 5000
 *   ③ 되돌리기 뒤 빈 쪽 비율 < 10% (VACUUM)
 *   ④ 백업(VACUUM INTO): backupTo() 와 npm run db:backup
 * 이 파일은 메모리 DB 대신 임시 파일 DB 를 쓴다(vitest 는 시험 파일마다 따로 돌아 다른 시험에 닿지 않는다).
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { all, backupTo, BUSY_TIMEOUT_MS, db, dbStats, resetDemo, run } from "@/lib/db";

const ROOT = path.resolve(import.meta.dirname, "..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claim-ieum-dbfile-"));
const file = path.join(dir, "app.db");

beforeAll(() => {
  // vitest 설정의 DB_PATH(:memory:)를 이 파일에서만 바꾼다 — db() 는 처음 부를 때 DB_PATH 를 읽는다
  process.env.DB_PATH = file;
  db();
});
afterAll(() => {
  db().close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const node = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, encoding: "utf8", timeout: 60_000 });

describe("① 두 프로세스가 함께 쓸 때", () => {
  const repro = (extra: string[]) => {
    const r = node(["--experimental-transform-types", "--no-warnings", "--import", "./scripts/lib/ts-register.mjs", "scripts/repro-locked.mts", "--json", "--window", "1500", ...extra]);
    expect(r.status, r.stderr).not.toBeNull();
    return JSON.parse(r.stdout.trim().split("\n").pop()!) as { locked: number; other: number; missing: number; pass: boolean; children: { wrote: number; journal: string; maxWaitMs: number }[] };
  };

  it("쓰기 잠금이 서로 부딪혀도 바로 'database is locked' 가 나지 않는다 — 기다렸다가 모두 쓴다", () => {
    const r = repro([]);
    expect(r.locked).toBe(0);
    expect(r.other).toBe(0);
    expect(r.missing).toBe(0);
    expect(r.pass).toBe(true);
    for (const c of r.children) {
      expect(c.journal).toBe("wal");
      expect(c.wrote).toBeGreaterThanOrEqual(10);
      expect(c.maxWaitMs).toBeLessThan(BUSY_TIMEOUT_MS);
    }
  }, 60_000);

  it("대조군: busy_timeout 을 0(6차 전)으로 되돌리면 같은 부딪힘에서 잠김 오류가 난다", () => {
    const r = repro(["--no-busy"]);
    expect(r.locked).toBeGreaterThan(0);
  }, 60_000);
});

describe("② 연결 설정", () => {
  it("파일 DB 는 WAL, 잠금을 5초까지 기다린다", () => {
    expect(dbStats().journal).toBe("wal");
    expect(Object.values(db().prepare("PRAGMA busy_timeout").get()!)[0]).toBe(BUSY_TIMEOUT_MS);
    expect(fs.existsSync(`${file}-wal`)).toBe(true);
  });
});

describe("③ 되돌리기 뒤 빈 쪽", () => {
  it("큰 자료를 쓰고 되돌려도 빈 쪽이 10% 아래다 (예전에는 21MB 가운데 97%)", () => {
    const blob = "x".repeat(256 * 1024);
    for (let i = 0; i < 40; i++) run("INSERT INTO audit (at,actorId,subjectId,action,detail) VALUES (?,?,?,?,?)", "2026-11-27T00:00:00Z", "t", "t", "big", blob);
    const before = dbStats();
    expect(before.pages * 4096).toBeGreaterThan(10 * 1024 * 1024);
    resetDemo();
    const after = dbStats();
    expect(after.freeRatio).toBeLessThan(0.1);
    expect(after.pages).toBeLessThan(before.pages);
    expect(all("SELECT id FROM audit WHERE action = 'big'")).toHaveLength(0);
    // WAL 파일도 비웠다(체크포인트)
    expect(fs.statSync(`${file}-wal`).size).toBeLessThan(1024 * 1024);
  });
});

describe("④ 백업", () => {
  const users = (f: string) => {
    const d = new DatabaseSync(f, { readOnly: true });
    try {
      return (d.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
    } finally {
      d.close();
    }
  };

  it("backupTo: 쓰는 중에도 한 시점의 사본, 무결성 ok", () => {
    const dest = path.join(dir, "copy", "a.db");
    backupTo(dest);
    const d = new DatabaseSync(dest, { readOnly: true });
    expect(Object.values(d.prepare("PRAGMA integrity_check").get()!)[0]).toBe("ok");
    d.close();
    expect(users(dest)).toBe(all("SELECT id FROM users").length);
    // 같은 이름에는 덮어쓰지 않는다
    expect(() => backupTo(dest)).toThrow();
  });

  it("npm run db:backup (서버 없이, DB_PATH 를 따른다) — 무결성 검사 결과를 JSON 으로", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["db:backup"]).toContain("scripts/db-backup.mts");
    const dest = path.join(dir, "copy", "b.db");
    const out = execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/db-backup.mts", "--out", dest], {
      cwd: ROOT, env: { ...process.env, DB_PATH: file }, encoding: "utf8",
    });
    const r = JSON.parse(out.trim());
    expect(r).toMatchObject({ ok: true, out: dest, integrity: "ok" });
    expect(users(dest)).toBe(all("SELECT id FROM users").length);
    // 이미 있으면 멈춘다, DB 가 없으면 만들지 않고 멈춘다
    expect(node(["--experimental-strip-types", "--no-warnings", "scripts/db-backup.mts", "--out", dest], { DB_PATH: file }).status).toBe(1);
    const missing = path.join(dir, "none.db");
    expect(node(["--experimental-strip-types", "--no-warnings", "scripts/db-backup.mts"], { DB_PATH: missing }).status).toBe(1);
    expect(fs.existsSync(missing)).toBe(false);
  });
});
