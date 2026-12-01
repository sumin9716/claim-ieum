/**
 * 미청구 찾기 — (카드 결제 ∪ 실손24 연계 기관 진료내역) − 이미 청구한 건.
 * 금융위가 2027년 1분기 도입을 예고한 '미청구 보험금 찾기'와 같은 재료를 쓴다(모두 가상 모듈).
 *
 * 이 단계에서 아는 것은 낸 돈(환자부담 총액)뿐이라 예상 보험금은 범위다. 급여·비급여는 서류를 읽어야 안다.
 * 현금으로 내고 실손24 에도 연계되지 않은 기관의 진료는 여기서 찾을 수 없다 — 그런 건은 영수증을 올려야 생긴다(의도된 한계).
 */
import { audit, helpersOf, markLinked, type Ctx } from "../core";
// 알림은 문구 규칙(링크·전화번호·계좌번호 0 — 6차 A14r)을 보는 notice.notify 로 보낸다
import { notify } from "./notice";
import { all, demoNow, run, tx } from "../db";
import { deptsOf, findHospitalByName } from "../hospital";
import { cardPayments } from "../mydata";
import { blockReason, inquire } from "../silson24";
import type { CardPayment, DocType, S24Block, VisitRef } from "../types";
import { adoptOrphans, isOpen, loadBoard, normName, refreshStages } from "./board";
import { refreshAnomalies } from "./anomaly";
import { casesOfUser, insertCase, updateCase, type CaseRow } from "./store";
import { blockText, rangeIs, saveUnreachable, summaryOfBoard, urgentText, viewsOf, type Summary } from "./view";

/** 병상이 있는 기관에서 이 금액 이상을 한 번에 냈으면 입원이었을 수 있다고 덧붙인다 (시연용으로 정한 값) */
const MAYBE_INPATIENT_FROM = 300_000;

export interface FindResult {
  /** 이번에 새로 찾은, 청구할 수 있는 건 수 */
  found: number;
  /** 이번에 새로 만든 건 수 (이미 청구했거나 공제 미만이라 청구 대상이 아닌 것 포함) */
  created: number;
  /** 종이 경로였다가 이번 조회에서 실손24 로 보낼 수 있게 된 건 수 */
  upgraded: number;
  summary: Summary;
  /** 진료내역을 조회하지 못한 병원 (운영시간 외·점검 중) */
  unreachable: { hospitalId: string; hospitalName: string; reason: S24Block; message: string }[];
}

/** foundBy 를 정해진 순서(card, s24, upload)의 쉼표 목록으로 */
function withSource(foundBy: string, add: "card" | "s24" | "upload"): string {
  const set = new Set(foundBy.split(",").map((s) => s.trim()).filter(Boolean));
  set.add(add);
  return ["card", "s24", "upload"].filter((s) => set.has(s)).join(",");
}

/** 조회에서 온 건으로 바꿔도 되는가: 아직 청구서에 담기지 않았고 올린 서류로 금액을 확정하지도 않은 건 */
const canReroute = (c: CaseRow) => isOpen(c) && !c.confirmed;

export function findGaps(ctx: Ctx): FindResult {
  const subject = ctx.subject;
  // 재료 세 가지. 실손24 조회는 부를 때마다 조회 이력이 남는다 — 그래서 '찾기'를 눌렀을 때만 부른다
  const cards = cardPayments(subject);
  const groups = inquire(subject, ctx.me);
  const refs: VisitRef[] = groups.flatMap((g) => (g.status === "ok" ? g.visits : []))
    .sort((a, b) => a.date.localeCompare(b.date) || a.visitId.localeCompare(b.visitId));
  const pays: CardPayment[] = [...cards].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const createdIds: string[] = [];
  let upgraded = 0;
  const syncedAt = demoNow().toISOString();

  tx(() => {
    const cases = casesOfUser(subject.id);
    const patchLocal = (c: CaseRow, patch: Partial<CaseRow>) => { updateCase(c.id, patch); Object.assign(c, patch); };

    // ── 실손24 조회에서 온 진료 ──
    for (const ref of refs) {
      const docTypes: DocType[] = ref.docTypes;
      const known = cases.find((c) => c.visitId === ref.visitId);
      if (known) {
        const patch: Partial<CaseRow> = { foundBy: withSource(known.foundBy, "s24"), s24DocTypes: docTypes };
        // 지난번에는 병원이 응답하지 않아 종이 경로로 두었던 건: 이제 바로 보낼 수 있다
        if (known.route === "paper" && canReroute(known)) { patch.route = "s24"; patch.blocked = null; upgraded++; }
        patchLocal(known, patch);
        continue;
      }
      // 카드 결제로 먼저 찾아 둔 건(병원 기록과 아직 잇지 못한 것)과 같은 진료인가: 병원 + 결제일(= 진료 종료일) + 금액.
      // 금액은 찾을 때의 결제 금액(foundPaid)으로도 본다 — 영수증을 읽어 paid 가 바뀌었어도 같은 진료다.
      // 청구서에 담겼거나 보낸 건도 짝으로 본다. 빼면 같은 진료가 새 실손24 건으로 하나 더 생겨 두 번 접수됐다 (v3 검토 flow-1).
      // 그런 건은 병원 기록과 잇기만 하고 경로·단계는 바꾸지 않는다(canReroute 가 거짓)
      const same = cases.find((c) =>
        !c.visitId && normName(c.hospitalName) === normName(ref.hospitalName) && c.endDate === ref.endDate
        && (c.paid === ref.patientTotal || (c.foundPaid ?? null) === ref.patientTotal));
      if (same) {
        const patch: Partial<CaseRow> = {
          visitId: ref.visitId, hospitalId: ref.hospitalId, hospitalType: ref.hospitalType, hospitalName: ref.hospitalName,
          foundBy: withSource(same.foundBy, "s24"), s24DocTypes: docTypes, dept: same.dept ?? ref.dept,
        };
        if (canReroute(same)) {
          Object.assign(patch, { route: "s24", blocked: null, kind: ref.kind, date: ref.date, endDate: ref.endDate, dept: ref.dept, note: null });
          upgraded++;
        }
        patchLocal(same, patch);
        continue;
      }
      const made = insertCase({
        userId: subject.id, visitId: ref.visitId, hospitalId: ref.hospitalId, hospitalName: ref.hospitalName, hospitalType: ref.hospitalType,
        date: ref.date, endDate: ref.endDate, kind: ref.kind, dept: ref.dept, foundBy: "s24", route: "s24", blocked: null,
        stage: "found", skipReason: null, paid: ref.patientTotal, cardPaymentId: null, s24DocTypes: docTypes, note: null,
      });
      cases.push(made);
      createdIds.push(made.id);
    }

    // ── 카드 결제 ──
    for (const pay of pays) {
      if (cases.some((c) => c.cardPaymentId === pay.id)) continue;
      // 조회에서 온 건이나 올린 서류로 만든 건과 같은 진료면 카드 결제를 그 건에 잇는다
      const same = cases.find((c) =>
        !c.cardPaymentId && normName(c.hospitalName) === normName(pay.merchant) && c.endDate === pay.date && c.paid === pay.amount);
      if (same) {
        patchLocal(same, { cardPaymentId: pay.id, foundBy: withSource(same.foundBy, "card") });
        continue;
      }
      // 조회 결과와 맞지 않는 결제: 실손24 로 보낼 수 없는 진료다. 병원에서 서류를 받아야 한다
      const h = findHospitalByName(pay.merchant);
      const depts = h ? deptsOf(h.id) : [];
      // 병원을 찾았는데 보낼 수 없는 사유가 없다면(조회 범위 밖의 진료 등) 사유를 비워 둔다
      const blocked: S24Block | null = h ? blockReason(h, pay.date) : "NOT_LINKED";
      const beds = h ? h.type === "hospital" || h.type === "general" || h.type === "tertiary" : false;
      const made = insertCase({
        userId: subject.id, visitId: null, hospitalId: h?.id ?? null, hospitalName: h?.name ?? pay.merchant.trim(), hospitalType: h?.type ?? null,
        date: pay.date, endDate: pay.date,
        // 카드 결제만으로는 외래인지 입원인지 알 수 없다 — 약국이 아니면 외래로 어림하고, 서류를 읽으면 바로잡는다
        kind: h?.type === "pharmacy" ? "pharmacy" : "outpatient",
        dept: depts.length === 1 ? depts[0] : null,
        foundBy: "card", route: "paper", blocked, stage: "found", skipReason: null, paid: pay.amount,
        cardPaymentId: pay.id, s24DocTypes: null,
        note: beds && pay.amount >= MAYBE_INPATIENT_FROM ? "한 번에 낸 금액이 커서 입원 진료였을 수 있어요. 영수증을 올리면 정확히 알 수 있어요." : null,
      });
      cases.push(made);
      createdIds.push(made.id);
    }

    // (6차 검증 ADV-09) 동의를 거둘 때 남긴 '이미 다른 곳에서 청구했어요' 표시: 같은 원본 진료(병원 진료 기록·카드 결제)의 건을 다시
    // claimed_elsewhere 로 둔다(건 화면에서 되돌릴 수 있다). 쓴 표시는 지운다 — 이제 건이 그 표시를 갖는다. 맞는 건이 없으면(병원이 응답하지
    // 않아 이번에 빠짐 등) 다음 찾기를 위해 남긴다
    for (const m of all<{ rowid: number; visitId: string | null; cardPaymentId: string | null }>(
      "SELECT rowid, visitId, cardPaymentId FROM ci_elsewhere WHERE userId = ?", subject.id,
    )) {
      const c = cases.find((x) => (m.visitId && x.visitId === m.visitId) || (m.cardPaymentId && x.cardPaymentId === m.cardPaymentId));
      if (!c) continue;
      if (isOpen(c) && !(c.stage === "skipped" && c.skipReason === "claimed_elsewhere")) patchLocal(c, { stage: "skipped", skipReason: "claimed_elsewhere" });
      run("DELETE FROM ci_elsewhere WHERE rowid = ?", m.rowid);
    }

    adoptOrphans(subject);
    refreshStages(subject);
    // (6차 A10) 새로 찾은 건까지 넣어 이상 신호를 다시 정한다 (같은 진료가 올린 서류로 먼저 생겼던 경우 등)
    refreshAnomalies(subject);
    // 화면에 보이는 시각이라 시연 시계(날짜는 today())를 쓴다
    markLinked(subject.id, syncedAt);
  });

  const unreachable = groups.filter((g) => g.status !== "ok").map((g) => ({
    hospitalId: g.hospitalId, hospitalName: g.hospitalName, reason: g.status as S24Block, message: blockText(g.status as S24Block),
  }));
  // 찾기를 마친 뒤에도 '조회하지 못한 병원'을 알릴 수 있게 남겨 둔다 (summaryFor().unreachable)
  saveUnreachable(subject.id, unreachable, syncedAt);
  const fresh = { ...subject, linked: 1, lastSyncAt: syncedAt };
  const board = loadBoard(fresh);
  const views = viewsOf(board);
  const summary = summaryOfBoard(board, views);
  const created = new Set(createdIds);
  const found = views.filter((v) => created.has(v.id) && v.open).length;

  audit(
    ctx.me.id, subject.id, "gaps.find",
    `cards=${cards.length} s24=${refs.length} offline=${unreachable.length} created=${createdIds.length} found=${found} upgraded=${upgraded} open=${summary.open}`,
  );

  // 새로 찾은 건이 있으면 본인과 연결된 가족에게 알린다
  if (found > 0) {
    const urgent = urgentText(summary);
    const total = `지금 청구할 수 있는 진료는 모두 ${summary.open}건, 다 받으면 ${rangeIs(summary.low, summary.high)}.`;
    notify(
      subject.id, "gap", `받지 못한 보험금 ${found}건을 찾았어요`,
      `${total}${urgent} 금액은 서류를 읽기 전의 어림이라 달라질 수 있어요.`, "/gaps",
    );
    for (const h of helpersOf(subject.id)) {
      notify(
        h.delegateId, "gap", `${subject.name} 님이 받지 못한 보험금 ${found}건을 찾았어요`,
        `${total}${urgent}${h.scope === "claim" ? " 청구서 작성을 도와드릴 수 있어요. 마지막 보내기는 본인이 해요." : ""}`, "/family",
      );
    }
  }
  return { found, created: createdIds.length, upgraded, summary, unreachable };
}
