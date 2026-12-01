/**
 * 청구서에 함께 담을 수 있는가 — 건의 단계 문제, 같은 진료 두 번, 실손24 로 지금 보낼 수 없을 때의 종이 경로 요건, 같은 날 짝 건 함께 넣기.
 *
 * draftClaim(청구서 만들기)과 건 보기(view.ts — CaseView.waitMate)가 같은 판단을 쓰게 한 곳에 둔다 (6차 LOGIC-b — 5차 남은 한계:
 * '혼자 보내면 0원인데 짝 건을 지금 함께 담을 수 없는 건'을 화면이 '바로 보낼 수 있어요'로 세던 것. 판단이 두 곳에 있으면 어긋난다).
 * 여기서는 읽기만 한다.
 */
import { rangeIs } from "../format";
import { getHospital } from "../hospital";
import { blockReason, MAX_VISITS_PER_TRANSMISSION } from "../silson24";
import type { S24Block } from "../types";
import { ALONE_ZERO_TEXT, docNeeds, estimateIfClaimed, isDead, normName, sharesDeductible, type Board, type DocNeeds } from "./board";
import type { CaseRow, DocRow } from "./store";

export const caseName = (c: Pick<CaseRow, "hospitalName" | "date">) => `${c.hospitalName} ${c.date} 진료`;

/** 청구서에 담을 수 없는 단계면 그 까닭 (담을 수 있으면 null) */
export function stageProblem(c: CaseRow): string | null {
  if (c.stage === "ready") return null;
  if (c.stage === "found") return c.route === "s24" ? null : `${caseName(c)}는 서류를 먼저 올려야 해요.`;
  if (c.stage === "review" || c.stage === "reading") return `${caseName(c)}에 확인이 필요한 서류가 있어요. 먼저 확인해 주세요.`;
  if (c.stage === "drafted") return `${caseName(c)}는 이미 다른 청구서에 담겨 있어요.`;
  if (c.stage === "claimed") return `${caseName(c)}는 이미 청구했어요.`;
  return `${caseName(c)}는 청구 대상이 아니에요.`;
}

/**
 * 같은 진료가 다른 건으로 이미 청구서에 담겼거나 청구됐는가 (v3 검토 flow-1 — 같은 진료가 두 번 접수됐다).
 * 같은 병원 기록(visitId)이거나, 병원 기록이 다르다고 확인되지 않은 채 병원 이름 + 진료 종료일 + 낸 돈이 같으면 같은 진료로 본다.
 */
export function sameVisit(a: CaseRow, b: CaseRow): boolean {
  if (a.visitId && b.visitId) return a.visitId === b.visitId;
  // 서로 다른 카드 결제로 찾은 건은 다른 진료다
  if (a.cardPaymentId && b.cardPaymentId && a.cardPaymentId !== b.cardPaymentId) return false;
  const paidOf = (c: CaseRow) => [c.paid, c.foundPaid ?? null].filter((x): x is number => x !== null);
  return normName(a.hospitalName) === normName(b.hospitalName) && a.endDate === b.endDate
    && paidOf(a).some((x) => paidOf(b).includes(x));
}
export function duplicateProblem(c: CaseRow, all: readonly CaseRow[], picked: ReadonlySet<string>): string | null {
  const twin = all.find((o) => o.id !== c.id && sameVisit(c, o)
    && (o.stage === "drafted" || o.stage === "claimed" || (o.stage === "skipped" && o.skipReason === "claimed") || picked.has(o.id)));
  if (!twin) return null;
  return picked.has(twin.id)
    ? `${caseName(c)}가 두 번 골라졌어요. 같은 진료는 한 번만 청구할 수 있어요.`
    : `${caseName(c)}는 이미 다른 청구서에 담겨 있거나 청구한 진료예요. 같은 진료는 한 번만 청구할 수 있어요.`;
}

/**
 * 실손24 경로 건을 지금 실손24 로 보낼 수 없을 때(병원 연계가 풀림·준비 중·응답 없음)의 판단.
 * 찾을 때는 보낼 수 있었어도 그 뒤에 병원 사정이 바뀔 수 있다. 그때는 종이 경로와 같은 서류 요건(paperNeeds)을
 * 올린 사진으로 채우면 사진으로 낸다 (v3 검토 flow-3·flow-4 — 전에는 경로가 s24 로 남아 영원히 보낼 수 없었다).
 *   permanent: 병원이 다시 응답하기를 기다려도 풀리지 않는 사유 (응답 없음만 아니다)
 *   paperReady: 올린 서류만으로 요건이 채워졌다 — 보낼 때 종이 경로로 바꿔 낸다
 * 실손24 로 보낼 수 있으면(또는 종이 경로 건이면) null.
 */
export interface S24Fallback {
  block: S24Block;
  permanent: boolean;
  paperNeeds: DocNeeds;
  paperReady: boolean;
}
export function s24Fallback(
  c: CaseRow, cases: readonly CaseRow[], docs: readonly DocRow[], together?: ReadonlySet<string>,
): S24Fallback | null {
  if (c.route !== "s24") return null;
  const h = c.hospitalId ? getHospital(c.hospitalId) : undefined;
  const block: S24Block | null = h ? blockReason(h, c.date) : "NOT_LINKED";
  if (!block) return null;
  const paperNeeds = docNeeds({ ...c, route: "paper" }, cases, docs, together);
  return { block, permanent: block !== "HOSPITAL_OFFLINE", paperNeeds, paperReady: paperNeeds.missing.length === 0 };
}

/** 이 건을 together(한 청구서에 담는 건들)와 함께 낼 때 아직 모자란 서류 — 실손24 로 지금 보낼 수 없으면 종이 경로의 요건으로 본다 */
export function neededFor(c: CaseRow, b: Pick<Board, "cases" | "docs">, together: ReadonlySet<string>) {
  const fb = s24Fallback(c, b.cases, b.docs, together);
  return (fb && (fb.permanent || fb.paperReady) ? fb.paperNeeds : docNeeds(c, b.cases, b.docs, together)).missing;
}

/**
 * 같은 날 공제를 함께 나누는 짝 건 가운데 지금 청구서에 함께 담을 수 있는 것을 picked 에 더한다 (draftClaim 의 기본 동작 — v3 3차 R3-3,
 * 5차 L5-2·L5-3). picked·pickedIds 를 그 자리에서 늘리고, 더한 건 → 그 건을 부른 건의 표를 돌려준다.
 * 담을 수 없는 짝: 이미 끝난 건 · 공제를 함께 나누지 않음 · 청구서에 담을 수 없는 단계(서류 먼저·확인 필요·다른 청구서) · 같은 진료 두 번 ·
 * 계약이 다름 · 실손24 한 번에 보낼 건수를 넘김 · 서류가 모자람.
 */
export function addPartners(b: Board, picked: CaseRow[], pickedIds: Set<string>): Map<string, string> {
  const added = new Map<string, string>();
  const s24Count = () => picked.filter((c) => c.route === "s24" && c.visitId).length;
  for (const c of [...picked]) {
    if (!c.groupKey) continue;
    const policyOfC = b.est.get(c.id)?.policyId;
    for (const m of b.cases) {
      if (m.id === c.id || m.groupKey !== c.groupKey || pickedIds.has(m.id) || isDead(m) || !sharesDeductible(c, m, b.policies)) continue;
      // (6차 검증 ADV-02) 중복 의심 건(같은 진료로 보이는 짝 가운데 받을 돈에 세지 않는 쪽)은 짝으로 저절로 넣지 않는다 — draftClaim 이 빼고 담는 건이다
      const odd = b.anomalies.get(m.id);
      if (odd && !odd.inTotal) continue;
      if (stageProblem(m) || duplicateProblem(m, b.cases, pickedIds)) continue;
      if (b.est.get(m.id)?.policyId !== policyOfC) continue;
      // 실손24 로 한 번에 보낼 수 있는 건수를 넘기면 넣지 않는다 (따로 보낸다는 경고가 남는다)
      if (m.route === "s24" && m.visitId && s24Count() >= MAX_VISITS_PER_TRANSMISSION) continue;
      if (neededFor(m, b, new Set([...pickedIds, m.id])).length) continue;
      picked.push(m);
      pickedIds.add(m.id);
      added.set(m.id, c.id);
    }
  }
  return added;
}

const labelsOf = (list: readonly { label: string }[]) => [...new Set(list.map((r) => r.label))].join(", ");

/**
 * (6차 — 5차 남은 한계) 이 건만으로는 청구서를 만들 수 없는 까닭: 이 건만 보내면 공제를 따로 빼서 0원인데, 같은 날 짝 건을 지금 함께 담을 수 없다
 * (짝 건의 서류가 모자람 · 확인할 곳이 있음 · 다른 청구서에 담김 등). draftClaim 은 이런 건만 고른 청구서를 만들지 않는다(409).
 *   text  화면에 그대로 쓰는 말 — '같은 날 … 건과 한 청구서로 함께 보내야 해요. 함께 보내면 …. 이 건만 보내면 …0원이에요(모의 규칙 …). 짝 건의 사정'
 *   why   짝 건의 사정만 ('… 건에 … 이(가) 더 필요해요 — 그 서류를 갖추면 함께 담을 수 있어요.') — 건 설명(explain) 끝에 붙인다
 * 짝 건을 저절로 함께 담아 받을 돈이 생기면(또는 혼자서도 받을 돈이 있으면) null.
 * 부르는 쪽(view)이 '이 건 자신은 서류를 다 갖췄고(nextAction send) 혼자 보내면 0원'인 건에만 부른다.
 */
export function waitMateOf(b: Board, c: CaseRow): { text: string; why: string } | null {
  const picked = [c];
  const pickedIds = new Set([c.id]);
  if (addPartners(b, picked, pickedIds).size) {
    const scoped = estimateIfClaimed(b, pickedIds, "(wait-mate)");
    if (picked.some((m) => (scoped.get(m.id)?.estimate.high ?? 0) > 0 || scoped.get(m.id)?.reason === "held")) return null;
  }
  const mates = (b.est.get(c.id)?.togetherIds ?? [])
    .map((id) => b.cases.find((m) => m.id === id))
    .filter((m): m is CaseRow => !!m && !pickedIds.has(m.id));
  if (!mates.length) return null;
  // (6차 A12) 짝이 작성 중인 청구서(보내는 중이 아닌 것) 하나에 있으면, 이 건을 고를 때 draftClaim 이 그 청구서에 더해 준다 — 기다릴 것이 없다
  const drafts = new Set(mates.filter((m) => m.stage === "drafted" && !!m.claimId).map((m) => m.claimId!));
  if (drafts.size === 1 && b.claims.some((r) => drafts.has(r.id) && r.state === "draft")) return null;
  const names = [...new Set(mates.map((m) => m.hospitalName))].join("·");
  const tog = b.est.get(c.id)?.estimate;
  const withThem = tog && tog.high > 0 ? ` 함께 보내면 이 건은 ${rangeIs(tog.low, tog.high)}.` : "";
  const why = mates.map((m) => {
    if (m.stage === "drafted") return `${m.hospitalName} 건이 다른 청구서에 담겨 있어요 — 그 청구서를 열어 함께 담거나 지운 뒤 두 건을 한 청구서에 함께 담아 주세요.`;
    if (m.stage === "review" || m.stage === "reading") return `${m.hospitalName} 건의 서류에 먼저 확인할 곳이 있어요 — 확인하면 함께 담을 수 있어요.`;
    const need = neededFor(m, b, new Set([c.id, m.id]));
    if (need.length) return `${m.hospitalName} 건에 ${labelsOf(need)}이(가) 더 필요해요 — 그 서류를 갖추면 함께 담을 수 있어요.`;
    return `${m.hospitalName} 건을 지금은 이 청구서에 함께 담을 수 없어요.`;
  });
  const reasons = [...new Set(why)].join(" ");
  return { text: `같은 날 ${names} 건과 한 청구서로 함께 보내야 해요.${withThem} ${ALONE_ZERO_TEXT} ${reasons}`, why: reasons };
}
