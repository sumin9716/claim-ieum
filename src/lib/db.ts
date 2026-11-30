/**
 * SQLite 연결과 스키마 조립.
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

/** 스키마가 바뀌면 올린다. 시연용 DB 라 옮기지 않고 새로 만든다 */
const VERSION = 8;

export interface DbModule {
  name: string;
  /** 이 모듈이 소유한 테이블 이름 (DROP·DELETE 용) */
  tables: string[];
  /** CREATE TABLE 문들 */
  schema: string;
  /** 빈 DB 에 시연용 데이터를 넣는다. 앞선 모듈의 데이터는 이미 들어 있다 */
  seed?: () => void;
}

/** 시드 순서가 곧 의존 순서다: 인물 → 병원 진료 기록 → 결제·청구 이력 → 나머지 */
const MODULES: DbModule[] = [CORE_MODULE, HOSPITAL_MODULE, MYDATA_MODULE, SILSON24_MODULE, INSURER_MODULE, CLAIMS_MODULE];

const g = globalThis as unknown as { __claimIeumDb?: DatabaseSync };

export function db(): DatabaseSync {
  if (!g.__claimIeumDb) {
    const file = process.env.DB_PATH ?? path.join(process.cwd(), ".data", "app.db");
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    const d = new DatabaseSync(file);
    g.__claimIeumDb = d;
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
  tx(() => {
    const d = db();
    for (const m of MODULES) for (const t of m.tables) d.exec(`DELETE FROM "${t}"`);
    d.exec("DELETE FROM sqlite_sequence");
    for (const m of MODULES) m.seed?.();
  });
}
