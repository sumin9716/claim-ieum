/**
 * PostgreSQL 드라이버 (STACK-SPEC §4 · B01 · B03). DATABASE_URL 이 있을 때 src/lib/db.ts 가 이것을 쓴다.
 *
 * 동기 API 를 지킨다: 도메인 코드는 all/get/run/tx 를 동기로 부르고, 요청 하나가 끝까지 끼어들기 없이 도는 성질에 여러 검사가 기댄다.
 * 그래서 연결은 작업 스레드(pg-worker.cjs, node-postgres)가 갖고, 주 스레드는 문장을 보낸 뒤 Atomics.wait 로 답을 기다린다.
 * 질의마다 주 스레드가 멈추므로 처리량은 낮다(프로세스 하나에 연결 하나) — 알려진 한계(docs/STACK.md).
 *
 * SQL 은 한 벌(SQLite 방언)만 쓰고 실행 직전에 옮긴다(translate.ts). 결과의 모양은 node:sqlite 와 같게 맞춘다(pg-worker.cjs).
 *   tx()          BEGIN + pg_advisory_xact_lock(스키마마다 하나) — SQLite 의 BEGIN IMMEDIATE(쓰기 묶음은 한 번에 하나)와 같은 뜻.
 *                 여러 인스턴스 사이에서도 쓰기 묶음이 하나씩 돈다. 중첩은 바깥 것에 합친다(db.ts).
 *                 묶음 안에서 문장 하나가 실패해도 묶음은 이어진다(SQLite 와 같게) — 문장마다 SAVEPOINT 를 함께 보낸다(아래 stmtSavepoints)
 *   초기화        스키마 판 표(schema_version). 빈 스키마면 advisory lock 안에서 한 번만 만들고 시드한다. 판이 다르면 DB_ALLOW_RESET=1 일 때만 다시 만든다
 *   resetDemo()   표를 비우고(DELETE + 자동 번호 처음으로 — TRUNCATE 권한 없이), 기준일에만 기대는 시드(seedByDay 모듈)는 떠 둔 사본에서 되돌린다
 *   연결이 끊김   작업 스레드가 다음 요청 때 새로 붙는다(검증 VDB-1). 묶음 밖 문장은 한 번 더 하고, 묶음 안에서 끊기면 그 묶음은 서버에서 물러졌으므로
 *                 남은 문장·COMMIT 을 새 연결에서 몰래 돌리지 않고 실패시킨다(lost). ROLLBACK 은 할 일이 없으니 조용히 끝낸다
 *   글의 NUL      PostgreSQL TEXT 는 \u0000 을 받지 않는다 — 문자열 값에서 지운다(검증 VDB-4. SQLite 는 받아 두고 읽을 때 NUL 앞까지만 준다)
 */
import path from "node:path";
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from "node:worker_threads";
import { createStatements, dropStatements, PG_DRIVER, qi, ql, SEED_META, seedTableOf, tableMapOf } from "./schema";
import { joinTranslated, pgIntrospect, splitStatements, translate, type TableMap, type Translated } from "./translate";

export type PgValue = null | number | bigint | string | Uint8Array;
interface Reply {
  rows: Record<string, unknown>[];
  rowCount: number;
  command: string;
  error?: { message: string; code?: string; detail?: string; connection?: boolean };
}

/** 한 문장을 기다리는 최대 시간. 넘으면 작업 스레드가 멈춘 것으로 보고 실패시킨다 */
const WAIT_MS = 120_000;

/** 작업 스레드 파일. 번들에 넣지 않고 실행 때 연다(Next 의 outputFileTracingIncludes 가 배포 산출물에 넣는다) */
export const workerFile = () => path.join(process.cwd(), "src", "lib", "db", "pg-worker.cjs");

export class PgError extends Error {
  code?: string;
  detail?: string;
  /** 연결이 끊겨 난 오류인가 (작업 스레드가 다음 요청 때 새로 붙는다) */
  connection?: boolean;
  constructor(message: string, code?: string, detail?: string, connection?: boolean) {
    super(message);
    this.name = "PgError";
    this.code = code;
    this.detail = detail;
    this.connection = connection;
  }
}

/** 작업 스레드와 주고받는 다리. call() 은 답이 올 때까지 주 스레드를 멈춘다 */
class Bridge {
  private worker: Worker;
  private port: MessagePort;
  private flag: Int32Array;
  closed = false;
  constructor(url: string, schema: string) {
    const signal = new SharedArrayBuffer(4);
    this.flag = new Int32Array(signal);
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    this.worker = new Worker(workerFile(), {
      workerData: { url, schema, port: port2, signal, appName: "claim-ieum-web" },
      transferList: [port2],
    });
    this.worker.unref();
    this.port.unref();
  }
  /** 보낸 문장의 번호 — 답은 같은 번호를 달고 온다(늦게 온 다른 답을 제 답으로 읽지 않게) */
  private seq = 0;
  /** 시험·점검용: 깨웠는데 답이 아직 없던 횟수 · 버린 옛 답 수 */
  early = 0;
  stale = 0;
  /** retry: 묶음 밖 — 연결이 끊긴 것을 몰랐으면 작업 스레드가 새 연결에서 한 번 더 한다 */
  call(msg: { op: "query"; text: string; values: PgValue[]; strip: boolean; sp?: boolean; retry?: boolean } | { op: "exec"; text: string; retry?: boolean } | { op: "close" }): Reply {
    if (this.closed) throw new PgError("PostgreSQL 연결이 닫혔어요");
    const id = ++this.seq;
    Atomics.store(this.flag, 0, 0);
    this.port.postMessage({ ...msg, id });
    const deadline = Date.now() + WAIT_MS;
    let woke = false;
    for (;;) {
      // 깃발을 내린 뒤 우편함을 본다 — 그 사이에 온 답은 깃발을 다시 올리므로 놓치지 않는다
      Atomics.store(this.flag, 0, 0);
      const m = receiveMessageOnPort(this.port);
      if (m) {
        const r = m.message as Reply & { id: number };
        if (r.id !== id) {
          this.stale++;
          continue;
        }
        if (r.error) throw new PgError(r.error.message, r.error.code, r.error.detail, r.error.connection);
        return r;
      }
      if (woke) this.early++;
      const left = deadline - Date.now();
      if (left <= 0) throw new PgError(`PostgreSQL 이 ${WAIT_MS / 1000}초 동안 답하지 않았어요`);
      woke = Atomics.wait(this.flag, 0, 0, Math.min(left, 1000)) !== "timed-out";
    }
  }
  close() {
    if (this.closed) return;
    try {
      this.call({ op: "close" });
    } finally {
      this.closed = true;
      void this.worker.terminate();
    }
  }
}

const cache = new Map<string, Translated>();
function translated(sql: string, tables: TableMap): Translated {
  let t = cache.get(sql);
  if (!t) {
    t = translate(sql, tables);
    if (cache.size > 5000) cache.clear();
    cache.set(sql, t);
  }
  return t;
}

/** node:sqlite 의 StatementSync 가운데 앱·시험이 쓰는 것(all·get·run·iterate) */
export class PgStatement {
  private readonly text?: string;
  private readonly t?: Translated;
  constructor(private readonly d: PgDatabase, readonly sourceSQL: string) {
    const intro = pgIntrospect(sourceSQL);
    if (intro) this.text = intro;
    else this.t = translated(sourceSQL, d.tables);
  }
  private send(params: unknown[]): Reply {
    if (this.text) return this.d.query(this.text, [], false);
    const t = this.t!;
    const values: PgValue[] = [];
    const floats = new Set<number>();
    for (let n = 1; n <= t.params; n++) {
      let v = params[n - 1] as PgValue | boolean | undefined;
      if (v === undefined) throw new PgError(`매개변수 ${n} 이 없어요: ${this.sourceSQL.slice(0, 80)}`);
      if (typeof v === "boolean") v = v ? 1 : 0;
      // node:sqlite 는 JS 수를 REAL 로 묶는다 — 소수, 그리고 나눗셈·SELECT 목록에 홀로 선 자리(t.numFloat)는 정수여도 ::float8
      if (typeof v === "number" && (!Number.isInteger(v) || t.numFloat.includes(n))) floats.add(n);
      // PostgreSQL TEXT 는 NUL(\u0000)을 받지 않는다(invalid byte sequence) — 사용자 글에 섞여 와도 500 이 되지 않게 지운다
      if (typeof v === "string" && v.includes("\u0000")) v = v.replaceAll("\u0000", "");
      values.push(v);
    }
    return this.d.query(joinTranslated(t, floats), values, !t.wantsRowid);
  }
  all(...params: unknown[]): Record<string, unknown>[] {
    return this.send(params).rows;
  }
  get(...params: unknown[]): Record<string, unknown> | undefined {
    return this.send(params).rows[0];
  }
  run(...params: unknown[]): { changes: number; lastInsertRowid: number } {
    return { changes: this.send(params).rowCount, lastInsertRowid: 0 };
  }
  iterate(...params: unknown[]): IterableIterator<Record<string, unknown>> {
    return this.all(...params)[Symbol.iterator]();
  }
}

const BEGIN = /^\s*BEGIN(\s+(DEFERRED|IMMEDIATE|EXCLUSIVE))?(\s+TRANSACTION)?\s*$/i;
const END = /^\s*(COMMIT|END|ROLLBACK)(\s+TRANSACTION)?\s*$/i;
/** SQLite 에만 있는 관리 문장 — PostgreSQL 에서는 할 일이 없다 (빈 쪽 정리는 autovacuum, 번호표는 resetPg 가 setval 로) */
const NOOP = /^\s*(PRAGMA\b|VACUUM\b|DELETE\s+FROM\s+sqlite_sequence\b)/i;

/** node:sqlite 의 DatabaseSync 가운데 앱·시험이 쓰는 것(prepare·exec·isTransaction·close) */
export class PgDatabase {
  private inTx = false;
  /** 묶음 도중 연결이 끊겼다 — 그 묶음은 서버에서 물러졌다. 남은 문장·COMMIT 은 새 연결에서 돌리지 않고 실패시킨다(ROLLBACK 때 푼다) */
  private lost: PgError | null = null;
  /** 묶음 안의 문장마다 SAVEPOINT 를 함께 보낸다 — 실패한 문장 하나만 무르고 묶음은 이어지게(SQLite 와 같게) */
  stmtSavepoints = true;
  /** 시험용 계측: 보낸 문장 수 */
  sent = 0;
  constructor(
    private readonly bridge: Bridge,
    readonly tables: TableMap,
    readonly schema: string,
    readonly lockKey: string,
  ) {}
  get isTransaction(): boolean {
    return this.inTx;
  }
  /** 옮긴 문장 하나를 보낸다. 묶음 안이면 실패해도 묶음이 깨지지 않게 SAVEPOINT 로 감싼다 */
  query(text: string, values: PgValue[], strip: boolean): Reply {
    this.sent++;
    return this.guard(() => this.bridge.call({ op: "query", text, values, strip, sp: this.inTx && this.stmtSavepoints, retry: !this.inTx }));
  }
  /** 옮기지 않은 글을 그대로 보낸다(여러 문장 가능, 매개변수 없음) — 드라이버 안에서만 */
  raw(text: string): Reply {
    this.sent++;
    return this.guard(() => this.bridge.call({ op: "exec", text, retry: !this.inTx }));
  }
  /** 묶음 안에서 연결이 끊기면 그 묶음을 '잃은 것'으로 적어 두고, 그 뒤 문장은 보내지 않고 실패시킨다 */
  private guard(send: () => Reply): Reply {
    if (this.inTx && this.lost) throw this.lostError();
    try {
      return send();
    } catch (e) {
      if (this.inTx && e instanceof PgError && e.connection) this.lost = e;
      throw e;
    }
  }
  private lostError(): PgError {
    return new PgError(
      `PostgreSQL 연결이 끊겨 이 묶음(트랜잭션)은 저장되지 않고 물러졌어요 — 처음부터 다시 하세요 (${this.lost?.message ?? ""})`,
      this.lost?.code, undefined, true,
    );
  }
  prepare(sql: string): PgStatement {
    return new PgStatement(this, sql);
  }
  exec(sql: string): void {
    for (const stmt of splitStatements(sql)) {
      if (NOOP.test(stmt)) continue;
      const b = BEGIN.exec(stmt);
      if (b) {
        if (this.inTx) throw new PgError("이미 트랜잭션 안이에요 (cannot start a transaction within a transaction)");
        // IMMEDIATE·EXCLUSIVE = 쓰기 묶음: 스키마마다 하나인 advisory lock 을 함께 잡는다 (풀리는 것은 COMMIT·ROLLBACK 때)
        const write = /IMMEDIATE|EXCLUSIVE/i.test(b[2] ?? "");
        this.lost = null;
        this.raw(write ? `BEGIN; SELECT pg_advisory_xact_lock(${this.lockKey})` : "BEGIN");
        this.inTx = true;
        continue;
      }
      if (END.test(stmt)) {
        const rollback = /^\s*ROLLBACK/i.test(stmt);
        const lost = this.lost;
        this.lost = null;
        try {
          if (lost) {
            // 연결과 함께 묶음은 이미 물러졌다: ROLLBACK 은 할 일이 없고, COMMIT 은 저장되지 않았다고 알린다
            if (!rollback) {
              this.lost = lost;
              const e = this.lostError();
              this.lost = null;
              throw e;
            }
          } else {
            try {
              this.raw(rollback ? "ROLLBACK" : "COMMIT");
            } catch (e) {
              // ROLLBACK 중 연결이 끊긴 것이면 서버가 이미 물렀다 — 처음 오류를 가리지 않게 조용히 끝낸다
              if (!(rollback && e instanceof PgError && e.connection)) throw e;
            }
          }
        } finally {
          this.inTx = false;
        }
        continue;
      }
      const t = translated(stmt, this.tables);
      if (t.params > 0) throw new PgError(`exec 에는 매개변수를 쓸 수 없어요: ${stmt.slice(0, 80)}`);
      this.query(joinTranslated(t), [], false);
    }
  }
  close(): void {
    if (this.inTx) {
      try { this.raw("ROLLBACK"); } catch { /* 닫는 중 */ }
      this.inTx = false;
    }
    this.bridge.close();
  }
}

export interface PgModule {
  name: string;
  tables: string[];
  schema: string;
  seed?: () => void;
  seedByDay?: boolean;
}

/** 이 스키마의 쓰기 묶음 잠금 열쇠 (pg_advisory_xact_lock 의 두 정수) */
const lockKeyOf = (schema: string) => `7262, hashtext(${ql(schema)})`;

/** 이 스키마에 있는 표 이름 (schema_version 포함) */
function existingTables(d: PgDatabase): string[] {
  return d.raw(`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = ${ql(d.schema)} AND table_type = 'BASE TABLE' ORDER BY table_name`)
    .rows.map((r) => String(r.name));
}

/** 스키마의 판: 앱의 판과 드라이버 덧것의 판을 "10/2" 처럼 (판 표가 없으면 null, 드라이버 판 열이 없던 옛 스키마는 "10/1") */
function versionOf(d: PgDatabase, tables: string[]): string | null {
  if (!tables.includes("schema_version")) return null;
  const cols = d.raw(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = ${ql(d.schema)} AND table_name = 'schema_version'`).rows.map((r) => r.c);
  const r = d.raw(`SELECT MAX(version) AS v${cols.includes("pgDriver") ? ', MAX("pgDriver") AS p' : ""} FROM ${qi(d.schema)}.schema_version`).rows[0];
  return r && r.v !== null ? `${Number(r.v)}/${r.p ?? 1}` : null;
}

export const SCHEMA_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,50}$/;

/** DATABASE_SCHEMA (기본 public) */
export function schemaName(): string {
  const s = process.env.DATABASE_SCHEMA || "public";
  if (!SCHEMA_NAME.test(s)) throw new PgError(`DATABASE_SCHEMA 는 영문자·숫자·밑줄만 (50자까지): ${s}`);
  return s;
}

export interface OpenOptions {
  url: string;
  schema: string;
  modules: PgModule[];
  version: number;
  /** 열자마자 전역에 걸어 둔다 — 시드가 db() 를 부르기 전에 */
  register: (d: PgDatabase) => void;
  /** 빈 스키마를 만들지 않는다(앱 계정 — DDL 권한 없음). 없으면 db:init 을 하라고 말한다 */
  noCreate?: boolean;
  /** 판이 같아도 지우고 다시 만든다 (db:reset) */
  forceReset?: boolean;
  /** 시드의 기준일 today() — 만든 뒤 시드 사본을 떠 둘 때 */
  day: string;
}

/**
 * 연결하고 스키마를 맞춘다. 여러 프로세스가 동시에 빈 DB 를 열어도 한 번만 만들고 시드한다(advisory lock 안에서 판을 본다).
 *   판이 같다     → 그대로
 *   비었다        → 만들고 시드한다 (권한이 없으면 db:init 을 하라고)
 *   판이 다르다   → DB_ALLOW_RESET=1 일 때만 지우고 다시 만든다. 아니면 시작을 거부하고 할 일을 말한다
 */
export function openPg(o: OpenOptions): { db: PgDatabase; created: boolean } {
  const bridge = new Bridge(o.url, o.schema);
  const tables = tableMapOf(o.modules.map((m) => m.schema));
  const d = new PgDatabase(bridge, tables, o.schema, lockKeyOf(o.schema));
  try {
    // 스키마가 없으면 만든다(DDL — 앱 계정이면 실패한다). 두 프로세스가 함께 만들면 한쪽은 '이미 있다'
    const has = d.raw(`SELECT 1 AS ok FROM pg_namespace WHERE nspname = ${ql(o.schema)}`).rows.length > 0;
    if (!has) {
      try {
        d.raw(`CREATE SCHEMA ${qi(o.schema)}`);
      } catch (e) {
        if (!(e instanceof PgError && (e.code === "42P06" || e.code === "23505"))) throw explain(e, o);
      }
    }
  } catch (e) {
    bridge.close();
    throw e;
  }
  o.register(d);
  let created = false;
  d.exec("BEGIN IMMEDIATE");
  try {
    const present = existingTables(d);
    const v = versionOf(d, present);
    const want = `${o.version}/${PG_DRIVER}`;
    const app = present.filter((t) => t !== "schema_version");
    const allow = process.env.DB_ALLOW_RESET === "1";
    if (v !== want || o.forceReset) {
      if ((app.length > 0 || v !== null) && !(allow && (o.forceReset || v !== want))) {
        throw new PgError(
          o.forceReset
            ? "db:reset 은 DB_ALLOW_RESET=1 일 때만 해요 — 이 스키마의 표와 자료를 모두 지웁니다."
            : `PostgreSQL 스키마 '${o.schema}' 의 판(${v ?? "없음"})이 코드의 판(${want} — 앱/드라이버)과 달라 시작하지 않아요. `
              + "시연 자료를 지우고 다시 만들려면 DB_ALLOW_RESET=1 npm run db:reset 을 하세요(또는 DB_ALLOW_RESET=1 로 띄우면 시작할 때 다시 만듭니다).",
        );
      }
      if (o.noCreate) throw new PgError(`PostgreSQL 스키마 '${o.schema}' 가 비어 있어요 — npm run db:init 으로 표를 먼저 만드세요.`);
      d.raw(dropStatements(o.schema, present).join(";\n"));
      const seedTables = o.modules.filter((m) => m.seedByDay).flatMap((m) => m.tables);
      d.raw(createStatements(o.modules.map((m) => m.schema), o.version, o.schema, seedTables).statements.join(";\n"));
      d.stmtSavepoints = false; // 시드 중 실패는 묶음 전체를 무른다
      try {
        for (const m of o.modules) m.seed?.();
      } finally {
        d.stmtSavepoints = true;
      }
      snapshot(d, o.modules, o.day);
      created = true;
    }
    d.exec("COMMIT");
  } catch (e) {
    try { d.exec("ROLLBACK"); } catch { /* 연결이 끊긴 때 */ }
    d.close();
    throw explain(e, o);
  }
  return { db: d, created };
}

function explain(e: unknown, o: OpenOptions): unknown {
  if (e instanceof PgError && e.code === "42501") {
    return new PgError(`PostgreSQL 권한이 모자라요(${e.message}). 앱 계정은 표를 만들지 않아요 — 마이그레이션 계정으로 npm run db:init 을 먼저 하세요 (스키마 '${o.schema}').`, e.code);
  }
  return e;
}

/** 시드 사본의 표 (seedByDay 모듈의 표들) */
const seedTablesOf = (modules: PgModule[]) => modules.filter((m) => m.seedByDay).flatMap((m) => m.tables);

/** 이 프로세스가 떠 둔 시드 사본의 표 — 다른 프로세스·다른 기준일이 덮어썼으면 다시 뜬다 */
const g = globalThis as unknown as { __claimIeumPgSeedToken?: string };

/**
 * 시연 자료를 처음 상태로 (resetDemo 의 PostgreSQL 판). 바깥 tx() 안에서 부른다.
 * 시드를 다시 돌리면 2천 줄 남짓을 한 줄씩 보낸다(약 1초). 기준일에만 기대는 시드(seedByDay)는 이 프로세스가 같은 기준일에 떠 둔 사본이 있으면
 * 사본에서 한 번에 되돌린다. 시계의 시각에 기대는 시드(core 의 연결 시각)는 늘 다시 돌린다.
 */
export function resetPg(d: PgDatabase, modules: PgModule[], day: string): { restored: boolean } {
  const all = modules.flatMap((m) => m.tables);
  // 비우고 자동 번호(숨은 rowid·IDENTITY)를 처음으로 — SQLite 의 DELETE + DELETE FROM sqlite_sequence 와 같은 뜻. TRUNCATE 는 쓰지 않는다(앱 계정은 DML 만)
  d.raw([...all.map((t) => `DELETE FROM ${qi(d.schema)}.${qi(t)}`), ...identityResets(d, all)].join(";\n"));
  const token = g.__claimIeumPgSeedToken;
  const meta = d.raw(`SELECT day, token FROM ${qi(d.schema)}.${qi(SEED_META)}`).rows[0];
  const valid = !!token && !!meta && meta.day === day && meta.token === token;
  d.stmtSavepoints = false; // 되돌리기 중 실패는 묶음 전체를 무른다
  try {
    restoreOrSeed(d, modules, valid);
  } finally {
    d.stmtSavepoints = true;
  }
  if (!valid) snapshot(d, modules, day);
  return { restored: valid };
}

function restoreOrSeed(d: PgDatabase, modules: PgModule[], valid: boolean) {
  for (const m of modules) {
    if (m.seedByDay && valid) {
      const sql: string[] = [];
      for (const t of m.tables) sql.push(`INSERT INTO ${qi(d.schema)}.${qi(t)} SELECT * FROM ${qi(d.schema)}.${qi(seedTableOf(t))}`);
      sql.push(...identityResets(d, m.tables));
      d.raw(sql.join(";\n"));
    } else {
      m.seed?.();
    }
  }
}

/** 표들의 자동 번호(IDENTITY — 숨은 rowid 포함)를 지금 가장 큰 값 다음으로(비었으면 1) 맞춘다 */
const identityCache = new Map<string, { table: string; column: string }[]>();
function identityResets(d: PgDatabase, tables: string[]): string[] {
  const key = `${d.schema}:${tables.join(",")}`;
  let cols = identityCache.get(key);
  if (!cols) {
    cols = d.raw(
      `SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = ${ql(d.schema)} AND is_identity = 'YES'
       AND table_name IN (${tables.map(ql).join(", ")}) ORDER BY table_name, column_name`,
    ).rows.map((r) => ({ table: String(r.t), column: String(r.c) }));
    identityCache.set(key, cols);
  }
  return cols.map(({ table, column }) => {
    const full = `${qi(d.schema)}.${qi(table)}`;
    return `SELECT setval(pg_get_serial_sequence(${ql(full)}, ${ql(column)}), COALESCE((SELECT MAX(${qi(column)}) FROM ${full}), 0) + 1, false)`;
  });
}

/** 지금의 시드 결과를 사본으로 떠 둔다 (seedByDay 모듈의 표). 이 프로세스의 표(token)를 남긴다 */
export function snapshot(d: PgDatabase, modules: PgModule[], day: string): void {
  const tables = seedTablesOf(modules);
  const token = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const s = qi(d.schema);
  const sql = [...tables.map((t) => `DELETE FROM ${s}.${qi(seedTableOf(t))}`), `DELETE FROM ${s}.${qi(SEED_META)}`];
  for (const t of tables) sql.push(`INSERT INTO ${s}.${qi(seedTableOf(t))} SELECT * FROM ${s}.${qi(t)}`);
  sql.push(`INSERT INTO ${s}.${qi(SEED_META)} (day, token) VALUES (${ql(day)}, ${ql(token)})`);
  d.raw(sql.join(";\n"));
  g.__claimIeumPgSeedToken = token;
}

/** DB 크기 (읽기만) — /api/health 의 dbStats 자리 */
export function pgStats(d: PgDatabase): { journal: string; pages: number; freePages: number; freeRatio: number } {
  const r = d.prepare("SELECT pg_database_size(current_database()) AS bytes").get();
  return { journal: "postgresql", pages: Math.round(Number(r?.bytes ?? 0) / 8192), freePages: 0, freeRatio: 0 };
}
