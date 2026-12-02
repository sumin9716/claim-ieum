/**
 * SQL 옮김 규칙 (STACK-SPEC §4 — SQL 은 SQLite 방언 한 벌만 쓰고 PostgreSQL 드라이버가 실행 직전에 옮긴다).
 * 순수 함수 시험이라 DB 없이 돈다(기본 실행·test:pg 모두).
 */
import { describe, expect, it } from "vitest";
import { joinTranslated, pgIntrospect, splitStatements, translate } from "@/lib/db/translate";
import { createStatements, tableMapOf, translateSchema } from "@/lib/db/schema";

const tables = tableMapOf([
  `CREATE TABLE ci_unreachable (userId TEXT NOT NULL, hospitalId TEXT NOT NULL, hospitalName TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (userId, hospitalId));
   CREATE TABLE ci_claim_meta (claimId TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}');`,
]);
const pg = (sql: string, floats?: number[]) => joinTranslated(translate(sql, tables), floats ? new Set(floats) : undefined);

describe("매개변수", () => {
  it("? 는 차례로 $1, $2 … — 문자열·따옴표 식별자·주석 안의 ? 는 그대로", () => {
    expect(pg("SELECT * FROM t WHERE a = ? AND b = '?' AND \"c?\" = ? -- ?\n AND d = ?")).toBe(
      "SELECT * FROM t WHERE a = $1 AND b = '?' AND \"c?\" = $2 -- ?\n AND d = $3",
    );
    expect(translate("SELECT ? , ?").params).toBe(2);
  });
  it("?N 은 번호 그대로 $N (같은 번호를 여러 번 써도 된다)", () => {
    const t = translate("INSERT INTO r (k, tokens, at) VALUES (?1, ?2 - 1, ?3) ON CONFLICT(k) DO UPDATE SET at = ?3");
    expect(joinTranslated(t)).toBe("INSERT INTO r (k, tokens, at) VALUES ($1, $2 - 1, $3) ON CONFLICT(k) DO UPDATE SET at = $3");
    expect(t.params).toBe(3);
  });
  it("소수 값이 들어갈 자리에만 ::float8 (정수 열 옆에서 bigint 로 추론되지 않게)", () => {
    expect(pg("UPDATE r SET tokens = MIN(?2, tokens + MAX(0, ?3 - at) * ?4) - 1 WHERE k = ?1", [4])).toBe(
      "UPDATE r SET tokens = LEAST($2, tokens + GREATEST(0, $3 - at) * $4::float8) - 1 WHERE k = $1",
    );
  });
});

describe("식별자", () => {
  it("대소문자가 섞인 이름은 큰따옴표로 (PostgreSQL 은 따옴표 없는 이름을 소문자로 바꾼다)", () => {
    expect(pg("SELECT userId, createdAt AS madeAt, id FROM ci_cases WHERE leaseUntil < ?")).toBe(
      'SELECT "userId", "createdAt" AS "madeAt", id FROM ci_cases WHERE "leaseUntil" < $1',
    );
  });
  it("모두 대문자(SQL 낱말)·모두 소문자는 그대로, `이름` 은 \"이름\"", () => {
    expect(pg("SELECT COUNT(*) AS n FROM users WHERE `aB` = 1")).toBe('SELECT COUNT(*) AS n FROM users WHERE "aB" = 1');
  });
});

describe("SQLite 전용 구문", () => {
  it("INSERT OR IGNORE → ON CONFLICT DO NOTHING", () => {
    expect(pg("INSERT OR IGNORE INTO md_card_payments (id,userId) VALUES (?,?)")).toBe(
      'INSERT INTO md_card_payments (id,"userId") VALUES ($1,$2) ON CONFLICT DO NOTHING',
    );
  });
  it("INSERT OR REPLACE → 기본 키로 ON CONFLICT … DO UPDATE (기본 키가 아닌 열만)", () => {
    expect(pg("INSERT OR REPLACE INTO ci_unreachable (userId,hospitalId,hospitalName,at) VALUES (?,?,?,?)")).toBe(
      'INSERT INTO ci_unreachable ("userId","hospitalId","hospitalName",at) VALUES ($1,$2,$3,$4)'
      + ' ON CONFLICT ("userId", "hospitalId") DO UPDATE SET "hospitalName" = EXCLUDED."hospitalName", "at" = EXCLUDED."at"',
    );
  });
  it("기본 키를 모르는 표의 INSERT OR REPLACE 는 옮기지 않고 실패한다(조용히 틀리지 않게)", () => {
    expect(() => translate("INSERT OR REPLACE INTO nope (a) VALUES (?)", tables)).toThrow(/기본 키/);
  });
  it("스칼라 MIN/MAX(인수 둘 이상) → LEAST/GREATEST, 집계 MIN(x)·MAX(x) 는 그대로", () => {
    expect(pg("SELECT MIN(a, b), MAX(x), MAX(y) AS n FROM t")).toBe("SELECT LEAST(a, b), MAX(x), MAX(y) AS n FROM t");
  });
  it("CAST(x AS INTEGER) → ci_int((x)::text) — SQLite 처럼 앞쪽 정수만 읽고 없으면 0 (매개변수가 들어 있어도)", () => {
    expect(pg("SELECT MAX(CAST(SUBSTR(id, ?) AS INTEGER)) AS n FROM t WHERE id LIKE ?")).toBe(
      "SELECT MAX(ci_int((SUBSTR(id, $1) )::text )) AS n FROM t WHERE id ILIKE $2",
    );
    expect(pg("SELECT CAST(a AS TEXT), CAST(b AS INTEGER) + 1 FROM t")).toBe("SELECT CAST(a AS TEXT), ci_int((b )::text ) + 1 FROM t");
  });
  it("IFNULL → COALESCE, GROUP_CONCAT → STRING_AGG, CAST AS REAL → DOUBLE PRECISION", () => {
    expect(pg("SELECT IFNULL(a, 0), GROUP_CONCAT(b, ','), CAST(c AS REAL) FROM t")).toBe(
      "SELECT COALESCE(a, 0), STRING_AGG(b, ','), CAST(c AS DOUBLE PRECISION) FROM t",
    );
  });
  it("LIKE → ILIKE (SQLite 의 LIKE 는 영문 대소문자를 가리지 않는다)", () => {
    expect(pg("SELECT 1 FROM t WHERE id LIKE ?")).toBe("SELECT 1 FROM t WHERE id ILIKE $1");
  });
  it("BEGIN IMMEDIATE → BEGIN (쓰기 잠금은 드라이버가 advisory lock 으로)", () => {
    expect(pg("BEGIN IMMEDIATE").trim()).toBe("BEGIN");
  });
});

describe("정렬의 NULL 자리 (SQLite 는 NULL 을 가장 작은 값으로 본다)", () => {
  it("오름차순은 NULLS FIRST, 내림차순은 NULLS LAST, 이미 적은 것은 그대로", () => {
    expect(pg("SELECT * FROM t ORDER BY a, b DESC, c ASC, d NULLS LAST LIMIT 3")).toBe(
      "SELECT * FROM t ORDER BY a NULLS FIRST, b DESC NULLS LAST, c ASC NULLS FIRST, d NULLS LAST LIMIT 3",
    );
  });
  it("식이 든 항목과 하위 조회의 ORDER BY 도", () => {
    expect(pg("SELECT * FROM (SELECT * FROM t ORDER BY MAX(a, b) DESC) ORDER BY createdAt, rowid")).toBe(
      'SELECT * FROM (SELECT * FROM t ORDER BY GREATEST(a, b) DESC NULLS LAST) ORDER BY "createdAt" NULLS FIRST, rowid NULLS FIRST',
    );
  });
});

describe("숨은 순번 열 rowid", () => {
  it("SELECT 목록에 rowid 를 적은 조회만 결과에 rowid 를 남긴다", () => {
    expect(translate("SELECT rowid, visitId FROM ci_elsewhere WHERE userId = ?").wantsRowid).toBe(true);
    expect(translate("SELECT * FROM s24_transmissions ORDER BY rowid DESC").wantsRowid).toBe(false);
    expect(translate("SELECT * FROM ins_claims WHERE rowid < (SELECT rowid FROM ins_claims WHERE receiptNo = ?)").wantsRowid).toBe(false);
  });
});

describe("표 정의", () => {
  it("타입·기본 키·자동 번호·숨은 rowid", () => {
    const { statements } = translateSchema(
      "CREATE TABLE n (id INTEGER PRIMARY KEY AUTOINCREMENT, userId TEXT NOT NULL, -- 주석\n read INTEGER NOT NULL DEFAULT 0, img BLOB NOT NULL, r REAL);"
      + "CREATE INDEX n_by_user ON n (userId, createdAt);",
    );
    expect(statements[0]).toBe(
      'CREATE TABLE "n" (\n  "id" BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,\n  "userId" TEXT COLLATE "C" NOT NULL,\n'
      + '  "read" BIGINT NOT NULL DEFAULT 0,\n  "img" BYTEA NOT NULL,\n  "r" DOUBLE PRECISION,\n  rowid BIGINT GENERATED BY DEFAULT AS IDENTITY\n)',
    );
    expect(statements[1]).toBe('CREATE INDEX n_by_user ON n ("userId", "createdAt")');
  });
  it("표 지도는 열과 (여러 열) 기본 키를 모은다", () => {
    expect(tables.get("ci_unreachable")).toEqual({ columns: ["userId", "hospitalId", "hospitalName", "at"], pk: ["userId", "hospitalId"] });
    expect(tables.get("ci_claim_meta")!.pk).toEqual(["claimId"]);
  });
  it("앱의 모든 모듈 표 정의를 옮길 수 있고, 판 표·시드 사본 스키마를 함께 만든다", async () => {
    const mods = await Promise.all([
      import("@/lib/schema-core"), import("@/lib/hospital/schema"), import("@/lib/mydata/schema"),
      import("@/lib/silson24/schema"), import("@/lib/insurer/schema"), import("@/lib/claims/schema"),
    ]);
    const schemas = mods.map((m) => Object.values(m).find((v) => typeof v === "object" && v && "schema" in v) as { schema: string; tables: string[] });
    const { statements, tables: map } = createStatements(schemas.map((s) => s.schema), 10, "public", ["hosp_visits"]);
    for (const s of schemas) for (const t of s.tables) expect(map.has(t), t).toBe(true);
    expect(statements.filter((s) => /^CREATE TABLE "[a-z0-9_]+" \(/.test(s))).toHaveLength(schemas.reduce((n, s) => n + s.tables.length, 0));
    expect(statements.some((s) => /INTEGER|BLOB|AUTOINCREMENT|\bREAL\b/.test(s.replace(/'[^']*'/g, "")))).toBe(false);
    expect(statements).toContain('CREATE TABLE "public"."seed__hosp_visits" (LIKE "public"."hosp_visits")');
  });
});

describe("나누기·조회 대역", () => {
  it("여러 문장을 ; 로 나눈다 (문자열·주석 안의 ; 는 나누지 않는다)", () => {
    expect(splitStatements("a; 'x;y'; -- c;\n b;")).toEqual(["a", "'x;y'", "b"]);
  });
  it("PRAGMA·sqlite_master 는 information_schema 조회로", () => {
    expect(pgIntrospect("PRAGMA user_version")).toBe("SELECT version AS user_version FROM schema_version");
    expect(pgIntrospect("PRAGMA table_info(ins_claims)")).toMatch(/information_schema\.columns[\s\S]*table_name = 'ins_claims'/);
    expect(pgIntrospect("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 's24\\_%' ESCAPE '\\'")).toMatch(
      /table_name AS name FROM information_schema\.tables .* AND table_name LIKE 's24\\_%' ESCAPE '\\' ORDER BY table_name/,
    );
    expect(pgIntrospect("SELECT * FROM users")).toBeNull();
  });
});
