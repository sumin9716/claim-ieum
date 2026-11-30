/**
 * 미청구 탐지의 정답(oracle) — 가상 병원 기록 전부로 '서류를 다 읽었다면' 받을 보험금을 계산하고, 앱의 찾기 결과와 건마다 맞춘다.
 *
 * 방법(6차 AI 실행 검토 report-ai.md 1.1 의 oracle.ts 를 저장소로 옮긴 것):
 *  - 이미 청구한 진료 → claimed, 기한(3년)이 지난 진료 → expired.
 *  - 나머지는 세부 항목 꼬리표(rules.tagAmounts)·같은 날 묶음(rules.assignGroupKeys)·rules.estimateCases 로 금액을 낸다.
 *    보험사 '담당자 확인(모의)'이 원본 기록으로 산정하는 것과 같은 함수다. 같은 날 묶음은 함께 보낸다고 본다(앱의 togetherNote 와 같은 기준).
 *    이미 청구한 진료도 연간 한도 누적에 넣는다(검토 때 넣든 빼든 정답이 바뀐 건 0).
 *  - 정답 '받을 돈이 있는 건'(gap) = 미청구 · 기한 안 · 정답 금액 > 0.
 *  - 앱 건과 맞추기: 실손24 건은 visitId, 카드 건은 병원 이름 + 결제일(종료일) + 금액(paid 또는 찾을 때의 금액).
 *
 * ※ 정답 계산이 앱의 산식(src/lib/rules)을 쓰므로, 산식이 바뀌면 정답도 함께 바뀐다(모의 산식 안에서의 '서류를 다 읽은 값').
 *   이 평가가 재는 것은 '찾기 단계(낸 돈만 아는 때)의 판단이 서류를 다 읽은 판단과 얼마나 맞는가'다.
 */
import { priorityInputOf, priorityOf } from "@/lib/ai/priority";
import type { CaseView } from "@/lib/claims";
import type { SynthVisit } from "@/lib/hospital/synth";
import { assignGroupKeys, deadlineOf, estimateCases, isExpired, tagAmounts, type RuleCase } from "@/lib/rules";
import { blockReason } from "@/lib/silson24";
import type { Hospital, Policy } from "@/lib/types";

export interface EvalPerson {
  id: string;
  name: string;
  birth: string;
  policy: Policy;
}

/** 앱이 그 건에 대해 보인 것 (CaseView 에서 평가에 쓰는 것만) */
export interface AppSide {
  id: string;
  open: boolean;
  stage: string;
  skip: string | null;
  low: number;
  high: number;
  amount: number;
  exact: boolean;
  route: string;
  dept: string | null;
  risk: number | null;
  daysLeft: number;
  deadline: string;
  /** 받을 돈 목록(casesOf)에서 열린 건 가운데의 순서 (0 부터). 열리지 않았으면 null */
  rank: number | null;
  missing: { id: string; anyOf: string[] }[];
  /** 6차 A02 의 '받지 못할 수도 있어요' 신호 (CaseView.mayNotPay — 아직 없으면 undefined) */
  mayNotPay: unknown;
  /** 6차 A02 의 혼자 0원 + 짝을 담을 수 없음 (CaseView.waitMate — 아직 없으면 undefined) */
  waitMate: unknown;
  /** 6차 A08 청구공백 점수 v2 (src/lib/ai/priority.ts priorityOf) — 본체의 mayNotPay 를 그대로(없으면 false) */
  prio: number;
  /**
   * 같은 점수에 6차 A02 '받지 못할 수도' 신호의 대용을 넣은 값 — 본체에 mayNotPay 가 있으면 그것을, 없으면 FINAL-PLAN 2절 A02 의
   * 진료과 신호(건강검진·피부과 — 치과는 뺌)를 쓴다. LOGIC-b 가 본체에 신호를 붙이면 두 값이 같아진다
   */
  prioA02: number;
}

/** A02 대용 — 찾을 때 이미 아는 진료과로 본 '받지 못할 수도' (FINAL-PLAN 2절: 치과는 진료과 신호에서 뺀다) */
const A02_DEPTS = ["건강검진", "피부과"];

export interface TruthRow {
  visitId: string;
  anchor: string | null;
  hospital: string;
  htype: string;
  link: string;
  date: string;
  endDate: string;
  kind: string;
  dept: string;
  paid: number;
  paidBy: string;
  seedClaimed: boolean;
  deadline: string;
  truth: "claimed" | "expired" | "gap" | "zero";
  truthSkip: string | null;
  /** 정답 금액 (함께 보낼 때) */
  amount: number;
  /** 같은 날 짝 없이 혼자 보낼 때의 정답 금액 */
  amountSolo: number | null;
  /** 겹침률을 잴 때 쓰는 지문: 병원 · 항목(코드×횟수×일수) · 낸 돈 */
  sig: string;
  /** 찾기 재료로 보일 수 있는 진료인가: 카드로 냈거나 실손24 로 조회되는 진료(연계 기관 · 시행일·연계일 이후). 현금 + 조회 불가는 설계상 찾을 수 없다 */
  findable: boolean;
  app: AppSide | null;
}

const patientPaid = (v: SynthVisit["visit"]) => v.coveredSelf + v.fullSelf + v.noncovered;

export function signatureOf(sv: SynthVisit, hospitalName: string): string {
  const items = sv.items.map((i) => `${i.code}x${i.qty}x${i.days}`).sort().join(",");
  return `${hospitalName}|${items}|${patientPaid(sv.visit)}`;
}

function appSide(c: CaseView, rank: number | null): AppSide {
  const x = c as CaseView & { mayNotPay?: unknown; waitMate?: unknown };
  return {
    id: c.id, open: c.open, stage: c.stage, skip: c.skipReason ?? null,
    low: c.estimate.low, high: c.estimate.high, amount: c.estimate.amount, exact: c.estimate.exact,
    route: c.route, dept: c.dept ?? null, risk: c.risk?.score ?? null, daysLeft: c.daysLeft, deadline: c.deadline, rank,
    missing: c.missing.map((m) => ({ id: m.id, anyOf: [...m.anyOf] })),
    mayNotPay: x.mayNotPay, waitMate: x.waitMate,
    prio: priorityOf(priorityInputOf(c)).score,
    prioA02: priorityOf({
      ...priorityInputOf(c),
      mayNotPay: x.mayNotPay !== undefined ? x.mayNotPay !== null : A02_DEPTS.includes(c.dept ?? ""),
    }).score,
  };
}

/** 한 사람의 정답 줄 + 앱 건 맞추기. orphans: 정답 기록과 맞추지 못한 앱 건 */
export function truthFor(
  person: EvalPerson, visits: readonly SynthVisit[], hospitals: readonly Hospital[], today: string, cases: readonly CaseView[],
): { rows: TruthRow[]; orphans: { id: string; hospitalName: string; date: string; paid: number; open: boolean }[] } {
  const hosp = new Map(hospitals.map((h) => [h.id, h]));
  const mine = visits.filter((v) => v.visit.patientName === person.name && v.visit.patientBirth === person.birth);
  const live = mine.filter((v) => !isExpired(deadlineOf(v.visit), today));
  const keys = assignGroupKeys(live.map((v) => ({ id: v.visit.id, kind: v.visit.kind, date: v.visit.date, kcd: v.visit.kcd, rxNo: v.visit.rxNo })));
  const rc: RuleCase[] = live.map((sv) => {
    const v = sv.visit;
    const h = hosp.get(v.hospitalId)!;
    const tg = tagAmounts(sv.items.map((x) => ({ tag: x.tag, noncovered: x.noncovered, coveredSelf: x.coveredSelf, fullSelf: x.fullSelf, days: x.days })));
    return {
      id: v.id, kind: v.kind, hospitalType: h.type, date: v.date, endDate: v.endDate, kcd: v.kcd, groupKey: keys.get(v.id) ?? "",
      coveredSelf: v.coveredSelf, fullSelf: v.fullSelf, noncovered: v.noncovered,
      excluded: tg.excluded, manual: tg.manual, injection: tg.injection, mri: tg.mri, rxNo: v.rxNo,
    } as RuleCase;
  });
  const res = new Map(estimateCases(rc, [person.policy]).map((r) => [r.id, r]));
  const unclaimed = new Set(live.filter((v) => !v.seedClaimed).map((v) => v.visit.id));
  const solo = new Map(estimateCases(rc.filter((r) => unclaimed.has(r.id)).map((r) => ({ ...r, groupKey: "" })), [person.policy]).map((r) => [r.id, r]));

  const openOrder = cases.filter((c) => c.open);
  const rankOf = new Map(openOrder.map((c, i) => [c.id, i]));
  const used = new Set<string>();
  const rows = mine.map((sv): TruthRow => {
    const v = sv.visit;
    const h = hosp.get(v.hospitalId)!;
    const paid = patientPaid(v);
    const dl = deadlineOf(v);
    const r = res.get(v.id);
    let truth: TruthRow["truth"];
    let amount = 0;
    if (sv.seedClaimed) truth = "claimed";
    else if (isExpired(dl, today)) truth = "expired";
    else { amount = r!.estimate.amount; truth = amount > 0 ? "gap" : "zero"; }
    const endPay = v.kind === "inpatient" ? v.endDate : v.date;
    let c = cases.find((x) => x.visitId === v.id);
    if (!c) c = cases.find((x) => !used.has(x.id) && !x.visitId && x.hospitalName === h.name && x.endDate === endPay && (x.paid === paid || (x as { foundPaid?: number | null }).foundPaid === paid));
    if (c) used.add(c.id);
    return {
      visitId: v.id, anchor: sv.anchor, hospital: h.name, htype: h.type, link: h.linkStatus, date: v.date, endDate: v.endDate, kind: v.kind,
      dept: v.dept, paid, paidBy: v.paidBy, seedClaimed: sv.seedClaimed, deadline: dl, truth, truthSkip: r?.skipReason ?? null, amount,
      amountSolo: solo.get(v.id)?.estimate.amount ?? null, sig: signatureOf(sv, h.name),
      findable: v.paidBy === "card" || blockReason(h, v.date) === null,
      app: c ? appSide(c, rankOf.get(c.id) ?? null) : null,
    };
  });
  const orphans = cases.filter((c) => !used.has(c.id)).map((c) => ({ id: c.id, hospitalName: c.hospitalName, date: c.date, paid: c.paid, open: c.open }));
  return { rows, orphans };
}
