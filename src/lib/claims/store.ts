/**
 * 청구이음 테이블(ci_*)의 읽기·쓰기. SQL 은 이 파일에만 둔다.
 * JSON 으로 넣어 둔 열을 풀어 계약의 모양(GapCase · CaseDoc · Claim)에 보조 값을 덧붙인 행으로 돌려준다.
 */
import type { AnomalyKind } from "../ai/anomaly";
import { blobDriver, forgetImage, MAX_REF_BYTES, markAttached, readImage, readImageSync } from "../blob";
import { all, demoNow, get, run, tx } from "../db";
import type {
  CaseDoc, CaseStage, Claim, DocType, FieldKey, GapCase, ItemTag, ParsedDoc, SkipReason,
} from "../types";

/**
 * 기록에 남기는 시각(createdAt 등): 시연 시계 — 날짜는 today()(DEMO_TODAY), 하루 안의 시각은 실제.
 * 보낸 때·알림·접수 시각과 같은 시계여야 '준비한 때'가 '보낸 때'보다 늦게 보이지 않는다.
 * (경과 시간을 재는 값 — 보내는 중 표시 등 — 은 실제 시계를 쓴다)
 */
const stampNow = () => demoNow().toISOString();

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
    c.stage, c.skipReason, Math.round(c.paid), stampNow(), c.cardPaymentId,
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
  /** 지금 이 서류를 읽는 프로세스의 표와 리스가 끝나는 실제 시각(epoch ms). readState 'pending' + 살아 있는 리스 = 읽는 중 */
  leaseOwner?: string | null;
  leaseUntil?: number | null;
  /** 올릴 때의 판독 대기표 */
  ticket?: string | null;
}

interface RawDoc extends Omit<DocRow, "issues" | "parsed" | "reviewFields"> {
  issues: string;
  parsed: string | null;
  reviewFields: string;
}

// 이미지는 크므로 목록을 읽을 때는 싣지 않는다
const DOC_COLS = "id,caseId,userId,uploadedBy,source,docType,status,issues,confidence,createdAt,mime,sha256,parsed,reviewFields,"
  + "hospitalId,hospitalName,receiptNo,rxNo,chartNo,periodStart,periodEnd,claimId,transferSha256,readState,confirmedBy,leaseOwner,leaseUntil,ticket";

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

/**
 * 서류 이미지 (ci_docs.image 열 — 바이트 또는 S3 가리킴, src/lib/blob). 동기: S3 면 답이 올 때까지 주 스레드를 멈춘다 —
 * 요청 경로에서는 getDocImageAsync 를 쓴다. 행이 없거나 S3 객체가 없으면 undefined
 */
export function getDocImage(id: string, userId: string): { image: Buffer; mime: string } | undefined {
  const r = id ? get<{ image: Uint8Array; mime: string }>("SELECT image, mime FROM ci_docs WHERE id = ? AND userId = ?", String(id), userId) : undefined;
  if (!r) return undefined;
  const image = readImageSync(r.image);
  return image ? { image, mime: r.mime } : undefined;
}

/** getDocImage 의 비동기판 — S3 에서 읽는 동안 주 스레드를 멈추지 않는다 (이미지 API·받은 서류 검토) */
export async function getDocImageAsync(id: string, userId: string): Promise<{ image: Buffer; mime: string } | undefined> {
  const r = id ? get<{ image: Uint8Array; mime: string }>("SELECT image, mime FROM ci_docs WHERE id = ? AND userId = ?", String(id), userId) : undefined;
  if (!r) return undefined;
  const image = await readImage(r.image);
  return image ? { image, mime: r.mime } : undefined;
}

/**
 * image 는 ci_docs.image 열에 넣을 값 — db 보관이면 이미지 바이트, s3 보관이면 blob.keepImage 가 돌려준 가리킴(객체는 이미 있음).
 * id 는 미리 정한 서류 번호(blob.keepImage 로 객체를 먼저 쓸 때 — newDocId). 없으면 새로 만든다
 */
export type NewDoc = Omit<DocRow, "id" | "createdAt"> & { image: Uint8Array; id?: string };

/** 새 서류 번호 (doc_ + 무작위 14자리 16진) */
export const newDocId = (): string => `doc_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;

export function insertDoc(d: NewDoc): DocRow {
  const id = d.id ?? newDocId();
  run(
    `INSERT INTO ci_docs (id,caseId,userId,uploadedBy,source,docType,status,issues,confidence,createdAt,image,mime,sha256,parsed,reviewFields,
       hospitalId,hospitalName,receiptNo,rxNo,chartNo,periodStart,periodEnd,claimId,transferSha256,readState,leaseOwner,leaseUntil,ticket)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, d.caseId, d.userId, d.uploadedBy, d.source, d.docType, d.status, JSON.stringify(d.issues), Math.round(d.confidence),
    stampNow(), d.image, d.mime, d.sha256, d.parsed ? JSON.stringify(d.parsed) : null, JSON.stringify(d.reviewFields),
    d.hospitalId, d.hospitalName, d.receiptNo, d.rxNo, d.chartNo, d.periodStart, d.periodEnd, d.claimId, d.transferSha256, d.readState,
    d.leaseOwner ?? null, d.leaseUntil ?? null, d.ticket ?? null,
  );
  // S3 가리킴이면 이제 그 객체의 쓰임은 이 행이 말한다 (되돌리기의 비우기가 '쓰고 아직 붙이지 않은 객체'로 남기던 것을 푼다)
  markAttached(d.image);
  return getDoc(id, d.userId)!;
}

const DOC_COLUMNS = new Set([
  "caseId", "docType", "status", "issues", "confidence", "parsed", "reviewFields", "hospitalId", "hospitalName", "receiptNo", "rxNo",
  "chartNo", "periodStart", "periodEnd", "readState", "confirmedBy", "leaseOwner", "leaseUntil",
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
 * 보관한 이미지와 판독 결과를 지운다 — 지운·거부·중복 서류처럼 가지고 있을 까닭이 없는 건강정보를 남기지 않으려고
 * (전에는 남의 서류만 지워, '지웠어요'라고 한 서류의 이미지가 이미지 API 로 그대로 내려받아졌다).
 * 지문(sha256)과 사유는 남겨 '무엇을 왜 버렸는지'는 보관함에 보인다
 */
export function dropDocImage(id: string, userId: string): void {
  // S3 보관이면 가리킴을 먼저 읽어 두고, 열을 비운 뒤 객체를 지운다(트랜잭션이 끝난 뒤 — blob.forgetImage). 바이트(db)면 읽지 않는다
  const ref = blobDriver() === "s3" ? imageRefOf(id, userId) : null;
  run("UPDATE ci_docs SET image = ?, parsed = NULL WHERE id = ? AND userId = ?", new Uint8Array(0), id, userId);
  if (ref) forgetImage(ref, () => holdsImage(id, userId, ref));
}

/** 판독을 마치고 쓸 수 있는 서류의 이미지를 저장한다 — 올린 사진은 판독 차례에 위치 정보를 지운 사본을 만들고 나서야 저장한다 (db 보관) */
export function setDocImage(id: string, userId: string, image: Buffer): void {
  run("UPDATE ci_docs SET image = ? WHERE id = ? AND userId = ?", image, id, userId);
}

/**
 * S3 에 먼저 쓴 이미지의 가리킴을 붙인다 — 아직 그 서류가 있고, 거부되지 않았고, 이미지가 비어 있을 때만(조건부 UPDATE).
 * 붙였으면 true. false 면 부르는 쪽이 객체를 지운다(blob.discardObject)
 */
export function attachDocImage(id: string, userId: string, ref: Uint8Array): boolean {
  const ok = Number(run(
    "UPDATE ci_docs SET image = ? WHERE id = ? AND userId = ? AND status != 'rejected' AND length(image) = 0", ref, id, userId,
  ).changes) === 1;
  if (ok) markAttached(ref);
  return ok;
}

/** 열에 든 S3 가리킴 (이미지 바이트는 읽지 않는다 — 길이로 거른다). 없으면 null */
function imageRefOf(id: string, userId: string): Uint8Array | null {
  const r = get<{ image: Uint8Array }>(
    `SELECT image FROM ci_docs WHERE id = ? AND userId = ? AND length(image) > 0 AND length(image) <= ${MAX_REF_BYTES}`, id, userId,
  );
  return r ? new Uint8Array(r.image) : null;
}

/** 그 서류 행이 아직 이 가리킴을 갖고 있는가 (미뤄 둔 객체 지우기 직전에 — 트랜잭션이 되돌려졌으면 지우지 않는다) */
const holdsImage = (id: string, userId: string, ref: Uint8Array): boolean =>
  !!get<{ x: number }>("SELECT 1 AS x FROM ci_docs WHERE id = ? AND userId = ? AND image = ?", id, userId, ref);

/** 서류 행을 지운다 (동의 거두기). S3 보관이면 객체도 지운다(트랜잭션이 끝난 뒤) */
export function deleteDoc(id: string, userId: string): void {
  const ref = blobDriver() === "s3" ? imageRefOf(id, userId) : null;
  run("DELETE FROM ci_docs WHERE id = ? AND userId = ?", id, userId);
  if (ref) forgetImage(ref, () => holdsImage(id, userId, ref));
}

/** 고아 정리용: 이 서류 행이 이 가리킴을 갖고 있는가 · 그 행이 있는가 */
export function docImageRefState(id: string, userId: string, ref: Uint8Array): "held" | "row" | "none" {
  if (holdsImage(id, userId, ref)) return "held";
  return get<{ x: number }>("SELECT 1 AS x FROM ci_docs WHERE id = ? AND userId = ?", id, userId) ? "row" : "none";
}

/** 고아 정리용: S3 가리킴을 가진 서류 행 (객체가 없는 가리킴을 찾으려고) */
export const docImageRefs = (): { id: string; userId: string; image: Uint8Array }[] =>
  all<{ id: string; userId: string; image: Uint8Array }>(
    `SELECT id, userId, image FROM ci_docs WHERE length(image) > 0 AND length(image) <= ${MAX_REF_BYTES} ORDER BY id`,
  );

/** 이 서류에 이미지가 남아 있는가 (이미지를 읽지 않고 길이만 본다) */
export const hasDocImage = (id: string, userId: string): boolean =>
  (get<{ n: number }>("SELECT length(image) AS n FROM ci_docs WHERE id = ? AND userId = ?", id, userId)?.n ?? 0) > 0;

/** 판독 대기표로 올린 서류를 찾는다 (다른 프로세스가 받은 올리기의 진행을 물을 때) */
export function docByTicket(ticket: string, userId: string): DocRow | undefined {
  const r = ticket ? get<RawDoc>(`SELECT ${DOC_COLS} FROM ci_docs WHERE ticket = ? AND userId = ? ORDER BY rowid DESC LIMIT 1`, ticket, userId) : undefined;
  return r && toDoc(r);
}

// ───────────────────────── 리스 (jobs.ts) ─────────────────────────

/**
 * 올린 사진 가운데 아직 읽는 중(받았지만 결과가 없음)인 장수 — 사람별 대기 상한(gate.MAX_PER_PERSON)을 센다.
 * 리스가 끝난 것(읽던 프로세스가 멈춤 — 곧 tick 이 '다시 올려 주세요'로 끝낸다)은 세지 않는다 — 멈춘 서버 때문에 다시 올리기가 막히지 않게
 */
export const inflightUploads = (userId: string, now: number = Date.now()): number =>
  get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM ci_docs WHERE userId = ? AND claimId IS NULL AND source != 's24' AND readState = 'pending' AND leaseUntil >= ?", userId, now,
  )!.n;

/** 리스가 끝났는데 아직 읽는 중인 올린 사진 (그 프로세스가 멈췄다) */
export const staleUploads = (now: number): DocRow[] =>
  all<RawDoc>(
    `SELECT ${DOC_COLS} FROM ci_docs WHERE claimId IS NULL AND source != 's24' AND readState = 'pending' AND (leaseUntil IS NULL OR leaseUntil < ?) ORDER BY rowid`, now,
  ).map(toDoc);

/**
 * 멈춘 올리기를 '쓸 수 없음'으로 끝낸다 — 아직 그 리스가 끝난 채일 때만(조건부 UPDATE). 이미지는 처음부터 저장하지 않았다(판독이 끝나야 저장).
 * 끝냈으면 true
 */
export function failStaleUpload(id: string, now: number, issue: string): boolean {
  return Number(run(
    `UPDATE ci_docs SET status = 'rejected', readState = 'done', issues = ?, reviewFields = '[]', image = ?, parsed = NULL, leaseOwner = NULL, leaseUntil = NULL
      WHERE id = ? AND readState = 'pending' AND (leaseUntil IS NULL OR leaseUntil < ?)`,
    JSON.stringify([issue]), new Uint8Array(0), id, now,
  ).changes) === 1;
}

/** owner 가 쥔 리스(검토 중인 청구서 · 읽는 중인 서류)를 until 까지 늘린다 */
export function renewLeases(owner: string, until: number): void {
  run("UPDATE ci_claims SET leaseUntil = ? WHERE leaseOwner = ? AND reviewState = 'running'", until, owner);
  run("UPDATE ci_docs SET leaseUntil = ? WHERE leaseOwner = ? AND readState = 'pending'", until, owner);
}

/** 서류 한 장의 리스를 잡는다: 읽는 중이 아니거나(리스 없음) 리스가 끝났을 때만. 잡았으면 true */
export function takeDocLease(id: string, owner: string, now: number, until: number): boolean {
  return Number(run(
    "UPDATE ci_docs SET leaseOwner = ?, leaseUntil = ? WHERE id = ? AND readState = 'pending' AND (leaseOwner IS NULL OR leaseUntil IS NULL OR leaseUntil < ?)",
    owner, until, id, now,
  ).changes) === 1;
}

/** 아직 owner 가 리스를 쥐고 있는, 읽는 중인 서류인가 */
export const holdsDocLease = (id: string, owner: string): boolean =>
  !!get<{ id: string }>("SELECT id FROM ci_docs WHERE id = ? AND readState = 'pending' AND leaseOwner = ?", id, owner);

/**
 * 읽은 결과를 쓴다 — 아직 owner 가 그 서류의 리스를 쥐고 있을 때만(같은 트랜잭션에서 확인). 리스를 놓는다. 썼으면 true.
 * 리스가 끝나 다른 프로세스가 이어받았으면 이 결과(뒤늦게 끝난 판독)는 버린다
 */
export function finishDocRead(id: string, owner: string, patch: Partial<Omit<DocRow, "id" | "userId" | "createdAt">>): boolean {
  return tx(() => {
    if (!holdsDocLease(id, owner)) return false;
    updateDoc(id, { ...patch, leaseOwner: null, leaseUntil: null });
    return true;
  });
}

/** 청구서의 받은 서류 가운데 지금 잡을 수 있는 것(읽는 중이 아니거나 리스가 끝난 것), 받은 순서대로 */
export const freeReceivedDocs = (claimId: string, now: number): DocRow[] =>
  all<RawDoc>(
    `SELECT ${DOC_COLS} FROM ci_docs WHERE claimId = ? AND readState = 'pending' AND (leaseOwner IS NULL OR leaseUntil IS NULL OR leaseUntil < ?)
      ORDER BY createdAt, rowid`, claimId, now,
  ).map(toDoc);

// ───────────────────────── 청구서 ─────────────────────────

export type ReviewState = "none" | "queued" | "running" | "done" | "partial" | "failed";

/**
 * 청구서의 상태. 계약(Claim.state)의 draft·sent 사이에 청구이음 안에서만 쓰는 sending(보내는 중)을 둔다.
 * 상태는 조건부 UPDATE(claimTransition)로만 바꾼다: draft → sending(보내기를 누름) → sent(접수) 또는 draft(실패).
 * sending 인 동안에는 지우기·빼기를 받지 않는다.
 */
export type ClaimState = "draft" | "sending" | "sent";

/** 건별 예상 금액 (청구서를 만들 때와 서류 검토 뒤에 적어 둔다) */
export interface CaseEstSnap { amount: number; low: number; high: number; exact: boolean }

export interface ClaimRow extends Omit<Claim, "state"> {
  state: ClaimState;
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
  /** 서류 검토를 돌리는 프로세스의 표와 리스 끝 (실제 시각 epoch ms). 보기(ClaimView)에는 내보내지 않는다 */
  leaseOwner?: string | null;
  leaseUntil?: number | null;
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

/**
 * 서류 검토를 (다시) 시작해야 하는 보낸 청구서 — 대기(queued)이거나, 읽는 중인데 리스가 끝났다(그 프로세스가 멈췄다).
 * 다른 프로세스가 살아 있는 리스로 읽고 있는 청구서는 넣지 않는다 (전에는 읽는 중인 청구서를 무조건 다시 세웠다)
 */
export const claimsToResume = (userId: string, now: number): ClaimRow[] =>
  all<RawClaim>(
    `SELECT * FROM ci_claims WHERE userId = ? AND state = 'sent'
       AND (reviewState = 'queued' OR (reviewState = 'running' AND (leaseOwner IS NULL OR leaseUntil IS NULL OR leaseUntil < ?)))
     ORDER BY createdAt, rowid`,
    userId, now,
  ).map(toClaim);

/**
 * 서류 검토의 리스를 잡는다(조건부 UPDATE 하나): 대기 중이거나, 읽는 중인데 리스가 없거나 끝났을 때만 owner 가 잡고 '읽는 중'으로 둔다.
 * 잡았으면 true — 다른 프로세스가 살아 있는 리스로 돌고 있으면 false
 */
export function takeReviewLease(id: string, owner: string, now: number, until: number): boolean {
  return Number(run(
    `UPDATE ci_claims SET reviewState = 'running', leaseOwner = ?, leaseUntil = ?
      WHERE id = ? AND state = 'sent'
        AND (reviewState = 'queued' OR (reviewState = 'running' AND (leaseOwner IS NULL OR leaseUntil IS NULL OR leaseUntil < ?)))`,
    owner, until, id, now,
  ).changes) === 1;
}

/** owner 가 아직 이 청구서의 검토 리스를 쥐고 있는가 */
export const holdsReviewLease = (id: string, owner: string): boolean =>
  !!get<{ id: string }>("SELECT id FROM ci_claims WHERE id = ? AND reviewState = 'running' AND leaseOwner = ?", id, owner);

/** 검토 작업이 실패했다 — owner 가 아직 리스를 쥐고 있을 때만 '실패'로 적고 리스를 놓는다. 적었으면 true */
export function failReviewLease(id: string, owner: string, error: string): boolean {
  return Number(run(
    "UPDATE ci_claims SET reviewState = 'failed', reviewError = ?, leaseOwner = NULL, leaseUntil = NULL WHERE id = ? AND leaseOwner = ? AND reviewState = 'running'",
    error, id, owner,
  ).changes) === 1;
}

/** 진행 수 = 읽기가 끝난(읽음·읽지 못함) 받은 서류 수 — 더하기가 아니라 세기라 전체를 넘지 않는다 (전에는 46/26 처럼 넘었다) */
export const syncReviewDone = (id: string) =>
  run("UPDATE ci_claims SET reviewDone = (SELECT COUNT(*) FROM ci_docs WHERE claimId = ? AND readState IN ('done','failed')) WHERE id = ?", id, id);

/** 지급 알림을 보냈다고 적는다 — 아직 보내지 않았을 때만(조건부 UPDATE). 적었으면 true: 이 호출이 알림을 보낸다 */
export const markPaidNotified = (id: string): boolean =>
  Number(run("UPDATE ci_claims SET paidNotified = 1 WHERE id = ? AND paidNotified = 0", id).changes) === 1;

/** 때가 된 일을 살펴야 할 사람: 보내는 중인 청구서 · 지급 알림 전이거나 검토가 끝나지 않은 보낸 청구서가 있는 사람 */
export const usersWithDueClaims = (): string[] =>
  all<{ userId: string }>(
    `SELECT DISTINCT userId FROM ci_claims
      WHERE state = 'sending' OR (state = 'sent' AND (paidNotified = 0 OR reviewState IN ('queued','running')))
      ORDER BY userId`,
  ).map((r) => r.userId);

/** 건이 있는 사람 ('찾기'를 한 사람) */
export const usersWithCases = (): string[] => all<{ userId: string }>("SELECT DISTINCT userId FROM ci_cases ORDER BY userId").map((r) => r.userId);

/** 작성 중(보내기를 기다리는) 청구서 전부 */
export const draftClaimsAll = (): ClaimRow[] => all<RawClaim>("SELECT * FROM ci_claims WHERE state = 'draft' ORDER BY createdAt, rowid").map(toClaim);

// ───────────────────────── 한 번만 보내는 알림의 기록 (ci_notices) ─────────────────────────

/**
 * 알림 기록을 남긴다 — 같은 key 가 이미 있으면 아무것도 하지 않는다. 남겼으면 true: 이 호출이 알림을 보낸다.
 * INSERT … ON CONFLICT DO NOTHING 한 문장이라 두 프로세스가 같은 순간 불러도 하나만 true 다
 */
export function recordNotice(key: string, userId: string, kind: string, refId: string, day: string): boolean {
  return Number(run(
    "INSERT INTO ci_notices (key, userId, kind, refId, day, at) VALUES (?,?,?,?,?,?) ON CONFLICT(key) DO NOTHING",
    key, userId, kind, refId, day, stampNow(),
  ).changes) === 1;
}

/** 그 일(refId)에 대해 보낸 알림의 날짜들, 이른 것부터 */
export const noticeDays = (kind: string, refId: string): string[] =>
  all<{ day: string }>("SELECT day FROM ci_notices WHERE kind = ? AND refId = ? ORDER BY day", kind, refId).map((r) => r.day);

// ───────────────────────── 이상 신호 (ci_anomalies) ─────────────────────────

/**
 * 건 하나에 붙은 이상 신호 (판정은 @/lib/ai/anomaly, 저장·알림은 claims/anomaly.ts).
 * inTotal: 받을 돈 합계에 세는가 — 같은 진료로 보이는 짝 가운데 의심 쪽(사람이 고친 칸·등록되지 않은 기관·올린 서류로만 생긴 건·나중에 생긴 건)은
 * false 라 합계에 한 번만 들어간다. at: 처음 신호가 붙은 때(시연 시계)
 */
export interface CaseAnomaly {
  caseId: string;
  kind: AnomalyKind;
  why: string;
  mateId: string | null;
  inTotal: boolean;
  at: string;
}
interface RawAnomaly extends Omit<CaseAnomaly, "inTotal"> { userId: string; inTotal: number }

export const anomaliesOfUser = (userId: string): CaseAnomaly[] =>
  all<RawAnomaly>("SELECT * FROM ci_anomalies WHERE userId = ? ORDER BY caseId", userId)
    .map(({ userId: _u, inTotal, ...r }) => ({ ...r, inTotal: inTotal === 1 }));

/** 그 사람의 이상 신호를 통째로 갈아 끼운다. 같은 건의 같은 신호는 처음 붙은 때(at)를 그대로 둔다 */
export function saveAnomalies(userId: string, list: readonly Omit<CaseAnomaly, "at">[]): void {
  const before = new Map(anomaliesOfUser(userId).map((a) => [a.caseId, a]));
  run("DELETE FROM ci_anomalies WHERE userId = ?", userId);
  for (const a of list) {
    const old = before.get(a.caseId);
    run(
      "INSERT INTO ci_anomalies (caseId,userId,kind,why,mateId,inTotal,at) VALUES (?,?,?,?,?,?,?)",
      a.caseId, userId, a.kind, a.why, a.mateId, a.inTotal ? 1 : 0, old && old.kind === a.kind ? old.at : stampNow(),
    );
  }
}

export function insertClaim(c: Pick<ClaimRow, "id" | "userId" | "policyId" | "caseIds" | "draftedBy" | "estAmount" | "account"
  | "estLow" | "estHigh" | "estExact" | "caseEst">): ClaimRow {
  run(
    `INSERT INTO ci_claims (id,userId,policyId,caseIds,state,draftedBy,estAmount,account,createdAt,estLow,estHigh,estExact,caseEst)
     VALUES (?,?,?,?,'draft',?,?,?,?,?,?,?,?)`,
    c.id, c.userId, c.policyId, JSON.stringify(c.caseIds), c.draftedBy, Math.round(c.estAmount), c.account, stampNow(),
    Math.round(c.estLow), Math.round(c.estHigh), c.estExact ? 1 : 0, JSON.stringify(c.caseEst),
  );
  return getClaimRow(c.id)!;
}

const CLAIM_COLUMNS = new Set([
  "state", "sentBy", "transmissionNo", "receiptNo", "estAmount", "sentAt", "paidNotified", "estLow", "estHigh", "estExact", "caseEst",
  "reviewState", "reviewTotal", "reviewDone", "reviewError", "lastError", "lastErrorAt", "leaseOwner", "leaseUntil",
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

/**
 * 청구서 상태를 from 일 때만 to 로 바꾼다(조건부 UPDATE 하나). 바꿨으면 true.
 * 보내기와 지우기가 겹쳐도 둘 중 하나만 이긴다 — 프로세스 안의 잠금이 아니라 DB 가 정한다.
 * patch 의 열도 같은 문장에서 함께 고친다.
 */
export function claimTransition(id: string, from: ClaimState, to: ClaimState, patch: Partial<Omit<ClaimRow, "id" | "userId" | "createdAt" | "state">> = {}): boolean {
  const keys = Object.keys(patch).filter((k) => CLAIM_COLUMNS.has(k) && k !== "state") as (keyof typeof patch)[];
  const values = keys.map((k) => {
    const v = patch[k];
    if (k === "caseEst") return JSON.stringify(v ?? {});
    if (k === "estExact") return v ? 1 : 0;
    return (v ?? null) as string | number | null;
  });
  const set = ["state = ?", ...keys.map((k) => `"${k}" = ?`)].join(", ");
  return Number(run(`UPDATE ci_claims SET ${set} WHERE id = ? AND state = ?`, to, ...values, id, from).changes) === 1;
}

/** 작성 중(draft)인 청구서만 지운다. 보내는 중·보낸 청구서면 지우지 않고 false */
export const deleteDraftClaim = (id: string): boolean =>
  Number(run("DELETE FROM ci_claims WHERE id = ? AND state = 'draft'", id).changes) === 1;

/** 보내는 중(sending)에 남은 청구서 (멈춘 보내기를 되살피려고) */
export const sendingClaimsOf = (userId: string): ClaimRow[] =>
  all<RawClaim>("SELECT * FROM ci_claims WHERE userId = ? AND state = 'sending' ORDER BY createdAt, rowid", userId).map(toClaim);

// ───────────────────────── 청구서 덧정보 (ci_claim_meta) ─────────────────────────

/**
 * 청구서마다 덧붙여 두는 값 — 계약(Claim)에도 ci_claims 열에도 없는 것 (schema.ts 의 ci_claim_meta — 모듈 스키마로 옮겨 요청 중 DDL 0).
 *   sending: 보내기를 시작한 실제 시각(경과 시간을 재려고 실제 시계)·누른 사람·그 프로세스의 표 — 멈춘 보내기를 알아보는 데 쓴다
 *   sentRough: 보낼 때의 예상 금액 범위 — 서류를 읽은 뒤 금액이 어림보다 줄었으면 그 이유를 보여 주려고
 *   unreadable: 자동 다시 읽기까지 다 써도 읽지 못한 서류가 남아 '읽지 못함'으로 검토를 붙였다
 *   staffNotified: '보험사 담당자가 원본을 확인해요' 알림을 보냈다 (한 번만)
 */
export interface ClaimMeta {
  sending?: { at: string; by: string; token: string } | null;
  sentEst?: Record<string, CaseEstSnap> | null;
  unreadable?: boolean;
  unreadableAt?: string | null;
  staffNotified?: boolean;
  /**
   * 청구서를 만들 때 같은 날 공제를 함께 나누는 짝 건이라 저절로 함께 넣은 건: { 넣은 건 id → 그 건을 부른 건 id }.
   * 청구서 화면이 '같은 날 … 건도 함께 넣었어요'를 말할 때 쓴다
   */
  partnersAdded?: Record<string, string> | null;
  /** 작성 중에 마지막으로 담긴 진료를 바꾼 사람 (이 진료 빼기 · 뒤로 → 다시 고르기). 바꾼 적이 없으면 없다 */
  revisedBy?: string | null;
}

export function claimMeta(id: string): ClaimMeta {
  const r = get<{ data: string }>("SELECT data FROM ci_claim_meta WHERE claimId = ?", id);
  return r ? (JSON.parse(r.data) as ClaimMeta) : {};
}

export function patchClaimMeta(id: string, patch: Partial<ClaimMeta>): void {
  const next = { ...claimMeta(id), ...patch };
  run("INSERT INTO ci_claim_meta (claimId, data) VALUES (?, ?) ON CONFLICT(claimId) DO UPDATE SET data = excluded.data", id, JSON.stringify(next));
}

/** 작성 중인 청구서에 담긴 건을 바꾼다 (claims.removeFromDraft — 몇 건만 뺄 때). 보낸 청구서는 바꾸지 않는다 */
export const setDraftCases = (id: string, caseIds: readonly string[]) =>
  run("UPDATE ci_claims SET caseIds = ? WHERE id = ? AND state = 'draft'", JSON.stringify(caseIds), id);


