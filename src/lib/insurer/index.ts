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
 * 검토 결과에 사람이 확인해야 할 것(확인이 필요한 서류, 서류로 금액을 정하지 못한 진료, 청구인이 고친 금액이 카드 결제액과 다름)이
 * 남아 있으면 어림 금액으로도, 그 검토 결과의 금액으로도 저절로 지급하지 않는다 (v3 3차 검토 R3-1·R3-2).
 * 받은 서류를 끝내 읽지 못하면(검토 결과가 '읽지 못함'이거나 읽지 못한 서류가 있거나, 검토 결과가 오래 붙지 않으면)
 * '담당자 확인 필요'(모의)가 되고, 접수 화면의 '담당자 확인 완료(모의)'를 누르면 보험사가 받은 원본 기록
 * (실손24 전송 기록이 가리키는 병원 진료비 내역)으로 산정해 지급한다 (v3 2차 검토 R2-2 — 전에는 영원히 '심사 중'이었다).
 *
 * 시각: 접수번호의 날짜와 화면의 접수 시각·지급 기한은 시연 시계(db.demoNow — 날짜는 today())를 따르고,
 * 심사 단계를 정하는 경과 시간은 실제 시각으로 잰다.
 *
 * 가상 설정: 실제 우체국보험과 연동하지 않는다. 접수번호 형식·심사 단계 이름은 지어낸 것이다.
 */
import { AppError, getUser, policiesOf } from "../core";
import { addDays } from "../dates";
import { all, demoNow, get, kstDate, run, tx } from "../db";
import { won } from "../format";
import { buildDoc, docTypesOf, findHospitalByName, visitsOfPatient } from "../hospital";
import { assignGroupKeys, estimateCases, tagAmounts, type RuleCase } from "../rules";
import { getTransmission } from "../silson24";
import type { ClaimStatus, DocType } from "../types";

export interface ClaimSubmission {
  claimId: string;
  userId: string;
  insuredName: string;
  policyId: string;
  product: string;
  /** 지급 계좌 — 계약자 본인 명의만 받는다 */
  account: string;
  /**
   * 청구인이 계산한 예상 보험금. 서류를 읽기 전의 어림밖에 없으면 null 로 보낸다(또는 estRange 로 범위만) —
   * 어림의 작은 쪽을 '청구 금액'처럼 보내면 0 근처 숫자가 청구액으로 보인다 (v3 2차 검토 R2-11).
   * null 은 접수 뒤 서류를 읽어 금액을 정하는 청구(실손24 서류가 있는 청구)이거나, 범위(estRange)를 함께 보낸 어림 청구에서 받는다
   * (사진 서류만 낸 청구도 같은 날 짝 건 때문에 어림이면 금액 없이 범위로 보낸다 — v3 3차 검토 R3-3). 금액 없는 청구는 검토 결과나
   * 담당자 확인으로만 지급한다.
   */
  estAmount: number | null;
  /** 실손24 전송번호. 사진 서류만 낸 청구면 null */
  transmissionNo: string | null;
  /** estimate: 그 건의 예상 보험금 (어림뿐이면 null). visitId: 실손24 로 보낸 진료면 병원의 진료 번호(선택) */
  cases: {
    hospitalName: string; date: string; kind: string; paid: number; estimate: number | null;
    estimateRange?: { low: number; high: number } | null; visitId?: string | null;
  }[];
  docs: { docType: DocType | "unknown"; source: string; sha256: string }[];
  /** 가족이 작성했으면 그 이름 */
  draftedByName: string | null;
  // ── 아래는 계약에 덧붙인 선택 항목 ──
  /** 청구인 어림의 범위 (서류를 읽기 전이라 금액을 모를 때). low ≤ high */
  estRange?: { low: number; high: number } | null;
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
  if (!Array.isArray(s.cases) || s.cases.length === 0) throw bad("청구할 진료가 없어요.");
  if (!Array.isArray(s.docs)) throw bad("제출 서류 목록이 올바르지 않아요.");
  const docs = s.docs.map((d) => ({ docType: String(d.docType ?? "unknown"), source: String(d.source ?? ""), sha256: String(d.sha256 ?? "") }));
  const range = cleanRange(s.estRange, "청구 금액의 범위가 올바르지 않아요.");
  if (s.estAmount == null) {
    // 금액 없이 받는 것은 접수 뒤 서류를 읽어 금액을 정하는 청구이거나, 어림이라 범위만 아는 청구다 (R3-3)
    if (!range && !needsReview({ transmissionNo: s.transmissionNo || null, docs: JSON.stringify(docs) })) {
      throw bad("사진 서류만 낸 청구에는 청구 금액이 있어야 해요. 서류를 읽기 전의 어림이면 범위를 함께 보내 주세요.");
    }
  } else {
    if (!Number.isFinite(s.estAmount) || s.estAmount < 0) throw bad("청구 금액이 올바르지 않아요.");
    if (s.estAmount > ONLINE_CLAIM_LIMIT) throw bad("1,000만원이 넘는 청구는 우체국 창구에서 접수해야 해요.");
  }
  if (range && range.high > ONLINE_CLAIM_LIMIT) throw bad("1,000만원이 넘을 수 있는 청구는 우체국 창구에서 접수해야 해요.");

  const cases = s.cases.map((c) => {
    const est = c.estimate == null ? null : Number(c.estimate);
    const er = cleanRange(c.estimateRange, "진료 건의 금액 범위가 올바르지 않아요.");
    return {
      hospitalName: String(c.hospitalName ?? ""), date: String(c.date ?? ""), kind: String(c.kind ?? ""),
      paid: Number(c.paid) || 0, estimate: est == null || !Number.isFinite(est) ? null : est,
      ...(er ? { estimateRange: er } : {}), ...(c.visitId ? { visitId: String(c.visitId) } : {}),
    };
  });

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
      "INSERT INTO ins_claims (receiptNo,receivedAt,clockAt,claimId,userId,insuredName,policyId,product,account,estAmount,estLow,estHigh,transmissionNo,cases,docs,draftedByName)"
      + " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      receiptNo, receivedAt.toISOString(), now.toISOString(), s.claimId, user.id, user.name, s.policyId, String(s.product ?? ""), user.account,
      s.estAmount == null ? null : Math.round(s.estAmount), range?.low ?? null, range?.high ?? null,
      s.transmissionNo || null, JSON.stringify(cases), JSON.stringify(docs), s.draftedByName || null,
    );
    return { receiptNo };
  });
}

/** 범위 값 { low, high } 를 확인한다 (없으면 null). 0 ≤ low ≤ high 이고 둘 다 수여야 한다 */
function cleanRange(r: unknown, message: string): { low: number; high: number } | null {
  if (r == null) return null;
  const x = r as { low?: unknown; high?: unknown };
  const low = Number(x.low);
  const high = Number(x.high);
  if (typeof r !== "object" || !Number.isFinite(low) || !Number.isFinite(high) || low < 0 || low > high) throw bad(message);
  return { low: Math.round(low), high: Math.round(high) };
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
  // ── 아래는 계약에 덧붙인 선택 항목 ──
  /**
   * 검토의 끝맺음. complete: 다 읽음 / partial: 아직 읽는 중이거나 다시 읽을 수 있음 /
   * unreadable: 다시 읽기까지 다 써도 읽지 못한 서류가 있음 — 보험사 담당자가 원본을 확인해야 한다 (v3 2차 검토 R2-2).
   * 없으면 docs 의 상태로만 판단한다 (읽지 못한 서류(failed)가 있으면 unreadable 과 같게 본다).
   */
  state?: "complete" | "partial" | "unreadable";
  /**
   * 사람이 확인해야 할 것 (v3 3차 검토 R3-1·R3-2). 하나라도 있으면 보험사는 저절로 지급하지 않고 담당자 확인(모의)으로 넘긴다.
   *   doc_review: 확인이 필요한 서류가 있음(본인이 청구이음에서 확인하면 검토 결과가 다시 붙는다)
   *   unconfirmed: 서류로 금액을 정하지 못해 어림으로 남은 진료
   *   amount_changed: 청구인이 판독한 금액을 고쳤고, 고친 금액이 찾을 때의 낸 돈(카드 결제액 등)과 다르거나
   *     견줄 결제 기록이 없거나 급여·비급여 나눔만 옮겼음 (v3 5차 검토 L5-1)
   *   anomaly: (6차 A10) 청구이음이 붙인 이상 신호 — 같은 진료가 두 번 잡혔을 수 있음 · 고친 병원 정보가 등록된 병원과 맞지 않음 ·
   *     등록되지 않은 병원의 큰 금액. kind 에 그 종류(same_visit · receipt_reused · duplicate_suspect · id_edited · unregistered_high). 자동 거절은 없다
   * text: 접수 화면에 그대로 보일 한 줄. hospitalName·date: 어느 진료인지 (담당자 확인이 원본 기록을 찾을 때 쓴다)
   */
  holds?: ReviewHold[];
}

export interface ReviewHold {
  reason: "doc_review" | "unconfirmed" | "amount_changed" | "anomaly";
  hospitalName: string;
  date: string;
  text: string;
  /** (6차 A10) reason 'anomaly' 의 종류 (없으면 생략) */
  kind?: string;
}

const REVIEW_STATES: readonly string[] = ["complete", "partial", "unreadable"];
const HOLD_REASONS: readonly string[] = ["doc_review", "unconfirmed", "amount_changed", "anomaly"];

function cleanReview(r: ClaimReview): ClaimReview {
  const wrong = () => bad("서류 검토 결과의 모양이 올바르지 않아요.");
  if (!r || typeof r !== "object") throw wrong();
  if (!Number.isFinite(r.payable) || r.payable < 0) throw wrong();
  if (!Array.isArray(r.lines) || !Array.isArray(r.docs) || !Array.isArray(r.flags)) throw wrong();
  if (r.state != null && !REVIEW_STATES.includes(r.state)) throw wrong();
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
    ...(r.state != null ? { state: r.state } : {}),
    ...(r.holds != null ? {
      holds: (() => {
        if (!Array.isArray(r.holds)) throw wrong();
        return r.holds.map((h) => {
          if (!h || !HOLD_REASONS.includes(h.reason) || typeof h.text !== "string") throw wrong();
          return {
            reason: h.reason, hospitalName: String(h.hospitalName ?? ""), date: String(h.date ?? ""), text: h.text,
            ...(typeof h.kind === "string" && h.kind ? { kind: h.kind } : {}),
          };
        });
      })(),
    } : {}),
  };
}

/**
 * 서류를 다 읽은 검토 결과인가: 읽지 못했거나(failed) 아직 읽지 않은(pending) 서류가 남아 있으면 금액이 정해지지 않았다.
 * 사람이 확인해야 하는 서류(review)는 읽기는 끝난 것으로 본다 — 확인은 심사의 몫이다(모의 규칙).
 */
export const reviewComplete = (r: ClaimReview | null): boolean =>
  !!r && r.state !== "unreadable" && !r.docs.some((d) => d.status === "failed" || d.status === "pending");

/** 검토 결과 줄 가운데 '서류로 금액을 확정하지 못함'(어림) 줄의 표시 */
export const UNCONFIRMED_LINE = "확정하지 못함";

/**
 * 이 검토 결과의 금액으로 저절로 지급해도 되는가 (v3 3차 검토 R3-2): 다 읽었고(reviewComplete), 확인이 필요한 서류(review)가 없고,
 * 서류로 금액을 정하지 못한 줄이 없고, 사람이 확인해야 할 것(holds)이 없다. 하나라도 걸리면 담당자 확인(모의)으로 간다 —
 * 전에는 확인이 필요한 서류가 있어도 '다 읽었다'고 보고 어림의 작은 쪽(0원까지)을 지급했다.
 */
export const reviewSettled = (r: ClaimReview | null): boolean =>
  reviewComplete(r) && !r!.docs.some((d) => d.status === "review") && !r!.lines.some((l) => l.label.includes(UNCONFIRMED_LINE))
  && !(r!.holds?.length);

/** 읽지 못한 서류가 있다는 검토 결과인가: 청구이음이 '읽지 못함'으로 끝냈거나, 읽다 실패한 서류가 있다 */
export const reviewUnreadable = (r: ClaimReview | null): boolean =>
  !!r && (r.state === "unreadable" || r.docs.some((d) => d.status === "failed"));

/**
 * 검토 결과가 이만큼(실제 시각, 접수부터) 지나도 다 읽은 결과가 붙지 않으면 읽는 작업이 멈춘 것으로 보고 담당자 확인으로 넘긴다.
 * 모의 규칙 — 실제 보험사의 처리 기한(3영업일)과는 다른, 시연이 멈추지 않게 하려는 값이다.
 */
export const STAFF_AFTER_SEC = 600;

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
  /**
   * (6차 A04) 지급된 때(시연 시계). 지급 전이면 null. 담당자가 확인해 지급했으면 그 시각, 아니면 '접수 + 60초'와 지급해도 되는
   * 검토 결과가 붙은 때 가운데 늦은 쪽. 청구이음의 지급 알림은 이 시각을 적는다 — 알림을 보낸 때(누가 화면을 연 때)가 아니라
   */
  paidAt?: string | null;
  /** 실제 절차라면 지급될 기한 (접수 후 3영업일) */
  payDue?: string;
  /**
   * 지급해도 되는 검토 결과를 기다리는 중 (이때는 시간이 지나도 '심사 중'에 머문다): 접수 뒤 읽어야 할 서류가 있거나,
   * 붙은 검토 결과에 사람이 확인할 것(reviewSettled 가 아님)이 남았거나, 금액 없이(어림) 받은 사진 청구에 검토 결과가 아직 없다
   */
  waitingForReview?: boolean;
  /**
   * 담당자 확인(모의). needed: 받은 서류를 읽지 못해 담당자가 원본을 확인해야 한다 — 단계는 '심사 중' 그대로이고
   * confirmByStaff 로만 지급된다. done: 담당자가 원본 기록으로 산정해 지급했다. 해당 없으면 null
   */
  staffCheck?: "needed" | "done" | null;
  /** 담당자 확인으로 정한 지급액과 근거 (done 일 때) */
  staff?: StaffCheck | null;
}

/** 담당자 확인(모의)의 결과: 보험사가 받은 원본 기록(병원 진료비 내역)으로 산정한 금액 */
export interface StaffCheck {
  /** 확인한 시각 (시연 시계) */
  at: string;
  payable: number;
  lines: { label: string; amount: number }[];
  flags: string[];
  /**
   * (선택, v3 5차 검토 L5-8) 청구서의 진료마다 담당자가 정한 금액 — ClaimSubmission.cases 와 같은 순서. 지급에서 뺀 진료는 0.
   * 청구이음이 지급 뒤의 건별 금액을 지급 전의 어림 대신 이 값으로 보인다. 예전 기록에는 없다
   */
  caseAmounts?: number[];
}

interface ClaimRow {
  receiptNo: string; receivedAt: string; clockAt: string; claimId: string; userId: string; insuredName: string; policyId: string; product: string;
  account: string; estAmount: number | null; estLow: number | null; estHigh: number | null;
  transmissionNo: string | null; cases: string; docs: string; draftedByName: string | null;
  review: string | null; reviewedAt: string | null; staff: string | null;
}

/** 접수 뒤 읽어야 금액이 정해지는 서류(실손24 로 받은 서류)가 있는 접수 건인가 */
const needsReview = (r: Pick<ClaimRow, "transmissionNo" | "docs">) =>
  !!r.transmissionNo || (JSON.parse(r.docs) as ClaimSubmission["docs"]).some((d) => d.source === "s24");

/**
 * 접수 건의 단계. 경과 시간(claimStatus)을 따르되, 읽어야 할 서류가 있는 건은
 * 다 읽은 검토 결과(reviewComplete)가 붙기 전까지 '지급 완료'로 넘어가지 않는다.
 */
function stageOf(r: ClaimRow, now: Date): {
  status: ClaimStatus; waiting: boolean; review: ClaimReview | null; staff: StaffCheck | null; staffCheck: InboxRow["staffCheck"];
} {
  const review = r.review ? (JSON.parse(r.review) as ClaimReview) : null;
  const staff = r.staff ? (JSON.parse(r.staff) as StaffCheck) : null;
  // 담당자가 원본으로 확인해 지급했으면 그것으로 끝이다
  if (staff) return { status: "paid", waiting: false, review, staff, staffCheck: "done" };
  // 기다리는 것: 읽어야 할 서류(실손24)가 있으면 지급해도 되는 검토 결과, 검토 결과가 붙었으면 그것이 지급해도 되는 결과,
  // 사진 서류만 낸 청구에 검토 결과가 없으면 청구서의 금액(어림이라 금액이 없으면 기다린다 — R3-3)
  const waiting = review ? !reviewSettled(review) : needsReview(r) || r.estAmount == null;
  const byTime = claimStatus(r.clockAt, now);
  const status: ClaimStatus = byTime === "paid" && waiting ? "reviewing" : byTime;
  // 심사 단계에 와서도 읽지 못한 서류가 남았거나, 다 읽었지만 사람이 확인할 것이 남았거나(R3-1·R3-2), 검토가 오래 끝나지 않으면 담당자 확인으로 넘긴다
  const stale = (now.getTime() - Date.parse(r.clockAt)) / 1000 >= STAFF_AFTER_SEC;
  const needed = waiting && status === "reviewing" && (reviewUnreadable(review) || stale || (reviewComplete(review) && !reviewSettled(review)));
  return { status, waiting, review, staff, staffCheck: needed ? "needed" : null };
}

function toInboxRow(r: ClaimRow, now: Date): InboxRow {
  const { status, waiting, review, staff, staffCheck } = stageOf(r, now);
  return {
    receiptNo: r.receiptNo, receivedAt: r.receivedAt, status,
    claimId: r.claimId, userId: r.userId, insuredName: r.insuredName, policyId: r.policyId, product: r.product, account: r.account,
    estAmount: r.estAmount, transmissionNo: r.transmissionNo,
    cases: JSON.parse(r.cases) as ClaimSubmission["cases"], docs: JSON.parse(r.docs) as ClaimSubmission["docs"],
    draftedByName: r.draftedByName,
    estRange: r.estLow != null && r.estHigh != null ? { low: r.estLow, high: r.estHigh } : null,
    review: status === "paid" ? paidWording(review, !!staff) : review, reviewedAt: r.reviewedAt,
    // 지급액: 담당자 확인 > 서류 검토 결과 > (사진 서류만 낸 건) 청구서의 금액. 어림 금액(null·범위)으로는 지급하지 않는다
    paidAmount: status !== "paid" ? null : staff ? staff.payable : review ? review.payable : r.estAmount ?? 0,
    paidAt: status !== "paid" ? null : paidAtOf(r, staff),
    payDue: payDueDate(r.receivedAt),
    waitingForReview: waiting,
    staffCheck,
    staff,
  };
}

/**
 * 지급된 때 (시연 시계): 담당자 확인이면 그 시각. 아니면 접수(시연 시계) + PAID_AFTER_SEC 와 검토 결과가 붙은 때 가운데 늦은 쪽 —
 * 지급해도 되는 검토 결과(reviewSettled)가 붙기 전에는 지급되지 않으므로 마지막으로 붙은 결과가 지급을 연 때다.
 * (경과 시간은 실제 시각 clockAt 으로 재지만, 시연 시계와 실제 시각의 차이는 접수 순간의 차이(receivedAt − clockAt)와 같다)
 */
function paidAtOf(r: ClaimRow, staff: StaffCheck | null): string {
  if (staff) return staff.at;
  const byTime = Date.parse(r.receivedAt) + PAID_AFTER_SEC * 1000;
  const reviewed = r.reviewedAt ? Date.parse(r.reviewedAt) : NaN;
  return new Date(Number.isFinite(reviewed) ? Math.max(byTime, reviewed) : byTime).toISOString();
}

/** 검토 결과의 합계 줄 이름: 지급 전 '지급 예정액 합계', 지급 뒤 '지급액 합계' (담당자 확인 줄과 같은 말 — R3-5). 저장된 결과는 바꾸지 않는다 */
export const PLANNED_TOTAL_LABEL = "지급 예정액 합계";
export const PAID_TOTAL_LABEL = "지급액 합계";
/**
 * 담당자가 원본 기록으로 정해 지급했을 때 서류 검토 결과의 합계 줄 이름 (v3 4차 검토 R4-2). 그 합계는 지급한 금액이 아니다 —
 * '지급액 합계'라고 하면 담당자 줄의 지급액과 다른 숫자가 같은 이름으로 한 화면에 나온다
 */
export const UNUSED_TOTAL_LABEL = "검토 결과 합계 (지급에 쓰지 않음 — 담당자가 원본으로 정한 금액을 지급)";
function paidWording(review: ClaimReview | null, byStaff = false): ClaimReview | null {
  if (!review || !review.lines.some((l) => l.label === PLANNED_TOTAL_LABEL)) return review;
  const label = byStaff ? UNUSED_TOTAL_LABEL : PAID_TOTAL_LABEL;
  return { ...review, lines: review.lines.map((l) => (l.label === PLANNED_TOTAL_LABEL ? { ...l, label } : l)) };
}
/**
 * 접수 건 화면의 '서류로 확정한 …' 합계 이름 (R4-2) — InboxRow.review 의 합계 줄과 같은 규칙:
 * 지급 전 '서류로 확정한 지급 예정액', 검토 결과로 지급한 뒤 '서류로 확정한 지급액', 담당자가 정해 지급했으면 지급에 쓰지 않았다고 밝힌다
 */
export function reviewTotalLabel(row: Pick<InboxRow, "status" | "staff"> & Pick<Partial<InboxRow>, "waitingForReview">): string {
  if (row.staff) return "서류 검토 결과의 금액 (지급에 쓰지 않음 — 담당자가 원본으로 정한 금액을 지급)";
  // 지급해도 되는 결과(reviewSettled)가 아니면 그 금액은 확정이 아니다 — 어림의 작은 쪽일 수 있다 (v3 5차 검토 D5-2:
  // 위 칸은 '담당자 확인 필요'인데 아래 합계는 '서류로 확정한 지급 예정액 21,500원'이라 한 화면 안에서 말이 엇갈렸다)
  if (row.status !== "paid" && row.waitingForReview) return "서류 검토 결과의 어림 (확정 아님 — 담당자 확인 뒤 지급)";
  return row.status === "paid" ? "서류로 확정한 지급액" : "서류로 확정한 지급 예정액";
}
/**
 * 접수함·상세가 검토 결과의 금액을 무엇이라고 부를지 (D5-2) — 행에 이미 있는 값으로 가른다.
 *   staff: 담당자가 원본으로 정해 지급함(검토 결과 금액은 지급에 쓰지 않음) / settled: 그 금액으로 지급해도 되는 결과('확정') /
 *   staff_needed: 담당자 확인 필요 / waiting: 사람이 확인할 것이 남았지만 아직 심사 단계 전(접수 직후) / reading: 아직 읽는 중이거나 읽지 못한 서류가 있음
 */
export function reviewAmountKind(row: Pick<InboxRow, "staff" | "staffCheck" | "waitingForReview" | "review">): "staff" | "settled" | "staff_needed" | "waiting" | "reading" | null {
  if (row.staff) return "staff";
  if (!row.review) return null;
  if (!row.waitingForReview) return "settled";
  if (row.staffCheck === "needed") return "staff_needed";
  return reviewComplete(row.review) ? "waiting" : "reading";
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

// ───────────────────────── 시연: 다음 단계로 (6차 A19) ─────────────────────────

/**
 * [시연 도우미 — 실제 시간이 아님] 우체국보험(가상) 접수 화면의 '다음 단계로(시연)'. 접수 → 심사 중 → 지급 완료를 기다리지 않고 넘긴다:
 * 경과 시간을 재는 실제 시각(clockAt)을 다음 단계의 문턱(REVIEW_AFTER_SEC·PAID_AFTER_SEC)만큼 앞당긴다. 한 번에 한 단계.
 * 지급 규칙은 그대로다 — 서류 검토 결과를 기다리는 건은 시간이 지나도 '심사 중'에 머물고(어림으로 지급하지 않음), 담당자 확인이 필요하면
 * '담당자 확인 완료(모의)'로 한다. 오류: 404 접수 건 없음 · 409 이미 지급 · 409 서류 검토 결과를 기다림 · 409 담당자 확인이 필요함
 */
export function advanceDemo(receiptNo: string, now: Date = new Date()): InboxRow {
  return tx(() => {
    const row = receiptNo ? get<ClaimRow>("SELECT * FROM ins_claims WHERE receiptNo = ?", receiptNo) : undefined;
    if (!row) throw new AppError("접수 건을 찾지 못했어요.", 404);
    const st = stageOf(row, now);
    if (st.status === "paid") throw new AppError("이미 지급을 마친 접수 건이에요.", 409);
    if (st.staffCheck === "needed") throw new AppError("담당자 확인이 필요한 건이에요. '담당자 확인 완료(모의)'로 진행해 주세요.", 409);
    const sec = (now.getTime() - Date.parse(row.clockAt)) / 1000;
    if (st.status === "reviewing" && st.waiting) throw new AppError("받은 서류의 검토 결과를 기다리는 중이에요. 서류를 다 읽으면 지급으로 넘어가요.", 409);
    const target = sec < REVIEW_AFTER_SEC ? REVIEW_AFTER_SEC : PAID_AFTER_SEC;
    const earlier = new Date(now.getTime() - (target + 1) * 1000).toISOString();
    run("UPDATE ins_claims SET clockAt = ? WHERE receiptNo = ?", earlier, receiptNo);
    return toInboxRow({ ...row, clockAt: earlier }, now);
  });
}

// ───────────────────────── 담당자 확인 (모의) ─────────────────────────

/** 진료 구분의 말 — 청구이음이 붙이는 검토 결과 줄과 같은 말을 쓴다(통원·입원·약국, v3 3차 검토 R3-5) */
const KIND_TEXT: Record<string, string> = { outpatient: "통원", inpatient: "입원", pharmacy: "약국" };

/**
 * 받은 서류를 읽지 못한 청구를 담당자가 원본으로 확인했다고 치고 지급한다 (우체국보험 화면의 '담당자 확인 완료(모의)').
 *
 * 산정: 실손24 전송 기록이 가리키는 진료마다 보험사가 받은 서류의 원본 기록(병원이 발급한 진료비 계산서·세부산정내역의
 * 구조화 자료 — hospital.buildDoc)으로 rules 산식을 돌린다. 사진 서류로 낸 진료는 보내기 전에 이미 읽어 정한 청구서의 금액을 쓴다.
 * 다만 그 금액을 믿을 수 없는 사진 진료 — 청구인이 고친 금액이 카드 결제액과 달라 검토 결과에 표시(holds)가 있거나, 어림이라
 * 금액이 없는 진료 — 는 담당자가 병원에 진료비 내역을 확인한 것으로 치고(모의) 병원 기록으로 산정한다 (v3 3차 검토 R3-1·R3-3).
 * 병원 기록을 찾지 못하면 그 진료는 지급에서 뺀다. 어림 금액(청구서의 null·범위)이나 청구인이 고친 금액을 그대로 지급하지 않는다.
 * 가상 설정: 실제 담당자의 서류 확인을 흉내 낸 것이다. 연간 한도 누계는 이 청구 안의 진료만 보고 센다(모의 규칙).
 *
 * 오류: 404 접수 건 없음 · 409 이미 지급 · 409 담당자 확인이 필요한 상태가 아님(서류를 읽는 중이거나 다 읽음) · 409 원본 기록을 찾지 못함
 */
export function confirmByStaff(receiptNo: string, now: Date = new Date()): InboxRow {
  return tx(() => {
    const row = receiptNo ? get<ClaimRow>("SELECT * FROM ins_claims WHERE receiptNo = ?", receiptNo) : undefined;
    if (!row) throw new AppError("접수 건을 찾지 못했어요.", 404);
    const stage = stageOf(row, now);
    if (stage.status === "paid") throw new AppError("이미 지급을 마친 청구예요.", 409);
    if (stage.staffCheck !== "needed") {
      throw new AppError("담당자 확인이 필요한 청구가 아니에요. 서류를 읽는 중이거나 이미 다 읽었어요.", 409);
    }
    const result = staffAssess(row);
    const staff: StaffCheck = { at: demoNow(now).toISOString(), ...result };
    run("UPDATE ins_claims SET staff = ? WHERE receiptNo = ?", JSON.stringify(staff), row.receiptNo);
    return toInboxRow({ ...row, staff: JSON.stringify(staff) }, now);
  });
}

/** 원본 기록으로 산정 (confirmByStaff 의 계산 부분) */
function staffAssess(row: ClaimRow): Omit<StaffCheck, "at"> {
  const policy = policiesOf(row.userId).find((p) => p.id === row.policyId);
  if (!policy) throw new AppError("이 청구의 보험 계약을 찾지 못했어요.", 409);
  const cases = JSON.parse(row.cases) as ClaimSubmission["cases"];
  const t = row.transmissionNo ? getTransmission(row.transmissionNo) : undefined;
  if (row.transmissionNo && (!t || t.status !== "sent")) throw new AppError("실손24 전송 기록을 찾지 못해 원본을 확인할 수 없어요.", 409);

  // 받은 서류의 원본 기록: 세부산정내역이 있으면 그것(세부 항목까지), 없으면 영수증
  const recordOf = (visitId: string, types: readonly string[]) => {
    const pick = types.includes("detail") ? "detail" : types.find((d) => d === "receipt" || d === "simple_receipt" || d === "pharmacy_receipt") ?? types[0];
    return pick ? buildDoc(visitId, pick as DocType) : null;
  };
  const models = (t?.items ?? []).map((it) => {
    const m = recordOf(it.visitId, it.docTypes);
    if (!m) throw new AppError("받은 서류의 원본 기록을 찾지 못했어요.", 409);
    return m;
  });
  // 사진 서류로 낸 진료 가운데 청구서의 금액을 믿을 수 없는 것 (R3-1 고친 금액 · R3-3 어림 · 6차 A10 이상 신호): 병원 기록을 찾아 함께 산정한다 (모의)
  const review = row.review ? (JSON.parse(row.review) as ClaimReview) : null;
  const heldKey = new Set((review?.holds ?? []).filter((h) => h.reason !== "doc_review").map((h) => `${h.hospitalName}|${h.date}`));
  const user = getUser(row.userId);
  // (6차 A10) 같은 원본 진료가 먼저 접수된 다른 청구에 이미 있으면 이 청구에서는 지급하지 않는다 — 두 번 지급 0 (담당자 확인 경로 포함)
  const earlier = user ? visitsInEarlierClaims(row, user) : new Map<string, string>();
  const dupOf = new Map<number, string>();
  const s24Visits = new Set(models.map((m) => m.visit.id));
  const looked = new Map<number, ReturnType<typeof buildDoc>>();
  cases.forEach((c, k) => {
    if (c.visitId && s24Visits.has(c.visitId)) return;
    const h = findHospitalByName(c.hospitalName);
    const v = h && user ? visitsOfPatient(user).find((x) => (c.visitId ? x.id === c.visitId : x.hospitalId === h.id && (x.date === c.date || x.endDate === c.date))
      && !s24Visits.has(x.id)) : undefined;
    if (v && earlier.has(v.id)) { dupOf.set(k, earlier.get(v.id)!); return; }
    if (c.estimate != null && !heldKey.has(`${c.hospitalName}|${c.date}`)) return;
    const m = v ? recordOf(v.id, docTypesOf(v.id)) : null;
    looked.set(k, m);
    if (m) models.push(m);
  });
  const keys = assignGroupKeys(models.map((m) => ({ id: m.visit.id, kind: m.visit.kind, date: m.visit.date, kcd: m.visit.kcd, rxNo: m.visit.rxNo })));
  const tags = new Map(models.map((m) => [m.visit.id, tagAmounts(m.items.map((x) => ({
    tag: x.tag, noncovered: x.noncovered, coveredSelf: x.coveredSelf, fullSelf: x.fullSelf, days: x.days,
  })))]));
  const ruleCases: RuleCase[] = models.map((m) => {
    const v = m.visit;
    const tg = tags.get(v.id)!;
    return {
      id: v.id, kind: v.kind, hospitalType: m.hospital.type, date: v.date, endDate: v.endDate, kcd: v.kcd, groupKey: keys.get(v.id) ?? "",
      coveredSelf: v.coveredSelf, fullSelf: v.fullSelf, noncovered: v.noncovered,
      excluded: tg.excluded, manual: tg.manual, injection: tg.injection, mri: tg.mri, rxNo: v.rxNo,
    };
  });
  const results = new Map(estimateCases(ruleCases, [policy]).map((r) => [r.id, r]));

  const lines: StaffCheck["lines"] = [];
  // 실손24 전송이 없는(사진 서류만 낸) 청구에 '실손24로 받은 서류'라고 하면 같은 화면의 '실손24 전송번호 없음'과 어긋난다 (v3 5차 검토 L5-7)
  const flags: string[] = [t
    ? "담당자가 원본 서류로 확인(모의): 실손24로 받은 서류의 원본 기록(병원 진료비 내역)으로 금액을 정했어요."
    : "담당자가 원본 서류로 확인(모의): 병원에 진료비 내역을 확인해 금액을 정했어요."];
  if ([...looked.values()].some(Boolean)) {
    flags.push(t
      ? "사진으로 낸 진료 가운데 금액을 그대로 믿을 수 없는 진료(고친 금액·어림)는 담당자가 병원에 진료비 내역을 확인해 정했어요(모의)."
      // 첫 줄이 이미 '병원에 확인했다'고 했다 — 여기서는 왜 사진 서류의 금액을 쓰지 않았는지만 말한다
      : "사진으로 낸 서류뿐인 청구예요. 청구서의 금액을 그대로 믿을 수 없는 진료(고친 금액·어림)라, 사진 서류의 금액 대신 병원 기록으로 정했어요(모의).");
  }
  // 검토 결과에 남은 '사람이 확인할 것'을 담당자가 본 것으로 남긴다
  for (const h of review?.holds ?? []) flags.push(`확인한 것: ${h.text}`);
  let payable = 0;
  const caseAmounts = cases.map(() => 0);
  const used = new Set<number>();
  for (const m of models) {
    const v = m.visit;
    const r = results.get(v.id)!;
    const head = `${m.hospital.name} ${v.date} ${KIND_TEXT[v.kind] ?? v.kind}`;
    // (6차 A10) 실손24 로 받은 진료라도 먼저 접수된 다른 청구에 이미 있으면 지급하지 않는다
    const dupReceipt = earlier.get(v.id);
    if (dupReceipt) {
      lines.push({ label: `${head} — 다른 접수 건(${dupReceipt})에 이미 있는 진료 (지급에서 뺌)`, amount: 0 });
      flags.push(`${head}: 같은 진료가 먼저 접수된 다른 접수 건(${dupReceipt})에 이미 있어 이번 지급에서 뺐어요(모의).`);
      const i = cases.findIndex((c, k) => !used.has(k) && (c.visitId ? c.visitId === v.id : c.hospitalName === m.hospital.name && c.date === v.date));
      if (i >= 0) used.add(i);
      continue;
    }
    for (const l of r.estimate.lines) lines.push({ label: `${head} · ${l.label}`, amount: l.amount });
    payable += r.estimate.amount;
    for (const x of tags.get(v.id)!.reasons) flags.push(`${head}: 보상 제외로 본 항목 — ${x.label} ${won(x.amount)}`);
    // 청구서의 건 가운데 이 진료에 해당하는 것 (진료 번호가 있으면 그것으로, 없으면 병원 이름·진료일로)
    const i = cases.findIndex((c, k) => !used.has(k) && (c.visitId ? c.visitId === v.id : c.hospitalName === m.hospital.name && c.date === v.date));
    if (i >= 0) {
      used.add(i);
      caseAmounts[i] = r.estimate.amount;
    }
  }
  // 사진 서류로 낸 진료: 보내기 전에 서류를 읽어 정한 청구서의 금액 (믿을 수 없는 것은 위에서 병원 기록으로 산정했다)
  cases.forEach((c, k) => {
    if (used.has(k)) return;
    const head = `${c.hospitalName} ${c.date} ${KIND_TEXT[c.kind] ?? c.kind}`;
    if (dupOf.has(k)) {
      lines.push({ label: `${head} — 다른 접수 건(${dupOf.get(k)})에 이미 있는 진료 (지급에서 뺌)`, amount: 0 });
      flags.push(`${head}: 같은 진료가 먼저 접수된 다른 접수 건(${dupOf.get(k)})에 이미 있어 이번 지급에서 뺐어요(모의).`);
      return;
    }
    if (looked.has(k)) {
      lines.push({ label: `${head} — 병원 진료비 내역을 찾지 못한 진료 (지급에서 뺌)`, amount: 0 });
      flags.push(`${head}: 병원 진료비 내역을 확인하지 못해 이번 지급에서 뺐어요. 서류를 다시 받아야 해요(모의).`);
      return;
    }
    if (c.estimate == null) {
      lines.push({ label: `${head} — 금액을 정하지 못한 진료 (지급에서 뺌)`, amount: 0 });
      flags.push(`${head}: 금액을 확인할 서류가 없어 이번 지급에서 뺐어요. 서류를 다시 받아야 해요(모의).`);
      return;
    }
    lines.push({ label: `${head} — 사진 서류로 낸 진료 (보내기 전에 읽어 정한 금액)`, amount: c.estimate });
    payable += c.estimate;
    caseAmounts[k] = c.estimate;
  });
  lines.push({ label: PAID_TOTAL_LABEL, amount: payable });
  flags.push("연간 한도 누계는 이 청구 안의 진료만 보고 셌어요(모의 규칙).");
  flags.push("모의 산식으로 계산한 금액이에요. 실제 지급액은 약관과 심사 결과에 따라 달라질 수 있어요.");
  return { payable, lines, flags, caseAmounts };
}

/**
 * (6차 A10) 이 접수 건보다 먼저 접수된 같은 계약자의 다른 접수 건에 담긴 원본 진료(병원 기록 id) → 그 접수번호.
 * 실손24 전송 기록의 진료, 청구서에 적힌 진료 번호, 사진 서류로 낸 진료는 병원 이름·진료일로 찾은 병원 기록을 본다 (staffAssess 와 같은 찾기).
 * 먼저 접수된 쪽이 그 진료의 지급을 갖는다 — 같은 진료가 두 청구에 담겨도 두 번 지급하지 않는다 (모의 규칙)
 */
function visitsInEarlierClaims(row: ClaimRow, user: NonNullable<ReturnType<typeof getUser>>): Map<string, string> {
  const out = new Map<string, string>();
  const visits = visitsOfPatient(user);
  const earlier = all<ClaimRow>(
    "SELECT * FROM ins_claims WHERE userId = ? AND rowid < (SELECT rowid FROM ins_claims WHERE receiptNo = ?) ORDER BY rowid", row.userId, row.receiptNo,
  );
  for (const o of earlier) {
    const t = o.transmissionNo ? getTransmission(o.transmissionNo) : undefined;
    for (const it of t?.items ?? []) if (!out.has(it.visitId)) out.set(it.visitId, o.receiptNo);
    for (const c of JSON.parse(o.cases) as ClaimSubmission["cases"]) {
      const h = c.visitId ? null : findHospitalByName(c.hospitalName);
      const id = c.visitId ?? (h ? visits.find((x) => x.hospitalId === h.id && (x.date === c.date || x.endDate === c.date))?.id : undefined);
      if (id && !out.has(id)) out.set(id, o.receiptNo);
    }
  }
  return out;
}

// ───────────────────────── 접수 건 점검표 (6차 A10) ─────────────────────────

/** 접수 건 화면의 점검 한 줄 — ok 가 거짓이면 담당자가 볼 것이다 */
export interface ClaimCheck {
  id: "same_visit" | "anomaly" | "amount" | "source" | "transmission";
  label: string;
  ok: boolean;
  note: string;
}

const normText = (s: string) => s.replace(/\s+/g, "");

/**
 * 접수 건 하나와 점검표 (가상 보험사 접수 화면이 그린다 — PLAT 계약 'claimDetail().checks'). 접수 건이 없으면 undefined.
 *   same_visit    같은 진료(병원·진료일·낸 돈 또는 진료 번호)나 같은 서류(지문)가 같은 계약자의 다른 접수 건에도 있나
 *   anomaly       청구이음이 넘긴 이상 신호 (같은 진료 두 번 · 고친 병원 정보 · 등록되지 않은 병원의 큰 금액)
 *   amount        서류 금액과 카드 결제·병원 기록 — 사람이 고친 금액이 있으면 거짓
 *   source        서류 출처: 실손24 전송(병원 전산 원본) · 올린 사진 · 사람이 고친 값
 *   transmission  실손24 로 보낸 진료가 실손24 전송 기록에 모두 있나 (전송이 없는 청구는 해당 없음 — 참)
 * 읽기만 한다. 자동 거절은 없다 — 거짓인 줄은 담당자 확인(모의)에서 본다.
 */
export function claimDetail(receiptNo: string, now: Date = new Date()): { claim: InboxRow; checks: ClaimCheck[] } | undefined {
  const r = receiptNo ? get<ClaimRow>("SELECT * FROM ins_claims WHERE receiptNo = ?", receiptNo) : undefined;
  if (!r) return undefined;
  const claim = toInboxRow(r, now);
  const holds = claim.review?.holds ?? [];
  const cases = claim.cases;
  const t = r.transmissionNo ? getTransmission(r.transmissionNo) : undefined;
  const sentVisits = new Set((t?.items ?? []).map((it) => it.visitId));
  const key = (c: ClaimSubmission["cases"][number]) => `${normText(c.hospitalName)}|${c.date}|${c.paid}`;
  const mineKeys = new Set(cases.map(key));
  const mineVisits = new Set([...cases.map((c) => c.visitId).filter((x): x is string => !!x), ...sentVisits]);
  const mineDocs = new Set(claim.docs.map((d) => d.sha256).filter(Boolean));
  const others = all<ClaimRow>("SELECT * FROM ins_claims WHERE userId = ? AND receiptNo <> ? ORDER BY rowid", r.userId, r.receiptNo);
  const hits = others.filter((o) => {
    const ot = o.transmissionNo ? getTransmission(o.transmissionNo) : undefined;
    return (JSON.parse(o.cases) as ClaimSubmission["cases"]).some((c) => mineKeys.has(key(c)) || (!!c.visitId && mineVisits.has(c.visitId)))
      || (ot?.items ?? []).some((it) => mineVisits.has(it.visitId))
      || (JSON.parse(o.docs) as ClaimSubmission["docs"]).some((d) => !!d.sha256 && mineDocs.has(d.sha256));
  });
  const odd = holds.filter((h) => h.reason === "anomaly");
  const changed = holds.filter((h) => h.reason === "amount_changed");
  const s24Docs = claim.docs.filter((d) => d.source === "s24").length;
  const photoDocs = claim.docs.length - s24Docs;
  const editedIds = odd.filter((h) => h.kind === "id_edited").length;
  const s24Cases = cases.filter((c) => !!c.visitId);
  const missing = s24Cases.filter((c) => !sentVisits.has(c.visitId!));
  const checks: ClaimCheck[] = [
    {
      id: "same_visit", label: "같은 진료·서류가 다른 접수 건에도 있나", ok: hits.length === 0,
      note: hits.length
        ? `같은 진료(병원·진료일·낸 돈 또는 진료 번호)나 같은 서류가 접수번호 ${hits.map((o) => o.receiptNo).join(", ")}에도 있어요 — 담당자가 원본으로 한 번만 지급해요(모의)`
        : "같은 계약자의 다른 접수 건과 겹치는 진료·서류가 없어요",
    },
    {
      id: "anomaly", label: "청구이음이 넘긴 이상 신호", ok: odd.length === 0,
      note: odd.length ? odd.map((h) => h.text).join(" / ") : "같은 진료 두 번 · 고친 병원 정보 · 등록되지 않은 병원의 큰 금액 신호가 없어요",
    },
    {
      id: "amount", label: "서류 금액과 카드 결제·병원 기록", ok: changed.length === 0,
      note: changed.length ? changed.map((h) => h.text).join(" / ") : "사람이 고친 영수증 금액이 없어요 (서류에서 읽은 금액 그대로)",
    },
    {
      id: "source", label: "서류 출처 (병원 전산 원본 · 사진 · 사람이 고친 값)", ok: changed.length === 0 && editedIds === 0 && !holds.some((h) => h.reason === "doc_review"),
      note: `실손24 전송(병원 전산 원본) ${s24Docs}장 · 올린 사진 ${photoDocs}장`
        + (changed.length ? ` · 사람이 고친 금액 ${changed.length}건` : "") + (editedIds ? ` · 사람이 고친 병원 정보 ${editedIds}건` : "")
        + (holds.some((h) => h.reason === "doc_review") ? " · 확인이 필요한 서류가 있음" : ""),
    },
    {
      id: "transmission", label: "실손24 전송 기록과 청구 진료", ok: missing.length === 0,
      note: !r.transmissionNo ? "실손24 전송 없이 사진 서류만 낸 청구예요"
        : missing.length ? `전송 기록에 없는 진료: ${missing.map((c) => `${c.hospitalName} ${c.date}`).join(", ")}`
          : `실손24 로 보낸 진료 ${s24Cases.length}건이 전송 기록과 모두 맞아요`,
    },
  ];
  return { claim, checks };
}
