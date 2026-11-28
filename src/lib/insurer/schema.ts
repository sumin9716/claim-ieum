/**
 * 우체국보험(가상)의 테이블. 시드는 없다 — 접수함은 비어서 시작한다.
 * 받은 서류 이미지는 여기 두지 않는다(청구이음의 서류 보관함이 보험사 수신단의 대역이다). 접수 건에는 서류의 종류·출처·지문만 남는다.
 */
import type { DbModule } from "../db";

const SCHEMA = `
CREATE TABLE ins_claims (
  receiptNo TEXT PRIMARY KEY, receivedAt TEXT NOT NULL,
  claimId TEXT NOT NULL UNIQUE, userId TEXT NOT NULL, insuredName TEXT NOT NULL,
  policyId TEXT NOT NULL, product TEXT NOT NULL, account TEXT NOT NULL,
  estAmount INTEGER NOT NULL, transmissionNo TEXT,
  -- 청구한 진료 목록과 낸 서류 목록 (JSON)
  cases TEXT NOT NULL, docs TEXT NOT NULL,
  draftedByName TEXT,
  -- 접수 뒤 서류를 읽어 붙인 검토 결과 (JSON, 없으면 NULL)
  review TEXT, reviewedAt TEXT
);
CREATE INDEX ins_claims_by_user ON ins_claims (userId, receivedAt);
`;

export const INSURER_MODULE: DbModule = { name: "insurer", tables: ["ins_claims"], schema: SCHEMA };
