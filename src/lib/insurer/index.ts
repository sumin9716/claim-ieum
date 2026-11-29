/**
 * 우체국보험(가상)의 접수·심사·지급.
 *
 * 실제 처리 흐름(우체국보험 '보험금 청구 절차 안내' 기준):
 *   접수 → 지급대상 조회·구비서류 검토(모자라면 보완 요청) → 즉시지급 건은 바로 지급 /
 *   심사 대상 건은 우체국금융개발원 보험지급심사팀의 서류 심사(조사 대상이면 조사) → 지급 결정.
 *   지급 기일은 접수 후 3영업일(조사가 필요하면 10영업일), 금융업무 마감(16:30) 뒤 접수는 다음 영업일 접수로 본다.
 * 시연에서는 이 과정을 시간 경과로 흉내 낸다(접수 → 20초 뒤 심사 중 → 60초 뒤 지급 완료).
 * 다만 실손24 로 받은 서류는 접수 뒤에 읽어야 금액이 정해지므로, 그 서류의 검토 결과가 붙기 전에는
 * 60초가 지나도 '심사 중'에 머문다(어림 금액으로 지급하지 않는다 — v3 검토 money-4·flow-2).
 *
 * 시각: 접수번호의 날짜와 화면의 접수 시각·지급 기한은 시연 시계(db.demoNow — 날짜는 today())를 따르고,
 * 심사 단계를 정하는 경과 시간은 실제 시각으로 잰다.
 *
 * 가상 설정: 실제 우체국보험과 연동하지 않는다. 접수번호 형식·심사 단계 이름은 지어낸 것이다.
 */
import { AppError, getUser, policiesOf } from "../core";
import { addDays } from "../dates";
import { all, demoNow, get, kstDate, run, tx } from "../db";
import type { ClaimStatus, DocType } from "../types";

export interface ClaimSubmission {
  claimId: string;
  userId: string;
  insuredName: string;
  policyId: string;
  product: string;
  /** 지급 계좌 — 계약자 본인 명의만 받는다 */
  account: string;
  estAmount: number;
  /** 실손24 전송번호. 사진 서류만 낸 청구면 null */
  transmissionNo: string | null;
  cases: { hospitalName: string; date: string; kind: string; paid: number; estimate: number }[];
  docs: { docType: DocType | "unknown"; source: string; sha256: string }[];
  /** 가족이 작성했으면 그 이름 */
  draftedByName: string | null;
}

/**
 * 인터넷·모바일로 접수할 수 있는 금액: 건별 1,000만원 이하 (우체국보험 공식 안내. 넘으면 창구 방문).
 * 가상 데이터에는 이 한도에 닿는 청구가 없다.
 */
export const ONLINE_CLAIM_LIMIT = 10_000_000;

const bad = (message: string) => new AppError(message, 400);

/**
 * 청구를 접수하고 접수번호(EP-YYYYMMDD-일련번호)를 돌려준다.
 * 보험금은 계약자 본인 명의 계좌로만 지급한다 — 계좌가 본인 것과 다르면 받지 않는다(AppError 400).
 * 같은 청구(claimId)가 다시 오면 새로 접수하지 않고 처음 접수번호를 돌려준다(두 번 누름 방지).
 */
/** now: 접수한 실제 시각 (생략하면 지금). 화면의 접수 시각은 그 순간의 시연 시계(demoNow)로 적는다 */
export function receiveClaim(s: ClaimSubmission, now: Date = new Date()): { receiptNo: string } {
  if (!s || typeof s.claimId !== "string" || !s.claimId.trim()) throw bad("청구서 번호가 없어요.");
  const user = getUser(s.userId);
  if (!user) throw new AppError("계약자를 찾지 못했어요.", 404);
  // 타인이 보험금을 대신 받을 수 없다 (실손24 나의부모/제3자 청구 규칙, 우체국 모바일 청구의 '피보험자 = 수익자' 조건)
  if (typeof s.account !== "string" || s.account !== user.account) throw bad("보험금은 계약자 본인 명의 계좌로만 받을 수 있어요.");
  if (s.insuredName !== user.name) throw bad("청구서의 피보험자 이름이 계약자와 달라요.");
  if (!policiesOf(user.id).some((p) => p.id === s.policyId)) throw bad("이 계약자의 보험 계약이 아니에요.");
  if (!Number.isFinite(s.estAmount) || s.estAmount < 0) throw bad("청구 금액이 올바르지 않아요.");
  if (s.estAmount > ONLINE_CLAIM_LIMIT) throw bad("1,000만원이 넘는 청구는 우체국 창구에서 접수해야 해요.");
  if (!Array.isArray(s.cases) || s.cases.length === 0) throw bad("청구할 진료가 없어요.");
  if (!Array.isArray(s.docs)) throw bad("제출 서류 목록이 올바르지 않아요.");

  const cases = s.cases.map((c) => ({
    hospitalName: String(c.hospitalName ?? ""), date: String(c.date ?? ""), kind: String(c.kind ?? ""),
    paid: Number(c.paid) || 0, estimate: Number(c.estimate) || 0,
  }));
  const docs = s.docs.map((d) => ({ docType: String(d.docType ?? "unknown"), source: String(d.source ?? ""), sha256: String(d.sha256 ?? "") }));

  return tx(() => {
    const dup = get<{ receiptNo: string; userId: string }>("SELECT receiptNo, userId FROM ins_claims WHERE claimId = ?", s.claimId);
    if (dup) {
      if (dup.userId !== user.id) throw new AppError("이미 다른 계약자의 청구로 접수된 번호예요.", 409);
      return { receiptNo: dup.receiptNo };
    }
    // 번호의 날짜는 시연 기준일(today)이다 — 접수 시각(시연 시계)의 한국 날짜와 같다. 일련번호는 그날 안에서 1부터 센다
    const receivedAt = demoNow(now);
    const prefix = `EP-${kstDate(receivedAt).replaceAll("-", "")}-`;
    const last = get<{ n: number | null }>(
      "SELECT MAX(CAST(SUBSTR(receiptNo, ?) AS INTEGER)) AS n FROM ins_claims WHERE receiptNo LIKE ?", prefix.length + 1, `${prefix}%`,
    )?.n ?? 0;
    const receiptNo = prefix + String(last + 1).padStart(5, "0");
    run(
      "INSERT INTO ins_claims (receiptNo,receivedAt,clockAt,claimId,userId,insuredName,policyId,product,account,estAmount,transmissionNo,cases,docs,draftedByName)"
      + " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      receiptNo, receivedAt.toISOString(), now.toISOString(), s.claimId, user.id, user.name, s.policyId, String(s.product ?? ""), user.account,
      Math.round(s.estAmount), s.transmissionNo || null, JSON.stringify(cases), JSON.stringify(docs), s.draftedByName || null,
    );
    return { receiptNo };
  });
}

// ───────────────────────── 심사 진행 (시간 경과로 흉내) ─────────────────────────

/**
 * 시연용 심사 진행: 접수 → 20초 뒤 심사 중 → 60초 뒤 지급 완료 (경과 시간만 본 단계).
 * 실제 접수 건의 단계는 stageOf 가 정한다 — 읽어야 할 서류가 있으면 검토 결과가 붙을 때까지 지급하지 않는다.
 */
export const REVIEW_AFTER_SEC = 20;
export const PAID_AFTER_SEC = 60;
export function claimStatus(sentAt: string, now: Date): ClaimStatus {
  const sec = (now.getTime() - Date.parse(sentAt)) / 1000;
  if (sec >= PAID_AFTER_SEC) return "paid";
  if (sec >= REVIEW_AFTER_SEC) return "reviewing";
  return "received";
}

/** 시연의 세 단계를 화면에 보여 줄 말. real 은 그 단계가 실제 절차의 어디에 해당하는지 */
export const STAGE_LABELS: Record<ClaimStatus, { label: string; real: string }> = {
  received: { label: "접수", real: "접수 · 지급대상 조회와 구비서류 검토" },
  reviewing: { label: "심사 중", real: "즉시지급 대상이 아니면 우체국금융개발원 보험지급심사팀의 서류 심사" },
  paid: { label: "지급 완료", real: "지급 결정 · 계약자 본인 명의 계좌로 입금" },
};

/** 실제 처리 흐름 (화면 안내용). stage 는 시연의 세 단계 가운데 어디에 묶이는지 */
export const PROCESS_STEPS: readonly { stage: ClaimStatus; title: string; detail: string }[] = [
  { stage: "received", title: "접수", detail: "창구·우편·팩스·인터넷·모바일·실손24. 금융업무 마감(16:30) 뒤에 들어온 건은 다음 영업일 접수" },
  { stage: "received", title: "서류 검토", detail: "지급대상 조회와 구비서류 검토. 모자라면 보완 요청" },
  { stage: "reviewing", title: "즉시지급 또는 심사", detail: "즉시지급 건은 바로 지급, 심사 대상 건은 우체국금융개발원 보험지급심사팀이 서류 심사" },
  { stage: "reviewing", title: "조사 (필요할 때만)", detail: "현장·병원 조사가 필요하면 접수일부터 10영업일 이내" },
  { stage: "paid", title: "지급", detail: "접수 후 3영업일 이내에 계약자 본인 명의 계좌로 지급" },
];

/** 실제 지급 기일: 접수 후 3영업일, 조사가 필요하면 10영업일 */
export const PAY_BUSINESS_DAYS = 3;
export const PAY_BUSINESS_DAYS_IF_INVESTIGATED = 10;

const isWeekend = (iso: string) => {
  const day = new Date(iso + "T00:00:00Z").getUTCDay();
  return day === 0 || day === 6;
};
const nextBusinessDay = (iso: string) => {
  let d = addDays(iso, 1);
  while (isWeekend(d)) d = addDays(d, 1);
  return d;
};

/**
 * 실제라면 언제까지 지급되는가: 접수일(마감 16:30 뒤·주말 접수는 다음 영업일)부터 3영업일 뒤 날짜.
 * 토·일만 쉬는 날로 친다 — 공휴일은 반영하지 않은 모의 계산이다.
 */
export function payDueDate(receivedAt: string, businessDays: number = PAY_BUSINESS_DAYS): string {
  // 한국 시각으로 옮겨 날짜와 시각을 본다
  const kst = new Date(Date.parse(receivedAt) + 9 * 3600 * 1000);
  let day = kst.toISOString().slice(0, 10);
  const afterClose = kst.getUTCHours() * 60 + kst.getUTCMinutes() > 16 * 60 + 30;
  if (isWeekend(day) || afterClose) day = nextBusinessDay(day);
  for (let i = 0; i < businessDays; i++) day = nextBusinessDay(day);
  return day;
}

// ───────────────────────── 서류 검토 결과 ─────────────────────────

/**
 * 접수 뒤 받은 서류를 OCR 로 읽은 결과. 청구이음이 붙여 두고 접수 화면이 보여 준다.
 * 실손24 로 온 서류는 전송되는 순간에야 보험사에 도착하므로, 금액은 접수한 다음에 확정된다.
 */
export interface ClaimReview {
  /** 서류로 확정한 지급 예정액 */
  payable: number;
  /** 산출 근거 (공제·자기부담·보상 제외 등) */
  lines: { label: string; amount: number }[];
  /** 서류별 판정 */
  docs: { docType: string; status: string; issues: string[] }[];
  /** 보상 제외 사유·확인 필요 같은 주의 문구 */
  flags: string[];
}

function cleanReview(r: ClaimReview): ClaimReview {
  const wrong = () => bad("서류 검토 결과의 모양이 올바르지 않아요.");
  if (!r || typeof r !== "object") throw wrong();
  if (!Number.isFinite(r.payable) || r.payable < 0) throw wrong();
  if (!Array.isArray(r.lines) || !Array.isArray(r.docs) || !Array.isArray(r.flags)) throw wrong();
  return {
    payable: Math.round(r.payable),
    lines: r.lines.map((l) => {
      if (!l || typeof l.label !== "string" || !Number.isFinite(l.amount)) throw wrong();
      return { label: l.label, amount: l.amount };
    }),
    docs: r.docs.map((d) => {
      if (!d || typeof d.docType !== "string" || typeof d.status !== "string" || !Array.isArray(d.issues)) throw wrong();
      return { docType: d.docType, status: d.status, issues: d.issues.map(String) };
    }),
    flags: r.flags.map(String),
  };
}

/**
 * 서류를 다 읽은 검토 결과인가: 읽지 못했거나(failed) 아직 읽지 않은(pending) 서류가 남아 있으면 금액이 정해지지 않았다.
 * 사람이 확인해야 하는 서류(review)는 읽기는 끝난 것으로 본다 — 확인은 심사의 몫이다(모의 규칙).
 */
export const reviewComplete = (r: ClaimReview | null): boolean =>
  !!r && !r.docs.some((d) => d.status === "failed" || d.status === "pending");

/**
 * 접수 건에 서류 검토 결과를 붙인다. 지급 전이면 다시 붙여 새 결과로 바꿀 수 있다.
 * 이미 지급을 마친 건은 금액을 바꾸지 않는다(AppError 409) — 지급 알림과 지급액이 어긋나지 않게 하려고.
 * now: 붙인 실제 시각 (생략하면 지금). reviewedAt 은 화면에 보이는 시각이라 시연 시계로 적는다.
 */
export function attachReview(receiptNo: string, review: ClaimReview, now: Date = new Date()): void {
  const clean = cleanReview(review);
  const row = receiptNo ? get<ClaimRow>("SELECT * FROM ins_claims WHERE receiptNo = ?", receiptNo) : undefined;
  if (!row) throw new AppError("접수 건을 찾지 못했어요.", 404);
  if (stageOf(row, now).status === "paid") throw new AppError("이미 지급을 마친 청구라 서류 검토 결과를 바꿀 수 없어요.", 409);
  run("UPDATE ins_claims SET review = ?, reviewedAt = ? WHERE receiptNo = ?", JSON.stringify(clean), demoNow(now).toISOString(), receiptNo);
}

/** 접수 건의 서류 검토 결과. 아직 없으면(접수 건이 없을 때도) null */
export function getReview(receiptNo: string): ClaimReview | null {
  const r = receiptNo ? get<{ review: string | null }>("SELECT review FROM ins_claims WHERE receiptNo = ?", receiptNo) : undefined;
  return r?.review ? (JSON.parse(r.review) as ClaimReview) : null;
}

// ───────────────────────── 접수함 ─────────────────────────

export interface InboxRow extends ClaimSubmission {
  receiptNo: string;
  receivedAt: string;
  status: ClaimStatus;
  // ── 아래는 계약에 덧붙인 선택 항목 ──
  /** 서류 검토 결과와 붙인 시각 (아직 없으면 null) */
  review?: ClaimReview | null;
  reviewedAt?: string | null;
  /**
   * 지급 완료일 때의 지급액. 접수 뒤 읽을 서류(실손24 전송)가 있는 건은 언제나 서류 검토 결과의 지급액이고,
   * 사진 서류만 낸 건(보내기 전에 이미 읽어 금액을 정한 건)은 검토 결과가 없으면 청구서의 예상액이다. 지급 전이면 null
   */
  paidAmount?: number | null;
  /** 실제 절차라면 지급될 기한 (접수 후 3영업일) */
  payDue?: string;
  /** 접수 뒤 읽어야 할 서류가 있어 검토 결과를 기다리는 중 (이때는 시간이 지나도 '심사 중'에 머문다) */
  waitingForReview?: boolean;
}

interface ClaimRow {
  receiptNo: string; receivedAt: string; clockAt: string; claimId: string; userId: string; insuredName: string; policyId: string; product: string;
  account: string; estAmount: number; transmissionNo: string | null; cases: string; docs: string; draftedByName: string | null;
  review: string | null; reviewedAt: string | null;
}

/** 접수 뒤 읽어야 금액이 정해지는 서류(실손24 로 받은 서류)가 있는 접수 건인가 */
const needsReview = (r: Pick<ClaimRow, "transmissionNo" | "docs">) =>
  !!r.transmissionNo || (JSON.parse(r.docs) as ClaimSubmission["docs"]).some((d) => d.source === "s24");

/**
 * 접수 건의 단계. 경과 시간(claimStatus)을 따르되, 읽어야 할 서류가 있는 건은
 * 다 읽은 검토 결과(reviewComplete)가 붙기 전까지 '지급 완료'로 넘어가지 않는다.
 */
function stageOf(r: ClaimRow, now: Date): { status: ClaimStatus; waiting: boolean; review: ClaimReview | null } {
  const review = r.review ? (JSON.parse(r.review) as ClaimReview) : null;
  const waiting = needsReview(r) && !reviewComplete(review);
  const byTime = claimStatus(r.clockAt, now);
  return { status: byTime === "paid" && waiting ? "reviewing" : byTime, waiting, review };
}

function toInboxRow(r: ClaimRow, now: Date): InboxRow {
  const { status, waiting, review } = stageOf(r, now);
  return {
    receiptNo: r.receiptNo, receivedAt: r.receivedAt, status,
    claimId: r.claimId, userId: r.userId, insuredName: r.insuredName, policyId: r.policyId, product: r.product, account: r.account,
    estAmount: r.estAmount, transmissionNo: r.transmissionNo,
    cases: JSON.parse(r.cases) as ClaimSubmission["cases"], docs: JSON.parse(r.docs) as ClaimSubmission["docs"],
    draftedByName: r.draftedByName,
    review, reviewedAt: r.reviewedAt,
    paidAmount: status === "paid" ? (review ? review.payable : r.estAmount) : null,
    payDue: payDueDate(r.receivedAt),
    waitingForReview: waiting,
  };
}

const clampLimit = (limit: number | undefined) => Math.min(500, Math.max(1, Math.floor(Number(limit)) || 50));

/** 접수함 (우체국보험 가상 화면용), 최근 것부터 */
export function inbox(limit = 50, now: Date = new Date()): InboxRow[] {
  return all<ClaimRow>("SELECT * FROM ins_claims ORDER BY rowid DESC LIMIT ?", clampLimit(limit)).map((r) => toInboxRow(r, now));
}

/** 접수번호로 한 건 */
export function getClaim(receiptNo: string, now: Date = new Date()): InboxRow | undefined {
  const r = receiptNo ? get<ClaimRow>("SELECT * FROM ins_claims WHERE receiptNo = ?", receiptNo) : undefined;
  return r && toInboxRow(r, now);
}

/** 그 계약자의 접수 건, 최근 것부터 */
export function claimsOf(userId: string, now: Date = new Date()): InboxRow[] {
  return all<ClaimRow>("SELECT * FROM ins_claims WHERE userId = ? ORDER BY rowid DESC", userId).map((r) => toInboxRow(r, now));
}
