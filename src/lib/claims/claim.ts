/**
 * 청구서 — 작성(draftClaim) · 본인 전송(sendClaim) · 지우기(discardDraft) · 청구 내역(claimsOf).
 *
 * 실손24 의 '나의부모/제3자 청구'와 같은 원칙을 지킨다: 가족은 청구서를 작성해 줄 수 있을 뿐, 마지막 보내기는
 * 언제나 계약자 본인이 하고, 보험금은 본인 명의 계좌로만 간다.
 *
 * 실손24 경로의 서류는 본인이 보내는 순간에야 병원에서 우체국보험으로 간다. 그래서 보낸 뒤에 받은 서류를 읽어(백그라운드 작업)
 * 금액을 확정하고, 그 결과를 접수 건에 '서류 검토 결과'로 붙인다. 화면은 기다리지 않고 진행 상황(읽은 장수/전체)만 본다.
 */
import { createHash } from "node:crypto";
import { AppError, audit, getUser, helpersOf, notify, type Ctx } from "../core";
import { demoNow, today, tx } from "../db";
import { josa, koDate, won } from "../format";
import { ONLINE_CLAIM_LIMIT, STAGE_LABELS, attachReview, getClaim as insurerClaim, receiveClaim, type ClaimReview } from "../insurer";
import { recordClaim } from "../mydata";
import { assessDoc, readDocument } from "../ocr";
import { deadlineOf, isExpired, type DocRequirementId, type PremiumNotice } from "../rules";
import { FAILURE_LABELS, MAX_VISITS_PER_TRANSMISSION, transmit, type ReceivedDoc, type TransmitFailure } from "../silson24";
import { DOC_LABEL, type Claim, type ClaimStatus, type DocRoute, type FieldKey, type User, type VisitKind } from "../types";
import { applyDocs, docNeeds, isLive, loadBoard, normName, refreshStages, strField, zeroText, type Board } from "./board";
import {
  bumpReviewDone, casesOfUser, claimsAwaitingReview, deleteClaim, docsOfClaim, docsOfUser, getClaimRow, getDocImage, insertClaim, insertDoc,
  setDraftCases, updateCase, updateClaim, updateDoc, type CaseEstSnap, type CaseRow, type ClaimRow, type DocRow, type ReviewState,
} from "./store";
import { premiumNotice, rangeText, s24Fallback } from "./view";

// ───────────────────────── 보기 ─────────────────────────

export interface ClaimCaseView {
  id: string;
  hospitalName: string;
  date: string;
  endDate: string;
  kind: VisitKind;
  route: DocRoute;
  paid: number;
  /** 이 건의 예상 보험금. 실손24 로 보낼 건은 서류 검토가 끝나기 전까지 범위다 */
  estimate: CaseEstSnap;
}

export interface ClaimView extends Claim {
  /** 우체국보험의 처리 단계. 아직 보내지 않은 청구서면 null */
  status: ClaimStatus | null;
  /** "본인 보내기 대기" / "접수" / "심사 중" / "지급 완료" */
  statusLabel: string;
  /** 작성은 됐고 본인의 '보내기'를 기다리는 중인가 */
  waitingForOwner: boolean;
  draftedByName: string;
  /** 가족이 작성했는가 */
  draftedByOther: boolean;
  sentByName: string | null;
  /** 예상 금액의 범위. estExact 면 estLow = estHigh = estAmount */
  estLow: number;
  estHigh: number;
  estExact: boolean;
  cases: ClaimCaseView[];
  /** 실손24 로 병원이 보내는 건 수 / 올린 서류로 내는 건 수 */
  s24Cases: number;
  paperCases: number;
  /** 전송받은 서류의 검토 — 접수 뒤 백그라운드에서 한 장씩 읽는다 */
  review: {
    /** none 대상 없음 / queued 대기 / running 읽는 중 / done 끝 / partial 일부만 확정 / failed 실패 */
    state: ReviewState;
    /** 읽을 서류 장수와 읽은 장수 */
    total: number;
    done: number;
    error: string | null;
    /** 접수 건에 붙인 서류 검토 결과 (아직이면 null) */
    result: ClaimReview | null;
  };
  /** 지급 완료일 때의 지급액 (그 전에는 null) */
  paidAmount: number | null;
  /** 실제 절차라면 지급될 기한 (접수 후 3영업일). 보내기 전이면 null */
  payDue: string | null;
  /** 지난번 보내기에 실패한 사유 (없으면 null) */
  lastError: string | null;
  /** 4세대 비급여 보험료 차등제 안내 (해당 없으면 null) */
  premium: PremiumNotice | null;
}

const nameOf = (id: string | null) => (id ? getUser(id)?.name ?? "알 수 없음" : null);

function toView(b: Board, r: ClaimRow, now: Date): ClaimView {
  const byId = new Map(b.cases.map((c) => [c.id, c]));
  const cases: ClaimCaseView[] = r.caseIds.flatMap((id) => {
    const c = byId.get(id);
    if (!c) return [];
    const live = b.est.get(id)?.estimate;
    const estimate = r.caseEst[id] ?? { amount: live?.amount ?? 0, low: live?.low ?? 0, high: live?.high ?? 0, exact: live?.exact ?? false };
    return [{ id, hospitalName: c.hospitalName, date: c.date, endDate: c.endDate, kind: c.kind, route: c.route, paid: c.paid, estimate }];
  });
  const received = r.state === "sent" && r.receiptNo ? insurerClaim(r.receiptNo, now) : undefined;
  const status = received?.status ?? null;
  const { estLow, estHigh, estExact, caseEst: _caseEst, reviewState, reviewTotal, reviewDone, reviewError, lastError, lastErrorAt: _at, ...claim } = r;
  return {
    ...claim,
    status,
    statusLabel: status ? STAGE_LABELS[status].label : "본인 보내기 대기",
    waitingForOwner: r.state === "draft",
    draftedByName: nameOf(r.draftedBy)!,
    draftedByOther: r.draftedBy !== r.userId,
    sentByName: nameOf(r.sentBy),
    estLow, estHigh, estExact,
    cases,
    s24Cases: cases.filter((c) => c.route === "s24").length,
    paperCases: cases.filter((c) => c.route === "paper").length,
    review: { state: reviewState, total: reviewTotal, done: reviewDone, error: reviewError, result: received?.review ?? null },
    paidAmount: received?.paidAmount ?? null,
    payDue: received?.payDue ?? null,
    lastError,
    premium: r.state === "draft" ? premiumNotice(b, r.caseIds) : null,
  };
}

function viewOf(user: User, claimId: string): ClaimView {
  const b = loadBoard(user);
  const r = b.claims.find((c) => c.id === claimId);
  if (!r) throw new AppError("그 청구서를 찾지 못했어요.", 404);
  return toView(b, r, new Date());
}

/**
 * 그 사람의 청구서 전부: 작성 중(본인 보내기 대기)인 것과 보낸 것, 최근 것부터.
 * 보낸 청구가 지급 완료가 되면 한 번만 본인과 가족에게 알린다. 서버가 다시 떠서 멈춘 서류 검토가 있으면 이어서 읽는다.
 */
export function claimsOf(userId: string): ClaimView[] {
  const user = getUser(userId);
  if (!user) return [];
  resumeReviews(user.id);
  const b = loadBoard(user);
  const now = new Date();
  return b.claims.map((r) => {
    const v = toView(b, r, now);
    // 지급 알림은 한 번만, 서류 검토 결과의 지급액으로 보낸다. 우체국보험은 실손24 서류를 다 읽은 검토 결과가 붙기 전에는
    // '심사 중'에 머문다(insurer). 그래도 이쪽에서 검토가 아직 도는 중이면 어림 금액이 나가지 않게 기다린다 (v3 검토 money-4·flow-2)
    const reviewing = r.reviewState === "queued" || r.reviewState === "running";
    if (v.status === "paid" && !r.paidNotified && v.paidAmount !== null && !reviewing) {
      updateClaim(r.id, { paidNotified: 1 });
      v.paidNotified = 1;
      const amount = v.paidAmount;
      const where = v.cases.length > 1 ? `${v.cases[0].hospitalName} 등 ${v.cases.length}건` : v.cases[0]?.hospitalName ?? "청구하신 진료";
      notify(user.id, "paid", `보험금 ${josa(won(amount), "이/가")} 들어왔어요`, `${where}의 보험금이 ${r.account} 계좌로 지급됐어요. 모의 심사라 실제 지급은 아니에요.`, "/claims");
      for (const h of helpersOf(user.id)) {
        notify(h.delegateId, "paid", `${user.name} 님의 보험금이 지급됐어요`, `${where}, ${josa(won(amount), "이/가")} 본인 계좌로 들어갔어요. 모의 심사라 실제 지급은 아니에요.`, "/family");
      }
    }
    return v;
  });
}

/** 청구서 하나. 지금 보고 있는 사람(ctx.subject)의 청구서가 아니면 404 */
export function claimView(ctx: Ctx, claimId: string): ClaimView {
  return viewOf(ctx.subject, String(claimId ?? ""));
}

// ───────────────────────── 작성 ─────────────────────────

export interface MissingDocs {
  caseId: string;
  hospitalName: string;
  date: string;
  kind: VisitKind;
  docs: { id: DocRequirementId; label: string; why: string; paperOnly: boolean }[];
}

/** 서류가 모자라 청구서를 만들 수 없을 때 (409). missing 에 어느 진료에 어떤 서류가 모자란지 담긴다 */
export class MissingDocsError extends AppError {
  constructor(message: string, public missing: MissingDocs[]) {
    super(message, 409);
  }
}

const KIND_LABEL: Record<VisitKind, string> = { outpatient: "통원", inpatient: "입원", pharmacy: "약국" };
const caseName = (c: Pick<CaseRow, "hospitalName" | "date">) => `${c.hospitalName} ${c.date} 진료`;

function stageProblem(c: CaseRow): string | null {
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
function sameVisit(a: CaseRow, b: CaseRow): boolean {
  if (a.visitId && b.visitId) return a.visitId === b.visitId;
  // 서로 다른 카드 결제로 찾은 건은 다른 진료다
  if (a.cardPaymentId && b.cardPaymentId && a.cardPaymentId !== b.cardPaymentId) return false;
  const paidOf = (c: CaseRow) => [c.paid, c.foundPaid ?? null].filter((x): x is number => x !== null);
  return normName(a.hospitalName) === normName(b.hospitalName) && a.endDate === b.endDate
    && paidOf(a).some((x) => paidOf(b).includes(x));
}
function duplicateProblem(c: CaseRow, all: readonly CaseRow[], picked: ReadonlySet<string>): string | null {
  const twin = all.find((o) => o.id !== c.id && sameVisit(c, o)
    && (o.stage === "drafted" || o.stage === "claimed" || (o.stage === "skipped" && o.skipReason === "claimed") || picked.has(o.id)));
  if (!twin) return null;
  return picked.has(twin.id)
    ? `${caseName(c)}가 두 번 골라졌어요. 같은 진료는 한 번만 청구할 수 있어요.`
    : `${caseName(c)}는 이미 다른 청구서에 담겨 있거나 청구한 진료예요. 같은 진료는 한 번만 청구할 수 있어요.`;
}

/**
 * 청구서를 만든다 (가족도 '작성까지' 허락받았으면 할 수 있다). 건은 "drafted" 가 되고 본인의 '보내기'를 기다린다.
 *   403 작성 권한 없음 · 400 고른 건이 없음 · 404 본인(subject)의 건이 아님 · 409 청구할 수 없는 단계
 *   409 MissingDocsError 서류가 모자람(.missing 에 목록)
 */
export function draftClaim(ctx: Ctx, caseIds: string[]): ClaimView {
  if (!ctx.canDraft) throw new AppError("내역 확인만 허락받은 상태라 청구서를 만들 수 없어요.", 403);
  if (!Array.isArray(caseIds)) throw new AppError("청구할 진료를 골라 주세요.");
  const ids = [...new Set(caseIds.map((x) => String(x ?? "").trim()).filter(Boolean))];
  if (!ids.length) throw new AppError("청구할 진료를 골라 주세요.");
  const subject = ctx.subject;

  const claimId = tx(() => {
    refreshStages(subject);
    const b = loadBoard(subject);
    const byId = new Map(b.cases.map((c) => [c.id, c]));
    const picked = ids.map((id) => {
      const c = byId.get(id);
      // 남의 건과 없는 건을 구별해 답하지 않는다
      if (!c) throw new AppError("청구할 진료를 찾지 못했어요.", 404);
      return c;
    });
    const pickedIds = new Set(picked.map((c) => c.id));
    for (const c of picked) {
      const problem = stageProblem(c) ?? duplicateProblem(c, b.cases, pickedIds);
      if (problem) throw new AppError(problem, 409);
    }
    if (picked.filter((c) => c.route === "s24" && c.visitId).length > MAX_VISITS_PER_TRANSMISSION) {
      throw new AppError(`실손24로는 한 번에 ${MAX_VISITS_PER_TRANSMISSION}건까지 보낼 수 있어요. 나누어 청구해 주세요.`, 409);
    }

    // 서류: 올린 서류로 내는 건은 필요한 서류가 다 있어야 하고, 실손24 로 보내는 건은 병원이 보내지 않는 추가 서류가 미리 있어야 한다
    const together = new Set(ids);
    // 실손24 로 찾은 건인데 지금은 실손24 로 보낼 수 없으면(병원 연계가 풀림·준비 중 등) 종이 경로의 서류 요건을 본다.
    // 올린 사진으로 요건이 채워지면 사진으로 낸다 (v3 검토 flow-3·flow-4). 응답 없음은 잠깐일 수 있어 사진이 다 있을 때만 바꾼다
    const fallback = new Map(picked.map((c) => [c.id, s24Fallback(c, b.cases, b.docs, together)] as const));
    const missing: MissingDocs[] = picked.flatMap((c) => {
      const fb = fallback.get(c.id);
      const need = (fb && (fb.permanent || fb.paperReady) ? fb.paperNeeds : docNeeds(c, b.cases, b.docs, together)).missing;
      return need.length
        ? [{ caseId: c.id, hospitalName: c.hospitalName, date: c.date, kind: c.kind, docs: need.map(({ id, label, why, paperOnly }) => ({ id, label, why, paperOnly })) }]
        : [];
    });
    if (missing.length) {
      const first = missing[0];
      const text = `서류가 더 필요해요. ${first.hospitalName} ${first.date} ${KIND_LABEL[first.kind]}: ${first.docs.map((d) => d.label).join(", ")}`
        + (missing.length > 1 ? ` (서류가 모자란 진료 ${missing.length}건)` : "");
      throw new MissingDocsError(text, missing);
    }

    const policyIds = new Set(picked.map((c) => b.est.get(c.id)?.policyId ?? null));
    if (policyIds.has(null)) throw new AppError("진료일에 유효한 보험 계약이 없는 진료가 들어 있어요.", 409);
    if (policyIds.size > 1) throw new AppError("계약이 다른 진료는 따로 청구해 주세요.", 409);
    const policyId = [...policyIds][0]!;

    const caseEst: Record<string, CaseEstSnap> = {};
    for (const c of picked) {
      const e = b.est.get(c.id)!.estimate;
      caseEst[c.id] = { amount: e.amount, low: e.low, high: e.high, exact: e.exact };
    }
    const snaps = Object.values(caseEst);
    const estHigh = snaps.reduce((s, e) => s + e.high, 0);
    if (estHigh > ONLINE_CLAIM_LIMIT) throw new AppError("1,000만원이 넘는 청구는 우체국 창구에서 접수해야 해요. 진료를 나누어 청구하거나 창구를 찾아 주세요.", 409);

    const id = `cl_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
    insertClaim({
      id, userId: subject.id, policyId, caseIds: ids, draftedBy: ctx.me.id, account: subject.account,
      estAmount: snaps.reduce((s, e) => s + e.amount, 0), estLow: snaps.reduce((s, e) => s + e.low, 0), estHigh,
      estExact: snaps.every((e) => e.exact), caseEst,
    });
    for (const c of picked) {
      const fb = fallback.get(c.id);
      updateCase(c.id, { stage: "drafted", skipReason: null, claimId: id, ...(fb?.paperReady ? { route: "paper" as const, blocked: fb.block } : {}) });
    }
    const rerouted = picked.filter((c) => fallback.get(c.id)?.paperReady).map((c) => c.id);
    audit(ctx.me.id, subject.id, "claim.draft", `${id} cases=${ids.join(",")}${rerouted.length ? ` paper=${rerouted.join(",")}` : ""}`);
    return id;
  });

  const view = viewOf(subject, claimId);
  if (ctx.me.id !== subject.id) {
    notify(
      subject.id, "claim", `${ctx.me.name} 님이 청구서를 준비했어요`,
      `${view.cases.length}건, 예상 금액은 ${rangeText(view.estLow, view.estHigh)}이에요. 확인하고 보내기만 누르시면 돼요. 보험금은 본인 계좌(${subject.account})로 들어와요.`,
      "/claims",
    );
  }
  return view;
}

/**
 * 작성해 둔 청구서를 지운다 (보낸 청구서는 지울 수 없다 — 409). 담겨 있던 건은 청구서를 만들기 전 단계로 돌아간다.
 * 본인과 작성 권한이 있는 가족이 할 수 있다.
 */
export function discardDraft(ctx: Ctx, claimId: string): { ok: true } {
  const subject = ctx.subject;
  const r = getClaimRow(String(claimId ?? ""), subject.id);
  if (!r) throw new AppError("그 청구서를 찾지 못했어요.", 404);
  if (!ctx.canDraft) throw new AppError("내역 확인만 허락받은 상태라 청구서를 지울 수 없어요.", 403);
  if (r.state !== "draft") throw new AppError("이미 보낸 청구서는 지울 수 없어요.", 409);
  tx(() => {
    const docs = docsOfUser(subject.id);
    for (const c of casesOfUser(subject.id)) {
      if (c.claimId !== r.id) continue;
      // 단계는 서류 상태에 따라 다시 정해진다 (refreshStages)
      updateCase(c.id, { stage: "found", skipReason: null, claimId: null });
      applyDocs({ ...c, stage: "found", claimId: null }, docs);
    }
    deleteClaim(r.id);
    refreshStages(subject);
    audit(ctx.me.id, subject.id, "claim.discard", r.id);
  });
  // 상대방이 모르게 사라지지 않게 알린다
  const other = ctx.me.id === subject.id ? (r.draftedBy !== subject.id ? r.draftedBy : null) : subject.id;
  if (other) notify(other, "claim", "준비해 둔 청구서가 지워졌어요", `${ctx.me.name} 님이 청구서를 지웠어요. 필요하면 다시 만들 수 있어요.`, other === subject.id ? "/claims" : "/family");
  return { ok: true };
}

/**
 * 작성해 둔 청구서에서 몇 건만 뺀다 (예: 병원이 응답하지 않는 진료만 빼고 나머지를 먼저 보내려고).
 * 지우고 다시 만들면 '청구서가 지워졌어요' 알림이 가고 작성한 사람이 바뀌었다 — 청구서와 작성한 사람은 그대로 둔다.
 * 본인과 작성 권한이 있는 가족이 할 수 있다.
 *   404 청구서가 없음 · 403 작성 권한 없음 · 409 이미 보냄 · 400 청구서에 없는 진료 · 409 다 빼면 남는 진료가 없음
 *   409 MissingDocsError 뺀 진료의 처방전에 기대던 건이 있어 서류가 모자람
 */
export function removeFromDraft(ctx: Ctx, claimId: string, caseIds: string[]): ClaimView {
  const subject = ctx.subject;
  const r = getClaimRow(String(claimId ?? ""), subject.id);
  if (!r) throw new AppError("그 청구서를 찾지 못했어요.", 404);
  if (!ctx.canDraft) throw new AppError("내역 확인만 허락받은 상태라 청구서를 고칠 수 없어요.", 403);
  if (r.state !== "draft") throw new AppError("이미 보낸 청구서는 고칠 수 없어요.", 409);
  if (!Array.isArray(caseIds)) throw new AppError("뺄 진료를 골라 주세요.");
  const out = new Set(caseIds.map((x) => String(x ?? "").trim()).filter(Boolean));
  if (!out.size) throw new AppError("뺄 진료를 골라 주세요.");
  if (![...out].every((id) => r.caseIds.includes(id))) throw new AppError("청구서에 없는 진료예요.");
  const rest = r.caseIds.filter((id) => !out.has(id));
  if (!rest.length) throw new AppError("모두 빼면 남는 진료가 없어요. 청구서를 지워 주세요.", 409);

  tx(() => {
    const b = loadBoard(subject);
    const keep = rest.map((id) => b.cases.find((c) => c.id === id)).filter((c): c is CaseRow => !!c);
    // 남는 진료끼리도 서류 요건이 채워지는가 (뺀 진료가 실손24 로 보낼 처방전에 기대던 약국 건 등)
    const together = new Set(rest);
    const missing: MissingDocs[] = keep.flatMap((c) => {
      const fb = s24Fallback(c, b.cases, b.docs, together);
      const need = (fb && (fb.permanent || fb.paperReady) ? fb.paperNeeds : docNeeds(c, b.cases, b.docs, together)).missing;
      return need.length
        ? [{ caseId: c.id, hospitalName: c.hospitalName, date: c.date, kind: c.kind, docs: need.map(({ id, label, why, paperOnly }) => ({ id, label, why, paperOnly })) }]
        : [];
    });
    if (missing.length) {
      const first = missing[0];
      throw new MissingDocsError(
        `그 진료를 빼면 ${first.hospitalName} ${first.date} ${KIND_LABEL[first.kind]}에 서류가 모자라요: ${first.docs.map((d) => d.label).join(", ")}`,
        missing,
      );
    }
    const caseEst: Record<string, CaseEstSnap> = {};
    for (const id of rest) if (r.caseEst[id]) caseEst[id] = r.caseEst[id];
    const snaps = Object.values(caseEst);
    setDraftCases(r.id, rest);
    updateClaim(r.id, {
      caseEst, estAmount: snaps.reduce((t, e) => t + e.amount, 0), estLow: snaps.reduce((t, e) => t + e.low, 0),
      estHigh: snaps.reduce((t, e) => t + e.high, 0), estExact: snaps.every((e) => e.exact),
    });
    const docs = docsOfUser(subject.id);
    for (const c of casesOfUser(subject.id)) {
      if (!out.has(c.id) || c.claimId !== r.id) continue;
      // 단계는 서류 상태에 따라 다시 정해진다 (refreshStages)
      updateCase(c.id, { stage: "found", skipReason: null, claimId: null });
      applyDocs({ ...c, stage: "found", claimId: null }, docs);
    }
    refreshStages(subject);
    audit(ctx.me.id, subject.id, "claim.remove", `${r.id} removed=${[...out].join(",")}`);
  });
  const view = viewOf(subject, r.id);
  // 작성한 사람과 고친 사람이 다르면 서로 알 수 있게
  const other = ctx.me.id === subject.id ? (r.draftedBy !== subject.id ? r.draftedBy : null) : subject.id;
  if (other) {
    notify(
      other, "claim", `${ctx.me.name} 님이 청구서에서 ${out.size}건을 뺐어요`,
      `남은 ${view.cases.length}건, 예상 금액은 ${rangeText(view.estLow, view.estHigh)}이에요. 뺀 진료는 '받을 돈'에 다시 보여요.`,
      other === subject.id ? "/claims" : "/family",
    );
  }
  return view;
}

// ───────────────────────── 전송 ─────────────────────────

export type SendResult =
  | {
    sent: true;
    claim: ClaimView;
    /** 실손24 전송번호 (올린 서류만 낸 청구면 null) */
    transmissionNo: string | null;
    /** 우체국보험 접수번호 */
    receiptNo: string;
    /** 병원에서 전송받아 이제부터 읽을 서류 장수 (진행은 claimsOf 의 review 로 본다) */
    docsToRead: number;
  }
  | {
    sent: false;
    claim: ClaimView;
    /** 보내지 못한 까닭과 다음에 할 일을 쉬운 말로 */
    reason: string;
    failureCode: TransmitFailure | null;
    blocked: { caseId: string | null; hospitalName: string; date: string; reason: TransmitFailure; label: string }[];
  };

function easyFailure(first: { hospitalName: string; date: string; reason: TransmitFailure } | undefined, detail: string | null): string {
  if (!first) return `${detail ?? "서류를 보내지 못했어요"}. 청구서는 그대로 두었어요. 잠시 뒤에 다시 보내 주세요.`;
  const where = `${first.hospitalName} ${first.date} 진료`;
  switch (first.reason) {
    case "HOSPITAL_OFFLINE":
      return `${first.hospitalName}의 전산이 지금 응답하지 않아요(운영시간이 아니거나 점검 중이에요). 아무것도 접수하지 않았고 청구서는 그대로 두었어요. 병원이 문을 연 시간에 다시 보내 주세요.`;
    case "NOT_LINKED": case "LINK_IN_PROGRESS": case "BEFORE_LAUNCH": case "BEFORE_LINK":
      // 사진이 다 있으면 보낼 때 저절로 사진으로 낸다(s24Fallback). 여기 왔다면 올린 사진이 모자란 것이다
      return `${where}: ${FAILURE_LABELS[first.reason]}. 아무것도 접수하지 않았어요. 이 진료는 병원에서 서류를 받아 사진으로 올려야 해요 — 청구서를 지우고 그 진료에 서류 사진을 올린 뒤 다시 만들어 주세요. 사진이 다 있으면 사진으로 보내요.`;
    case "OUT_OF_RANGE":
      return `${where}: 청구 기한(진료 후 3년)이 지나 보낼 수 없어요. 아무것도 접수하지 않았어요. 청구서를 지워 주세요.`;
    default:
      return `${where}: ${FAILURE_LABELS[first.reason]}. 아무것도 접수하지 않았고 청구서는 그대로 두었어요.`;
  }
}

/**
 * 청구서를 보낸다 — 계약자 본인만 할 수 있다 (가족은 403).
 *   ① 실손24 로 보낼 건이 있으면 병원 → 실손24 → 우체국보험으로 서류를 전송한다. 실패하면 아무것도 접수하지 않고
 *      { sent: false, reason } 을 돌려주며 청구서는 그대로 둔다.
 *   ② 우체국보험에 접수한다 (지급 계좌는 본인 명의 계좌로 고정).
 *   ③ 전송받은 서류는 접수 뒤에 한 장씩 읽어 금액을 확정한다 (백그라운드 — flushJobs 로 기다릴 수 있다).
 * 이미 보낸 청구서를 다시 보내면 새로 접수하지 않고 지금 상태를 돌려준다(두 번 누름 방지).
 * 비동기 함수다 — silson24.transmit 이 서류를 그리는 동안 이벤트 루프를 내주므로(v3 flow-8) 두 요청이 겹칠 수 있다.
 * 그래서 같은 청구서를 보내는 중이면 409 로 막는다(프로세스 안의 잠금).
 *   409 기한이 지난 진료가 담김 (청구서를 지워야 한다) · 409 청구서의 진료가 바뀜 · 403 본인이 아님
 */
export async function sendClaim(ctx: Ctx, claimId: string): Promise<SendResult> {
  const subject = ctx.subject;
  const r = getClaimRow(String(claimId ?? ""), subject.id);
  if (!r) throw new AppError("그 청구서를 찾지 못했어요.", 404);
  if (!ctx.canSend || ctx.me.id !== r.userId) throw new AppError("마지막 보내기는 본인만 할 수 있어요. 본인 휴대전화에서 '보내기'를 눌러 주세요.", 403);
  if (r.state === "sent") {
    return { sent: true, claim: viewOf(subject, r.id), transmissionNo: r.transmissionNo, receiptNo: r.receiptNo!, docsToRead: r.reviewTotal };
  }
  // 두 번 누름 방지: 전송이 서류를 그리는 동안 이벤트 루프를 내주므로(비동기) 같은 청구서의 두 요청이 겹칠 수 있다.
  // 한 프로세스 안의 잠금으로 막는다 (시연 서버는 한 프로세스다 — 여러 대로 늘리면 DB 의 조건부 갱신이 필요하다)
  const lock = sending();
  if (lock.has(r.id)) throw new AppError("이 청구서를 보내고 있어요. 잠시 뒤 '청구 내역'에서 확인해 주세요.", 409);
  lock.add(r.id);
  try {
    return await sendLocked(ctx, r);
  } finally {
    lock.delete(r.id);
  }
}

const gs = globalThis as unknown as { __claimIeumSending?: Set<string> };
const sending = () => (gs.__claimIeumSending ??= new Set());

async function sendLocked(ctx: Ctx, r: ClaimRow): Promise<SendResult> {
  const subject = ctx.subject;
  const board = loadBoard(subject);
  const cases = r.caseIds.map((id) => board.cases.find((c) => c.id === id)).filter((c): c is CaseRow => !!c);
  if (cases.length !== r.caseIds.length || cases.some((c) => c.stage !== "drafted" || c.claimId !== r.id)) {
    throw new AppError("청구서의 진료 내역이 바뀌었어요. 청구서를 지우고 다시 만들어 주세요.", 409);
  }
  const policy = board.policies.find((p) => p.id === r.policyId);
  if (!policy) throw new AppError("보험 계약을 찾지 못했어요.", 409);
  if (r.estAmount > ONLINE_CLAIM_LIMIT) throw new AppError("1,000만원이 넘는 청구는 우체국 창구에서 접수해야 해요.", 409);
  // 청구서에 담긴 뒤에도 기한은 흐른다. 가족이 준비해 둔 청구서를 기한이 지난 뒤 보내면 막는다 (v3 검토 flow-5·flow-6)
  const lapsed = cases.find((c) => isExpired(deadlineOf(c), today()));
  if (lapsed) {
    throw new AppError(
      `${caseName(lapsed)}는 청구 기한(${koDate(deadlineOf(lapsed))})이 지나 보낼 수 없어요. 아무것도 접수하지 않았어요. 청구서를 지워 주세요. 사정이 있으면 우체국 창구에 물어보세요.`,
      409,
    );
  }
  const drafter = getUser(r.draftedBy);

  // 실손24 로 찾은 건인데 지금은 실손24 로 보낼 수 없고(연계가 풀림·준비 중·응답 없음) 올린 사진으로 요건이 채워졌으면
  // 사진으로 낸다 (v3 검토 flow-3·flow-4 — 전에는 경로가 s24 로 남아 다시 보내도 늘 실패했다)
  const together = new Set(r.caseIds);
  const rerouted: string[] = [];
  for (const c of cases) {
    const fb = s24Fallback(c, board.cases, board.docs, together);
    if (!fb?.paperReady) continue;
    updateCase(c.id, { route: "paper", blocked: fb.block });
    c.route = "paper";
    c.blocked = fb.block;
    rerouted.push(c.id);
  }
  if (rerouted.length) audit(ctx.me.id, subject.id, "claim.reroute", `${r.id} paper=${rerouted.join(",")}`);

  // ① 실손24 전송 — 본인이 누른 지금에야 병원의 서류가 보험사로 간다
  const s24Cases = cases.filter((c) => c.route === "s24" && c.visitId);
  let received: ReceivedDoc[] = [];
  let transmissionNo: string | null = null;
  if (s24Cases.length) {
    const { transmission, docs } = await transmit(subject, ctx.me, s24Cases.map((c) => c.visitId!), { draftedBy: drafter ?? null });
    if (transmission.status === "failed") {
      const blocked = (transmission.blocked ?? []).map((x) => {
        const c = s24Cases.find((k) => k.visitId === x.visitId);
        return { caseId: c?.id ?? null, hospitalName: c?.hospitalName ?? "", date: c?.date ?? "", reason: x.reason, label: FAILURE_LABELS[x.reason] };
      });
      const reason = easyFailure(blocked.find((x) => x.caseId), transmission.failureDetail ?? null);
      updateClaim(r.id, { lastError: reason, lastErrorAt: demoNow().toISOString() });
      audit(ctx.me.id, subject.id, "claim.send.failed", `${r.id} ${transmission.id} ${transmission.failureCode ?? ""}`);
      return { sent: false, claim: viewOf(subject, r.id), reason, failureCode: transmission.failureCode ?? null, blocked };
    }
    received = docs;
    transmissionNo = transmission.id;
  }

  // ② 접수 — 낸 서류: 올린 서류(이 진료들과, 같은 묶음 진료에 붙은 처방전·확인서) + 전송받은 서류
  const now = new Date();
  // 화면·이력에 남는 '보낸 때'는 시연 시계(날짜는 today())로 — 우체국보험 접수 시각과 같은 날짜가 되게
  const sentAt = demoNow(now).toISOString();
  const caseIds = new Set(cases.map((c) => c.id));
  const groupKeys = new Set(cases.map((c) => c.groupKey).filter(Boolean));
  const mateIds = new Set(board.cases.filter((c) => !caseIds.has(c.id) && groupKeys.has(c.groupKey) && c.kind !== "inpatient").map((c) => c.id));
  const uploaded = board.docs.filter((d) => d.caseId && isLive(d) && d.status === "ok" && d.source !== "s24"
    && (caseIds.has(d.caseId) || (mateIds.has(d.caseId) && (d.docType === "prescription" || d.docType === "visit_cert"))));

  const receiptNo = tx(() => {
    const done = receiveClaim({
      claimId: r.id, userId: subject.id, insuredName: subject.name, policyId: policy.id, product: policy.product,
      // 보험금은 누가 작성했든 계약자 본인 명의 계좌로만 지급한다
      account: subject.account,
      estAmount: r.estAmount, transmissionNo,
      cases: cases.map((c) => ({ hospitalName: c.hospitalName, date: c.date, kind: c.kind, paid: c.paid, estimate: r.caseEst[c.id]?.amount ?? 0 })),
      docs: [
        ...uploaded.map((d) => ({ docType: d.docType, source: d.source, sha256: d.sha256 })),
        // 전송 봉투의 지문을 그대로 적어 실손24 전송 이력과 맞춰 볼 수 있게 한다
        ...received.map((d) => ({ docType: d.docType, source: "s24", sha256: d.sha256 })),
      ],
      draftedByName: drafter && drafter.id !== subject.id ? drafter.name : null,
    }, now);

    // 받은 서류를 보관함에 넣는다(아직 읽지 않음). 읽기는 접수 뒤에 한다
    for (const d of received) {
      const c = s24Cases.find((k) => k.visitId === d.visitId);
      insertDoc({
        caseId: c?.id ?? null, userId: subject.id, uploadedBy: ctx.me.id, source: "s24", docType: d.docType, status: "review",
        issues: ["받은 서류를 읽는 중이에요"], confidence: 0, image: d.image, mime: "image/png",
        sha256: d.imageSha256 ?? createHash("sha256").update(d.image).digest("hex"), parsed: null, reviewFields: [],
        hospitalId: c?.hospitalId ?? null, hospitalName: c?.hospitalName ?? null, receiptNo: null, rxNo: null, chartNo: null,
        periodStart: null, periodEnd: null, claimId: r.id, transferSha256: d.sha256, readState: "pending",
      });
    }
    updateClaim(r.id, {
      state: "sent", sentBy: ctx.me.id, sentAt, transmissionNo, receiptNo: done.receiptNo,
      reviewState: received.length ? "queued" : "none", reviewTotal: received.length, reviewDone: 0, reviewError: null,
      lastError: null, lastErrorAt: null,
    });
    for (const c of cases) {
      updateCase(c.id, { stage: "claimed", skipReason: null });
      // 신용정보원 이력에 쌓는다. 지급 전이라 금액은 접수 때의 예상액이다 (입원은 퇴원일을 함께 — 카드 결제일과 맞춰 보려고)
      recordClaim({
        userId: subject.id, hospitalName: c.hospitalName, date: c.date, endDate: c.endDate, claimedAt: sentAt,
        paidAmount: r.caseEst[c.id]?.amount ?? 0, channel: c.route === "s24" ? "청구이음(실손24 전송)" : "청구이음(서류 사진)",
        memo: "청구이음으로 접수 — 금액은 접수 때의 예상액",
      });
    }
    audit(ctx.me.id, subject.id, "claim.send", `${r.id} receipt=${done.receiptNo} s24=${transmissionNo ?? "-"} docs=${uploaded.length}+${received.length}`);
    return done.receiptNo;
  });

  // ③ 서류 검토: 전송받은 서류가 있으면 백그라운드에서 읽고, 없으면(이미 다 읽은 서류뿐) 바로 결과를 붙인다
  if (received.length) enqueueReview(r.id);
  else finishReview(r.id, false);

  // ④ 본인이 보냈음을 연결된 가족에게 알린다
  const view = viewOf(subject, r.id);
  for (const h of helpersOf(subject.id)) {
    notify(
      h.delegateId, "claim", `${subject.name} 님이 청구서를 보냈어요`,
      `${view.cases.length}건이 우체국보험에 접수됐어요 (접수번호 ${receiptNo}). 예상 금액은 ${rangeText(view.estLow, view.estHigh)}이에요.`, "/family",
    );
  }
  return { sent: true, claim: view, transmissionNo, receiptNo, docsToRead: received.length };
}

// ───────────────────────── 전송받은 서류 검토 (백그라운드) ─────────────────────────

interface JobState {
  /** 작업을 한 줄로 세운 사슬 — 청구서 하나씩 차례로 */
  chain: Promise<void>;
  /** 사슬에 올라 있는 청구서 */
  active: Set<string>;
}
const g = globalThis as unknown as { __claimIeumJobs?: JobState };
const jobs = (): JobState => (g.__claimIeumJobs ??= { chain: Promise.resolve(), active: new Set() });

/** 한 청구서 안에서 동시에 읽는 장수 — 인식 워커가 두 장쯤을 무리 없이 나란히 읽는다 */
const READ_CONCURRENCY = 2;

function enqueueReview(claimId: string): void {
  const state = jobs();
  if (state.active.has(claimId)) return;
  state.active.add(claimId);
  state.chain = state.chain
    .then(() => runReview(claimId))
    .catch((e) => {
      // 작업이 실패해도 접수는 그대로다. 실패를 적어 두고 화면에 드러낸다
      console.error("서류 검토 작업 실패", claimId, e);
      try {
        const r = getClaimRow(claimId);
        if (r) {
          updateClaim(claimId, { reviewState: "failed", reviewError: e instanceof Error ? e.message : String(e) });
          notify(r.userId, "ocr", "받은 서류를 다 읽지 못했어요", "접수는 그대로 돼 있어요. 금액 확정이 늦어질 수 있어요. '청구 내역'에서 다시 읽기를 눌러 주세요.", "/claims");
        }
      } catch (inner) {
        console.error(inner);
      }
    })
    .finally(() => { state.active.delete(claimId); });
}

/** 줄 서 있는 서류 검토 작업이 모두 끝날 때까지 기다린다 (테스트와 스크립트용) */
export async function flushJobs(): Promise<void> {
  let seen: Promise<void>;
  do {
    seen = jobs().chain;
    await seen;
  } while (seen !== jobs().chain);
}

/** 서버가 다시 떠서 줄에서 사라진 작업을 다시 세운다 (받은 서류는 보관함에 있어 이어서 읽을 수 있다) */
function resumeReviews(userId: string): void {
  for (const r of claimsAwaitingReview(userId)) enqueueReview(r.id);
}

/**
 * 실패했거나 일부만 확정된 서류 검토를 다시 돌린다. 본인과 작성 권한이 있는 가족이 할 수 있다.
 * 읽지 못한 서류만 다시 읽는다. 읽지 못한 서류가 없으면(다 읽었지만 사람이 확인할 곳이 있는 '일부만 확정') 409 —
 * 다시 읽어도 같은 결과라 알림만 쌓였다 (v3 검토 flow-7). 그런 서류는 심사에서 사람이 확인한다.
 */
export function retryReview(ctx: Ctx, claimId: string): ClaimView {
  const r = getClaimRow(String(claimId ?? ""), ctx.subject.id);
  if (!r) throw new AppError("그 청구서를 찾지 못했어요.", 404);
  if (!ctx.canDraft) throw new AppError("내역 확인만 허락받은 상태라 다시 읽기를 할 수 없어요.", 403);
  if (r.state !== "sent") throw new AppError("아직 보내지 않은 청구서예요.", 409);
  if (r.reviewState !== "failed" && r.reviewState !== "partial") throw new AppError("다시 읽을 서류가 없어요.", 409);
  const again = docsOfClaim(r.id).filter((d) => d.readState === "failed");
  // 검토 작업 자체가 실패(failed)한 경우는 서류가 모두 읽혔어도 결과를 다시 붙여야 하므로 그대로 돌린다
  if (!again.length && r.reviewState === "partial") {
    throw new AppError("다시 읽을 서류가 없어요. 서류는 모두 읽었고, 확인이 필요한 곳은 우체국보험 심사에서 사람이 확인해요.", 409);
  }
  for (const d of again) updateDoc(d.id, { readState: "pending", status: "review", issues: ["받은 서류를 읽는 중이에요"] });
  updateClaim(r.id, { reviewState: "queued", reviewDone: Math.max(0, r.reviewTotal - again.length), reviewError: null });
  enqueueReview(r.id);
  return viewOf(ctx.subject, r.id);
}

/** 전송받은 서류 한 장을 읽어 보관함의 기록을 채운다 */
async function readReceived(d: DocRow, subject: User): Promise<void> {
  const img = getDocImage(d.id, d.userId);
  if (!img) return;
  const parsed = await readDocument(img.image);
  const a = assessDoc(parsed);
  const { lines: _lines, ...stored } = parsed;
  const issues = [...a.issues];
  const reviewFields: FieldKey[] = [...a.reviewFields];
  // 병원 시스템이 붙여 보낸 서류 종류가 기준이다. 읽은 결과가 다르면 사람이 보게 한다
  let status: "ok" | "review" = a.status === "ok" ? "ok" : "review";
  if (stored.docType !== d.docType) {
    status = "review";
    issues.unshift(`병원이 보낸 서류는 ${d.docType === "unknown" ? "알 수 없는 서류" : DOC_LABEL[d.docType]}인데, 읽은 모양은 다르게 보여요`);
  }
  // 실손24 가 병원 기록의 이름·생년월일로 본인임을 확인하고 보낸 서류라, 이름이 다르게 읽혀도 버리지 않고 적어만 둔다
  const name = normName(strField(stored, "patientName"));
  const same = !!name && name === normName(subject.name);
  stored.checks.push({
    id: "identity", label: "본인 대조", ok: true,
    detail: same ? `환자 이름이 ${subject.name} 님과 같아요` : `실손24 가 본인 확인을 거쳐 보낸 서류예요 (읽은 이름: ${strField(stored, "patientName") ?? "읽지 못함"})`,
  });
  const asDate = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? v : null);
  const start = asDate(strField(stored, "periodStart")), end = asDate(strField(stored, "periodEnd"));
  updateDoc(d.id, {
    status, issues, reviewFields, parsed: stored, confidence: parsed.confidence, readState: "done",
    receiptNo: strField(stored, "receiptNo"), rxNo: strField(stored, "rxNo"), chartNo: strField(stored, "chartNo"),
    periodStart: start, periodEnd: end ?? start,
  });
}

async function runReview(claimId: string): Promise<void> {
  const r = getClaimRow(claimId);
  if (!r || r.state !== "sent") return;
  const subject = getUser(r.userId);
  if (!subject) return;
  updateClaim(claimId, { reviewState: "running" });
  const queue = docsOfClaim(claimId).filter((d) => d.readState === "pending");
  let next = 0;
  let failed = 0;
  // 한 장씩 기다리며 읽는다 — 서버가 다른 요청을 받을 틈이 생긴다
  const worker = async () => {
    while (next < queue.length) {
      const d = queue[next++];
      try {
        await readReceived(d, subject);
      } catch (e) {
        failed++;
        console.error("전송받은 서류 판독 실패", d.id, e);
        updateDoc(d.id, { readState: "failed", status: "review", issues: [`서류를 읽는 중에 문제가 생겼어요 (${e instanceof Error ? e.message : String(e)})`.slice(0, 200)] });
      }
      // 그사이 시연 데이터를 처음으로 돌렸으면(청구서가 사라졌으면) 멈춘다
      if (!getClaimRow(claimId)) return;
      bumpReviewDone(claimId);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, queue.length) }, worker));
  if (!getClaimRow(claimId)) return;
  finishReview(claimId, true, failed);
}

/**
 * 서류로 금액을 확정해 접수 건에 '서류 검토 결과'를 붙이고 청구서의 예상액을 고친다.
 * announce: 전송받은 서류를 읽은 뒤라면 본인과 가족에게 알린다.
 */
function finishReview(claimId: string, announce: boolean, failedDocs = 0): void {
  const r = getClaimRow(claimId);
  if (!r || r.state !== "sent" || !r.receiptNo) return;
  const subject = getUser(r.userId);
  if (!subject) return;

  // 지난번에 붙인 검토 결과 (처음이면 없음) — 다시 읽어도 결과가 같으면 알림을 또 보내지 않으려고
  const before = insurerClaim(r.receiptNo)?.review ?? null;
  const result = tx(() => {
    // 읽은 서류에서 건의 금액·세부 항목을 뽑는다 (보낸 건의 단계는 바뀌지 않는다)
    const docs = docsOfUser(subject.id);
    let unnamed = 0;
    for (const c of casesOfUser(subject.id)) if (r.caseIds.includes(c.id)) unnamed += applyDocs(c, docs).unnamedNoncovered;
    refreshStages(subject);

    const b = loadBoard(subject);
    const cases = r.caseIds.map((id) => b.cases.find((c) => c.id === id)).filter((c): c is CaseRow => !!c);
    const claimDocs = b.docs.filter((d) => d.caseId && r.caseIds.includes(d.caseId) && d.status !== "rejected");
    const caseEst: Record<string, CaseEstSnap> = {};
    const lines: ClaimReview["lines"] = [];
    const flags: string[] = [];
    const detailed = cases.length <= 8;
    for (const c of cases) {
      const e = b.est.get(c.id)!;
      const est = e.estimate;
      caseEst[c.id] = { amount: est.amount, low: est.low, high: est.high, exact: c.confirmed && est.exact };
      const head = `${c.hospitalName} ${c.date} ${KIND_LABEL[c.kind]}`;
      if (!c.confirmed) {
        lines.push({ label: `${head} — 서류로 금액을 확정하지 못함 (낸 돈 ${won(c.paid)} 기준 어림)`, amount: est.amount });
        flags.push(`${head}: 서류를 다 읽지 못해 금액을 확정하지 못했어요. 심사에서 사람이 확인해야 해요.`);
      } else if (detailed) {
        for (const l of est.lines) lines.push({ label: `${head} · ${l.label}`, amount: l.amount });
      } else {
        // 금액 칸에는 예상 보험금이 들어간다 — 이름에 낸 돈만 적으면 그 숫자를 낸 돈으로 읽게 된다 (v3 검토 money-11)
        lines.push({ label: `${head} — 예상 보험금 (낸 돈 ${won(c.paid)})`, amount: est.amount });
      }
      for (const x of c.excludedWhy) flags.push(`${head}: 보상 제외로 본 항목 — ${x.label} ${won(x.amount)}`);
      if (c.confirmed && est.amount <= 0 && e.zeroReason) flags.push(`${head}: ${zeroText(e.zeroReason)}`);
    }
    const payable = Object.values(caseEst).reduce((s, e) => s + e.amount, 0);
    lines.push({ label: "지급 예정액 합계", amount: payable });
    if (unnamed > 0) flags.push(`세부내역서에서 이름을 읽지 못한 비급여 항목(${won(unnamed)})이 있어요. 보상 여부는 심사에서 정해져요.`);
    const unsure = claimDocs.filter((d) => d.status === "review" && d.readState === "done");
    if (unsure.length) flags.push(`사람이 확인해야 하는 서류가 ${unsure.length}장 있어요.`);
    if (failedDocs > 0 || claimDocs.some((d) => d.readState === "failed")) flags.push("읽지 못한 서류가 있어요. 다시 읽기를 눌러 주세요.");
    flags.push("모의 산식으로 계산한 예상 금액이에요. 실제 지급액은 약관과 심사 결과에 따라 달라질 수 있어요.");

    const review: ClaimReview = {
      payable,
      lines,
      docs: claimDocs.map((d) => ({
        docType: d.docType, status: d.readState === "failed" ? "failed" : d.readState === "pending" ? "pending" : d.status,
        issues: d.issues,
      })),
      flags: [...new Set(flags)],
    };
    attachReview(r.receiptNo!, review);

    const snaps = Object.values(caseEst);
    const allExact = cases.length > 0 && cases.every((c) => c.confirmed) && !claimDocs.some((d) => d.readState !== "done");
    updateClaim(r.id, {
      estAmount: payable, estLow: snaps.reduce((s, e) => s + e.low, 0), estHigh: snaps.reduce((s, e) => s + e.high, 0), estExact: allExact,
      caseEst, reviewState: allExact ? "done" : "partial", reviewError: null,
    });
    return { payable, allExact, read: claimDocs.filter((d) => d.source === "s24" && d.readState === "done").length, total: r.reviewTotal, flags: review.flags, review };
  });

  if (!announce) return;
  audit("system", subject.id, "claim.review", `${r.id} payable=${result.payable} exact=${result.allExact} docs=${result.read}/${result.total}`);
  // 다시 읽어도 금액과 서류별 결과가 그대로면 같은 알림을 또 보내지 않는다 (v3 검토 flow-7)
  if (before && before.payable === result.payable && JSON.stringify(before.docs) === JSON.stringify(result.review.docs)) return;
  const cut = result.flags.some((f) => f.includes("보상 제외")) ? " 보상되지 않는 항목이 있어 처음 어림보다 줄었을 수 있어요." : "";
  const title = result.allExact ? `서류 ${result.read}장을 읽었어요` : `서류 ${result.total}장 가운데 ${result.read}장을 읽었어요`;
  const body = result.allExact
    ? `예상 지급액은 약 ${won(result.payable)}이에요.${cut} 실제 금액은 심사 결과에 따라 달라질 수 있어요.`
    : `읽은 서류 기준으로 예상 지급액은 약 ${won(result.payable)}이에요. 금액을 확정하지 못한 진료가 있어 심사에서 달라질 수 있어요.`;
  notify(subject.id, "ocr", title, body, "/claims");
  for (const h of helpersOf(subject.id)) {
    notify(h.delegateId, "ocr", `${subject.name} 님의 ${title}`, body, "/family");
  }
}
