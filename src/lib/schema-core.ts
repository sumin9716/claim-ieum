/** 청구이음의 사람·계약·가족 연결·알림·감사 기록 테이블 */
import { demoNow, run, today } from "./db";
import type { DbModule } from "./db";
import { PERSONAS } from "./personas";
import { addDays } from "./dates";

const SCHEMA = `
CREATE TABLE users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, birth TEXT NOT NULL, sex TEXT NOT NULL, phone TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL, account TEXT NOT NULL, linked INTEGER NOT NULL DEFAULT 0, lastSyncAt TEXT,
  designatedProxyId TEXT
);
CREATE TABLE policies (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, insurer TEXT NOT NULL, product TEXT NOT NULL,
  plan TEXT NOT NULL, variant TEXT, riderManual INTEGER NOT NULL, riderInjection INTEGER NOT NULL,
  riderMri INTEGER NOT NULL, startDate TEXT NOT NULL, status TEXT NOT NULL, endDate TEXT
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
-- 요청 수 제한의 토큰 통 (6차 A13, src/lib/limits/rate.ts): k = '묶음:사람', tokens = 남은 수, at = 마지막으로 쓴 때(ms)
CREATE TABLE rate_buckets (k TEXT PRIMARY KEY, tokens REAL NOT NULL, at INTEGER NOT NULL);
`;

function seed() {
  // 화면에 보이는 연결 시각은 시연 시계로 (알림·감사·위임 요청과 같은 시계 — v3 2차 검토 R2-12)
  const now = demoNow().toISOString();
  for (const p of PERSONAS) {
    run(
      "INSERT INTO users (id,name,birth,sex,phone,role,account,designatedProxyId) VALUES (?,?,?,?,?,?,?,?)",
      p.id, p.name, p.birth, p.sex, p.phone, p.role, p.account, p.designatedProxyId ?? null,
    );
    if (p.policy) {
      const q = p.policy;
      run(
        "INSERT INTO policies VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        q.id, p.id, "우체국보험(모의)", q.product, q.plan, q.variant,
        q.riders.manual ? 1 : 0, q.riders.injection ? 1 : 0, q.riders.mri ? 1 : 0, q.startDate, q.status, q.endDate,
      );
    }
    if (p.linkedFamily) {
      const [delegateId, relation, scope] = p.linkedFamily;
      run(
        "INSERT INTO delegations VALUES (?,?,?,?,?,?,?,?,?)",
        `d_seed_${p.id}`, p.id, delegateId, relation, scope, "active", now, now, addDays(today(), 365),
      );
    }
  }
}

export const CORE_MODULE: DbModule = {
  name: "core",
  tables: ["users", "policies", "delegations", "notifications", "audit", "rate_buckets"],
  schema: SCHEMA,
  seed,
};
