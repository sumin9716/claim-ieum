/**
 * (6차 A10) 이상 청구 신호의 연결 — 판정은 @/lib/ai/anomaly 의 anomalyOf(순수 함수, AI 담당)이고, 여기서는
 *   ① 청구이음의 건·서류를 그 입력 모양(AnomalyCase)으로 옮기고
 *   ② 결과를 저장해(ci_anomalies) 같은 진료로 보이는 짝은 받을 돈 합계에 한 번만 세게 하고(inTotal)
 *   ③ 본인에게 한 번 알린다(./notice — 링크·전화번호·계좌번호 없는 글, 사람이 고친 병원 이름은 알림에 옮기지 않는다).
 * 청구되면 claim.ts finishReview 가 이 신호를 서류 검토 결과의 holds(reason 'anomaly')로 넘겨 보험사 담당자가 원본으로 확인한다(모의 — 자동 거절 없음).
 * 나이·지역·성별은 입력에 없다.
 *
 * 부르는 곳(한 줄씩): 서류를 붙이거나 확인한 뒤(upload.ts settle — 새 건이 생길 때 포함), 서류를 지운 뒤(removeDoc), 찾은 뒤(findGaps).
 * 원인 고침은 upload.ts confirmDoc 에 있다 — 사람이 고친 식별 칸이 등록 기관과 맞지 않으면 서류를 새 건으로 다시 묶지 않고 원래 건에 둔다.
 */
import { anomaliesOf, type AnomalyCase, type AnomalyKind, type IdField } from "../ai/anomaly";
import { today } from "../db";
import { koDate } from "../format";
import type { User } from "../types";
import { isDead } from "./board";
import { notify } from "./notice";
import { casesOfUser, docsOfUser, recordNotice, saveAnomalies, type CaseAnomaly, type CaseRow, type DocRow, type StoredParsed } from "./store";

/**
 * 사람이 서류의 식별 칸을 판독한 값과 다르게 고친 기록 — confirmDoc 이 판독 결과(parsed.idEdit)에 남긴다. 다시 확인할 때마다 새로 정한다.
 *   fields      판독한 값(처음 고치기 전 — parsed.ocrIds)과 달라진 칸
 *   unverified  그 가운데 맞춰 볼 근거가 없는 칸: 병원 이름·사업자등록번호·요양기관기호가 등록 기관의 것과 맞지 않음(원래 건이 등록되지 않은 기관이면
 *               그 건의 이름과 같은 병원 이름은 맞는 것으로 본다), 가족이 고친 환자 이름
 *   by          고친 사람(사용자 id)
 */
export interface IdEditRecord {
  by: string;
  fields: IdField[];
  unverified: IdField[];
  at: string;
  /**
   * (6차 검증 P1) 고친 병원 칸이 등록 기관으로 풀리는데 판독한 그대로의 값은 그 기관이 아니다 — 서류를 다른 기관의 것으로 옮겼다.
   * 판정 입력 AnomalyCase.idChanged 가 된다(같은 날·같은 금액 짝을 잡는 조건)
   */
  moved?: boolean;
  /** (6차 검증 P1) moved 이고 서류가 붙어 있던 건이 다른 등록 기관의 건이었다 — 새 건으로 다시 묶지 않고 원래 건에 '확인 필요'로 두었다 */
  away?: boolean;
}
export const idEditOf = (p: StoredParsed | null): IdEditRecord | null =>
  ((p as (StoredParsed & { idEdit?: IdEditRecord }) | null)?.idEdit ?? null);

/** 같은 진료가 두 번 잡혔을 수 있다는 신호 — 짝 가운데 한 건만 합계에 센다 */
const DUP_KINDS: readonly AnomalyKind[] = ["same_visit", "receipt_reused", "duplicate_suspect"];

type CaseLike = Pick<CaseRow, "id" | "userId" | "visitId" | "hospitalId" | "hospitalName" | "date" | "endDate" | "paid" | "receiptNo" | "foundBy">;
type DocLike = Pick<DocRow, "caseId" | "status" | "readState" | "parsed">;

/** 청구이음의 건(과 그 건에 붙은 서류의 '사람이 고친 식별 칸' 기록)을 판정 입력 모양으로 옮긴다 */
export function anomalyCasesOf(cases: readonly CaseLike[], docs: readonly DocLike[]): AnomalyCase[] {
  return cases.map((c) => {
    const all = docs
      .filter((d) => d.caseId === c.id && d.status !== "rejected" && d.readState === "done")
      .map((d) => idEditOf(d.parsed))
      .filter((e): e is IdEditRecord => !!e);
    const edits = all.filter((e) => e.unverified.length > 0);
    const fields = [...new Set(edits.flatMap((e) => e.unverified))];
    return {
      id: c.id, visitId: c.visitId, date: c.date, endDate: c.endDate, paid: c.paid, hospitalName: c.hospitalName,
      registered: !!c.hospitalId, receiptNo: c.receiptNo, foundBy: c.foundBy,
      editedId: fields.length ? { by: edits.some((e) => e.by !== c.userId) ? "family" : "self", fields } : null,
      // (6차 검증 P1) 사람이 서류를 다른 등록 기관의 것으로 옮겼다 — 둘 다 등록 기관이어도 같은 날·같은 금액 짝을 잡는다
      // 카드 결제·실손24 로 찾은 건에 붙은 고침은 그 독립된 기록과 맞춘 것이라 넣지 않는다 — 올린 서류로만 생긴 건에만
      idChanged: all.some((e) => !!e.moved) && c.foundBy.split(",").every((x) => x.trim() === "upload"),
    };
  });
}

/** 같은 진료로 보이는 짝 가운데 '의심 쪽'의 무게: 사람이 고친 칸 > 등록되지 않은 기관 > 올린 서류로만 생긴 건 (같으면 나중에 생긴 건) */
const suspicion = (a: AnomalyCase) =>
  (a.editedId || a.idChanged ? 4 : 0) + (!a.registered ? 2 : 0) + (a.foundBy.split(",").every((x) => x.trim() === "upload") ? 1 : 0);

/**
 * 그 사람의 건 전체를 다시 판정해 저장하고, 새로 신호가 붙은 건을 본인에게 알린다 (같은 건은 한 번만 — ci_notices 'anomaly:<건>').
 * 같은 진료로 보이는 짝은 둘 다 신호가 붙고(둘 다 청구되면 담당자 확인), 의심 쪽만 합계에서 빠지고(inTotal false) 그 건만 알린다.
 * 쓰기 트랜잭션 안에서 부른다.
 */
export function refreshAnomalies(subject: User): Omit<CaseAnomaly, "at">[] {
  const cases = casesOfUser(subject.id);
  const input = anomalyCasesOf(cases, docsOfUser(subject.id));
  const byId = new Map(input.map((a) => [a.id, a]));
  const list: Omit<CaseAnomaly, "at">[] = [...anomaliesOf(input)].map(([caseId, a]) => {
    const t = byId.get(caseId)!;
    const m = a.mateId ? byId.get(a.mateId) : undefined;
    const suspect = !!m && DUP_KINDS.includes(a.kind) && (suspicion(t) > suspicion(m) || (suspicion(t) === suspicion(m) && t.id > m.id));
    return { caseId, kind: a.kind, why: a.why, mateId: a.mateId, inTotal: !suspect };
  });
  saveAnomalies(subject.id, list);

  for (const a of list) {
    // 짝 가운데 합계에 세는 쪽(원래 건)은 따로 알리지 않는다 — 알림은 의심 쪽 한 건에 한 번
    if (a.inTotal && a.mateId && DUP_KINDS.includes(a.kind)) continue;
    const c = cases.find((x) => x.id === a.caseId);
    if (!c || isDead(c)) continue;
    if (!recordNotice(`anomaly:${c.id}`, subject.id, "anomaly", c.id, today())) continue;
    const mate = a.mateId ? cases.find((x) => x.id === a.mateId) : undefined;
    const { title, body } = noticeText(a.kind, c, mate);
    notify(subject.id, "anomaly", title, body, `/gaps/${c.id}`);
  }
  return list;
}

/**
 * 알림 글. 사람이 고친 병원 이름(자유 글)은 옮기지 않는다 — 등록된 기관의 이름과 진료일만 쓴다 (알림 문구 규칙: 링크·전화번호·계좌번호 0)
 */
function noticeText(kind: AnomalyKind, c: CaseRow, mate: CaseRow | undefined): { title: string; body: string } {
  const day = koDate(c.date);
  const named = (x: CaseRow | undefined) => (x && x.hospitalId ? `${x.hospitalName} ` : "");
  const tail = "청구하시면 보험사 담당자가 원본으로 확인해요(모의). 청구이음을 열어 확인해 주세요.";
  if (kind === "same_visit" || kind === "duplicate_suspect") {
    return {
      title: "같은 진료가 두 번 잡혔을 수 있어요",
      body: `${day} ${named(mate)}진료와 같은 날·같은 금액의 건이 하나 더 있어요. 받을 돈에는 한 번만 셌어요. ${tail}`,
    };
  }
  if (kind === "receipt_reused") {
    return {
      title: "같은 영수증이 두 번 쓰였을 수 있어요",
      body: `${day} 진료의 영수증 번호가 ${named(mate)}다른 건에도 쓰였어요. 받을 돈에는 한 번만 셌어요. ${tail}`,
    };
  }
  if (kind === "id_edited") {
    return { title: "고친 병원 정보를 확인해 주세요", body: `${day} 진료의 서류에서 고친 병원 정보가 등록된 병원과 맞지 않아요. ${tail}` };
  }
  return { title: "등록되지 않은 병원의 큰 금액 진료예요", body: `${day} 진료가 올린 서류로 새로 생겼어요. ${tail}` };
}
