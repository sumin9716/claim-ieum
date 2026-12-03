/**
 * DB 연결과 스키마 조립. 드라이버는 둘: SQLite(node:sqlite — 기본, DB_PATH) · PostgreSQL(DATABASE_URL 이 있을 때 — src/lib/db/pg.ts).
 * 호출부가 보는 서명(all/get/run/tx/resetDemo, run() 의 {changes})은 두 드라이버에서 같다. SQL 은 SQLite 방언 한 벌만 쓰고
 * PostgreSQL 드라이버가 실행 직전에 옮긴다(src/lib/db/translate.ts).
 * 시스템(청구이음·병원·실손24·마이데이터·우체국보험)마다 자기 테이블과 시드 함수를 가진 모듈을 내놓고,
 * 여기서는 그것을 차례로 만들기만 한다. 한 시스템이 다른 시스템의 테이블을 직접 읽지 않는다 —
 * 반드시 상대 모듈의 함수를 거친다.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { CORE_MODULE } from "./schema-core";
import { HOSPITAL_MODULE } from "./hospital/schema";
import { SILSON24_MODULE } from "./silson24/schema";
import { MYDATA_MODULE } from "./mydata/schema";
import { INSURER_MODULE } from "./insurer/schema";
import { CLAIMS_MODULE } from "./claims/schema";
import { openPg, pgStats, resetPg, schemaName, type PgDatabase } from "./db/pg";
import { resetBlobs } from "./blob";

/** 스키마가 바뀌면 올린다. 시연용 DB 라 옮기지 않고 새로 만든다 */
const VERSION = 10;

export interface DbModule {
  name: string;
  /** 이 모듈이 소유한 테이블 이름 (DROP·DELETE 용) */
  tables: string[];
  /** CREATE TABLE 문들 */
  schema: string;
  /** 빈 DB 에 시연용 데이터를 넣는다. 앞선 모듈의 데이터는 이미 들어 있다 */
  seed?: () => void;
  /**
   * 시드가 기준일 today() 에만 기대고(시계의 시각·난수에 기대지 않고) 자기 표에만 쓴다 — PostgreSQL 드라이버는 이 모듈의 시드를
   * 한 번 떠 두었다가 resetDemo() 때 사본에서 되돌린다(시드를 다시 돌리지 않는다). SQLite 는 쓰지 않는다
   */
  seedByDay?: boolean;
}

/** 시드 순서가 곧 의존 순서다: 인물 → 병원 진료 기록 → 결제·청구 이력 → 나머지 */
const MODULES: DbModule[] = [CORE_MODULE, HOSPITAL_MODULE, MYDATA_MODULE, SILSON24_MODULE, INSURER_MODULE, CLAIMS_MODULE];

const g = globalThis as unknown as { __claimIeumDb?: DatabaseSync; __claimIeumDbFile?: string; __claimIeumPg?: PgDatabase };

/** 쓰는 드라이버: DATABASE_URL 이 있으면 postgres, 없으면 sqlite (헬스 체크·로그용) */
export const dbDriver = (): "sqlite" | "postgres" => (process.env.DATABASE_URL ? "postgres" : "sqlite");

/**
 * 잠금을 기다리는 최대 시간(ms). 다른 프로세스가 쓰는 중이면 바로 'database is locked' 로 실패하지 않고 이만큼 기다린다 (6차 A16 · ENG-15).
 * 0 이던 때는 같은 DB 를 쓰는 서버 두 개에서 화면 조회가 잠김 오류로 500 이 났다.
 */
export const BUSY_TIMEOUT_MS = 5000;

/** DB 파일 위치 (DB_PATH, 없으면 .data/app.db) */
export const dbFile = (): string => process.env.DB_PATH ?? path.join(process.cwd(), ".data", "app.db");

/**
 * 연결 설정 (6차 A16 · ENG-15). 트랜잭션 밖에서, 스키마를 보기 전에 한다.
 *   busy_timeout 5000  잠금을 기다린다(위)
 *   journal_mode=WAL   (파일 DB 만) 읽기가 쓰기를 막지 않고 쓰기가 읽기를 막지 않는다. 파일에 남는 설정이라 처음 한 번 바뀐다.
 *                      되돌리기·DB 정리 때 app.db 와 함께 app.db-wal·app.db-shm 도 지운다(e2e 의 rmDb 는 이미 지운다)
 *   synchronous=NORMAL WAL 에서 권하는 값 — 전원이 꺼지면 마지막 몇 개의 쓰기를 잃을 수 있지만 파일이 깨지지는 않는다
 */
function configure(d: DatabaseSync, file: string) {
  d.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  if (file === ":memory:") return;
  d.exec("PRAGMA journal_mode = WAL");
  d.exec("PRAGMA synchronous = NORMAL");
}

/**
 * 연결 (처음 부를 때 연다). PostgreSQL 이면 node:sqlite 의 DatabaseSync 가운데 앱·시험이 쓰는 것(prepare·exec·isTransaction·close)을
 * 같은 모양으로 내는 PgDatabase 를 돌려준다 — 형은 DatabaseSync 로 보인다(호출부를 바꾸지 않으려고).
 */
export function db(): DatabaseSync {
  if (!g.__claimIeumDb && process.env.DATABASE_URL) openPostgres();
  if (!g.__claimIeumDb) {
    const file = dbFile();
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    const d = new DatabaseSync(file);
    configure(d, file);
    g.__claimIeumDb = d;
    g.__claimIeumDbFile = file;
    // 여러 프로세스가 동시에 빈 DB 를 열어도 한 번만 만들어지도록 쓰기 잠금 안에서 확인한다
    d.exec("BEGIN IMMEDIATE");
    try {
      const { user_version } = d.prepare("PRAGMA user_version").get() as { user_version: number };
      if (user_version !== VERSION) {
        const old = d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[];
        for (const t of old) d.exec(`DROP TABLE IF EXISTS "${t.name}"`);
        for (const m of MODULES) d.exec(m.schema);
        d.exec(`PRAGMA user_version = ${VERSION}`);
        for (const m of MODULES) m.seed?.();
      }
      d.exec("COMMIT");
    } catch (e) {
      d.exec("ROLLBACK");
      g.__claimIeumDb = undefined;
      throw e;
    }
  }
  return g.__claimIeumDb;
}

/** PostgreSQL 연결을 연다 (빈 스키마면 만들고 시드한다 — src/lib/db/pg.ts openPg). opts 는 db:init · db:reset 이 쓴다 */
export function openPostgres(opts: { forceReset?: boolean } = {}): { created: boolean } {
  try {
    return openPgWith(opts);
  } catch (e) {
    // 열다가 실패하면(판이 다름·권한 없음·연결 안 됨) 반쯤 연 연결을 남기지 않는다 — 다음 db() 가 다시 연다
    g.__claimIeumDb = undefined;
    g.__claimIeumPg = undefined;
    throw e;
  }
}
function openPgWith(opts: { forceReset?: boolean }): { created: boolean } {
  const { created } = openPg({
    url: process.env.DATABASE_URL!,
    schema: schemaName(),
    modules: MODULES,
    version: VERSION,
    day: today(),
    forceReset: opts.forceReset,
    register: (d) => {
      g.__claimIeumPg = d;
      g.__claimIeumDb = d as unknown as DatabaseSync;
      g.__claimIeumDbFile = undefined;
    },
  });
  return { created };
}

/** 연결을 닫는다 (스크립트·시험이 끝날 때). 다음 db() 가 다시 연다 */
export function closeDb(): void {
  const d = g.__claimIeumDb;
  g.__claimIeumDb = undefined;
  g.__claimIeumPg = undefined;
  g.__claimIeumDbFile = undefined;
  d?.close();
}

/** 이 스키마의 판 — 코드의 판(VERSION)과 함께 (db:init 이 알려 준다) */
export const SCHEMA_VERSION = VERSION;

// node:sqlite 는 프로토타입 없는 객체를 돌려주므로, 클라이언트 컴포넌트로 넘길 수 있게 일반 객체로 복사한다.
export function all<T>(sql: string, ...params: SQLInputValue[]): T[] {
  return db().prepare(sql).all(...params).map((r) => ({ ...r })) as T[];
}
export function get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
  const r = db().prepare(sql).get(...params);
  return r ? ({ ...r } as T) : undefined;
}
export function run(sql: string, ...params: SQLInputValue[]) {
  return db().prepare(sql).run(...params);
}

/** 여러 쓰기를 하나로 묶는다. 이미 트랜잭션 안이면(시드 중) 그대로 실행한다 */
export function tx<T>(fn: () => T): T {
  const d = db();
  if (d.isTransaction) return fn();
  d.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    d.exec("COMMIT");
    return out;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}

/** 한국 표준시(UTC+9, 서머타임 없음) */
const KST_OFFSET_MS = 9 * 3600 * 1000;

/** 그 순간의 한국 날짜(YYYY-MM-DD) */
export function kstDate(at: Date): string {
  return new Date(at.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * 오늘 날짜(YYYY-MM-DD, 한국 시각 기준). 가상 데이터의 날짜는 모두 이 날을 기준으로 거꾸로 센다.
 * 한국 서비스라 UTC 날짜를 쓰면 오전 9시 전에는 하루 늦는다(기한·D-day·오늘 진료 등록이 어긋났다 — v3 검토 money-8·flow-9).
 * 테스트·평가에서 결과가 날마다 달라지지 않게 DEMO_TODAY 로 고정할 수 있다.
 * at: 날짜를 셀 실제 시각 (생략하면 지금). DEMO_TODAY 가 있으면 무시한다.
 */
export function today(at: Date = new Date()): string {
  const fixed = process.env.DEMO_TODAY;
  return fixed && /^\d{4}-\d{2}-\d{2}$/.test(fixed) ? fixed : kstDate(at);
}

/**
 * 시연 시계: 날짜는 today(), 하루 안의 시각은 실제 한국 시각인 순간.
 * 접수번호·전송번호(날짜는 today())와 접수 시각·보낸 때·지급 기한이 같은 날짜를 따르게 하려고 쓴다 (v3 검토 fidelity-11·ux-5).
 * DEMO_TODAY 가 없으면 실제 시각과 같다.
 * ※ 시간이 흐르는 것(심사 20초·60초 같은 경과 시간)은 이 값이 아니라 실제 시각으로 잰다 —
 *   DEMO_TODAY 가 고정이면 실제 날짜가 자정을 넘을 때 이 시계는 하루 뒤로 돌아가기 때문이다.
 * real: 기준이 되는 실제 시각 (생략하면 지금)
 */
export function demoNow(real: Date = new Date()): Date {
  const time = new Date(real.getTime() + KST_OFFSET_MS).toISOString().slice(10); // "THH:MM:SS.sssZ" (한국 시각)
  return new Date(Date.parse(today(real) + time) - KST_OFFSET_MS);
}

/** 시연 데이터를 처음 상태로 되돌린다 */
export function resetDemo() {
  db();
  const pg = g.__claimIeumPg;
  if (pg) {
    tx(() => resetPg(pg, MODULES, today()));
    // 서류 행이 모두 사라졌으니 S3 보관(BLOB_STORE=s3)의 접두사 아래도 비운다 (db 보관이면 할 일 없음 — src/lib/blob)
    resetBlobs();
    return;
  }
  tx(() => {
    const d = db();
    for (const m of MODULES) for (const t of m.tables) d.exec(`DELETE FROM "${t}"`);
    d.exec("DELETE FROM sqlite_sequence");
    for (const m of MODULES) m.seed?.();
  });
  compact();
  resetBlobs();
}

/**
 * 빈 쪽을 돌려준다 (6차 A16 · ENG-15): 되돌리기는 서류 이미지까지 지워 21MB 가운데 97% 가 빈 쪽으로 남았다.
 * VACUUM 은 파일 DB 에서만(메모리 DB 는 시험마다 되돌리므로 하지 않는다). 다른 연결이 오래 읽고 있어 못 하면 다음에 한다 — 되돌리기는 이미 끝났다.
 * WAL 이면 VACUUM 이 쓴 기록을 본 파일로 옮기고 -wal 파일을 비운다.
 */
export function compact(): boolean {
  const d = db();
  if (g.__claimIeumPg) return false; // PostgreSQL 은 autovacuum 이 한다
  if (g.__claimIeumDbFile === ":memory:" || d.isTransaction) return false;
  try {
    d.exec("VACUUM");
    d.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return true;
  } catch (e) {
    console.warn("DB 빈 쪽 정리(VACUUM)를 이번에는 못 했어요 — 다음 되돌리기 때 다시 해요.", e instanceof Error ? e.message : e);
    return false;
  }
}

/** DB 상태 (읽기만): 저널 방식, 전체 쪽 수, 빈 쪽 수와 비율 — /api/health·지표 */
export function dbStats(): { journal: string; pages: number; freePages: number; freeRatio: number } {
  const d = db();
  if (g.__claimIeumPg) return pgStats(g.__claimIeumPg);
  const one = (sql: string) => Object.values(d.prepare(sql).get() ?? {})[0];
  const pages = Number(one("PRAGMA page_count"));
  const freePages = Number(one("PRAGMA freelist_count"));
  return { journal: String(one("PRAGMA journal_mode")), pages, freePages, freeRatio: pages ? Math.round((freePages / pages) * 1000) / 1000 : 0 };
}

/**
 * 지금 DB 를 한 파일로 떠 둔다 (VACUUM INTO — 쓰는 중에도 일관된 한 시점의 사본, 빈 쪽 없이). 같은 이름이 있으면 실패한다.
 * npm run db:backup 은 이 함수를 쓰지 않고 같은 문장을 직접 부른다(서버를 띄우지 않고, 없는 DB 를 새로 만들지 않게).
 */
export function backupTo(dest: string): void {
  if (process.env.DATABASE_URL) throw new Error("PostgreSQL 은 이 함수로 뜨지 않아요 — RDS 시점 복구(PITR)·스냅샷 또는 pg_dump 를 쓰세요.");
  fs.mkdirSync(path.dirname(path.resolve(dest)), { recursive: true });
  db().prepare("VACUUM INTO ?").run(dest);
}

const WRITE_SQL = /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|VACUUM|BEGIN\s+IMMEDIATE)\b/i;

/**
 * 시험용 계측: fn 을 도는 동안 이 연결이 준비·실행한 SQL 문장을 모두 센다 (6차 A16 'GET 쓰기 0' · A17 '화면별 문장 수 예산').
 * prepare 로 만든 문장은 실행할 때마다(run·get·all·iterate) 한 번, exec 는 부를 때 한 번 센다. 끝나면 원래대로 되돌린다.
 * 비동기 fn 도 받는다 — 그동안 다른 일이 같은 연결을 쓰면 함께 세진다(시험에서만 쓴다).
 */
export async function countStatements<T>(fn: () => T | Promise<T>): Promise<{ result: T; statements: string[]; writes: string[] }> {
  const d = db();
  const statements: string[] = [];
  const proto = Object.getPrototypeOf(d) as DatabaseSync;
  const prepare = proto.prepare;
  const exec = proto.exec;
  const own = d as unknown as { prepare: DatabaseSync["prepare"]; exec: DatabaseSync["exec"] };
  own.exec = function (sql: string) {
    statements.push(sql.trim());
    return exec.call(d, sql);
  };
  own.prepare = function (sql: string) {
    const st = prepare.call(d, sql);
    const text = sql.trim();
    return new Proxy(st, {
      get(target, key) {
        const v = Reflect.get(target, key, target);
        if (typeof v !== "function") return v;
        if (key === "run" || key === "get" || key === "all" || key === "iterate") {
          return (...a: unknown[]) => {
            statements.push(text);
            return (v as (...x: unknown[]) => unknown).apply(target, a);
          };
        }
        return v.bind(target);
      },
    });
  } as DatabaseSync["prepare"];
  try {
    const result = await fn();
    return { result, statements: [...statements], writes: statements.filter((s) => WRITE_SQL.test(s)) };
  } finally {
    delete (own as Partial<typeof own>).prepare;
    delete (own as Partial<typeof own>).exec;
  }
}
