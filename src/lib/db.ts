import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { addDays } from "./rules";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, birth TEXT NOT NULL, phone TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL, account TEXT NOT NULL, linked INTEGER NOT NULL DEFAULT 0, lastSyncAt TEXT
);
CREATE TABLE IF NOT EXISTS policies (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, insurer TEXT NOT NULL, product TEXT NOT NULL,
  gen TEXT NOT NULL, startDate TEXT NOT NULL, status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS treatments (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, date TEXT NOT NULL, hospital TEXT NOT NULL,
  hospitalType TEXT NOT NULL, kind TEXT NOT NULL, dept TEXT NOT NULL, diagnosis TEXT NOT NULL,
  covered INTEGER NOT NULL, noncovered INTEGER NOT NULL, linked INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, policyId TEXT NOT NULL, treatmentId TEXT NOT NULL UNIQUE,
  estAmount INTEGER NOT NULL, receiptNo TEXT NOT NULL, submittedAt TEXT NOT NULL,
  submittedBy TEXT NOT NULL, account TEXT NOT NULL, docs TEXT NOT NULL, paidNotified INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS delegations (
  id TEXT PRIMARY KEY, seniorId TEXT NOT NULL, delegateId TEXT NOT NULL, relation TEXT NOT NULL,
  scope TEXT NOT NULL, status TEXT NOT NULL, requestedAt TEXT NOT NULL, decidedAt TEXT, expiresAt TEXT
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT, userId TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
  body TEXT NOT NULL, href TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actorId TEXT NOT NULL, subjectId TEXT NOT NULL,
  action TEXT NOT NULL, detail TEXT NOT NULL
);
`;

const TABLES = ["users", "policies", "treatments", "claims", "delegations", "notifications", "audit"];

const g = globalThis as unknown as { __claimIeumDb?: DatabaseSync };

export function db(): DatabaseSync {
  if (!g.__claimIeumDb) {
    const file = process.env.DB_PATH ?? path.join(process.cwd(), ".data", "app.db");
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    const d = new DatabaseSync(file);
    d.exec(SCHEMA);
    g.__claimIeumDb = d;
    // 여러 프로세스가 동시에 빈 DB 를 열어도 한 번만 채워지도록 쓰기 잠금 안에서 확인한다
    d.exec("BEGIN IMMEDIATE");
    const n = d.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number };
    if (n.n === 0) seed();
    d.exec("COMMIT");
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

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function resetDemo() {
  const d = db();
  for (const t of TABLES) d.exec(`DELETE FROM ${t}`);
  d.exec("DELETE FROM sqlite_sequence");
  seed();
}

/** 시연용 초기 데이터. 진료내역은 실손24(모의)에서 불러오기 전까지 비어 있다. */
function seed() {
  const now = new Date().toISOString();
  const t = today();
  const users: [string, string, string, string, string, string][] = [
    ["u_kim", "김영자", "1948-03-12", "010-1111-0001", "senior", "우체국 7014**-02-***123"],
    ["u_lee", "이순돌", "1944-09-02", "010-1111-0002", "senior", "우체국 7002**-01-***884"],
    ["u_park", "박지훈", "1977-06-21", "010-2222-0001", "family", "우체국 7031**-02-***457"],
    ["u_choi", "최은서", "1981-11-05", "010-2222-0002", "family", "우체국 7020**-02-***310"],
  ];
  for (const u of users) {
    run("INSERT INTO users (id,name,birth,phone,role,account) VALUES (?,?,?,?,?,?)", ...u);
  }
  run(
    "INSERT INTO policies VALUES (?,?,?,?,?,?,?)",
    "p_kim", "u_kim", "우체국보험(모의)", "무배당 우체국실손의료비보험", "gen2", "2012-03-05", "active",
  );
  run(
    "INSERT INTO policies VALUES (?,?,?,?,?,?,?)",
    "p_lee", "u_lee", "우체국보험(모의)", "무배당 우체국노후실손의료비보험", "senior", "2016-05-20", "active",
  );
  // 김영자 님이 예전에 직접 청구해 지급까지 끝난 건 (탐지에서 제외되는지 보여 주는 용도)
  run(
    "INSERT INTO claims (id,userId,policyId,treatmentId,estAmount,receiptNo,submittedAt,submittedBy,account,docs,paidNotified) VALUES (?,?,?,?,?,?,?,?,?,?,1)",
    "c_seed1", "u_kim", "p_kim", "t_kim_k2", 36200, "S24-SEED-00001",
    addDays(t, -690) + "T02:00:00.000Z", "u_kim", "우체국 7014**-02-***123", "전자 전송",
  );
  // 이순돌 님 ↔ 딸 최은서 님: 이미 대리청구까지 허락된 상태
  run(
    "INSERT INTO delegations VALUES (?,?,?,?,?,?,?,?,?)",
    "d_seed1", "u_lee", "u_choi", "딸", "claim", "active", now, now, addDays(t, 365),
  );
}
