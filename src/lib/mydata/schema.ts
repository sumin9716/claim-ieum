/**
 * 가상 마이데이터(카드 결제내역)와 가상 신용정보원(실손 청구·지급 이력)의 테이블과 시드.
 * 시드는 가입자(senior) 전원의 병원 수납 기록에서 만든다 — 병원 테이블을 직접 읽지 않고 hospital 모듈의 함수로.
 */
import { listUsers, policiesOf } from "../core";
import { addDays } from "../dates";
import { run, today } from "../db";
import type { DbModule } from "../db";
import { getHospital, itemsOf, seededClaimedVisits } from "../hospital";
import { Rng } from "../prng";
import type { Policy, User } from "../types";
import { importCardPayments } from "./cards";
import { pastPayout } from "./payout";

const SCHEMA = `
CREATE TABLE md_card_payments (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, date TEXT NOT NULL, merchant TEXT NOT NULL, amount INTEGER NOT NULL,
  -- 대역 전용: 어느 수납에서 생긴 결제인지(같은 결제를 두 번 쌓지 않으려고). 카드사가 아는 값이 아니라 밖으로 내보내지 않는다
  srcRef TEXT UNIQUE
);
CREATE INDEX md_card_payments_by_user ON md_card_payments (userId, date);
CREATE TABLE md_claim_history (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL, hospitalName TEXT NOT NULL,
  date TEXT NOT NULL, endDate TEXT NOT NULL, claimedAt TEXT NOT NULL, paidAmount INTEGER NOT NULL, channel TEXT NOT NULL,
  memo TEXT,
  UNIQUE (userId, hospitalName, date, claimedAt, channel)
);
CREATE INDEX md_claim_history_by_user ON md_claim_history (userId, date);
`;

export const INSERT_CLAIM =
  "INSERT OR IGNORE INTO md_claim_history (id,userId,hospitalName,date,endDate,claimedAt,paidAmount,channel,memo) VALUES (?,?,?,?,?,?,?,?,?)";

// ───────────────────────── 시드 ─────────────────────────

/** 어르신이 실제로 쓰는 길 위주로: 창구가 가장 많고 앱·팩스·우편이 드물게 */
const CHANNELS = ["우체국 창구", "우체국 창구", "우체국 창구", "우체국 창구", "우체국 창구", "우체국보험 앱", "우체국보험 앱", "팩스", "우편"] as const;

function seedClaimHistory(user: User, policy: Policy | undefined, startSeq: number): number {
  let seq = startSeq;
  // 오래된 것부터 번호를 매긴다
  const visits = seededClaimedVisits(user).slice().sort((a, b) => (a.date + a.id < b.date + b.id ? -1 : 1));
  for (const v of visits) {
    const hospital = getHospital(v.hospitalId);
    if (!hospital) continue;
    // 같은 날의 외래와 약국은 한 번에 청구했을 것이므로 접수일·채널을 날짜 단위로 정한다
    const rng = new Rng(`mydata:claim:${user.id}:${v.date}`);
    const channel = rng.pick(CHANNELS);
    const day = addDays(v.endDate, rng.int(2, 21));
    // 창구 업무시간 09:00~16:30 (한국 시각) 안의 시각
    const minutes = rng.int(0, 7 * 60 + 29);
    const at = `${day}T${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}:00.000Z`;
    const claimedAt = day > today() ? `${today()}T00:00:00.000Z` : at;
    const paid = pastPayout(policy, hospital.type, v, itemsOf(v.id));
    run(
      INSERT_CLAIM, `ch_${String(++seq).padStart(5, "0")}`, user.id, hospital.name, v.date, v.endDate, claimedAt, paid, channel,
      paid === 0 ? "자기부담금(공제금액)보다 적어 지급액 없음" : null,
    );
  }
  return seq;
}

function seed() {
  // 가입자(senior) 전원. 가족 계정은 진료 기록이 없어 만들 것이 없다
  const seniors = listUsers().filter((u) => u.role === "senior");
  let seq = 0;
  for (const u of seniors) {
    importCardPayments(u);
    seq = seedClaimHistory(u, policiesOf(u.id)[0], seq);
  }
}

export const MYDATA_MODULE: DbModule = {
  name: "mydata",
  tables: ["md_card_payments", "md_claim_history"],
  schema: SCHEMA,
  seed,
  // 시드는 기준일 today() 에만 기댄다(시각·난수 없음 — 난수는 날짜로 씨를 정한다) → PostgreSQL 은 떠 둔 사본으로 되돌린다(db.ts DbModule)
  seedByDay: true,
};
