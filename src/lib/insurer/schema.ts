/**
 * 우체국보험(가상)의 테이블. 시드는 없다 — 접수함은 비어서 시작한다.
 * 받은 서류 이미지는 여기 두지 않는다(청구이음의 서류 보관함이 보험사 수신단의 대역이다). 접수 건에는 서류의 종류·출처·지문만 남는다.
 */
import type { DbModule } from "../db";

const SCHEMA = `
CREATE TABLE ins_claims (
  -- receivedAt: 화면에 보이는 접수 시각(시연 시계 demoNow — 날짜가 접수번호와 같다)
  -- clockAt: 심사 20초·60초를 재는 실제 시각 (DEMO_TODAY 와 상관없이 흐른다)
  receiptNo TEXT PRIMARY KEY, receivedAt TEXT NOT NULL, clockAt TEXT NOT NULL,
  claimId TEXT NOT NULL UNIQUE, userId TEXT NOT NULL, insuredName TEXT NOT NULL,
  policyId TEXT NOT NULL, product TEXT NOT NULL, account TEXT NOT NULL,
  -- 청구인의 예상 보험금. 서류를 읽기 전의 어림뿐이면 NULL 이고 범위(estLow~estHigh)만 있을 수 있다
  estAmount INTEGER, estLow INTEGER, estHigh INTEGER, transmissionNo TEXT,
  -- 청구한 진료 목록과 낸 서류 목록 (JSON)
  cases TEXT NOT NULL, docs TEXT NOT NULL,
  draftedByName TEXT,
  -- 접수 뒤 서류를 읽어 붙인 검토 결과 (JSON, 없으면 NULL)
  review TEXT, reviewedAt TEXT,
  -- 담당자 확인(모의)으로 원본 기록에서 산정한 결과 (JSON, 없으면 NULL). 있으면 그 금액으로 지급 완료
  staff TEXT
);
CREATE INDEX ins_claims_by_user ON ins_claims (userId, receivedAt);
`;

export const INSURER_MODULE: DbModule = { name: "insurer", tables: ["ins_claims"], schema: SCHEMA };
