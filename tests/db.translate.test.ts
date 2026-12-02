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
    const rate = pg("UPDATE r SET tokens = MIN(?2, tokens + MAX(0, ?3 - at) * ?4) - 1 WHERE k = ?1", [4]);
    expect(rate).not.toMatch(/\b(MIN|MAX)\(/);
    expect(rate.match(/\$4/g)!.length).toBe(rate.match(/\$4::float8/g)!.length);
    expect(rate).not.toMatch(/\$[123]::float8/);
    expect(rate).toMatch(/^UPDATE r SET tokens = CASE WHEN LEAST\(\$2, tokens \+ CASE WHEN GREATEST\(0, \$3 - at\) IS NULL OR \(0\) IS NULL OR \(\$3 - at\) IS NULL THEN NULL ELSE GREATEST\(0, \$3 - at\) END \* \$4::float8\) IS NULL OR/);
    expect(rate).toMatch(/ END - 1 WHERE k = \$1$/);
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
  it("스칼라 MIN/MAX(인수 둘 이상) → (NULL 검사로 감싼) LEAST/GREATEST, 집계 MIN(x)·MAX(x) 는 그대로", () => {
    expect(pg("SELECT MIN(a, b), MAX(x), MAX(y) AS n FROM t")).toBe(
      "SELECT CASE WHEN LEAST(a, b) IS NULL OR (a) IS NULL OR (b) IS NULL THEN NULL ELSE LEAST(a, b) END, MAX(x), MAX(y) AS n FROM t",
    );
  });
  it("CAST(x AS INTEGER) → ci_int((x)::text) — SQLite 처럼 앞쪽 정수만 읽고 없으면 0 (매개변수가 들어 있어도)", () => {
    expect(pg("SELECT MAX(CAST(SUBSTR(id, ?) AS INTEGER)) AS n FROM t WHERE id LIKE ?")).toBe(
      "SELECT MAX(ci_int((SUBSTR(id, $1) )::text )) AS n FROM t WHERE id ILIKE $2",
    );
    expect(pg("SELECT CAST(a AS TEXT), CAST(b AS INTEGER) + 1 FROM t")).toBe("SELECT CAST(a AS TEXT), ci_int((b )::text ) + 1 FROM t");
  });
  it("IFNULL → COALESCE, GROUP_CONCAT → STRING_AGG, CAST AS REAL → DOUBLE PRECISION", () => {
    expect(pg("SELECT IFNULL(a, 0), GROUP_CONCAT(b, ','), CAST(c AS REAL) FROM t")).toBe(
      "SELECT COALESCE(a, 0), STRING_AGG((b)::text, ','), CAST(c AS DOUBLE PRECISION) FROM t",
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
      'SELECT * FROM (SELECT * FROM t ORDER BY CASE WHEN GREATEST(a, b) IS NULL OR (a) IS NULL OR (b) IS NULL THEN NULL ELSE GREATEST(a, b) END DESC NULLS LAST) ORDER BY "createdAt" NULLS FIRST, rowid NULLS FIRST',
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

/**
 * 검증 VDB-5: node:sqlite(원문)와 PostgreSQL(옮긴 글)에서 같은 문장을 돌려 결과를 견준 차등 탐침에서 어긋난 것들.
 * 같은 뜻으로 옮길 수 있는 것은 옮기고, 같은 뜻을 보장하지 못하는 것은 옮기지 않고 실패한다(조용히 다른 값을 내지 않게).
 * 두 DB 에서 실제로 같은 값이 나오는지는 tests/db.pg.test.ts '⑩ 차등 탐침' 이 본다(test:pg).
 */
describe("차등 탐침 (검증 VDB-5)", () => {
  const appTables = tableMapOf([
    `CREATE TABLE ci_docs (id TEXT PRIMARY KEY, userId TEXT NOT NULL, createdAt TEXT NOT NULL);
     CREATE TABLE ci_cases (id TEXT PRIMARY KEY, userId TEXT NOT NULL, leaseUntil TEXT);`,
  ]);
  const pg2 = (sql: string, floats?: number[]) => joinTranslated(translate(sql, appTables), floats ? new Set(floats) : undefined);

  it("스칼라 MIN/MAX 는 인수에 NULL 이 하나라도 있으면 NULL (SQLite) — LEAST/GREATEST 는 NULL 을 건너뛰므로 NULL 검사로 감싼다", () => {
    // 맨 앞의 GREATEST(…) IS NULL 은 PostgreSQL 이 홀로 선 매개변수의 타입을 먼저 정하게 하려는 것
    expect(pg2("SELECT MAX(1, NULL) AS m")).toBe("SELECT CASE WHEN GREATEST(1, NULL) IS NULL OR (1) IS NULL OR (NULL) IS NULL THEN NULL ELSE GREATEST(1, NULL) END AS m");
    expect(pg2("SELECT MIN(a, ?, b) FROM t")).toBe(
      "SELECT CASE WHEN LEAST(a, $1, b) IS NULL OR (a) IS NULL OR ($1) IS NULL OR (b) IS NULL THEN NULL ELSE LEAST(a, $1, b) END FROM t",
    );
    // 안에 든 것도 (두 벌 모두)
    const nested = pg2("SELECT MIN(MAX(a, 0), 9) FROM t");
    expect(nested).not.toMatch(/\b(MIN|MAX)\(/);
    expect(nested.match(/GREATEST\(a, 0\)/g)?.length).toBe(6); // 안쪽 MAX 가 바깥에서 세 벌로 들어가고, 저마다 GREATEST 두 번
    // 집계 MIN(x)·MAX(x) 는 그대로
    expect(pg2("SELECT MAX(x), MIN(y) FROM t")).toBe("SELECT MAX(x), MIN(y) FROM t");
  });
  it("섞인 대소문자 SQL 낱말(Select·From·Where)은 식별자로 따옴표 치지 않는다", () => {
    expect(pg2("Select id From ci_docs Where id = ? Order By id Desc")).toBe("Select id From ci_docs Where id = $1 Order By id Desc NULLS LAST");
    expect(pg2("SELECT Count(*) AS n, Coalesce(a, 0) FROM t")).toBe("SELECT Count(*) AS n, Coalesce(a, 0) FROM t");
  });
  it("열 이름은 SQLite 처럼 대소문자를 가리지 않는다 — 표에 있는 섞인 대소문자 열을 다르게 적어도 표의 이름으로", () => {
    expect(pg2("SELECT userid, USERID, UserId FROM ci_docs WHERE CREATEDAT < ?")).toBe(
      'SELECT "userId", "userId", "userId" FROM ci_docs WHERE "createdAt" < $1',
    );
    expect(pg2('SELECT "userid" FROM ci_docs')).toBe('SELECT "userId" FROM ci_docs');
    // AS 뒤의 별명은 적은 그대로 (결과의 키가 SQLite 와 같게)
    expect(pg2("SELECT id AS userid FROM ci_docs")).toBe("SELECT id AS userid FROM ci_docs");
  });
  it("GROUP_CONCAT(x) 는 쉼표로, 글자가 아닌 값도 — STRING_AGG((x)::text, ',')", () => {
    expect(pg2("SELECT GROUP_CONCAT(id) AS s FROM t")).toBe("SELECT STRING_AGG((id)::text, ',') AS s FROM t");
    expect(pg2("SELECT GROUP_CONCAT(amount, ' / ') FROM t")).toBe("SELECT STRING_AGG((amount)::text, ' / ') FROM t");
    expect(pg2("SELECT GROUP_CONCAT(DISTINCT id) FROM t")).toBe("SELECT STRING_AGG(DISTINCT (id)::text, ',') FROM t");
  });
  it("node:sqlite 는 JS 수를 REAL 로 묶는다 — 나눗셈에 든 매개변수는 수이면 늘 ::float8 (PostgreSQL 이 정수 나눗셈을 하지 않게)", () => {
    for (const [sql, ns] of [
      ["SELECT ? / 2 AS d", [1]],
      ["SELECT 10 / ? AS d", [1]],
      ["SELECT (? + 1) / 2, a * ? / 3, ? * b / 4 FROM t", [1, 2, 3]],
      ["SELECT CAST(? AS INTEGER) / 2, ? - 1 FROM t", [1]],
      ["SELECT a / b FROM t WHERE c = ?", []],
    ] as [string, number[]][]) {
      expect(translate(sql, appTables).numFloat, sql).toEqual(ns);
    }
  });
  it("SELECT 목록에 홀로 선 매개변수(SELECT ? AS n)는 수이면 ::float8 — PostgreSQL 은 글자로 돌려준다", () => {
    expect(translate("SELECT ? AS n, ?, id FROM t WHERE id = ?").numFloat).toEqual([1, 2]);
    expect(translate("INSERT INTO t (a) SELECT ? WHERE 1").numFloat).toEqual([]); // 넣을 열의 타입을 따른다
    expect(pg2("SELECT ? AS n", [1])).toBe("SELECT $1::float8 AS n");
  });
  it("ROUND 는 numeric 으로 (double 에는 round(x, n) 이 없고, round(x) 는 짝수 쪽으로 반올림한다) · LIMIT -1 은 LIMIT ALL", () => {
    expect(pg2("SELECT ROUND(ratio, 1), round(x) FROM t")).toBe("SELECT ROUND((ratio)::numeric, 1)::float8, round((x)::numeric)::float8 FROM t");
    expect(pg2("SELECT id FROM t ORDER BY id LIMIT -1 OFFSET 7")).toBe("SELECT id FROM t ORDER BY id NULLS FIRST LIMIT ALL OFFSET 7");
  });
  it("같은 뜻으로 옮기지 못하는 SQLite 전용 함수·대조·음수 SUBSTR 는 옮기지 않고 실패한다", () => {
    for (const sql of [
      "SELECT TOTAL(amount) FROM t",
      "SELECT typeof(a) FROM t",
      "SELECT instr(name, 'b') FROM t",
      "SELECT datetime('now')",
      "SELECT julianday(at) FROM t",
      "SELECT strftime('%Y', at) FROM t",
      "SELECT printf('%d', a) FROM t",
      "SELECT value FROM json_each(?)",
      "SELECT json_extract(data, '$.a') FROM t",
      "SELECT id FROM t ORDER BY name COLLATE NOCASE",
      "SELECT substr(name, -2) FROM t",
    ]) expect(() => translate(sql, appTables), sql).toThrow(/옮기지 않아요/);
    // 이름이 같은 열·별명은 함수가 아니므로 그대로
    expect(pg2("SELECT total, date FROM t")).toBe("SELECT total, date FROM t");
  });
});
