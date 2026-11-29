/**
 * 청구이음 테이블(ci_*)의 읽기·쓰기. SQL 은 이 파일에만 둔다.
 * JSON 으로 넣어 둔 열을 풀어 계약의 모양(GapCase · CaseDoc · Claim)에 보조 값을 덧붙인 행으로 돌려준다.
 */
import { all, get, run } from "../db";
import type {
  CaseDoc, CaseStage, Claim, DocType, FieldKey, GapCase, ItemTag, ParsedDoc, SkipReason,
} from "../types";

// ───────────────────────── 건 ─────────────────────────

/** 보상 제외로 본 항목 한 가지 (화면에 사유로 보여 준다) */
export interface ExcludedWhy { tag: ItemTag; label: string; amount: number }

/** 미청구 건 + 청구이음만 아는 보조 값 */
export interface CaseRow extends GapCase {
  cardPaymentId: string | null;
  /** 실손24 조회가 알려 준, 병원이 전송할 서류 종류. 종이 경로면 null */
  s24DocTypes: DocType[] | null;
  rxNo: string | null;
  receiptNo: string | null;
  note: string | null;
  /** 서류로 금액과 세부 항목이 확정됐는가 */
  confirmed: boolean;
  excludedWhy: ExcludedWhy[];
  claimId: string | null;
  /**
   * 찾을 때 알았던 낸 돈 (카드 결제 금액 · 실손24 조회의 환자부담 총액). 올린 서류로 만든 건은 null.
   * paid 는 영수증을 읽으면 덮어쓰므로, 영수증의 금액을 견줄 독립된 값으로 따로 둔다
   */
  foundPaid?: number | null;
}

interface RawCase extends Omit<CaseRow, "s24DocTypes" | "confirmed" | "excludedWhy"> {
  s24DocTypes: string | null;
  confirmed: number;
  excludedWhy: string;
}

const toCase = (r: RawCase): CaseRow => ({
  ...r,
  s24DocTypes: r.s24DocTypes ? (JSON.parse(r.s24DocTypes) as DocType[]) : null,
  confirmed: r.confirmed === 1,
  excludedWhy: JSON.parse(r.excludedWhy || "[]") as ExcludedWhy[],
});

export const casesOfUser = (userId: string): CaseRow[] =>
  all<RawCase>("SELECT * FROM ci_cases WHERE userId = ? ORDER BY date, id", userId).map(toCase);

export function getCase(id: string, userId: string): CaseRow | undefined {
  const r = id ? get<RawCase>("SELECT * FROM ci_cases WHERE id = ? AND userId = ?", String(id), userId) : undefined;
  return r && toCase(r);
}

/** 새 건 번호 (gc_00001 …). 순서대로 매겨 같은 조작이면 늘 같은 번호가 나온다 */
function nextCaseId(): string {
  const last = get<{ n: number | null }>("SELECT MAX(CAST(SUBSTR(id, 4) AS INTEGER)) AS n FROM ci_cases")?.n ?? 0;
  return `gc_${String(last + 1).padStart(5, "0")}`;
}

export type NewCase = Omit<CaseRow, "id" | "createdAt" | "groupKey" | "confirmed" | "excludedWhy" | "claimId"
  | "coveredSelf" | "fullSelf" | "noncovered" | "excluded" | "manual" | "injection" | "mri" | "kcd" | "rxNo" | "receiptNo">;

/** 찾을 때의 낸 돈: 카드 결제·실손24 조회로 찾은 건은 그 금액, 올린 서류로 만든 건은 없다(서류 자신의 금액이라 견줄 것이 못 된다) */
const foundPaidOf = (c: NewCase) => (c.foundPaid !== undefined ? c.foundPaid : c.foundBy === "upload" ? null : Math.round(c.paid));

export function insertCase(c: NewCase): CaseRow {
  const id = nextCaseId();
  run(
    `INSERT INTO ci_cases (id,userId,visitId,hospitalId,hospitalName,hospitalType,date,endDate,kind,dept,foundBy,route,blocked,
       stage,skipReason,paid,createdAt,cardPaymentId,s24DocTypes,note,foundPaid)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, c.userId, c.visitId, c.hospitalId, c.hospitalName, c.hospitalType, c.date, c.endDate, c.kind, c.dept, c.foundBy, c.route, c.blocked,
    c.stage, c.skipReason, Math.round(c.paid), new Date().toISOString(), c.cardPaymentId,
    c.s24DocTypes ? JSON.stringify(c.s24DocTypes) : null, c.note, foundPaidOf(c),
  );
  return getCase(id, c.userId)!;
}

const CASE_COLUMNS = new Set([
  "visitId", "hospitalId", "hospitalName", "hospitalType", "date", "endDate", "kind", "dept", "foundBy", "route", "blocked",
  "stage", "skipReason", "paid", "coveredSelf", "fullSelf", "noncovered", "excluded", "manual", "injection", "mri", "kcd",
  "groupKey", "cardPaymentId", "s24DocTypes", "rxNo", "receiptNo", "note", "confirmed", "excludedWhy", "claimId", "foundPaid",
]);

/** 건의 일부 열만 고친다 */
export function updateCase(id: string, patch: Partial<Omit<CaseRow, "id" | "userId" | "createdAt">>): void {
  const keys = Object.keys(patch).filter((k) => CASE_COLUMNS.has(k)) as (keyof typeof patch)[];
  if (!keys.length) return;
  const values = keys.map((k) => {
    const v = patch[k];
    if (k === "s24DocTypes") return v ? JSON.stringify(v) : null;
    if (k === "excludedWhy") return JSON.stringify(v ?? []);
    if (k === "confirmed") return v ? 1 : 0;
    return (v ?? null) as string | number | null;
  });
  run(`UPDATE ci_cases SET ${keys.map((k) => `"${k}" = ?`).join(", ")} WHERE id = ?`, ...values, id);
}

export const setStage = (id: string, stage: CaseStage, skipReason: SkipReason | null = null) =>
  updateCase(id, { stage, skipReason });

/**
 * 건을 지운다. 올린 서류로만 생긴 건에서 그 서류를 지웠을 때처럼, 근거가 하나도 남지 않은 건을 없앨 때만 쓴다.
 * 그 건을 가리키던 서류(버려진 것)는 건 없이 남긴다
 */
export function deleteCase(id: string, userId: string): void {
  run("UPDATE ci_docs SET caseId = NULL WHERE caseId = ? AND userId = ?", id, userId);
  run("DELETE FROM ci_cases WHERE id = ? AND userId = ?", id, userId);
}

// ───────────────────────── 서류 ─────────────────────────

/** 보관하는 판독 결과: ParsedDoc 에서 줄 글자(lines)를 뺀 것 */
export type StoredParsed = Omit<ParsedDoc, "lines">;

export interface DocRow extends CaseDoc {
  mime: string;
  /** 이미지의 지문 */
  sha256: string;
  parsed: StoredParsed | null;
  reviewFields: FieldKey[];
  hospitalId: string | null;
  hospitalName: string | null;
  receiptNo: string | null;
  rxNo: string | null;
  chartNo: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  /** 실손24 로 받은 서류면 어느 청구서의 것인지, 전송 봉투의 지문 */
  claimId: string | null;
  transferSha256: string | null;
  readState: "pending" | "done" | "failed";
  /** 읽은 값을 사람이 마지막으로 확인·수정한 사용자 (본인 또는 가족). 확인한 적이 없으면 null */
  confirmedBy?: string | null;
}

interface RawDoc extends Omit<DocRow, "issues" | "parsed" | "reviewFields"> {
  issues: string;
  parsed: string | null;
  reviewFields: string;
}

// 이미지는 크므로 목록을 읽을 때는 싣지 않는다
const DOC_COLS = "id,caseId,userId,uploadedBy,source,docType,status,issues,confidence,createdAt,mime,sha256,parsed,reviewFields,"
  + "hospitalId,hospitalName,receiptNo,rxNo,chartNo,periodStart,periodEnd,claimId,transferSha256,readState,confirmedBy";

const toDoc = (r: RawDoc): DocRow => ({
  ...r,
  issues: JSON.parse(r.issues || "[]") as string[],
  parsed: r.parsed ? (JSON.parse(r.parsed) as StoredParsed) : null,
  reviewFields: JSON.parse(r.reviewFields || "[]") as FieldKey[],
});

export const docsOfUser = (userId: string): DocRow[] =>
  all<RawDoc>(`SELECT ${DOC_COLS} FROM ci_docs WHERE userId = ? ORDER BY createdAt, rowid`, userId).map(toDoc);

export const docsOfCase = (caseId: string): DocRow[] =>
  all<RawDoc>(`SELECT ${DOC_COLS} FROM ci_docs WHERE caseId = ? ORDER BY createdAt, rowid`, caseId).map(toDoc);

export const docsOfClaim = (claimId: string): DocRow[] =>
  all<RawDoc>(`SELECT ${DOC_COLS} FROM ci_docs WHERE claimId = ? ORDER BY createdAt, rowid`, claimId).map(toDoc);

export function getDoc(id: string, userId: string): DocRow | undefined {
  const r = id ? get<RawDoc>(`SELECT ${DOC_COLS} FROM ci_docs WHERE id = ? AND userId = ?`, String(id), userId) : undefined;
  return r && toDoc(r);
}

export function getDocImage(id: string, userId: string): { image: Buffer; mime: string } | undefined {
  const r = id ? get<{ image: Uint8Array; mime: string }>("SELECT image, mime FROM ci_docs WHERE id = ? AND userId = ?", String(id), userId) : undefined;
  return r && { image: Buffer.from(r.image), mime: r.mime };
}

export type NewDoc = Omit<DocRow, "id" | "createdAt"> & { image: Buffer };

export function insertDoc(d: NewDoc): DocRow {
  const id = `doc_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;
  run(
    `INSERT INTO ci_docs (id,caseId,userId,uploadedBy,source,docType,status,issues,confidence,createdAt,image,mime,sha256,parsed,reviewFields,
       hospitalId,hospitalName,receiptNo,rxNo,chartNo,periodStart,periodEnd,claimId,transferSha256,readState)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, d.caseId, d.userId, d.uploadedBy, d.source, d.docType, d.status, JSON.stringify(d.issues), Math.round(d.confidence),
    new Date().toISOString(), d.image, d.mime, d.sha256, d.parsed ? JSON.stringify(d.parsed) : null, JSON.stringify(d.reviewFields),
    d.hospitalId, d.hospitalName, d.receiptNo, d.rxNo, d.chartNo, d.periodStart, d.periodEnd, d.claimId, d.transferSha256, d.readState,
  );
  return getDoc(id, d.userId)!;
}

const DOC_COLUMNS = new Set([
  "caseId", "docType", "status", "issues", "confidence", "parsed", "reviewFields", "hospitalId", "hospitalName", "receiptNo", "rxNo",
  "chartNo", "periodStart", "periodEnd", "readState", "confirmedBy",
]);

export function updateDoc(id: string, patch: Partial<Omit<DocRow, "id" | "userId" | "createdAt">>): void {
  const keys = Object.keys(patch).filter((k) => DOC_COLUMNS.has(k)) as (keyof typeof patch)[];
  if (!keys.length) return;
  const values = keys.map((k) => {
    const v = patch[k];
    if (k === "issues" || k === "reviewFields") return JSON.stringify(v ?? []);
    if (k === "parsed") return v ? JSON.stringify(v) : null;
    if (k === "confidence") return Math.round(Number(v) || 0);
    return (v ?? null) as string | number | null;
  });
  run(`UPDATE ci_docs SET ${keys.map((k) => `"${k}" = ?`).join(", ")} WHERE id = ?`, ...values, id);
}

/**
 * 보관한 이미지와 판독 결과를 지운다 — 다른 분의 서류로 거부된 사진처럼, 가지고 있을 까닭이 없는 남의 개인정보를 남기지 않으려고.
 * 지문(sha256)과 사유는 남겨 '무엇을 왜 버렸는지'는 보관함에 보인다
 */
export function dropDocImage(id: string, userId: string): void {
  run("UPDATE ci_docs SET image = ?, parsed = NULL WHERE id = ? AND userId = ?", new Uint8Array(0), id, userId);
}

// ───────────────────────── 청구서 ─────────────────────────

export type ReviewState = "none" | "queued" | "running" | "done" | "partial" | "failed";

/** 건별 예상 금액 (청구서를 만들 때와 서류 검토 뒤에 적어 둔다) */
export interface CaseEstSnap { amount: number; low: number; high: number; exact: boolean }

export interface ClaimRow extends Claim {
  estLow: number;
  estHigh: number;
  estExact: boolean;
  caseEst: Record<string, CaseEstSnap>;
  reviewState: ReviewState;
  reviewTotal: number;
  reviewDone: number;
  reviewError: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

interface RawClaim extends Omit<ClaimRow, "caseIds" | "estExact" | "caseEst"> {
  caseIds: string;
  estExact: number;
  caseEst: string;
}

const toClaim = (r: RawClaim): ClaimRow => ({
  ...r,
  caseIds: JSON.parse(r.caseIds) as string[],
  estExact: r.estExact === 1,
  caseEst: JSON.parse(r.caseEst || "{}") as Record<string, CaseEstSnap>,
});

export const claimsOfUser = (userId: string): ClaimRow[] =>
  all<RawClaim>("SELECT * FROM ci_claims WHERE userId = ? ORDER BY createdAt DESC, rowid DESC", userId).map(toClaim);

export function getClaimRow(id: string, userId?: string): ClaimRow | undefined {
  if (!id) return undefined;
  const r = userId
    ? get<RawClaim>("SELECT * FROM ci_claims WHERE id = ? AND userId = ?", String(id), userId)
    : get<RawClaim>("SELECT * FROM ci_claims WHERE id = ?", String(id));
  return r && toClaim(r);
}

/** 서류 검토가 끝나지 않은(대기·읽는 중) 보낸 청구서 — 서버가 다시 떴을 때 이어서 읽으려고 찾는다 */
export const claimsAwaitingReview = (userId: string): ClaimRow[] =>
  all<RawClaim>("SELECT * FROM ci_claims WHERE userId = ? AND state = 'sent' AND reviewState IN ('queued','running')", userId).map(toClaim);

export function insertClaim(c: Pick<ClaimRow, "id" | "userId" | "policyId" | "caseIds" | "draftedBy" | "estAmount" | "account"
  | "estLow" | "estHigh" | "estExact" | "caseEst">): ClaimRow {
  run(
    `INSERT INTO ci_claims (id,userId,policyId,caseIds,state,draftedBy,estAmount,account,createdAt,estLow,estHigh,estExact,caseEst)
     VALUES (?,?,?,?,'draft',?,?,?,?,?,?,?,?)`,
    c.id, c.userId, c.policyId, JSON.stringify(c.caseIds), c.draftedBy, Math.round(c.estAmount), c.account, new Date().toISOString(),
    Math.round(c.estLow), Math.round(c.estHigh), c.estExact ? 1 : 0, JSON.stringify(c.caseEst),
  );
  return getClaimRow(c.id)!;
}

const CLAIM_COLUMNS = new Set([
  "state", "sentBy", "transmissionNo", "receiptNo", "estAmount", "sentAt", "paidNotified", "estLow", "estHigh", "estExact", "caseEst",
  "reviewState", "reviewTotal", "reviewDone", "reviewError", "lastError", "lastErrorAt",
]);

export function updateClaim(id: string, patch: Partial<Omit<ClaimRow, "id" | "userId" | "createdAt">>): void {
  const keys = Object.keys(patch).filter((k) => CLAIM_COLUMNS.has(k)) as (keyof typeof patch)[];
  if (!keys.length) return;
  const values = keys.map((k) => {
    const v = patch[k];
    if (k === "caseEst") return JSON.stringify(v ?? {});
    if (k === "estExact") return v ? 1 : 0;
    return (v ?? null) as string | number | null;
  });
  run(`UPDATE ci_claims SET ${keys.map((k) => `"${k}" = ?`).join(", ")} WHERE id = ?`, ...values, id);
}

export const deleteClaim = (id: string) => run("DELETE FROM ci_claims WHERE id = ?", id);

/** 작성 중인 청구서에 담긴 건을 바꾼다 (claims.removeFromDraft — 몇 건만 뺄 때). 보낸 청구서는 바꾸지 않는다 */
export const setDraftCases = (id: string, caseIds: readonly string[]) =>
  run("UPDATE ci_claims SET caseIds = ? WHERE id = ? AND state = 'draft'", JSON.stringify(caseIds), id);

/** 읽은 장수를 하나 올린다 (화면이 진행 상황을 볼 수 있게 한 장 끝날 때마다) */
export const bumpReviewDone = (id: string) => run("UPDATE ci_claims SET reviewDone = reviewDone + 1 WHERE id = ?", id);
