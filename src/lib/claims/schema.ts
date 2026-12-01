/**
 * 청구이음의 테이블 (접두어 ci_). 시드는 없다 — 처음엔 비어 있고, 가입자가 '찾기'를 눌러야 채워진다.
 *
 *   ci_cases   미청구 건 (계약의 GapCase + 청구이음만 아는 보조 열)
 *   ci_docs    서류 보관함 (계약의 CaseDoc + 이미지·지문·판독 결과). 우체국보험 수신단의 대역이기도 하다
 *   ci_claims  청구서 (계약의 Claim + 예상 금액 범위·서류 검토 진행)
 *   ci_notices 한 번만 보내는 알림의 기록 (6차 A04·A14r)
 *   ci_unreachable  찾기에서 진료내역을 조회하지 못한 병원 · ci_claim_meta 청구서 덧정보 (6차에 요청 중 DDL 에서 옮김)
 *   ci_anomalies 건마다의 이상 신호 (6차 A10 — 같은 진료 두 번·고친 병원 정보·등록되지 않은 기관의 큰 금액)
 *   ci_elsewhere 동의를 거둘 때 남긴 '이미 다른 곳에서 청구했어요' 표시의 원본 진료 열쇠 (6차 검증 ADV-09)
 *
 * 다른 시스템(병원·실손24·마이데이터·우체국보험)의 테이블은 읽지 않는다. 필요한 것은 그 모듈의 함수로 받는다.
 */
import type { DbModule } from "../db";

const SCHEMA = `
CREATE TABLE ci_cases (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL,
  visitId TEXT, hospitalId TEXT, hospitalName TEXT NOT NULL, hospitalType TEXT,
  date TEXT NOT NULL, endDate TEXT NOT NULL, kind TEXT NOT NULL, dept TEXT,
  foundBy TEXT NOT NULL, route TEXT NOT NULL, blocked TEXT,
  stage TEXT NOT NULL, skipReason TEXT,
  paid INTEGER NOT NULL, coveredSelf INTEGER, fullSelf INTEGER, noncovered INTEGER,
  excluded INTEGER NOT NULL DEFAULT 0, manual INTEGER NOT NULL DEFAULT 0,
  injection INTEGER NOT NULL DEFAULT 0, mri INTEGER NOT NULL DEFAULT 0,
  kcd TEXT, groupKey TEXT NOT NULL DEFAULT '', createdAt TEXT NOT NULL,
  -- 아래는 계약(GapCase)에 없는 보조 열
  -- 이 건을 찾게 해 준 카드 결제 (같은 결제로 건을 두 번 만들지 않으려고)
  cardPaymentId TEXT,
  -- 실손24 조회가 알려 준 '병원이 전송할 서류 종류' (JSON 배열). 종이 경로면 NULL
  s24DocTypes TEXT,
  -- 처방전 교부번호 (처방전을 읽었을 때만) — 외래와 약국을 한 묶음으로 잇는 데 쓴다
  rxNo TEXT,
  -- 영수증 번호 (영수증을 읽었을 때만)
  receiptNo TEXT,
  -- 화면에 보여 줄 덧말 (예: 금액이 커서 입원일 수 있음)
  note TEXT,
  -- 1: 서류로 금액과 세부 항목이 확정됨 (예상 보험금을 범위가 아니라 값으로 낼 수 있다)
  confirmed INTEGER NOT NULL DEFAULT 0,
  -- 보상 제외로 본 항목의 내역 (JSON: [{tag,label,amount}])
  excludedWhy TEXT NOT NULL DEFAULT '[]',
  -- 이 건이 담긴 청구서 (작성 중이거나 보낸 것)
  claimId TEXT,
  -- 찾을 때 알았던 낸 돈 (카드 결제 금액 · 실손24 조회의 환자부담 총액). 올린 서류로 만든 건은 NULL.
  -- paid 는 영수증을 읽으면 덮어쓰므로, 영수증 금액을 이 독립된 값과 견주려고 따로 둔다
  foundPaid INTEGER
);
CREATE INDEX ci_cases_by_user ON ci_cases (userId, date);
CREATE INDEX ci_cases_by_visit ON ci_cases (visitId);

CREATE TABLE ci_docs (
  id TEXT PRIMARY KEY, caseId TEXT, userId TEXT NOT NULL, uploadedBy TEXT NOT NULL,
  source TEXT NOT NULL, docType TEXT NOT NULL, status TEXT NOT NULL,
  issues TEXT NOT NULL DEFAULT '[]', confidence INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL,
  -- 원본 이미지와 그 종류(image/png, image/jpeg …), 이미지의 지문
  image BLOB NOT NULL, mime TEXT NOT NULL, sha256 TEXT NOT NULL,
  -- 판독 결과 (ParsedDoc 에서 줄 글자 lines 는 빼고 저장한다. 항목의 위치 bbox 는 남긴다)
  parsed TEXT,
  -- 사람이 확인해야 하는 항목 (JSON 배열)
  reviewFields TEXT NOT NULL DEFAULT '[]',
  -- 서류에서 읽어 정리한 식별값 — 중복 검사와 건 찾기에 쓴다
  hospitalId TEXT, hospitalName TEXT, receiptNo TEXT, rxNo TEXT, chartNo TEXT, periodStart TEXT, periodEnd TEXT,
  -- 실손24 로 받은 서류: 어느 청구서의 것인지와 전송 봉투의 지문(실손24 전송 이력과 맞춰 볼 수 있다)
  claimId TEXT, transferSha256 TEXT,
  -- pending: 받았지만 아직 읽지 않음 / done: 읽음 / failed: 읽다가 실패
  readState TEXT NOT NULL DEFAULT 'done',
  -- 읽은 값을 사람이 마지막으로 확인·수정한 사용자 (본인 또는 가족). 확인한 적이 없으면 NULL
  confirmedBy TEXT,
  -- (6차 A04·A05) 이 서류를 지금 읽고 있는 프로세스의 표와 리스가 끝나는 실제 시각(epoch ms). readState 'pending' + 살아 있는 리스 = 읽는 중.
  -- 리스가 끝난 서류는 다른 프로세스가 이어받는다(전송받은 서류) 또는 '다시 올려 주세요'로 끝낸다(올린 사진 — jobs.ts)
  leaseOwner TEXT, leaseUntil INTEGER,
  -- (6차 A05) 올릴 때 화면이 보낸(또는 서버가 만든) 판독 대기표 — 다른 프로세스가 진행을 물어도 결과를 찾을 수 있게
  ticket TEXT
);
CREATE INDEX ci_docs_by_user ON ci_docs (userId, createdAt);
CREATE INDEX ci_docs_by_case ON ci_docs (caseId);
CREATE INDEX ci_docs_by_sha ON ci_docs (userId, sha256);
CREATE INDEX ci_docs_by_claim ON ci_docs (claimId);
CREATE INDEX ci_docs_by_ticket ON ci_docs (ticket);

CREATE TABLE ci_claims (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, policyId TEXT NOT NULL, caseIds TEXT NOT NULL,
  state TEXT NOT NULL, draftedBy TEXT NOT NULL, sentBy TEXT,
  transmissionNo TEXT, receiptNo TEXT,
  estAmount INTEGER NOT NULL, account TEXT NOT NULL, createdAt TEXT NOT NULL, sentAt TEXT,
  paidNotified INTEGER NOT NULL DEFAULT 0,
  -- 아래는 계약(Claim)에 없는 보조 열
  -- 예상 금액의 범위. 실손24 로 보낼 건은 서류를 읽기 전이라 범위다 (estExact 0)
  estLow INTEGER NOT NULL DEFAULT 0, estHigh INTEGER NOT NULL DEFAULT 0, estExact INTEGER NOT NULL DEFAULT 0,
  -- 건별 예상 금액 (JSON: {caseId: {amount, low, high, exact}})
  caseEst TEXT NOT NULL DEFAULT '{}',
  -- 전송받은 서류 검토: none 대상 없음 / queued 대기 / running 읽는 중 / done 끝 / partial 일부만 확정 / failed 실패
  reviewState TEXT NOT NULL DEFAULT 'none',
  reviewTotal INTEGER NOT NULL DEFAULT 0, reviewDone INTEGER NOT NULL DEFAULT 0, reviewError TEXT,
  -- 마지막으로 보내기에 실패한 사유 (다시 보내 성공하면 지운다)
  lastError TEXT, lastErrorAt TEXT,
  -- (6차 A04) 서류 검토를 돌리고 있는 프로세스의 표와 리스가 끝나는 실제 시각(epoch ms). 리스를 조건부 UPDATE 로 잡은 실행 하나만 검토를 돈다
  leaseOwner TEXT, leaseUntil INTEGER
);
CREATE INDEX ci_claims_by_user ON ci_claims (userId, createdAt);

-- (6차 A04·A14r) 한 번만 보내야 하는 알림의 기록. key 가 이미 있으면 보내지 않는다(INSERT … ON CONFLICT DO NOTHING 이 1행일 때만 알림) —
-- 같은 순간 두 프로세스가 settle 해도 알림은 한 번. key 예: 'staff:<청구서>' · 'deadline:<건>:30' · 'remind:<청구서>:<날짜>'
CREATE TABLE ci_notices (
  key TEXT PRIMARY KEY, userId TEXT NOT NULL, kind TEXT NOT NULL, refId TEXT NOT NULL, day TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX ci_notices_by_ref ON ci_notices (kind, refId);

-- 찾기에서 진료내역을 조회하지 못한 병원 (사람마다, 새로 찾을 때마다 갈아 끼움 — view.ts saveUnreachable/unreachableOf).
-- 찾기를 마친 뒤에도 첫 화면이 '이 병원의 진료는 빠졌을 수 있어요'를 알릴 수 있게 남겨 둔다.
-- (6차 LOGIC-b) 전에는 '이미 만들어진 시연 DB 에도 붙도록' 쓰고 읽을 때마다 '없으면 만들기' 문장을 돌렸다 — 요청마다 DDL 이 돌았다.
-- 이제 모듈 스키마에 들고 DB 판(db.ts VERSION 9)을 올려 옛 DB 는 새로 만든다
CREATE TABLE ci_unreachable (
  userId TEXT NOT NULL, hospitalId TEXT NOT NULL, hospitalName TEXT NOT NULL, reason TEXT NOT NULL, message TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (userId, hospitalId)
);

-- 청구서 덧정보 (claimId → JSON — store.ts ClaimMeta: 보내기 시작 표시, 보낼 때의 어림 범위, 읽지 못함 표시, 저절로 함께 넣은 짝 건).
-- ci_unreachable 과 같은 까닭으로 6차에 모듈 스키마로 옮겼다(요청 중 DDL 0)
CREATE TABLE ci_claim_meta (claimId TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '{}');

-- (6차 A10) 건마다의 이상 신호 (@/lib/ai/anomaly 의 판정을 claims/anomaly.ts refreshAnomalies 가 서류 확인·새 건·찾기 뒤에 다시 정해 갈아 끼운다).
-- kind: same_visit · receipt_reused · duplicate_suspect · id_edited · unregistered_high / mateId: 같은 진료로 보이는 다른 건 /
-- inTotal 0: 짝 가운데 의심 쪽이라 받을 돈 합계에서 뺀다(합계에 한 번만) / at: 처음 신호가 붙은 때(시연 시계).
-- 본인 알림은 ci_notices 'anomaly:<건>' 로 한 번만. 청구되면 서류 검토 결과의 holds(reason 'anomaly')로 보험사 담당자 확인(모의)
CREATE TABLE ci_anomalies (
  caseId TEXT PRIMARY KEY, userId TEXT NOT NULL, kind TEXT NOT NULL, why TEXT NOT NULL, mateId TEXT, inTotal INTEGER NOT NULL DEFAULT 1, at TEXT NOT NULL
);
CREATE INDEX ci_anomalies_by_user ON ci_anomalies (userId);

-- (6차 검증 ADV-09) 동의를 거둘 때 남기는 '이미 다른 곳에서 청구했어요' 표시 — 사용자가 밝힌 청구 사실이라, 찾아 둔 진료를 지워도
-- 원본 진료 열쇠(병원 진료 기록 visitId · 카드 결제 cardPaymentId)와 표시만 남긴다(금액·병원 이름·서류는 남기지 않는다).
-- 다시 찾을 때 같은 열쇠의 진료를 claimed_elsewhere 로 두고 그 줄을 지운다(되돌리기는 건 화면에서). 시연 초기화가 비운다
CREATE TABLE ci_elsewhere (userId TEXT NOT NULL, visitId TEXT, cardPaymentId TEXT, at TEXT NOT NULL);
CREATE INDEX ci_elsewhere_by_user ON ci_elsewhere (userId);
`;

export const CLAIMS_MODULE: DbModule = {
  name: "claims",
  tables: ["ci_cases", "ci_docs", "ci_claims", "ci_notices", "ci_unreachable", "ci_claim_meta", "ci_anomalies", "ci_elsewhere"],
  schema: SCHEMA,
  // 시드는 없다 — 처음엔 비어 있고, 가입자가 '찾기'를 눌러야 채워진다. 시연 초기화(resetDemo)는 tables 를 모두 비운다
};
