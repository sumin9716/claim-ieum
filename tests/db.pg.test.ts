/**
 * PostgreSQL 드라이버의 뜻 맞추기 (STACK-SPEC §4 '꼭 맞춰야 하는 의미 차이' · B01 · B03). DATABASE_URL 이 있을 때만 돈다(npm run test:pg).
 *   ① 타입: COUNT·SUM 은 숫자, 참·거짓은 1/0, BYTEA ↔ Uint8Array, 소수는 소수대로
 *   ② 정렬: NULL 은 오름차순에서 먼저(SQLite 와 같게), 문자열은 바이트 순(COLLATE "C"), LIKE 는 영문 대소문자를 가리지 않는다
 *   ③ 트랜잭션: 실패하면 모두 무른다 · 중첩은 바깥에 합친다 · 묶음 안에서 문장 하나가 실패해도 묶음은 이어진다
 *   ④ 숨은 rowid · INSERT OR IGNORE/REPLACE · run().changes
 *   ⑤ resetDemo: 사본에서 되돌린 결과가 시드와 같고, 자동 번호가 처음부터
 *   ⑥ 여러 프로세스(자식): 빈 스키마를 셋이 함께 열어도 한 번만 만든다 · 쓰기 묶음이 하나씩 돈다(잃는 쓰기 0) · 판이 다르면 거부/다시 만들기
 *   ⑦ 앱 계정(DDL 권한 없음): db:init --grant 로 받은 DML 만으로 읽기·쓰기·되돌리기가 되고 표 만들기는 거부된다
 *   ⑧ 연결이 끊긴 뒤(검증 VDB-1): 다시 붙는다 · 묶음 도중이면 그 묶음만 실패하고 몰래 이어지지 않는다 · DB 가 잠시 내려갔다 돌아와도
 *   ⑨ 글의 NUL 문자(검증 VDB-4) · ⑩ 차등 탐침(검증 VDB-5): 같은 문장을 node:sqlite 와 PostgreSQL 에서 돌려 결과가 같다
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { all, db, get, resetDemo, run, tx } from "@/lib/db";
import type { PgDatabase } from "@/lib/db/pg";
import { delegationsOf, getUser, requestDelegation } from "@/lib/core";

const URL_ = process.env.DATABASE_URL;
const ROOT = path.resolve(import.meta.dirname, "..");
const NODE = [process.execPath, "--experimental-transform-types", "--no-warnings", "--import", "./scripts/lib/ts-register.mjs"];
const extraSchemas: string[] = [];
const freshSchema = () => {
  const s = `t_x${randomBytes(4).toString("hex")}`;
  extraSchemas.push(s);
  return s;
};
const lastJson = (out: string) => JSON.parse(out.trim().split("\n").filter((l) => l.startsWith("{")).pop() ?? "{}");
const check = (mode: string, env: Record<string, string>, extra: string[] = []) => {
  const r = spawnSync(NODE[0], [...NODE.slice(1), "scripts/db-pg-check.mts", "--mode", mode, ...extra], {
    cwd: ROOT, env: { ...process.env, ...env }, encoding: "utf8", timeout: 120_000,
  });
  return lastJson(r.stdout);
};
const checkAsync = (mode: string, env: Record<string, string>, extra: string[] = []) =>
  new Promise<Record<string, unknown>>((resolve) => {
    const c = spawn(NODE[0], [...NODE.slice(1), "scripts/db-pg-check.mts", "--mode", mode, ...extra], { cwd: ROOT, env: { ...process.env, ...env } });
    let out = "";
    c.stdout.on("data", (b) => (out += b));
    c.on("close", () => resolve(lastJson(out)));
  });
const initScript = (env: Record<string, string>, extra: string[] = []) =>
  lastJson(spawnSync(NODE[0], [...NODE.slice(1), "scripts/db-init.mts", ...extra], { cwd: ROOT, env: { ...process.env, ...env }, encoding: "utf8", timeout: 120_000 }).stdout);

afterAll(async () => {
  if (!URL_ || extraSchemas.length === 0) return;
  const { Client } = await import("pg");
  const c = new Client({ connectionString: URL_ });
  await c.connect();
  for (const s of extraSchemas) {
    await c.query(`DROP SCHEMA IF EXISTS "${s}" CASCADE`);
  }
  await c.end();
});

describe.skipIf(!URL_)("PostgreSQL 드라이버", () => {
  describe("① 타입", () => {
    it("COUNT·SUM·MAX 는 숫자, 비교식은 1/0", () => {
      resetDemo();
      const r = get<Record<string, unknown>>("SELECT COUNT(*) AS n, SUM(coveredSelf) AS s, MAX(CAST(SUBSTR(id, 2) AS INTEGER)) AS m, 1 = 1 AS yes, 1 = 2 AS no FROM hosp_visits")!;
      expect(typeof r.n).toBe("number");
      expect(typeof r.s).toBe("number");
      expect(typeof r.m).toBe("number");
      expect([r.yes, r.no]).toEqual([1, 0]);
      expect(get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE id = ?", "nobody")!.n).toBe(0);
    });
    it("CAST(x AS INTEGER) 는 SQLite 처럼 앞쪽 정수만 읽고 없으면 0 (PostgreSQL 의 ::bigint 처럼 실패하지 않는다)", () => {
      expect(get("SELECT CAST('12ab' AS INTEGER) AS a, CAST('abc' AS INTEGER) AS b, CAST(NULL AS INTEGER) AS c, CAST(' -7x' AS INTEGER) AS d, CAST(3.9 AS INTEGER) AS e"))
        .toEqual({ a: 12, b: 0, c: null, d: -7, e: 3 });
      expect(get<{ n: number }>("SELECT MAX(CAST(SUBSTR(id, ?) AS INTEGER)) AS n FROM users", 3)!.n).toBe(0); // 'u_kim' → 'kim' → 0
    });
    it("BYTEA 는 Uint8Array 로 오가고, 소수는 소수대로 남는다", () => {
      const bytes = new Uint8Array([0, 1, 2, 250, 255]);
      run(
        "INSERT INTO ci_docs (id,userId,uploadedBy,source,docType,status,createdAt,image,mime,sha256) VALUES (?,?,?,?,?,?,?,?,?,?)",
        "d_bin", "u_kim", "u_kim", "upload", "receipt", "ok", "t", bytes, "image/png", "x",
      );
      const back = get<{ image: Uint8Array }>("SELECT image FROM ci_docs WHERE id = ?", "d_bin")!.image;
      expect(back).toBeInstanceOf(Uint8Array);
      expect([...back]).toEqual([...bytes]);
      run("INSERT INTO rate_buckets (k, tokens, at) VALUES (?, ?, ?)", "f", 2.75, 1_700_000_000_123);
      expect(get("SELECT tokens, at FROM rate_buckets WHERE k = 'f'")).toEqual({ tokens: 2.75, at: 1_700_000_000_123 });
    });
  });

  describe("② 정렬·비교", () => {
    it("NULL 은 오름차순에서 먼저, 내림차순에서 나중 (SQLite 와 같게)", () => {
      const asc = all<{ id: string; endDate: string | null }>("SELECT id, endDate FROM policies ORDER BY endDate, id");
      const firstNonNull = asc.findIndex((r) => r.endDate !== null);
      expect(asc.slice(0, Math.max(0, firstNonNull)).every((r) => r.endDate === null)).toBe(true);
      const desc = all<{ endDate: string | null }>("SELECT endDate FROM policies ORDER BY endDate DESC");
      expect(desc[desc.length - 1].endDate === null || desc.every((r) => r.endDate !== null)).toBe(true);
    });
    it("문자열은 바이트 순으로 정렬한다 (COLLATE \"C\" — 로케일 정렬이 아니다)", () => {
      const names = all<{ name: string }>("SELECT name FROM hosp_hospitals ORDER BY name").map((r) => r.name);
      expect(names).toEqual([...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
      expect(get<{ x: number }>("SELECT 'B' < 'a' AS x")!.x).toBe(1);
    });
    it("LIKE 는 영문 대소문자를 가리지 않는다 (SQLite 와 같게)", () => {
      expect(get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE id LIKE ?", "U\\_KIM")!.n).toBe(1);
    });
  });

  describe("③ 트랜잭션", () => {
    it("실패하면 묶음 전체를 무르고, 중첩은 바깥에 합친다", () => {
      expect(() => tx(() => {
        run("INSERT INTO audit (at, actorId, subjectId, action, detail) VALUES ('t','a','s','tx-rollback','{}')");
        tx(() => run("INSERT INTO audit (at, actorId, subjectId, action, detail) VALUES ('t','a','s','tx-rollback','{}')"));
        throw new Error("boom");
      })).toThrow("boom");
      expect(get<{ n: number }>("SELECT COUNT(*) AS n FROM audit WHERE action = 'tx-rollback'")!.n).toBe(0);
      tx(() => tx(() => run("INSERT INTO audit (at, actorId, subjectId, action, detail) VALUES ('t','a','s','tx-nested','{}')")));
      expect(get<{ n: number }>("SELECT COUNT(*) AS n FROM audit WHERE action = 'tx-nested'")!.n).toBe(1);
      expect(db().isTransaction).toBe(false);
    });
    it("묶음 안에서 문장 하나가 실패해도 잡으면 묶음은 이어진다 (PostgreSQL 은 원래 묶음 전체를 멈춘다 — 문장마다 SAVEPOINT)", () => {
      tx(() => {
        expect(() => run("INSERT INTO users (id) VALUES ('broken')")).toThrow(/null/i);
        run("INSERT INTO audit (at, actorId, subjectId, action, detail) VALUES ('t','a','s','tx-continue','{}')");
      });
      expect(get<{ n: number }>("SELECT COUNT(*) AS n FROM audit WHERE action = 'tx-continue'")!.n).toBe(1);
    });
  });

  describe("④ 숨은 rowid · 충돌 처리 · changes", () => {
    it("SELECT * 에는 rowid 가 없고, 적으면 넣은 순서의 번호가 온다", () => {
      expect(Object.keys(get<Record<string, unknown>>("SELECT * FROM users LIMIT 1")!)).not.toContain("rowid");
      run("INSERT INTO ci_elsewhere (userId, visitId, cardPaymentId, at) VALUES ('u_kim','v1',NULL,'t'), ('u_kim','v2',NULL,'t')");
      const rows = all<{ rowid: number; visitId: string }>("SELECT rowid, visitId FROM ci_elsewhere WHERE userId = ? ORDER BY rowid", "u_kim");
      expect(rows.map((r) => r.visitId)).toEqual(["v1", "v2"]);
      expect(rows[1].rowid).toBeGreaterThan(rows[0].rowid);
      expect(run("DELETE FROM ci_elsewhere WHERE rowid = ?", rows[0].rowid).changes).toBe(1);
    });
    it("INSERT OR IGNORE 는 겹치면 0, INSERT OR REPLACE 는 바꾼다, UPDATE 는 바뀐 줄 수", () => {
      const ins = "INSERT OR IGNORE INTO ci_notices (key, userId, kind, refId, day, at) VALUES (?,?,?,?,?,?)";
      expect(run(ins, "k1", "u_kim", "x", "r", "d", "t").changes).toBe(1);
      expect(run(ins, "k1", "u_kim", "x", "r", "d", "t").changes).toBe(0);
      const rep = "INSERT OR REPLACE INTO ci_unreachable (userId,hospitalId,hospitalName,reason,message,at) VALUES (?,?,?,?,?,?)";
      run(rep, "u_kim", "h1", "가", "r", "m", "t1");
      run(rep, "u_kim", "h1", "나", "r", "m", "t2");
      expect(all("SELECT hospitalName, at FROM ci_unreachable WHERE userId = 'u_kim'")).toEqual([{ hospitalName: "나", at: "t2" }]);
      expect(run("UPDATE users SET linked = 1 WHERE id IN ('u_kim', 'u_lee')").changes).toBe(2);
    });
  });

  describe("⑤ resetDemo", () => {
    const digest = () => ["hosp_hospitals", "hosp_patients", "hosp_visits", "hosp_items", "hosp_drugs", "md_card_payments", "md_claim_history", "users", "policies"]
      .map((t) => `${t}:${JSON.stringify(all(`SELECT * FROM ${t} ORDER BY 1, 2`))}`).join("|");
    it("사본에서 되돌린 결과가 처음 시드와 같고, 앱이 넣은 자료는 사라지며 자동 번호는 처음부터", () => {
      resetDemo();
      const a = digest();
      run("INSERT INTO notifications (userId, kind, title, body, href, createdAt) VALUES ('u_kim','k','t','b','/','t')");
      run("DELETE FROM hosp_items WHERE visitId IN (SELECT id FROM hosp_visits LIMIT 3)");
      resetDemo();
      expect(digest()).toBe(a);
      expect(get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications")!.n).toBe(0);
      run("INSERT INTO notifications (userId, kind, title, body, href, createdAt) VALUES ('u_kim','k','t','b','/','t')");
      expect(get<{ id: number }>("SELECT id FROM notifications")!.id).toBe(1);
      // 되돌린 표에 새로 넣은 줄은 넣은 순서가 가장 뒤다(숨은 rowid 가 사본의 번호 다음부터)
      const maxRow = get<{ m: number }>("SELECT MAX(rowid) AS m FROM md_card_payments")!.m;
      run("INSERT INTO md_card_payments (id, userId, date, merchant, amount, srcRef) VALUES ('cp_99999','u_kim','2026-01-01','m',1,NULL)");
      expect(get<{ rowid: number }>("SELECT rowid FROM md_card_payments WHERE id = 'cp_99999'")!.rowid).toBeGreaterThan(maxRow);
    });
  });

  describe("⑥ 여러 프로세스", () => {
    it("빈 스키마를 셋이 함께 열어도 한 번만 만들고 시드한다", async () => {
      const schema = freshSchema();
      const at = String(Date.now() + 1500);
      const rs = await Promise.all([0, 1, 2].map(() => checkAsync("open", { DATABASE_SCHEMA: schema }, ["--start", at])));
      expect(rs.every((r) => r.ok), JSON.stringify(rs)).toBe(true);
      expect(rs.filter((r) => r.created).length).toBe(1);
      expect(new Set(rs.map((r) => `${r.users}/${r.visits}`)).size).toBe(1);
    }, 120_000);

    it("두 프로세스가 '읽고 하나 더해 쓰기' 묶음을 함께 돌려도 잃는 쓰기가 없다 (pg_advisory_xact_lock)", async () => {
      const schema = freshSchema();
      expect(check("open", { DATABASE_SCHEMA: schema }).ok).toBe(true);
      const at = String(Date.now() + 1500);
      const rs = await Promise.all([0, 1].map(() => checkAsync("race", { DATABASE_SCHEMA: schema }, ["--n", "40", "--start", at])));
      expect(rs.every((r) => r.ok), JSON.stringify(rs)).toBe(true);
      const { Client } = await import("pg");
      const c = new Client({ connectionString: URL_ });
      await c.connect();
      const n = (await c.query(`SELECT tokens FROM "${schema}".rate_buckets WHERE k = 'race'`)).rows[0].tokens;
      await c.end();
      expect(n).toBe(80);
    }, 120_000);

    it("판이 다르면 DB_ALLOW_RESET 없이는 시작을 거부하고(할 일을 말한다), 있으면 다시 만든다", async () => {
      const schema = freshSchema();
      expect(check("open", { DATABASE_SCHEMA: schema }).created).toBe(true);
      const { Client } = await import("pg");
      const c = new Client({ connectionString: URL_ });
      await c.connect();
      await c.query(`UPDATE "${schema}".schema_version SET version = 9`);
      await c.end();
      const refused = check("version", { DATABASE_SCHEMA: schema, DB_ALLOW_RESET: "" });
      expect(refused.opened).toBe(false);
      expect(String(refused.error)).toMatch(/판\(9\/2\).*코드의 판\(10\/2 — 앱\/드라이버\).*DB_ALLOW_RESET=1/);
      const redone = check("version", { DATABASE_SCHEMA: schema, DB_ALLOW_RESET: "1" });
      expect(redone).toMatchObject({ opened: true, created: true });
      expect(initScript({ DATABASE_SCHEMA: schema, DB_ALLOW_RESET: "" })).toMatchObject({ ok: true, created: false, version: 10 });
      expect(initScript({ DATABASE_SCHEMA: schema, DB_ALLOW_RESET: "" }, ["--reset"])).toMatchObject({ ok: false });
    }, 120_000);
  });

  describe("⑦ 앱 계정 — DDL 권한 없이", () => {
    it("db:init --grant 로 받은 DML 만으로 읽기·쓰기·되돌리기가 되고, 표 만들기는 거부된다", async () => {
      const schema = freshSchema();
      const role = "ci_app_probe";
      const { Client } = await import("pg");
      const c = new Client({ connectionString: URL_ });
      await c.connect();
      const has = (await c.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role])).rows.length > 0;
      if (!has) await c.query(`CREATE ROLE ${role} LOGIN`);
      await c.end();
      expect(initScript({ DATABASE_SCHEMA: schema }, ["--grant", role])).toMatchObject({ ok: true, created: true, granted: role });
      const appUrl = new URL(URL_!);
      appUrl.username = role;
      appUrl.password = "";
      const r = check("app", { DATABASE_URL: appUrl.toString(), DATABASE_SCHEMA: schema });
      expect(r, JSON.stringify(r)).toMatchObject({ ok: true, users: 8, auditAfterReset: 0, ddl: "denied" });
      // 빈 스키마를 앱 계정으로 열면 만들지 못하고 db:init 을 하라고 말한다
      const empty = freshSchema();
      const r2 = check("version", { DATABASE_URL: appUrl.toString(), DATABASE_SCHEMA: empty });
      expect(r2.opened).toBe(false);
      expect(String(r2.error)).toMatch(/db:init/);
    }, 120_000);
  });
  describe("⑧ 연결이 끊긴 뒤 다시 붙는다 (검증 VDB-1)", () => {
    const myPid = () => get<{ pid: number }>("SELECT pg_backend_pid() AS pid")!.pid;
    /** 다른 연결로 이 프로세스의 연결을 끊는다 (RDS 재부팅·장애 조치·순단과 같은 모양 — 서버가 연결을 닫는다) */
    const kill = async (pid: number) => {
      const { Client } = await import("pg");
      const c = new Client({ connectionString: URL_ });
      await c.connect();
      try {
        await c.query("SELECT pg_terminate_backend($1)", [pid]);
      } finally {
        await c.end();
      }
    };
    /** 묶음(동기) 안에서 끊는다 — 자식 프로세스로 */
    const killSync = (pid: number) => {
      const r = spawnSync(process.execPath, ["-e",
        `const {Client}=require("pg");const c=new Client({connectionString:process.env.DATABASE_URL});
         c.connect().then(()=>c.query("SELECT pg_terminate_backend($1) AS k",[${pid}])).then(r=>{console.log(r.rows[0].k);return c.end()})`,
      ], { cwd: ROOT, encoding: "utf8", timeout: 30_000 });
      expect(r.stdout.trim()).toBe("true");
    };
    const audits = (like: string) => get<{ n: number }>("SELECT COUNT(*) AS n FROM audit WHERE action LIKE ?", like)!.n;
    const audit = (action: string) => run("INSERT INTO audit (at, actorId, subjectId, action, detail) VALUES ('t','a','s',?,'{}')", action);

    it("자기 연결이 끊겨도 다음 호출이 새 연결로 성공한다 (사람이 다시 띄우지 않아도) · /api/health 도 다시 200", async () => {
      resetDemo();
      const first = myPid();
      await kill(first);
      await new Promise((r) => setTimeout(r, 300)); // 작업 스레드가 끊긴 것을 알아챈 뒤
      expect(get<{ n: number }>("SELECT COUNT(*) AS n FROM users")!.n).toBe(8);
      const second = myPid();
      expect(second).not.toBe(first);
      // 끊긴 것을 아직 모를 수도 있는 때(곧바로): 묶음 밖 문장은 새 연결에서 한 번 더 한다
      await kill(second);
      expect(get<{ n: number }>("SELECT COUNT(*) AS n FROM users")!.n).toBe(8);
      // 묶음도 다시 된다
      await kill(myPid());
      tx(() => audit("reconnect-tx"));
      expect(audits("reconnect-tx")).toBe(1);
      expect(db().isTransaction).toBe(false);
      // 헬스 체크(로드 밸런서)가 계속 503 이지 않다
      await kill(myPid());
      const { GET } = await import("@/app/api/health/route");
      const res = await GET(new Request("http://localhost/api/health"));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, db: { driver: "postgres", ok: true } });
    });
    it("묶음 도중 끊기면 그 묶음은 실패하고(일부만 남지 않는다), 오류를 잡아도 같은 묶음의 다음 문장이 새 연결에서 몰래 돌지 않는다", () => {
      let inner: unknown = null;
      let after: unknown = null;
      expect(() => tx(() => {
        audit("cut-1");
        killSync(myPid());
        try {
          audit("cut-2");
        } catch (e) {
          inner = e;
        }
        try {
          audit("cut-3"); // 새 연결에서 자동 커밋으로 돌면 안 된다
        } catch (e) {
          after = e;
        }
      })).toThrow(/연결|terminat/i);
      expect(inner).toBeTruthy();
      expect(String((after as Error)?.message)).toMatch(/연결이 끊겨/);
      expect(db().isTransaction).toBe(false);
      expect(audits("cut-%")).toBe(0);
      // 마지막 문장 뒤(COMMIT 전)에 끊겨도 묶음은 실패로 알린다
      expect(() => tx(() => {
        audit("cut-4");
        killSync(myPid());
      })).toThrow();
      expect(audits("cut-%")).toBe(0);
      tx(() => audit("after-cut"));
      expect(audits("after-cut")).toBe(1);
    });
    it("DB 가 잠시 내려갔다 돌아오면: 내려간 동안은 곧바로 실패하고, 돌아온 뒤에는 다시 띄우지 않아도 성공한다", () => {
      const r = check("outage", { DATABASE_SCHEMA: freshSchema() });
      expect(r, JSON.stringify(r)).toMatchObject({ ok: true, before: 8, during: { ok: false }, after: 8, txAfter: 1 });
      expect(Number(r.duringMs)).toBeLessThan(15_000);
    }, 120_000);
  });

  describe("⑨ 글의 NUL 문자 (검증 VDB-4)", () => {
    it("NUL(\\u0000)이 든 글도 실패하지 않고 저장된다 — PostgreSQL TEXT 는 NUL 을 받지 않아 드라이버가 지운다", () => {
      resetDemo();
      run("INSERT INTO audit (at, actorId, subjectId, action, detail) VALUES ('t','a','s','nul',?)", "앞\u0000뒤");
      expect(get<{ detail: string }>("SELECT detail FROM audit WHERE action = 'nul'")!.detail).toBe("앞뒤");
      expect(get<{ n: number }>("SELECT COUNT(*) AS n FROM audit WHERE detail = ?", "앞\u0000뒤")!.n).toBe(1);
      requestDelegation(getUser("u_park")!, "010-0000-0001", "아\u0000들", "view");
      expect(delegationsOf("u_park").map((d) => d.relation)).toContain("아들");
    });
  });

  describe("⑩ 차등 탐침 — 같은 문장을 node:sqlite 와 PostgreSQL 에서 (검증 VDB-5)", () => {
    const DDL = "CREATE TABLE probe_t (id TEXT PRIMARY KEY, userId TEXT, amount INTEGER, ratio REAL, name TEXT)";
    const ROWS: unknown[][] = [["a1", "u1", 100, 1.25, "abc"], ["a2", "u1", 200, null, "Abd"], ["a3", "u2", null, 2.5, "가나다"], ["a4", null, 300, -0.5, null]];
    const CASES: [string, unknown[]][] = [
      ["SELECT MAX(1, NULL) AS m, MIN(2, NULL) AS n, MAX(3, 1, 2) AS o", []],
      ["SELECT id, MAX(amount, 150) AS m, MIN(ratio, 1) AS r, MAX(amount, ?) AS p FROM probe_t ORDER BY id", [250]],
      ["Select id, name From probe_t Where id = ? Order By id", ["a1"]],
      ["SELECT userid, USERID AS u2, id FROM probe_t WHERE id = ?", ["a1"]],
      ["SELECT GROUP_CONCAT(amount) AS s, GROUP_CONCAT(id, '/') AS t FROM probe_t WHERE id = 'a1'", []],
      ["SELECT ? / 2 AS d, (? + 1) / 2 AS e, 10 / ? AS f", [7, 6, 4]],
      ["SELECT id, amount / ? AS d, ? * amount / 3 AS e FROM probe_t ORDER BY id", [8, 1]],
      ["SELECT ? AS n, ? AS s, ? AS z", [5, "x", null]],
      ["SELECT ROUND(ratio, 1) AS r, ROUND(2.5) AS h, ROUND(-2.5) AS k, ROUND(amount) AS a FROM probe_t ORDER BY id", []],
      ["SELECT id FROM probe_t ORDER BY id LIMIT -1 OFFSET 2", []],
    ];
    it("두 DB 의 결과가 같다", () => {
      const lite = new DatabaseSync(":memory:");
      lite.exec(DDL);
      const pgd = db() as unknown as PgDatabase;
      pgd.exec(DDL);
      pgd.tables.set("probe_t", { columns: ["id", "userId", "amount", "ratio", "name"], pk: ["id"] });
      for (const r of ROWS) {
        lite.prepare("INSERT INTO probe_t VALUES (?,?,?,?,?)").run(...(r as never[]));
        run("INSERT INTO probe_t VALUES (?,?,?,?,?)", ...(r as never[]));
      }
      for (const [sql, params] of CASES) {
        const a = lite.prepare(sql).all(...(params as never[])).map((x) => ({ ...x }));
        const b = all(sql, ...(params as never[]));
        expect(b, sql).toEqual(a);
      }
      lite.close();
    });
  });
});
