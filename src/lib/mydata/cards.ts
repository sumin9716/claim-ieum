/**
 * 카드 승인 내역 쌓기 — "병원에서 카드로 결제하면 카드사에 승인 기록이 생긴다"의 대역.
 * 시드와 조회가 함께 쓴다. 병원 기록은 hospital 모듈의 함수로만 읽는다.
 */
import { all, get, run, tx } from "../db";
import { getHospital, visitsOfPatient } from "../hospital";
import { patientTotal } from "../types";
import type { User } from "../types";

/**
 * 이 사람의 병원 수납 가운데 카드로 낸 것을 결제내역에 쌓는다(이미 쌓인 것은 건너뛴다). 새로 쌓은 건수를 돌려준다.
 * 가맹점명 = 요양기관 상호, 금액 = 환자부담 총액, 결제일 = 통원·조제일(입원은 퇴원일 — 퇴원할 때 수납한다).
 * 현금으로 낸 진료는 카드사가 알 수 없으므로 여기 없다.
 */
export function importCardPayments(user: Pick<User, "id" | "name" | "birth">): number {
  const known = new Set(all<{ srcRef: string }>("SELECT srcRef FROM md_card_payments WHERE userId = ?", user.id).map((r) => r.srcRef));
  const fresh = visitsOfPatient(user)
    .filter((v) => v.paidBy === "card" && !known.has(v.id))
    // 오래된 결제부터 번호를 매긴다
    .sort((a, b) => (a.endDate + a.id < b.endDate + b.id ? -1 : 1));
  if (fresh.length === 0) return 0;
  return tx(() => {
    let seq = get<{ n: number | null }>("SELECT MAX(CAST(SUBSTR(id, 4) AS INTEGER)) AS n FROM md_card_payments")?.n ?? 0;
    let added = 0;
    const names = new Map<string, string | undefined>();
    for (const v of fresh) {
      if (!names.has(v.hospitalId)) names.set(v.hospitalId, getHospital(v.hospitalId)?.name);
      const merchant = names.get(v.hospitalId);
      const amount = patientTotal(v);
      if (!merchant || amount <= 0) continue;
      const done = run(
        "INSERT OR IGNORE INTO md_card_payments (id,userId,date,merchant,amount,srcRef) VALUES (?,?,?,?,?,?)",
        `cp_${String(++seq).padStart(5, "0")}`, user.id, v.endDate, merchant, amount, v.id,
      );
      added += Number(done.changes);
    }
    return added;
  });
}
