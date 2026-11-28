/**
 * 실손24 중계(가상)의 테이블. 시드는 없다 — 조회·전송 이력은 비어서 시작한다.
 *
 * 여기에는 "누가 언제 무엇을 몇 장 보냈는가"만 남긴다. 서류 내용(이미지·읽은 글자·금액)을 담는 열은 없다.
 * 중계기관은 서류를 열람·보관하지 않는다는 원칙을 스키마에서부터 지킨다(tests/silson24.test.ts 가 고정한다).
 */
import type { DbModule } from "../db";

const SCHEMA = `
CREATE TABLE s24_transmissions (
  id TEXT PRIMARY KEY, at TEXT NOT NULL,
  patientId TEXT NOT NULL, patientName TEXT NOT NULL, requesterName TEXT NOT NULL, draftedByName TEXT,
  channel TEXT NOT NULL, insurer TEXT NOT NULL,
  status TEXT NOT NULL, failureCode TEXT, failureDetail TEXT,
  -- 보내지 못한 진료와 사유의 목록 (JSON: [{visitId, reason}])
  blocked TEXT NOT NULL DEFAULT '[]',
  requested INTEGER NOT NULL
);
CREATE INDEX s24_transmissions_by_patient ON s24_transmissions (patientId, at);
-- 지나간 봉투 한 장마다 한 줄: 암호문의 지문(sha256)과 크기만
CREATE TABLE s24_transmission_docs (
  transmissionId TEXT NOT NULL, seq INTEGER NOT NULL,
  visitId TEXT NOT NULL, hospitalId TEXT NOT NULL, hospitalName TEXT NOT NULL,
  docType TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL,
  PRIMARY KEY (transmissionId, seq)
);
CREATE TABLE s24_inquiries (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL,
  requesterId TEXT NOT NULL, requesterName TEXT NOT NULL, patientId TEXT NOT NULL, patientName TEXT NOT NULL,
  hospitals INTEGER NOT NULL, offline INTEGER NOT NULL, visits INTEGER NOT NULL
);
`;

export const SILSON24_MODULE: DbModule = {
  name: "silson24",
  tables: ["s24_transmissions", "s24_transmission_docs", "s24_inquiries"],
  schema: SCHEMA,
};
