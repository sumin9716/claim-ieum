/**
 * 조회 동의 — 언제 무엇에 동의했고 언제 마지막으로 찾았는지, 그리고 동의 거두기 (6차 A18 should).
 *
 * 동의는 따로 표를 두지 않고 감사 기록(core audit)에서 읽는다: 처음 찾을 때 POST /api/gaps 가 'consent.give'(범위)를 남기고,
 * 거두면 'consent.revoke' 를 남긴다. 그 전의 기록(시연 시작 때 찾기만 한 경우)은 마지막으로 거둔 뒤 처음 찾은 때를 동의한 때로 본다.
 *
 * 동의 거두기(revokeConsent) — 모의 규칙:
 *   - 이미 보낸 청구(심사 중·지급 완료)는 보험사 쪽 기록이라 그대로 두고 지급까지 진행한다 — 그 청구에 담긴 건·서류도 남긴다
 *     (보험사 담당자가 서류 원본을 보거나 받은 서류를 읽어야 할 수 있다)
 *   - 작성 중 청구서는 지우고, 찾아 둔 진료(건)·올린 서류와 그 사진·조회하지 못한 병원 기록·이상 신호는 지운다
 *   - (6차 검증 ADV-09) '이미 다른 곳에서 청구했어요' 표시는 사용자가 밝힌 청구 사실이라, 그 진료의 원본 열쇠(visitId·cardPaymentId)와 표시만
 *     남긴다(ci_elsewhere — 금액·병원 이름·서류는 남기지 않는다). 다시 찾으면 그 진료는 claimed_elsewhere 로 서고 되돌릴 수 있다.
 *     전에는 표시가 함께 지워져, 다시 찾으면 같은 진료가 받을 돈으로 되살아나 두 번 청구될 수 있었다. 열쇠가 없는 건(올린 서류로만 생긴 건)은
 *     다시 찾아도 생기지 않으므로 남기지 않는다
 *   - 가족 연결은 그대로 두고, 연결된 가족에게 알린다
 *   - 사용자는 '찾기 전' 상태가 된다(linked 0). 다시 동의하면 처음부터 찾는다. 다시 동의하기 전의 찾기는 403
 *   - 보내는 중인 청구서나 읽는 중인 서류가 있으면 끝난 뒤에 하도록 409
 * 본인만 할 수 있다(가족 403).
 */
import { AppError, audit, getUser, helpersOf, type Ctx } from "../core";
import { all, demoNow, get, run, tx } from "../db";
import { notify } from "./notice";
import { casesOfUser, claimsOfUser, docsOfUser, inflightUploads } from "./store";

export type ConsentScope = "card" | "history" | "s24";
export const CONSENT_SCOPES: readonly ConsentScope[] = ["card", "history", "s24"];
/** 동의 범위의 이름과 자료를 주는 곳 (처음 화면 Finder 의 동의 칸과 같은 말 — 모두 가상) */
export const CONSENT_LABEL: Record<ConsentScope, { title: string; from: string }> = {
  card: { title: "카드 결제내역 (병원·약국)", from: "가상 마이데이터" },
  history: { title: "보험금 청구·지급 이력", from: "가상 신용정보원" },
  s24: { title: "실손24 진료내역 조회", from: "가상 실손24" },
};

export interface ConsentInfo {
  /** 지금 동의한 상태인가 (찾기를 한 번 한 뒤 거두지 않음) */
  given: boolean;
  /** 동의한 때(ISO, 시연 시계). 동의하지 않았으면 null */
  at: string | null;
  /** 동의한 범위 */
  scopes: ConsentScope[];
  /** 마지막으로 찾은 때(ISO). 동의하지 않았으면 null */
  lastFoundAt: string | null;
  /** 마지막으로 동의를 거둔 때(ISO) — 지금 다시 동의했으면 null */
  revokedAt: string | null;
  /** 거둔 뒤에도 남아 있는 보낸 청구 수 (보험사 기록 — 지급까지 진행) */
  keptClaims: number;
  /**
   * (6차 검증 ADV-09) '이미 다른 곳에서 청구했어요'로 표시한 진료 가운데 동의를 거둬도 표시만 남기는(남긴) 건 수 —
   * 동의한 동안은 거두면 남길 수, 거둔 뒤에는 남겨 둔 수. '내 정보'가 거두기 전에 이것을 말한다
   */
  elsewhereMarked: number;
}

interface Row { at: string; action: string; detail: string }

/** 조회 동의의 상태 — '내 정보' 화면이 보여 준다 */
export function consentOf(userId: string): ConsentInfo {
  const user = getUser(userId);
  const rows = all<Row>(
    "SELECT at, action, detail FROM audit WHERE subjectId = ? AND action IN ('consent.give', 'consent.revoke', 'gaps.find') ORDER BY id",
    userId,
  );
  let revokedAt: string | null = null;
  let at: string | null = null;
  let scopes: ConsentScope[] = [];
  for (const r of rows) {
    if (r.action === "consent.revoke") { revokedAt = r.at; at = null; scopes = []; continue; }
    if (at) continue;
    at = r.at;
    scopes = r.action === "consent.give"
      ? r.detail.split(",").map((s) => s.trim()).filter((s): s is ConsentScope => (CONSENT_SCOPES as readonly string[]).includes(s))
      : [...CONSENT_SCOPES];
  }
  const given = !!user?.linked;
  const keptClaims = claimsOfUser(userId).filter((c) => c.state !== "draft").length;
  const elsewhereMarked = given ? elsewhereKeys(userId).length : get<{ n: number }>("SELECT COUNT(*) n FROM ci_elsewhere WHERE userId = ?", userId)?.n ?? 0;
  return {
    given,
    at: given ? at ?? user?.lastSyncAt ?? null : null,
    scopes: given ? (scopes.length ? scopes : [...CONSENT_SCOPES]) : [],
    lastFoundAt: given ? user?.lastSyncAt ?? null : null,
    revokedAt: given ? null : revokedAt,
    keptClaims,
    elsewhereMarked,
  };
}

/** 동의를 거둘 때 표시만 남길 '다른 곳에서 청구' 건의 원본 열쇠 — 보낸 청구에 담긴 건(어차피 남는다)과 열쇠가 없는 건은 빼고 (6차 검증 ADV-09) */
function elsewhereKeys(userId: string): { caseId: string; visitId: string | null; cardPaymentId: string | null }[] {
  return casesOfUser(userId)
    .filter((c) => c.stage === "skipped" && c.skipReason === "claimed_elsewhere" && (c.visitId || c.cardPaymentId))
    .map((c) => ({ caseId: c.id, visitId: c.visitId, cardPaymentId: c.cardPaymentId }));
}

/** 처음 찾기(또는 거둔 뒤 다시 찾기) 전에 받은 동의를 적는다 — POST /api/gaps 가 부른다 (본인만) */
export function giveConsent(ctx: Ctx, scopes: readonly string[]): void {
  if (ctx.delegation) throw new AppError(`조회 동의는 ${ctx.subject.name} 님 본인만 할 수 있어요.`, 403);
  const list = CONSENT_SCOPES.filter((s) => scopes.includes(s));
  audit(ctx.me.id, ctx.subject.id, "consent.give", list.join(","));
}

/** 동의를 거둔 뒤 아직 다시 동의하지 않았는가 (찾기 403 의 까닭) */
export const consentRevoked = (userId: string): boolean => {
  const c = consentOf(userId);
  return !c.given && !!c.revokedAt;
};

export interface RevokeResult {
  ok: true;
  /** 지운 것: 찾아 둔 진료 · 작성 중 청구서 · 올린 서류 */
  removed: { cases: number; drafts: number; docs: number };
  /** 남긴 보낸 청구 수 (지급까지 진행) */
  keptClaims: number;
  /** (6차 검증 ADV-09) 표시만 남긴 '이미 다른 곳에서 청구했어요' 건 수 — 다시 찾으면 그 진료는 받을 돈으로 잡히지 않는다 */
  keptMarks: number;
}

/** 조회 동의를 거둔다 (위 모의 규칙). 본인만 — 가족 403, 보내는 중·읽는 중이면 409, 동의하지 않은 상태면 409 */
export function revokeConsent(ctx: Ctx): RevokeResult {
  const subject = ctx.subject;
  if (ctx.delegation || ctx.me.id !== subject.id) throw new AppError(`조회 동의는 ${subject.name} 님 본인만 거둘 수 있어요.`, 403);
  if (!getUser(subject.id)?.linked) throw new AppError("거둘 조회 동의가 없어요. 아직 찾기 전이에요.", 409);
  const claims = claimsOfUser(subject.id);
  if (claims.some((c) => c.state === "sending")) throw new AppError("청구서를 보내는 중이에요. 다 보낸 뒤에 다시 해 주세요.", 409);
  if (inflightUploads(subject.id) > 0) throw new AppError("서류를 읽는 중이에요. 다 읽은 뒤에 다시 해 주세요.", 409);

  const out = tx(() => {
    const sent = new Set(claims.filter((c) => c.state === "sent").map((c) => c.id));
    const drafts = claims.filter((c) => c.state === "draft").map((c) => c.id);
    const cases = casesOfUser(subject.id);
    // 보낸 청구에 담긴 건은 남긴다 (보험사 기록 — 지급까지 진행)
    const keep = new Set(cases.filter((c) => c.claimId && sent.has(c.claimId)).map((c) => c.id));
    const dropCases = cases.filter((c) => !keep.has(c.id)).map((c) => c.id);
    // (6차 검증 ADV-09) '이미 다른 곳에서 청구했어요' 표시는 원본 열쇠와 표시만 남긴다 (모의 규칙 — 다시 찾을 때 find.ts 가 쓴다)
    const marks = elsewhereKeys(subject.id).filter((m) => !keep.has(m.caseId));
    const at = demoNow().toISOString();
    for (const m of marks) run("INSERT INTO ci_elsewhere (userId, visitId, cardPaymentId, at) VALUES (?,?,?,?)", subject.id, m.visitId, m.cardPaymentId, at);
    const dropDocs = docsOfUser(subject.id)
      .filter((d) => !(d.caseId && keep.has(d.caseId)) && !(d.claimId && sent.has(d.claimId)))
      .map((d) => d.id);
    for (const id of drafts) {
      run("DELETE FROM ci_claims WHERE id = ? AND userId = ? AND state = 'draft'", id, subject.id);
      run("DELETE FROM ci_claim_meta WHERE claimId = ?", id);
    }
    // 서류 행을 지우면 사진(image 열)도 함께 사라진다 — 이미지 GET 은 404
    for (const id of dropDocs) run("DELETE FROM ci_docs WHERE id = ? AND userId = ?", id, subject.id);
    for (const id of dropCases) {
      run("DELETE FROM ci_cases WHERE id = ? AND userId = ?", id, subject.id);
      run("DELETE FROM ci_anomalies WHERE caseId = ? AND userId = ?", id, subject.id);
      run("DELETE FROM ci_notices WHERE refId = ? AND userId = ?", id, subject.id);
    }
    run("DELETE FROM ci_unreachable WHERE userId = ?", subject.id);
    run("UPDATE users SET linked = 0, lastSyncAt = NULL WHERE id = ?", subject.id);
    audit(ctx.me.id, subject.id, "consent.revoke", `cases=${dropCases.length} drafts=${drafts.length} docs=${dropDocs.length} keptClaims=${sent.size} keptMarks=${marks.length}`);
    return { removed: { cases: dropCases.length, drafts: drafts.length, docs: dropDocs.length }, keptClaims: sent.size, keptMarks: marks.length };
  });

  // 연결된 가족에게 알린다 (알림 문구 규칙: 링크·전화번호·계좌번호 없음)
  const marks = out.keptMarks ? ` 다른 곳에서 청구했다고 알려 주신 ${out.keptMarks}건은 그 표시만 남겼어요.` : "";
  for (const h of helpersOf(subject.id)) {
    notify(
      h.delegateId, "case", `${subject.name} 님이 조회 동의를 거뒀어요`,
      `찾아 둔 진료와 준비 중인 청구서를 지웠어요.${out.keptClaims ? " 이미 보낸 청구는 그대로 지급까지 진행돼요." : ""}${marks} ${subject.name} 님이 다시 동의하면 처음부터 다시 찾아요.`,
      "/family",
    );
  }
  return { ok: true, ...out };
}
