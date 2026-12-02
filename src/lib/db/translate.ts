/**
 * SQLite 방언으로 적힌 SQL 을 PostgreSQL 이 받는 문장으로 옮긴다 (STACK-SPEC §4 — SQL 은 한 벌만 쓴다).
 * 순수 함수다(DB·시계·환경을 읽지 않는다). tests/db.translate.test.ts 가 규칙 하나하나를 고정한다.
 *
 * 문장(DML)에서 옮기는 것
 *   ? · ?N                 → $n  (문자열·따옴표 식별자·주석 안은 그대로)
 *   대소문자가 섞인 식별자    → "userId"  (PostgreSQL 은 따옴표 없는 이름을 소문자로 바꾼다)
 *   INSERT OR IGNORE        → INSERT … ON CONFLICT DO NOTHING
 *   INSERT OR REPLACE       → INSERT … ON CONFLICT (기본 키) DO UPDATE SET 나머지 열 = EXCLUDED.열   (기본 키는 스키마에서 읽은 표)
 *   MIN(a, b) · MAX(a, b)   → CASE WHEN LEAST(a, b) IS NULL OR (a) IS NULL OR (b) IS NULL THEN NULL ELSE LEAST(a, b) END (MAX 는 GREATEST)
 *                              (인수가 둘 이상인 스칼라 꼴만 — SQLite 는 인수에 NULL 이 있으면 NULL, LEAST·GREATEST 는 NULL 을 건너뛴다. 집계 MIN(x)·MAX(x) 는 그대로)
 *   IFNULL → COALESCE, CAST(… AS REAL) → DOUBLE PRECISION
 *   GROUP_CONCAT(x[, s])    → STRING_AGG((x)::text, s 또는 ',')
 *   ROUND(x[, n])           → ROUND((x)::numeric[, n])::float8  (double 에는 round(x, n) 이 없고 round(x) 는 짝수 쪽으로 반올림한다 — numeric 은 SQLite 처럼 0 에서 먼 쪽)
 *   LIMIT -1                → LIMIT ALL
 *   열 이름의 대소문자        → 표 지도에 있는 섞인 대소문자 열은 어떻게 적든 표의 이름으로 ("userId") — SQLite 는 이름의 대소문자를 가리지 않는다
 *   나눗셈에 든 매개변수 · SELECT 목록에 홀로 선 매개변수 → 값이 수이면 ::float8 (numFloat — node:sqlite 는 JS 수를 REAL 로 묶는다:
 *                              '? / 2' 가 7 이면 3.5, 'SELECT ? AS n' 은 수. PostgreSQL 은 정수 나눗셈을 하고 홀로 선 매개변수를 글자로 돌려준다)
 *   CAST(x AS INTEGER)      → ci_int((x)::text)  (SQLite 처럼 앞쪽 정수만 읽고 없으면 0 — 스키마의 함수, schema.ts)
 *   LIKE                    → ILIKE  (SQLite 의 LIKE 는 영문 대소문자를 가리지 않는다)
 *   ORDER BY 항목            → 오름차순 NULLS FIRST · 내림차순 NULLS LAST  (SQLite 는 NULL 을 가장 작은 값으로 본다)
 *   BEGIN IMMEDIATE         → BEGIN  (쓰기 잠금은 드라이버가 pg_advisory_xact_lock 으로 잡는다)
 *   rowid                   → 숨은 순번 열 rowid (표 정의를 옮길 때 모든 표에 덧붙인다 — src/lib/db/schema.ts). SELECT 목록에 rowid 를 적지 않은
 *                              조회는 드라이버가 결과에서 이 열을 뺀다(SELECT * 의 모양이 SQLite 와 같게)
 * 표 정의(DDL)를 옮기는 규칙은 src/lib/db/schema.ts 에 있다(요청 경로에 DDL 이 없다는 시험 — tests/db.ddl.test.ts — 이 '표 정의는 schema 파일에만'을 본다).
 * 옮기지 않는 것: PRAGMA·sqlite_master(드라이버의 조회 대역 — pgIntrospect).
 * 옮기지 않고 실패하는 것(같은 뜻을 보장하지 못한다 — 조용히 다른 값을 내지 않게): SQLite 전용 함수(UNSUPPORTED — total·typeof·instr·날짜 함수·json_each 등),
 *   COLLATE NOCASE·RTRIM, 시작 자리가 음수인 SUBSTR. 검증 VDB-5 의 차등 탐침이 tests/db.translate.test.ts 와 tests/db.pg.test.ts ⑩ 에 있다.
 * 옮기지 못하는 값의 차이(문장만 보고는 알 수 없다): 정수 열에 넣은 소수(SQLite 는 소수대로, PostgreSQL 은 반올림), TEXT 열과 수의 비교.
 */

export type TokKind = "ws" | "comment" | "str" | "qid" | "param" | "word" | "num" | "punct";
export interface Tok {
  k: TokKind;
  v: string;
  /** param: 1부터 세는 매개변수 번호 */
  n?: number;
}

/** 대소문자가 섞인 낱말 = 앱의 열·표 이름(userId). 모두 대문자는 SQL 낱말, 모두 소문자는 PostgreSQL 이 그대로 받는다 */
export const MIXED = /^(?=.*[a-z])(?=.*[A-Z])[A-Za-z_][A-Za-z0-9_]*$/;

export function tokenize(sql: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  let seq = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (/\s/.test(c)) {
      let j = i + 1;
      while (j < n && /\s/.test(sql[j])) j++;
      out.push({ k: "ws", v: sql.slice(i, j) });
      i = j;
    } else if (c === "-" && sql[i + 1] === "-") {
      let j = sql.indexOf("\n", i);
      if (j < 0) j = n;
      out.push({ k: "comment", v: sql.slice(i, j) });
      i = j;
    } else if (c === "/" && sql[i + 1] === "*") {
      let j = sql.indexOf("*/", i + 2);
      j = j < 0 ? n : j + 2;
      out.push({ k: "comment", v: sql.slice(i, j) });
      i = j;
    } else if (c === "'" || c === '"' || c === "`") {
      // 같은 따옴표 두 번은 따옴표 하나(SQL 표준). SQLite 의 `식별자` 는 "식별자" 로
      let j = i + 1;
      for (;;) {
        if (j >= n) break;
        if (sql[j] === c) {
          if (sql[j + 1] === c) { j += 2; continue; }
          j++;
          break;
        }
        j++;
      }
      const raw = sql.slice(i, j);
      if (c === "'") out.push({ k: "str", v: raw });
      else out.push({ k: "qid", v: c === "`" ? `"${raw.slice(1, -1).replaceAll('"', '""')}"` : raw });
      i = j;
    } else if (c === "?") {
      let j = i + 1;
      while (j < n && /[0-9]/.test(sql[j])) j++;
      const num = j > i + 1 ? Number(sql.slice(i + 1, j)) : ++seq;
      if (j > i + 1) seq = Math.max(seq, num);
      out.push({ k: "param", v: sql.slice(i, j), n: num });
      i = j;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(sql[j])) j++;
      out.push({ k: "word", v: sql.slice(i, j) });
      i = j;
    } else if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(sql[i + 1] ?? ""))) {
      let j = i + 1;
      while (j < n && /[0-9.eE]/.test(sql[j])) j++;
      out.push({ k: "num", v: sql.slice(i, j) });
      i = j;
    } else {
      // 두 글자 연산자
      const two = sql.slice(i, i + 2);
      if (["||", "<=", ">=", "<>", "!=", "==", "::"].includes(two)) {
        out.push({ k: "punct", v: two === "==" ? "=" : two });
        i += 2;
      } else {
        out.push({ k: "punct", v: c });
        i++;
      }
    }
  }
  return out;
}

export const up = (t: Tok | undefined) => (t && t.k === "word" ? t.v.toUpperCase() : "");

/** SQL 낱말·흔한 함수 이름 — 대소문자를 섞어 적어도(Select·Count) 식별자로 따옴표 치지 않는다 */
const KEYWORDS = new Set((
  "SELECT FROM WHERE AND OR NOT NULL IS IN AS ON JOIN LEFT RIGHT FULL INNER OUTER CROSS NATURAL USING GROUP BY ORDER HAVING LIMIT OFFSET "
  + "UNION ALL DISTINCT INSERT INTO VALUES UPDATE SET DELETE CASE WHEN THEN ELSE END ASC DESC EXISTS BETWEEN COLLATE RETURNING CONFLICT DO "
  + "NOTHING WITH RECURSIVE INTERSECT EXCEPT TRUE FALSE DEFAULT ESCAPE NULLS FIRST LAST REPLACE IGNORE BEGIN COMMIT ROLLBACK TRANSACTION "
  + "LIKE GLOB ANY SOME PRIMARY KEY "
  + "COUNT SUM AVG MIN MAX COALESCE IFNULL NULLIF LENGTH LOWER UPPER SUBSTR SUBSTRING TRIM LTRIM RTRIM ABS ROUND CAST GROUP_CONCAT STRING_AGG "
  + "GREATEST LEAST"
).split(" "));

/** SQLite 에만 있는 함수 — PostgreSQL 에서 같은 뜻을 보장하지 못하므로 옮기지 않고 실패한다 */
const UNSUPPORTED = new Set((
  "TOTAL TYPEOF INSTR DATETIME DATE TIME JULIANDAY STRFTIME UNIXEPOCH PRINTF FORMAT JSON_EACH JSON_TREE JSON_EXTRACT "
  + "LAST_INSERT_ROWID CHANGES TOTAL_CHANGES RANDOMBLOB ZEROBLOB"
).split(" "));

const notPortable = (what: string, sql: string) =>
  new Error(`${what} 는 PostgreSQL 에서 같은 뜻으로 옮기지 않아요(조용히 다른 값을 내지 않게) — 두 방언에서 같은 뜻인 문장으로 고쳐 쓰세요: ${sql.slice(0, 120)}`);

/** 표 지도의 섞인 대소문자 열: 소문자 → 표의 이름 (두 표에서 대소문자만 다르게 쓰면 null — 고르지 않는다) */
const canonCache = new WeakMap<TableMap, { size: number; map: Map<string, string | null> }>();
function canonOf(tables?: TableMap): Map<string, string | null> | undefined {
  if (!tables) return undefined;
  const hit = canonCache.get(tables);
  if (hit && hit.size === tables.size) return hit.map;
  const map = new Map<string, string | null>();
  for (const info of tables.values()) {
    for (const c of info.columns) {
      if (!MIXED.test(c)) continue;
      const k = c.toLowerCase();
      const had = map.get(k);
      map.set(k, had === undefined || had === c ? c : null);
    }
  }
  canonCache.set(tables, { size: tables.size, map });
  return map;
}

/**
 * 스칼라 MIN/MAX(인수 둘 이상)를 NULL 검사로 감싼 LEAST/GREATEST 로 (토큰을 바꿔 끼운다 — 인수는 두 번 들어간다. ?N 은 같은 번호 그대로).
 * 안에 든 MIN/MAX 는 두 벌 모두 이어서 바뀐다.
 */
function expandScalarMinMax(toks: Tok[]): Tok[] {
  let out = toks;
  const P = (v: string): Tok => ({ k: "punct", v });
  const trim = (a: Tok[]) => {
    let s = 0;
    let e = a.length;
    while (s < e && (a[s].k === "ws" || a[s].k === "comment")) s++;
    while (e > s && (a[e - 1].k === "ws" || a[e - 1].k === "comment")) e--;
    return a.slice(s, e);
  };
  for (let i = 0; i < out.length; i++) {
    const W = up(out[i]);
    if (W !== "MIN" && W !== "MAX") continue;
    const nx = nextSig(out, i + 1);
    if (!(out[nx]?.k === "punct" && out[nx].v === "(")) continue;
    const close = closeOf(out, nx);
    const commas = topCommas(out, nx, close);
    if (commas.length === 0) continue;
    const bounds = [nx, ...commas, close];
    const fn: Tok[] = [{ k: "word", v: W === "MIN" ? "LEAST" : "GREATEST" }, ...out.slice(nx, close + 1)];
    // 맨 앞의 'GREATEST(…) IS NULL' 은 뜻으로는 없어도 되지만, PostgreSQL 이 홀로 선 매개변수의 타입을 IS NULL 보다 먼저 정하게 한다
    // ('$1 IS NULL' 이 먼저 나오면 could not determine data type of parameter)
    const cond: Tok[] = [...fn, ...tokenize(" IS NULL")];
    for (let j = 0; j + 1 < bounds.length; j++) {
      cond.push(...tokenize(" OR "), P("("), ...trim(out.slice(bounds[j] + 1, bounds[j + 1])), P(")"), ...tokenize(" IS NULL"));
    }
    const swap: Tok[] = [...tokenize("CASE WHEN "), ...cond, ...tokenize(" THEN NULL ELSE "), ...fn, ...tokenize(" END")];
    out = [...out.slice(0, i), ...swap, ...out.slice(close + 1)];
  }
  return out;
}

/** 나눗셈(/)의 두 쪽에 든 매개변수 번호 — 왼쪽은 * / % 로 이어진 인수들, 오른쪽은 인수 하나 */
function divisionParams(toks: Tok[]): Set<number> {
  const out = new Set<number>();
  const take = (from: number, to: number) => {
    for (let k = from; k <= to; k++) if (toks[k].k === "param") out.add(toks[k].n!);
  };
  const isP = (t: Tok | undefined, v: string) => !!t && t.k === "punct" && t.v === v;
  /** toks[end] 로 끝나는 인수의 첫 자리 */
  const leftStart = (end: number): number => {
    if (isP(toks[end], ")")) {
      let depth = 0;
      for (let k = end; k >= 0; k--) {
        if (isP(toks[k], ")")) depth++;
        else if (isP(toks[k], "(") && --depth === 0) return k;
      }
      return 0;
    }
    return end;
  };
  for (let i = 0; i < toks.length; i++) {
    if (!isP(toks[i], "/")) continue;
    // 왼쪽: a * ? / 2 의 a * ? 까지
    let end = prevSig(toks, i - 1);
    while (end >= 0) {
      const start = leftStart(end);
      take(start, end);
      const op = prevSig(toks, start - 1);
      if (op >= 0 && toks[op].k === "punct" && ["*", "/", "%"].includes(toks[op].v)) end = prevSig(toks, op - 1);
      else break;
    }
    // 오른쪽: 인수 하나 (부호·괄호·함수 부르기)
    let r = nextSig(toks, i + 1);
    if (isP(toks[r], "-") || isP(toks[r], "+")) r = nextSig(toks, r + 1);
    if (isP(toks[r], "(")) take(r, closeOf(toks, r));
    else if (toks[r]?.k === "word" && isP(toks[nextSig(toks, r + 1)], "(")) take(r, closeOf(toks, nextSig(toks, r + 1)));
    else if (r < toks.length) take(r, r);
  }
  return out;
}

/** 맨 바깥이 SELECT 인 문장에서, 맨 바깥 SELECT 목록에 홀로 선 매개변수(SELECT ? AS n, ?, …)의 번호 */
function bareSelectParams(toks: Tok[]): Set<number> {
  const out = new Set<number>();
  const first = nextSig(toks, 0);
  if (up(toks[first]) !== "SELECT") return out;
  const isP = (t: Tok | undefined, v: string) => !!t && t.k === "punct" && t.v === v;
  let depth = 0;
  let inList = false;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (isP(t, "(")) depth++;
    else if (isP(t, ")")) depth--;
    if (depth !== 0) continue;
    const W = up(t);
    if (W === "SELECT") inList = true;
    else if (["FROM", "WHERE", "GROUP", "ORDER", "LIMIT", "UNION", "INTERSECT", "EXCEPT", "HAVING", "WINDOW"].includes(W)) inList = false;
    else if (inList && t.k === "param") {
      const p = toks[prevSig(toks, i - 1)];
      const n = toks[nextSig(toks, i + 1)];
      const before = isP(p, ",") || ["SELECT", "DISTINCT", "ALL"].includes(up(p));
      const after = !n || isP(n, ",") || isP(n, ";") || ["AS", "FROM"].includes(up(n));
      if (before && after) out.add(t.n!);
    }
  }
  return out;
}
const isWord = (t: Tok | undefined, w: string) => up(t) === w;

/** 공백·주석을 건너뛴 다음 의미 있는 토큰의 자리 */
function nextSig(toks: Tok[], from: number): number {
  let i = from;
  while (i < toks.length && (toks[i].k === "ws" || toks[i].k === "comment")) i++;
  return i;
}
function prevSig(toks: Tok[], from: number): number {
  let i = from;
  while (i >= 0 && (toks[i].k === "ws" || toks[i].k === "comment")) i--;
  return i;
}
/** toks[open] 이 '(' 일 때 짝이 되는 ')' 의 자리 */
export function closeOf(toks: Tok[], open: number): number {
  let depth = 0;
  for (let i = open; i < toks.length; i++) {
    if (toks[i].k !== "punct") continue;
    if (toks[i].v === "(") depth++;
    else if (toks[i].v === ")" && --depth === 0) return i;
  }
  return toks.length - 1;
}
/** (open, close) 사이에서 깊이 0 의 쉼표 자리들 */
export function topCommas(toks: Tok[], open: number, close: number): number[] {
  const out: number[] = [];
  let depth = 0;
  for (let i = open + 1; i < close; i++) {
    const t = toks[i];
    if (t.k !== "punct") continue;
    if (t.v === "(") depth++;
    else if (t.v === ")") depth--;
    else if (t.v === "," && depth === 0) out.push(i);
  }
  return out;
}

export interface TableInfo {
  columns: string[];
  pk: string[];
}
export type TableMap = Map<string, TableInfo>;

/** 옮긴 문장: 글 조각과 매개변수 자리. join(… ) 으로 $n 을 끼워 완성한다 — 값이 소수인 자리에만 ::float8 을 붙이기 위해 나눠 둔다 */
export interface Translated {
  parts: string[];
  /** parts[i] 와 parts[i+1] 사이에 들어갈 매개변수 번호(1부터) */
  slots: number[];
  /** 매개변수 개수 (가장 큰 번호) */
  params: number;
  /** SELECT 목록에 rowid 를 적었는가 — 적지 않았으면 드라이버가 결과에서 숨은 rowid 열을 뺀다 */
  wantsRowid: boolean;
  /** 값이 수이면(정수여도) ::float8 을 붙일 매개변수 번호 — 나눗셈에 든 것·SELECT 목록에 홀로 선 것 (node:sqlite 는 JS 수를 REAL 로 묶는다) */
  numFloat: number[];
}

/** 옮긴 조각을 한 문장으로. floatSlots 에 든 번호의 자리에는 ::float8 을 붙인다(정수 열 옆의 소수 값이 bigint 로 추론되지 않게) */
export function joinTranslated(t: Translated, floatSlots?: ReadonlySet<number>): string {
  let s = t.parts[0];
  for (let i = 0; i < t.slots.length; i++) {
    const n = t.slots[i];
    s += `$${n}${floatSlots?.has(n) ? "::float8" : ""}` + t.parts[i + 1];
  }
  return s;
}

const ORDER_END = new Set(["LIMIT", "OFFSET", "UNION", "EXCEPT", "INTERSECT", "FOR", "WINDOW", "RETURNING"]);

/**
 * DML 한 문장을 옮긴다. tables 는 INSERT OR REPLACE 의 충돌 대상(기본 키)을 찾는 데만 쓴다.
 */
export function translate(sql: string, tables?: TableMap): Translated {
  const toks = expandScalarMinMax(tokenize(sql));
  // 토큰마다 바꿀 글 (undefined 면 그대로), 그리고 토큰 앞·뒤에 붙일 글
  const repl: (string | undefined)[] = new Array(toks.length);
  const before: string[] = new Array(toks.length).fill("");
  const after: string[] = new Array(toks.length).fill("");
  let tail = "";
  const canon = canonOf(tables);

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k === "word") {
      const W = t.v.toUpperCase();
      // 함수 이름: 바로 뒤가 '(' 인가
      const nx = nextSig(toks, i + 1);
      const isCall = toks[nx]?.k === "punct" && toks[nx].v === "(";
      if (isCall && UNSUPPORTED.has(W)) throw notPortable(`${t.v}()`, sql);
      if (W === "COLLATE") {
        const c = toks[nextSig(toks, i + 1)];
        const name = (c?.v ?? "").replace(/^"|"$/g, "").toUpperCase();
        if (name === "NOCASE" || name === "RTRIM") throw notPortable(`COLLATE ${name}`, sql);
        continue;
      }
      if (isCall && W === "IFNULL") { repl[i] = "COALESCE"; continue; }
      if (isCall && (W === "GROUP_CONCAT" || W === "ROUND" || W === "SUBSTR" || W === "SUBSTRING")) {
        const close = closeOf(toks, nx);
        const commas = topCommas(toks, nx, close);
        if (W === "SUBSTR" || W === "SUBSTRING") {
          // SQLite 의 음수 시작 자리는 끝에서 센다 — PostgreSQL 은 아니다
          const a = nextSig(toks, (commas[0] ?? close) + 1);
          if (commas.length > 0 && toks[a]?.k === "punct" && toks[a].v === "-") throw notPortable("시작 자리가 음수인 SUBSTR", sql);
          continue;
        }
        let start = nextSig(toks, nx + 1);
        if (W === "GROUP_CONCAT" && isWord(toks[start], "DISTINCT")) start = nextSig(toks, start + 1);
        const end = prevSig(toks, (commas[0] ?? close) - 1);
        before[start] += "(";
        if (W === "GROUP_CONCAT") {
          repl[i] = "STRING_AGG";
          after[end] += commas.length ? ")::text" : ")::text, ','";
        } else {
          after[end] += ")::numeric";
          after[close] += "::float8";
        }
        continue;
      }
      if (isCall && W === "CAST") {
        // CAST(x AS INTEGER): SQLite 는 글자의 앞쪽 정수만 읽고(없으면 0) 실패하지 않는다 — PostgreSQL 의 ::bigint 는 '12ab' 에서 실패한다.
        // 같은 뜻의 함수 ci_int(글자)(src/lib/db/schema.ts 가 스키마에 만든다)로: ci_int((x)::text)
        const close = closeOf(toks, nx);
        let depth = 0;
        for (let k = nx + 1; k < close; k++) {
          const tk = toks[k];
          if (tk.k === "punct" && tk.v === "(") depth++;
          else if (tk.k === "punct" && tk.v === ")") depth--;
          else if (depth === 0 && isWord(tk, "AS")) {
            const ty = nextSig(toks, k + 1);
            if (up(toks[ty]) === "INTEGER" && nextSig(toks, ty + 1) === close) {
              repl[i] = "ci_int";
              repl[nx] = "((";
              repl[k] = ")::text";
              repl[ty] = "";
            }
            break;
          }
        }
        continue;
      }
      if (W === "LIMIT") {
        // LIMIT -1 (끝까지) → LIMIT ALL
        const m = nextSig(toks, i + 1);
        const n1 = nextSig(toks, m + 1);
        if (toks[m]?.k === "punct" && toks[m].v === "-" && toks[n1]?.k === "num") {
          repl[m] = "ALL";
          for (let k = m + 1; k <= n1; k++) repl[k] = "";
        }
        continue;
      }
      if (W === "INTEGER") { if (repl[i] === undefined) repl[i] = "BIGINT"; continue; }
      if (W === "REAL") { repl[i] = "DOUBLE PRECISION"; continue; }
      if (W === "LIKE") { repl[i] = "ILIKE"; continue; }
      if (W === "IMMEDIATE" || W === "DEFERRED" || W === "EXCLUSIVE") {
        const p = prevSig(toks, i - 1);
        if (isWord(toks[p], "BEGIN")) { repl[i] = ""; continue; }
      }
      if (W === "INSERT") {
        const o = nextSig(toks, i + 1);
        if (isWord(toks[o], "OR")) {
          const a = nextSig(toks, o + 1);
          const action = up(toks[a]);
          if (action === "IGNORE" || action === "REPLACE") {
            // "OR IGNORE" 를 지우고 끝에 ON CONFLICT 를 붙인다
            for (let k = i + 1; k <= a; k++) repl[k] = "";
            repl[i] = "INSERT";
            if (action === "IGNORE") tail = " ON CONFLICT DO NOTHING";
            else tail = replaceTail(toks, a, tables);
          }
        }
        continue;
      }
      // 표에 있는 섞인 대소문자 열이면 어떻게 적었든 표의 이름으로 (SQLite 는 이름의 대소문자를 가리지 않는다). AS 뒤의 별명은 적은 그대로
      const c = !isCall && repl[i] === undefined ? canon?.get(t.v.toLowerCase()) : undefined;
      if (c && !isWord(toks[prevSig(toks, i - 1)], "AS")) { repl[i] = `"${c}"`; continue; }
      if (MIXED.test(t.v) && !KEYWORDS.has(W)) repl[i] = `"${t.v}"`;
    } else if (t.k === "qid") {
      // SQLite 는 따옴표 친 이름도 대소문자를 가리지 않는다
      const c = canon?.get(t.v.slice(1, -1).toLowerCase());
      if (c && c !== t.v.slice(1, -1) && !isWord(toks[prevSig(toks, i - 1)], "AS")) repl[i] = `"${c}"`;
    }
  }

  // ORDER BY 항목마다 NULL 자리를 SQLite 와 같게
  for (let i = 0; i < toks.length; i++) {
    if (!isWord(toks[i], "ORDER")) continue;
    const b = nextSig(toks, i + 1);
    if (!isWord(toks[b], "BY")) continue;
    let depth = 0;
    let termEnd = -1; // 지금 항목의 마지막 의미 있는 토큰
    const finish = (lastSig: number) => {
      if (lastSig < 0) return;
      // 항목 안에 이미 NULLS 가 있으면 그대로
      const dir = up(toks[lastSig]);
      if (dir === "FIRST" || dir === "LAST") return;
      after[lastSig] += dir === "DESC" ? " NULLS LAST" : " NULLS FIRST";
    };
    let j = b + 1;
    for (; j < toks.length; j++) {
      const t = toks[j];
      if (t.k === "punct" && t.v === "(") depth++;
      else if (t.k === "punct" && t.v === ")") {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && t.k === "punct" && (t.v === "," || t.v === ";")) {
        finish(termEnd);
        termEnd = -1;
        if (t.v === ";") break;
        continue;
      } else if (depth === 0 && t.k === "word" && ORDER_END.has(up(t))) break;
      if (t.k !== "ws" && t.k !== "comment") termEnd = j;
    }
    finish(termEnd);
    i = j - 1;
  }

  // rowid 를 SELECT 목록에 적었는가 (맨 바깥 SELECT … FROM 사이)
  let wantsRowid = false;
  {
    let depth = 0;
    let inSelect = false;
    for (const t of toks) {
      if (t.k === "punct" && t.v === "(") depth++;
      else if (t.k === "punct" && t.v === ")") depth--;
      else if (depth === 0 && isWord(t, "SELECT")) inSelect = true;
      else if (depth === 0 && isWord(t, "FROM")) inSelect = false;
      else if (inSelect && t.k === "word" && t.v.toLowerCase() === "rowid") wantsRowid = true;
    }
    // RETURNING rowid 도
    const r = toks.findIndex((t) => isWord(t, "RETURNING"));
    if (r >= 0 && toks.slice(r).some((t) => t.k === "word" && t.v.toLowerCase() === "rowid")) wantsRowid = true;
  }

  const parts: string[] = [];
  const slots: number[] = [];
  let cur = "";
  let params = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    cur += before[i];
    if (t.k === "param") {
      parts.push(cur);
      cur = "";
      slots.push(t.n!);
      params = Math.max(params, t.n!);
    } else {
      cur += repl[i] ?? t.v;
    }
    cur += after[i];
  }
  const numFloat = [...new Set([...divisionParams(toks), ...bareSelectParams(toks)])].sort((a, b) => a - b);
  // 문장 끝의 ; 앞에 ON CONFLICT 를 넣는다
  if (tail) {
    const m = /;\s*$/.exec(cur);
    cur = m ? cur.slice(0, m.index) + tail + cur.slice(m.index) : cur.replace(/\s*$/, "") + tail;
  }
  parts.push(cur);
  return { parts, slots, params, wantsRowid, numFloat };
}

/** INSERT OR REPLACE INTO t (a, b, c) … → ON CONFLICT (기본 키) DO UPDATE SET 기본 키가 아닌 열 = EXCLUDED.열 */
function replaceTail(toks: Tok[], afterOr: number, tables?: TableMap): string {
  const into = nextSig(toks, afterOr + 1);
  const nameAt = nextSig(toks, into + 1);
  const raw = toks[nameAt]?.v ?? "";
  const table = raw.replace(/^"|"$/g, "");
  const info = tables?.get(table);
  if (!info || info.pk.length === 0) throw new Error(`INSERT OR REPLACE 를 옮기려면 ${table} 의 기본 키를 알아야 해요`);
  // 적은 열 목록 (없으면 표의 모든 열)
  let cols = info.columns;
  const open = nextSig(toks, nameAt + 1);
  if (toks[open]?.k === "punct" && toks[open].v === "(") {
    const close = closeOf(toks, open);
    cols = toks.slice(open + 1, close).filter((t) => t.k === "word" || t.k === "qid").map((t) => t.v.replace(/^"|"$/g, ""));
  }
  const q = (c: string) => `"${c}"`;
  const rest = cols.filter((c) => !info.pk.includes(c));
  const set = rest.length ? `DO UPDATE SET ${rest.map((c) => `${q(c)} = EXCLUDED.${q(c)}`).join(", ")}` : "DO NOTHING";
  return ` ON CONFLICT (${info.pk.map(q).join(", ")}) ${set}`;
}

/** 여러 문장으로 된 글을 문장마다 나눈다 (문자열·주석 안의 ; 는 나누지 않는다). 빈 문장은 뺀다 */
export function splitStatements(sql: string): string[] {
  const toks = tokenize(sql);
  const out: string[] = [];
  let cur = "";
  for (const t of toks) {
    if (t.k === "punct" && t.v === ";") {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else if (t.k !== "comment") cur += t.v;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * 시험·점검이 쓰는 SQLite 전용 조회를 PostgreSQL 의 같은 뜻 조회로 바꾼다 (없으면 null).
 *   PRAGMA table_info(t)                        → 열 이름·타입 (cid 순)
 *   SELECT name FROM sqlite_master WHERE type = 'table' [AND name LIKE …] → 지금 스키마의 표 이름 (드라이버의 덧표 schema_version·seed__* 는 빼고)
 *   PRAGMA user_version                         → 표 판 (schema_version 표)
 */
export function pgIntrospect(sql: string): string | null {
  const s = sql.trim();
  let m = /^PRAGMA\s+table_info\s*\(\s*"?([A-Za-z0-9_]+)"?\s*\)\s*;?$/i.exec(s);
  if (m) {
    // 타입 이름은 SQLite 의 이름으로 되돌려 보인다(표 정의를 옮긴 규칙의 거꾸로 — 'BLOB 열이 없다' 같은 시험이 두 방언에서 같은 뜻이 되게)
    return `SELECT (ordinal_position - 1)::int AS cid, column_name AS name,
      CASE data_type WHEN 'bigint' THEN 'INTEGER' WHEN 'integer' THEN 'INTEGER' WHEN 'text' THEN 'TEXT' WHEN 'double precision' THEN 'REAL'
        WHEN 'bytea' THEN 'BLOB' ELSE UPPER(data_type) END AS type, CASE WHEN is_nullable = 'NO' THEN 1 ELSE 0 END AS notnull,
      column_default AS dflt_value, 0 AS pk FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = '${m[1]}' AND column_name <> 'rowid' ORDER BY ordinal_position`;
  }
  if (/^PRAGMA\s+user_version\s*;?$/i.test(s)) return `SELECT version AS user_version FROM schema_version`;
  m = /^SELECT\s+(COUNT\(\*\)\s+AS\s+n|name)\s+FROM\s+sqlite_master\s+WHERE\s+type\s*=\s*'table'(.*)$/is.exec(s);
  if (m) {
    const rest = m[2].replace(/\bname\b/g, "table_name").replace(/;\s*$/, "");
    const what = /COUNT/i.test(m[1]) ? "COUNT(*) AS n" : "table_name AS name";
    return `SELECT ${what} FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name <> 'schema_version'`
      + ` AND table_name NOT LIKE 'seed\\_\\_%'${rest} ${/COUNT/i.test(m[1]) ? "" : "ORDER BY table_name"}`;
  }
  return null;
}
