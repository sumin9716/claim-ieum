/**
 * 미청구 탐지 지표 — 정답 줄(oracle.ts)에서 정밀도·재현율·범위 포함·합계 오차·NDCG@5·위 3건 0원·0원 건에 요구한 서류 수를 낸다.
 * 순수 함수. 정의는 tests/eval/gaps/README.md 의 '지표' 절과 같다.
 */
import type { TruthRow } from "./oracle";

/** 발급 수수료가 드는 서류 (통원확인서·입퇴원확인서). 처방전으로도 되는 요구는 수수료 서류로 세지 않는다 */
const FEE_DOCS = new Set(["visit_cert", "admission_cert"]);
const isFeeDoc = (m: { anyOf: string[] }) => m.anyOf.length > 0 && m.anyOf.every((t) => FEE_DOCS.has(t));
/** CaseView 에 6차 A02 신호가 붙었는가 (필드가 없으면 undefined, 있으면 null 또는 객체) */
const flagged = (v: unknown) => v !== undefined && v !== null && v !== false;

export interface PersonMetrics {
  id: string;
  name: string;
  plan: string;
  /** 평가 대상 진료 수(기한이 지났고 앱도 잡지 않은 것은 뺀다) */
  rows: number;
  /** 앱이 '받을 돈'으로 센 건 */
  appOpen: number;
  tp: number;
  fp: number;
  /** 앱이 찾았지만 받을 돈이 아니라고 건너뜀 (정답은 받을 돈) */
  fn: number;
  /** 앱이 아예 찾지 못함 (정답은 받을 돈) */
  notFound: number;
  precision: number | null;
  recall: number | null;
  /** 앱이 '받을 돈'으로 센 건 가운데 어림 범위가 정답을 담은 건 */
  inRange: number;
  sumTrue: number;
  sumLow: number;
  sumHigh: number;
  sumInRange: boolean;
  /** 범위 밖이면 (가까운 범위 끝 − 정답) / 정답. 범위 안이면 0 */
  sumError: number | null;
  /** 6차 A02 의 합계 두 겹(Summary.sure·maybe)이 있으면: sure ≤ 정답 ≤ sure + maybe 인가 */
  layered: { sure: number; maybe: number; inRange: boolean } | null;
  ndcg5: number | null;
  /** 같은 사람의 위험도 점수 순(점수 내림차순·기한 오름차순)으로 다시 잰 NDCG@5 — 목록 순서가 위험도 순인지 대조용 */
  ndcg5ByRisk: number | null;
  top3Zero: number;
  top3Money: number;
  ideal3Money: number;
  /** 6차 A08: 청구공백 점수 v2(priorityOf) 순으로 다시 세운 NDCG@5·위 3건 0원 — 본체 신호 그대로 / A02 대용 신호를 넣고 */
  ndcg5Prio?: number | null;
  ndcg5PrioA02?: number | null;
  top3ZeroPrio?: number;
  top3ZeroPrioA02?: number;
  /** 정답 0원인데 앱이 '받을 돈'으로 센 건에 요구한 서류 수 (CaseView.missing) / 그 가운데 수수료 서류 */
  zeroDocs: number;
  zeroFeeDocs: number;
  /** 같은 것, 6차 A02 신호가 붙은 건만 */
  zeroDocsFlagged: number;
  zeroFeeDocsFlagged: number;
  /** A02 신호: 정답 0원 건 가운데 신호 / 정답 받을 돈 건 가운데 신호(잘못 표시). 필드가 없으면 null */
  flagZero: number | null;
  flagGap: number | null;
  /** 앱이 '받을 돈'으로 센 정답 0원 건의 사유별 수 (정답 쪽 SkipReason) */
  fpReasons: Record<string, number>;
  /** 놓친 건(정답은 받을 돈)의 까닭별 수: unfindable(현금 + 실손24 조회 불가 — 설계상 찾을 수 없음) · not_found(찾을 수 있었는데 못 찾음) · skip:<앱의 건너뛴 사유> */
  missReasons: Record<string, number>;
  /** 설계상 찾을 수 없는 건(unfindable)을 뺀 재현율 */
  recallFindable: number | null;
  orphans: number;
}

export interface TotalMetrics extends Omit<PersonMetrics, "id" | "name" | "plan" | "sumInRange" | "sumError" | "layered" | "ndcg5" | "ndcg5ByRisk" | "ndcg5Prio" | "ndcg5PrioA02"> {
  /** 6차 A08: 점수 v2 순 NDCG@5 의 인물 평균과, 위 3건 안 0원 건이 가장 많은 사람의 수 */
  ndcg5Prio?: number | null;
  ndcg5PrioA02?: number | null;
  maxTop3ZeroPrio?: number;
  maxTop3ZeroPrioA02?: number;
  persons: number;
  /** 인물 합계가 범위 안인 사람 수 */
  personsSumInRange: number;
  /** 두 겹 합계(A02)로 범위 안인 사람 수 (필드가 없으면 null) */
  personsLayeredInRange: number | null;
  /** 인물별 |합계 오차|의 평균 (범위 안이면 0) */
  meanAbsSumError: number;
  /** 인물별 NDCG@5 의 평균 (받을 돈 건이 없는 사람은 뺀다) */
  ndcg5: number | null;
  ndcg5ByRisk: number | null;
  ndcgPersons: number;
  /** 건별 범위 포함률 = inRange / appOpen */
  rangeRate: number | null;
}

const dcg = (gains: number[]) => gains.reduce((s, g, i) => s + g / Math.log2(i + 2), 0);

function ndcgAt(k: number, ordered: TruthRow[]): number | null {
  const ideal = [...ordered].sort((a, b) => b.amount - a.amount);
  const idcg = dcg(ideal.slice(0, k).map((r) => r.amount));
  if (idcg <= 0) return null;
  return dcg(ordered.slice(0, k).map((r) => r.amount)) / idcg;
}

export function personMetrics(p: { id: string; name: string; plan: string }, rows: TruthRow[], orphans: number,
  summary: { sure?: unknown; maybe?: unknown } | null): PersonMetrics {
  let tp = 0, fp = 0, fn = 0, notFound = 0, inRange = 0, appOpen = 0, n = 0;
  let sumTrue = 0, sumLow = 0, sumHigh = 0;
  let zeroDocs = 0, zeroFeeDocs = 0, zeroDocsFlagged = 0, zeroFeeDocsFlagged = 0;
  let flagZero = 0, flagGap = 0, hasFlagField = false;
  const fpReasons: Record<string, number> = {};
  const missReasons: Record<string, number> = {};
  const miss = (k: string) => { missReasons[k] = (missReasons[k] ?? 0) + 1; };
  for (const r of rows) {
    if (!r.app && r.truth !== "gap") { if (r.truth !== "expired") n++; continue; }
    n++;
    const truePos = r.truth === "gap";
    if (!r.app) { notFound++; miss(r.findable ? "not_found" : "unfindable"); continue; }
    if (r.app.mayNotPay !== undefined) hasFlagField = true;
    const appPos = r.app.open;
    if (truePos && appPos) tp++;
    else if (!truePos && appPos) {
      fp++;
      const why = r.truth === "zero" ? r.truthSkip ?? "zero" : r.truth;
      fpReasons[why] = (fpReasons[why] ?? 0) + 1;
      const docs = r.app.missing.length, fee = r.app.missing.filter(isFeeDoc).length;
      zeroDocs += docs; zeroFeeDocs += fee;
      if (flagged(r.app.mayNotPay)) { zeroDocsFlagged += docs; zeroFeeDocsFlagged += fee; }
    } else if (truePos && !appPos) { fn++; miss(`skip:${r.app.skip ?? r.app.stage}`); }
    if (appPos) {
      appOpen++;
      sumTrue += r.amount; sumLow += r.app.low; sumHigh += r.app.high;
      if (r.amount >= r.app.low && r.amount <= r.app.high) inRange++;
      if (flagged(r.app.mayNotPay)) { if (truePos) flagGap++; else flagZero++; }
    }
  }
  const sumInRange = sumTrue >= sumLow && sumTrue <= sumHigh;
  const sumError = sumTrue > 0 ? (sumInRange ? 0 : ((sumTrue < sumLow ? sumLow : sumHigh) - sumTrue) / sumTrue) : null;
  const sure = typeof summary?.sure === "number" ? summary.sure : null;
  const maybe = typeof summary?.maybe === "number" ? summary.maybe : null;
  const layered = sure !== null && maybe !== null ? { sure, maybe, inRange: sumTrue >= sure && sumTrue <= sure + maybe } : null;

  const open = rows.filter((r) => r.app?.open);
  const byList = [...open].sort((a, b) => (a.app!.rank ?? 1e9) - (b.app!.rank ?? 1e9));
  const byRisk = [...open].sort((a, b) => (b.app!.risk ?? 0) - (a.app!.risk ?? 0) || a.app!.deadline.localeCompare(b.app!.deadline));
  const top3 = byList.slice(0, 3);
  const ideal3 = [...open].sort((a, b) => b.amount - a.amount).slice(0, 3);
  // 6차 A08 — 점수 v2 순 (같으면 기한이 가까운 순)
  const byPrio = (k: "prio" | "prioA02") => [...open].sort((a, b) => b.app![k] - a.app![k] || a.app!.deadline.localeCompare(b.app!.deadline));
  const prio = byPrio("prio"), prioA02 = byPrio("prioA02");
  return {
    ...p, rows: n, appOpen, tp, fp, fn, notFound,
    precision: tp + fp ? tp / (tp + fp) : null, recall: tp + fn + notFound ? tp / (tp + fn + notFound) : null,
    inRange, sumTrue, sumLow, sumHigh, sumInRange, sumError, layered,
    ndcg5: ndcgAt(5, byList), ndcg5ByRisk: ndcgAt(5, byRisk),
    top3Zero: top3.filter((r) => r.amount === 0).length, top3Money: top3.reduce((s, r) => s + r.amount, 0), ideal3Money: ideal3.reduce((s, r) => s + r.amount, 0),
    ndcg5Prio: ndcgAt(5, prio), ndcg5PrioA02: ndcgAt(5, prioA02),
    top3ZeroPrio: prio.slice(0, 3).filter((r) => r.amount === 0).length, top3ZeroPrioA02: prioA02.slice(0, 3).filter((r) => r.amount === 0).length,
    zeroDocs, zeroFeeDocs, zeroDocsFlagged, zeroFeeDocsFlagged,
    flagZero: hasFlagField ? flagZero : null, flagGap: hasFlagField ? flagGap : null,
    fpReasons, missReasons, recallFindable: recallFindableOf(tp, fn, notFound, missReasons), orphans,
  };
}

const recallFindableOf = (tp: number, fn: number, notFound: number, miss: Record<string, number>) => {
  const d = tp + fn + notFound - (miss.unfindable ?? 0);
  return d ? tp / d : null;
};

export function totalMetrics(ps: PersonMetrics[]): TotalMetrics {
  const sum = (k: keyof PersonMetrics) => ps.reduce((s, p) => s + ((p[k] as number | null) ?? 0), 0);
  const tp = sum("tp"), fp = sum("fp"), fn = sum("fn"), notFound = sum("notFound"), appOpen = sum("appOpen");
  const nd = ps.filter((p) => p.ndcg5 !== null);
  const ndr = ps.filter((p) => p.ndcg5ByRisk !== null);
  const fpReasons: Record<string, number> = {};
  for (const p of ps) for (const [k, v] of Object.entries(p.fpReasons)) fpReasons[k] = (fpReasons[k] ?? 0) + v;
  const missReasons: Record<string, number> = {};
  for (const p of ps) for (const [k, v] of Object.entries(p.missReasons)) missReasons[k] = (missReasons[k] ?? 0) + v;
  const avg = (k: "ndcg5Prio" | "ndcg5PrioA02") => { const xs = ps.filter((p) => typeof p[k] === "number"); return xs.length ? xs.reduce((s, p) => s + (p[k] as number), 0) / xs.length : null; };
  const flagSeen = ps.some((p) => p.flagZero !== null);
  const layeredSeen = ps.some((p) => p.layered !== null);
  return {
    persons: ps.length, rows: sum("rows"), appOpen, tp, fp, fn, notFound,
    precision: tp + fp ? tp / (tp + fp) : null, recall: tp + fn + notFound ? tp / (tp + fn + notFound) : null,
    inRange: sum("inRange"), rangeRate: appOpen ? sum("inRange") / appOpen : null,
    sumTrue: sum("sumTrue"), sumLow: sum("sumLow"), sumHigh: sum("sumHigh"),
    personsSumInRange: ps.filter((p) => p.sumInRange).length,
    personsLayeredInRange: layeredSeen ? ps.filter((p) => p.layered?.inRange).length : null,
    meanAbsSumError: ps.length ? ps.reduce((s, p) => s + Math.abs(p.sumError ?? 0), 0) / ps.length : 0,
    ndcg5: nd.length ? nd.reduce((s, p) => s + p.ndcg5!, 0) / nd.length : null,
    ndcg5ByRisk: ndr.length ? ndr.reduce((s, p) => s + p.ndcg5ByRisk!, 0) / ndr.length : null,
    ndcgPersons: nd.length,
    top3Zero: sum("top3Zero"), top3Money: sum("top3Money"), ideal3Money: sum("ideal3Money"),
    ndcg5Prio: avg("ndcg5Prio"), ndcg5PrioA02: avg("ndcg5PrioA02"),
    top3ZeroPrio: sum("top3ZeroPrio"), top3ZeroPrioA02: sum("top3ZeroPrioA02"),
    maxTop3ZeroPrio: Math.max(0, ...ps.map((p) => p.top3ZeroPrio ?? 0)), maxTop3ZeroPrioA02: Math.max(0, ...ps.map((p) => p.top3ZeroPrioA02 ?? 0)),
    zeroDocs: sum("zeroDocs"), zeroFeeDocs: sum("zeroFeeDocs"), zeroDocsFlagged: sum("zeroDocsFlagged"), zeroFeeDocsFlagged: sum("zeroFeeDocsFlagged"),
    flagZero: flagSeen ? sum("flagZero") : null, flagGap: flagSeen ? sum("flagGap") : null,
    fpReasons, missReasons, recallFindable: recallFindableOf(tp, fn, notFound, missReasons), orphans: sum("orphans"),
  };
}

/** 보류 묶음과 조정 묶음의 건 겹침 — 같은 병원 · 같은 항목(코드×횟수×일수) · 같은 낸 돈 */
export function overlapOf(hold: TruthRow[], tuneSigs: Set<string>, tunePaid: Set<string>) {
  const evalRows = hold.filter((r) => r.app?.open || r.truth === "gap");
  const strict = evalRows.filter((r) => tuneSigs.has(r.sig)).length;
  const loose = evalRows.filter((r) => tunePaid.has(`${r.hospital}|${r.paid}`)).length;
  const live = hold.filter((r) => r.truth !== "expired" && r.truth !== "claimed");
  const liveStrict = live.filter((r) => tuneSigs.has(r.sig)).length;
  return {
    /** 평가 대상 건(앱이 받을 돈으로 셌거나 정답이 받을 돈) 가운데 조정 묶음과 같은 병원·항목·낸 돈인 건 */
    evalRows: evalRows.length, strict, strictRate: evalRows.length ? strict / evalRows.length : 0,
    /** 같은 병원·같은 낸 돈이기만 한 건 (항목은 안 봄 — 더 느슨한 겹침) */
    loose, looseRate: evalRows.length ? loose / evalRows.length : 0,
    /** 미청구·기한 안인 진료 전부로 잰 엄격한 겹침 */
    liveRows: live.length, liveStrict, liveStrictRate: live.length ? liveStrict / live.length : 0,
  };
}
