import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { addDays } from "./rules";
import type { HospitalType, Kind } from "./types";

const VERSION = 2;

const SCHEMA = `
-- 청구이음(우체국 잇다 탑재 서비스) ---------------------------------
CREATE TABLE users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, birth TEXT NOT NULL, phone TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL, account TEXT NOT NULL, linked INTEGER NOT NULL DEFAULT 0, lastSyncAt TEXT
);
CREATE TABLE policies (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, insurer TEXT NOT NULL, product TEXT NOT NULL,
  gen TEXT NOT NULL, startDate TEXT NOT NULL, status TEXT NOT NULL
);
CREATE TABLE documents (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, uploadedBy TEXT NOT NULL, source TEXT NOT NULL,
  status TEXT NOT NULL, image BLOB NOT NULL, text TEXT NOT NULL, confidence INTEGER NOT NULL,
  fields TEXT NOT NULL, issues TEXT NOT NULL, createdAt TEXT NOT NULL
);
CREATE TABLE treatments (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, date TEXT NOT NULL, hospital TEXT NOT NULL,
  hospitalType TEXT NOT NULL, kind TEXT NOT NULL, dept TEXT NOT NULL, diagnosis TEXT NOT NULL,
  covered INTEGER NOT NULL, noncovered INTEGER NOT NULL, linked INTEGER NOT NULL,
  receiptNo TEXT NOT NULL, docId TEXT NOT NULL, confidence INTEGER NOT NULL
);
CREATE TABLE claims (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, policyId TEXT NOT NULL, treatmentId TEXT NOT NULL UNIQUE,
  estAmount INTEGER NOT NULL, receiptNo TEXT NOT NULL, submittedAt TEXT NOT NULL,
  submittedBy TEXT NOT NULL, account TEXT NOT NULL, docs TEXT NOT NULL, paidNotified INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE delegations (
  id TEXT PRIMARY KEY, seniorId TEXT NOT NULL, delegateId TEXT NOT NULL, relation TEXT NOT NULL,
  scope TEXT NOT NULL, status TEXT NOT NULL, requestedAt TEXT NOT NULL, decidedAt TEXT, expiresAt TEXT
);
CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT, userId TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
  body TEXT NOT NULL, href TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL
);
CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actorId TEXT NOT NULL, subjectId TEXT NOT NULL,
  action TEXT NOT NULL, detail TEXT NOT NULL
);
-- 병원 자체 시스템(모의) -------------------------------------------
CREATE TABLE hospitals (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, dept TEXT NOT NULL, linked INTEGER NOT NULL
);
CREATE TABLE visits (
  id TEXT PRIMARY KEY, hospitalId TEXT NOT NULL, patientName TEXT NOT NULL, patientBirth TEXT NOT NULL,
  date TEXT NOT NULL, kind TEXT NOT NULL, diagnosis TEXT NOT NULL, covered INTEGER NOT NULL, noncovered INTEGER NOT NULL
);
-- 실손24 중계(모의) ------------------------------------------------
CREATE TABLE relay (
  id INTEGER PRIMARY KEY AUTOINCREMENT, visitId TEXT NOT NULL UNIQUE, hospitalId TEXT NOT NULL,
  patientName TEXT NOT NULL, requestedBy TEXT NOT NULL, at TEXT NOT NULL, bytes INTEGER NOT NULL
);
`;

const TABLES = [
  "users", "policies", "documents", "treatments", "claims", "delegations", "notifications", "audit",
  "hospitals", "visits", "relay",
];

const g = globalThis as unknown as { __claimIeumDb?: DatabaseSync };

export function db(): DatabaseSync {
  if (!g.__claimIeumDb) {
    const file = process.env.DB_PATH ?? path.join(process.cwd(), ".data", "app.db");
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    const d = new DatabaseSync(file);
    g.__claimIeumDb = d;
    // 여러 프로세스가 동시에 빈 DB 를 열어도 한 번만 만들어지도록 쓰기 잠금 안에서 확인한다
    d.exec("BEGIN IMMEDIATE");
    const { user_version } = d.prepare("PRAGMA user_version").get() as { user_version: number };
    if (user_version !== VERSION) {
      // 시연용 DB 라 스키마가 바뀌면 옮기지 않고 새로 만든다
      for (const t of TABLES) d.exec(`DROP TABLE IF EXISTS ${t}`);
      d.exec(SCHEMA);
      d.exec(`PRAGMA user_version = ${VERSION}`);
      seed();
    }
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

/** 영수증번호: R-진료일-병원별 일련번호 */
export function nextReceiptNo(date: string): string {
  const prefix = `R-${date.replaceAll("-", "")}-`;
  const n = get<{ n: number }>("SELECT COUNT(*) AS n FROM visits WHERE id LIKE ?", `${prefix}%`)!.n;
  return prefix + String(n + 1).padStart(4, "0");
}

type SeedVisit = [hospital: string, patient: "kim" | "lee", daysAgo: number, kind: Kind, diagnosis: string, covered: number, noncovered: number];

/**
 * 시연용 가상 데이터. 인물·병원·요양기관기호는 모두 지어낸 것이다.
 * 진료 기록은 병원 시스템(visits)에만 있고, 청구이음 쪽 진료내역(treatments)은
 * 실손24 중계나 영수증 사진을 OCR 로 읽기 전까지 비어 있다.
 */
function seed() {
  const now = new Date().toISOString();
  const t = today();
  const users: [string, string, string, string, string, string][] = [
    ["u_kim", "김영자", "1948-03-12", "010-1111-0001", "senior", "우체국 7014**-02-***123"],
    ["u_lee", "이순돌", "1944-09-02", "010-1111-0002", "senior", "우체국 7002**-01-***884"],
    ["u_park", "박지훈", "1977-06-21", "010-2222-0001", "family", "우체국 7031**-02-***457"],
    ["u_choi", "최은서", "1981-11-05", "010-2222-0002", "family", "우체국 7020**-02-***310"],
  ];
  for (const u of users) run("INSERT INTO users (id,name,birth,phone,role,account) VALUES (?,?,?,?,?,?)", ...u);
  run("INSERT INTO policies VALUES (?,?,?,?,?,?,?)", "p_kim", "u_kim", "우체국보험(모의)", "무배당 우체국실손의료비보험", "gen2", "2012-03-05", "active");
  run("INSERT INTO policies VALUES (?,?,?,?,?,?,?)", "p_lee", "u_lee", "우체국보험(모의)", "무배당 우체국노후실손의료비보험", "senior", "2016-05-20", "active");

  const hospitals: [string, string, HospitalType, string, number][] = [
    ["37100011", "수성튼튼정형외과의원", "clinic", "정형외과", 1],
    ["37100022", "범어속편한내과의원", "clinic", "내과", 1],
    ["37100033", "달구벌대학교병원", "tertiary", "안과", 1],
    ["37100044", "대학로온누리약국", "pharmacy", "약국", 1],
    ["37100055", "미소가득치과의원", "clinic", "치과", 1],
    ["37100066", "밝은눈안과의원", "clinic", "안과", 0],
    ["37100077", "서구중앙병원", "hospital", "신경과", 1],
    ["37100088", "대구시민종합병원", "hospital", "호흡기내과", 1],
    ["37100099", "평리비뇨의학과의원", "clinic", "비뇨의학과", 0],
    ["37100110", "내당내과의원", "clinic", "내과", 1],
  ];
  for (const h of hospitals) run("INSERT INTO hospitals VALUES (?,?,?,?,?)", ...h);

  const patients = { kim: ["김영자", "1948-03-12"], lee: ["이순돌", "1944-09-02"] };
  const visits: SeedVisit[] = [
    ["37100011", "kim", 1050, "outpatient", "무릎 관절염 주사 물리치료", 18400, 85000],
    ["37100011", "kim", 700, "outpatient", "허리 통증 물리치료", 16200, 30000],
    ["37100022", "kim", 400, "outpatient", "고혈압 정기 진료", 9800, 0],
    ["37100033", "kim", 210, "inpatient", "백내장 수술 입원 1일", 312000, 540000],
    ["37100044", "kim", 208, "pharmacy", "수술 후 안약 먹는 약", 21300, 0],
    ["37100055", "kim", 95, "outpatient", "잇몸 치료", 14200, 0],
    ["37100066", "kim", 30, "outpatient", "백내장 수술 후 검사", 15600, 22000],
    ["37100077", "lee", 1080, "outpatient", "어지럼증 뇌 MRI 검사", 42000, 380000],
    ["37100088", "lee", 520, "inpatient", "폐렴 입원 치료 6일", 480000, 260000],
    ["37100099", "lee", 150, "outpatient", "전립선 초음파 검사", 24000, 65000],
    ["37100110", "lee", 60, "outpatient", "당뇨 정기 진료", 11000, 0],
  ];
  const ids: string[] = [];
  for (const [hospitalId, who, daysAgo, kind, diagnosis, covered, noncovered] of visits) {
    const date = addDays(t, -daysAgo);
    const id = nextReceiptNo(date);
    ids.push(id);
    run("INSERT INTO visits VALUES (?,?,?,?,?,?,?,?,?)", id, hospitalId, ...patients[who], date, kind, diagnosis, covered, noncovered);
  }
  // 김영자 님이 예전에 창구에서 직접 청구해 지급까지 끝난 건 (탐지에서 제외되는지 보여 주는 용도)
  run(
    "INSERT INTO claims (id,userId,policyId,treatmentId,estAmount,receiptNo,submittedAt,submittedBy,account,docs,paidNotified) VALUES (?,?,?,?,?,?,?,?,?,?,1)",
    "c_seed1", "u_kim", "p_kim", `t_${ids[1]}`, 36200, "S24-SEED-00001",
    addDays(t, -690) + "T02:00:00.000Z", "u_kim", "우체국 7014**-02-***123", "우체국 창구 접수",
  );
  // 이순돌 님 ↔ 딸 최은서 님: 이미 대리청구까지 허락된 상태
  run("INSERT INTO delegations VALUES (?,?,?,?,?,?,?,?,?)", "d_seed1", "u_lee", "u_choi", "딸", "claim", "active", now, now, addDays(t, 365));
}
