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
import { AppError, activeDelegation, audit, getUser, helpersOf, type Ctx } from "../core";
// 알림은 문구 규칙(링크·전화번호·계좌번호 0)을 보는 notice.notify 로 보낸다
import { noticeName, notify } from "./notice";
import { blobDriver, discardObject, flushBlobJobs, keepImage } from "../blob";
import { demoNow, today, tx } from "../db";
import { josa, koDate, won } from "../format";
import {
  ONLINE_CLAIM_LIMIT, STAGE_LABELS, attachReview, claimsOf as insurerClaimsOf, getClaim as insurerClaim, receiveClaim, type ClaimReview,
  type InboxRow, type ReviewHold,
} from "../insurer";
import { recordClaim } from "../mydata";
import { assessDoc, readDocument } from "../ocr";
import { deadlineOf, isExpired, type DocRequirementId, type PremiumNotice } from "../rules";
import { FAILURE_LABELS, MAX_VISITS_PER_TRANSMISSION, transmit, type ReceivedDoc, type TransmitFailure } from "../silson24";
import { DOC_LABEL, type Claim, type ClaimStatus, type DocRoute, type Estimate, type FieldKey, type User, type VisitKind } from "../types";
import {
  amountHoldOf, applyDocs, docNeeds, foundShort, estimateIfClaimed, holdKindOf, holdWhy, isDead, isHeld, isLive, loadBoard, normName, paidReasonLabel, paidReasonOf, refreshStages,
  SEPARATE_RULE, SEPARATE_TEXT, sharesDeductible, strField, usableDoc, zeroText, ZERO_TEXTS, type AmountHoldKind, type AmountHoldRecord, type Board, type CaseEst,
} from "./board";
import {
  casesOfUser, claimMeta, claimTransition, claimsOfUser, claimsToResume, deleteDraftClaim, docsOfClaim, docsOfUser, failReviewLease, finishDocRead,
  freeReceivedDocs, getClaimRow, getDocImageAsync, newDocId, holdsReviewLease, insertClaim, insertDoc, markPaidNotified, noticeDays, patchClaimMeta, recordNotice, sendingClaimsOf,
  setDraftCases, syncReviewDone, takeDocLease, takeReviewLease, updateCase, updateClaim, updateDoc,
  type CaseEstSnap, type CaseRow, type ClaimRow, type DocRow, type ReviewState,
} from "./store";
import { heartbeat, leaseEnd, processToken } from "./jobs";
import { addPartners, caseName, duplicateProblem, s24Fallback, stageProblem } from "./mates";
import { belowRoughOf, belowRoughText, mayNotPayFor, premiumNotice, rangeIs, rangeText, type BelowRough, type PremiumView } from "./view";

// ───────────────────────── 보기 ─────────────────────────

export interface ClaimCaseView {
  id: string;
  hospitalName: string;
  /** 등록된 기관 id — 없으면 hospitalName 은 사진에서 읽거나 사람이 고친 이름이다(알림에는 옮기지 않는다) */
  hospitalId: string | null;
  date: string;
  endDate: string;
  kind: VisitKind;
  route: DocRoute;
  /** 낸 돈. 고친 영수증 금액을 담당자 확인으로 넘긴 건은 찾을 때의 낸 돈(어림에 쓴 금액) */
  paid: number;
  /** 사람이 고친 영수증 금액(담당자 확인으로 넘긴 금액). 없으면 null */
  heldPaid: number | null;
  /** 이 건의 예상 보험금. 실손24 로 보낼 건은 서류 검토가 끝나기 전까지 범위다 */
  estimate: CaseEstSnap;
  /** 서류를 읽어 확정한 금액이 보낼 때의 어림보다 적으면 그 까닭 (보상 제외 항목 이름·금액). 아니면 null */
  belowRough: BelowRough | null;
}

export interface ClaimView extends Claim {
  /** 우체국보험의 처리 단계. 아직 보내지 않은 청구서면 null */
  status: ClaimStatus | null;
  /** "본인 보내기 대기" / "보내는 중" / "접수" / "심사 중" / "지급 완료" */
  statusLabel: string;
  /**
   * 작성은 됐고 아직 접수되지 않았는가 (본인의 '보내기'를 기다리거나, 지금 보내는 중).
   * 보내는 중(sending)에도 참이다 — 보내기 목록에서 사라지지 않게. 그때 state 는 "draft" 이고 sending 이 참이다
   */
  waitingForOwner: boolean;
  /**
   * 지금 보내는 중인가 (본인이 '보내기'를 눌렀고 실손24 전송·접수가 끝나지 않음). 이때는 지우기·빼기·다시 보내기가 409 다
   *. 화면은 단추 대신 '보내고 있어요'를 보여 주면 된다
   */
  sending: boolean;
  draftedByName: string;
  /** 가족이 작성했는가 */
  draftedByOther: boolean;
  /**
   * 작성 중에 마지막으로 담긴 진료를 바꾼 사람(이 진료 빼기 · 뒤로 → 다시 고르기)과 그 이름. 바꾼 적이 없으면 null.
   * 보내기 화면은 본인이 아닌 사람이 고쳤으면 '○○ 님이 고쳤어요'를 단추 위에 보인다
   */
  revisedBy: string | null;
  revisedByName: string | null;
  /**
   * draftClaim 이 새 청구서를 만들지 않고, 고른 진료와 겹치는 같은 사람의 작성 중 청구서를 고쳐 돌려줬으면 true (그 응답에만 있다).
   * 화면은 '준비해 둔 청구서를 고쳤어요'라고 말하면 된다
   */
  revised?: boolean;
  /**
   * draftClaim 이 고른 건 가운데 빼고 담은 중복 의심 건(같은 진료로 보이는 짝 가운데 받을 돈에 세지 않는 쪽)과 그 까닭
   * ('같은 진료로 보이는 1건은 빼고 담았어요 — 확인해 주세요'). 그 응답에만 있고, 뺀 것이 없으면 없다. 뺀 건은 '받을 돈' 목록에 그대로 남는다
   */
  excluded?: { caseId: string; why: string }[];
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
  /** 지급된 때(시연 시계). 지급 전이면 null — 지급 알림의 시각과 같다 */
  paidAt: string | null;
  /** 실제 절차라면 지급될 기한 (접수 후 3영업일). 보내기 전이면 null */
  payDue: string | null;
  /** 지난번 보내기에 실패한 사유 (없으면 null) */
  lastError: string | null;
  /** 4세대 비급여 보험료 차등제 안내 (해당 없으면 null). rough 면 서류를 읽기 전의 어림(범위의 큰 쪽)으로 판단한 것이다 */
  premium: PremiumView | null;
  /**
   * 서류를 읽어 확정한 지급 예정액이 보낼 때의 어림 범위보다 적으면 그 까닭(보상 제외 항목 이름·금액)을 모은 설명.
   * 아니면 null. 건별 설명은 cases[].belowRough
   */
  belowRough: BelowRough | null;
  /**
   * 지급이 서류 검토를 기다리는 중이면 무엇을 기다리는지 (아니면 null). 실손24 로 받은 서류는 다 읽어야 지급된다.
   *   reading 받은 서류를 읽는 중 / unreadable 자동 다시 읽기까지 했는데 읽지 못한 서류가 있음(다시 읽기 가능) /
   *   failed 검토 작업이 실패함(다시 읽기 가능) / staff 보험사 담당자가 원본을 확인하는 중(모의) — 서류를 아직(다시) 읽는 중이어도
   *   담당자 확인이 먼저이고 그 사실은 text 에 덧붙인다/ confirm 본인이 받은 서류를 확인하기를 기다림
   * statusLabel 은 이것과 같은 것을 말한다: confirm 이면 '서류 확인 대기', 담당자 확인 중이면 '보험사 담당자 확인 중'
   * since: 기다리기 시작한 때(보낸 때, 시연 시계). canRetry: 지금 '다시 읽기'를 누를 수 있는가. text: 쉬운 말 한두 문장
   */
  waitingForReview: {
    what: "reading" | "unreadable" | "failed" | "staff" | "confirm";
    since: string;
    canRetry: boolean;
    failedDocs: number;
    text: string;
    /**
     * what 이 confirm 일 때: 본인(또는 작성 권한이 있는 가족)이 확인하면 되는 받은 서류 — confirmDoc 으로 확인한다.
     * href 는 그 진료 건 화면의 확인 칸. 그 밖에는 빈 배열. 화면은 text 와 함께 '서류 확인하러 가기' 링크를 보여 주면 된다
     */
    confirmDocs: { docId: string; caseId: string | null; docType: string; label: string; href: string }[];
  } | null;
  /**
   * 심사는 끝났는데 지급액이 0원일 때의 말 — 알림과 화면이 '보험금이 들어왔어요' 대신 쓴다. 그 밖에는 null.
   * title: '심사가 끝났어요 — 받을 보험금이 없어요' · why: 왜 0원인지 한 문장(검토 결과의 0원 사유, 담당자 확인으로 0원이면 그 사실)
   */
  nothingPaid: { title: string; why: string } | null;
  /**
   * 작성 중인 청구서를 지금 보낼 수 없는 까닭 — 담긴 건이 모두 '짝 건 없이 이 건만 보내면 공제를 따로 빼서 0원'이다.
   * sendClaim 은 같은 글로 409 를 낸다. 화면은 보내기 단추 대신(또는 위에) 이 글을 보여 주면 된다. 보낼 수 있으면(보낸 청구서도) null
   */
  sendBlock: string | null;
  /** 보험사 담당자 확인(모의). needed: 확인 중 / done: 담당자가 원본으로 확인해 지급함. 해당 없으면 null */
  staffCheck: "needed" | "done" | null;
  /** 담당자가 원본으로 확인해 지급했을 때의 안내 (아니면 null) */
  staffNote: string | null;
  /**
   * 보험사 담당자가 확인할 것 — 사람이 고친 영수증 금액이 카드 결제액(또는 실손24 진료내역의 낸 돈)과 다른 진료.
   * 이런 청구는 보내도 저절로 지급되지 않고 담당자 확인(모의)으로 간다. 화면은 보내기 전에 text 를 보여 주면 된다. 없으면 빈 배열
   */
  insurerChecks: { caseId: string; text: string }[];
  /**
   * 같은 날 공제를 함께 나누는 짝 건에 대한 안내.
   *   added: 청구서를 만들 때 짝 건을 저절로 함께 넣었다 ('같은 날 내당약국 건도 함께 넣었어요 — 공제를 한 번만 빼요')
   *   separate: 짝 건이 이 청구서에 없다 — 따로 보내면 공제를 따로 빼서 덜 받을 수 있다(모의 규칙, 약관 확인 필요). 작성 중인 청구서에만 나온다.
   *     청구서의 예상액은 담긴 건만으로 계산한 것이다 (보험사가 계산하는 방식과 같게). 짝의 금액이 정해졌는지와 상관없이 나온다
   * caseId: 이 청구서의 건, partnerIds: 짝 건
   */
  partnerNotes: {
    kind: "added" | "separate"; caseId: string; partnerIds: string[]; text: string;
    /**
     * separate 일 때: 이 건만 보낼 때(이 청구서 기준 — 청구서의 예상액과 같다)와 짝 건까지 함께 담을 때의 이 건 금액 범위.
     * 둘이 다르면 text 에 '함께 보내면 이 건은 …, 이 건만 보내면 …'이 들어 있다. alone.high 가 0 이면 이 건만 보내면 0원이다
     */
    alone?: { low: number; high: number };
    together?: { low: number; high: number };
  }[];
}

/**
 * 담당자 확인으로 넘어간 까닭 — 읽지 못한 서류가 있음 / 검토 결과에 사람이 확인할 것이 남음(고친 금액 · 확인이 필요한 서류 ·
 * 금액을 정하지 못한 진료) / 읽기가 너무 오래 걸림(보험사의 STAFF_AFTER_SEC)
 */
function staffWhy(failedDocs: number, holds: readonly ReviewHold[] = []): string {
  if (failedDocs > 0) return "서류를 읽지 못해";
  // 고친 금액: 카드 결제액과 달라서인지, 견줄 기록이 없거나 나눔만 옮겨서인지는 검토 결과의 글에 있다
  const changed = holds.filter((h) => h.reason === "amount_changed");
  if (changed.length) return changed.every((h) => h.text.includes("카드 결제액과 달라요")) ? "고친 금액이 카드 결제액과 달라" : "사람이 고친 영수증 금액이 있어";
  // 이상 신호 — 같은 진료가 두 번 잡혔을 수 있음 · 고친 병원 정보가 등록된 병원과 맞지 않음 · 등록되지 않은 병원의 큰 금액
  const odd = holds.filter((h) => h.reason === "anomaly");
  if (odd.length) {
    return odd.some((h) => h.kind === "same_visit" || h.kind === "receipt_reused" || h.kind === "duplicate_suspect")
      ? "같은 진료가 두 번 잡혔을 수 있어" : odd.some((h) => h.kind === "id_edited") ? "고친 병원 정보를 확인해야 해" : "등록되지 않은 병원의 큰 금액이라";
  }
  if (holds.some((h) => h.reason === "doc_review")) return "확인이 필요한 서류가 있어";
  if (holds.some((h) => h.reason === "unconfirmed")) return "서류로 금액을 정하지 못한 진료가 있어";
  return "서류를 읽는 데 너무 오래 걸려서";
}
/**
 * 담당자 확인 중의 글. reading 이면 받은 서류를 아직(또는 다시) 읽는 중이다 — 담당자 확인이 먼저이고, 읽는 사실은 덧붙인다
 * (상태 줄은 '보험사 담당자 확인 중'인데 아래 상자가 '서류를 읽는 중이라 지급을 기다려요'라 서로 어긋났다).
 * 읽기가 끝나 검토 결과가 정리되면 보험사는 담당자 확인 없이 심사를 잇는다(insurer 의 staffCheck 는 정리되지 않은 결과에만 needed).
 */
const staffWaitText = (failedDocs: number, holds: readonly ReviewHold[] = [], reading: "first" | "again" | null = null) =>
  `${staffWhy(reading ? 0 : failedDocs, holds)} 보험사 담당자가 원본을 확인해요(모의). 실제로는 보통 며칠 걸려요(모의 안내). `
  + (reading ? `서류도 ${reading === "again" ? "다시" : "아직"} 읽고 있어요 — 다 읽으면 담당자 확인 없이 바로 심사가 이어질 수 있어요.`
    : failedDocs > 0 ? "'다시 읽기'로 서류를 읽어 내면 바로 심사가 이어져요." : "그동안 따로 하실 일은 없어요.");

/** 상태 줄 — 지급이 기다리는 것과 같은 것을 말한다. 본인 확인을 기다리면 '서류 확인 대기', 담당자 확인이면 '보험사 담당자 확인 중' */
export const CONFIRM_WAIT_LABEL = "서류 확인 대기";
export const STAFF_WAIT_LABEL = "보험사 담당자 확인 중";

/** 지급이 무엇을 기다리는가 (ClaimView.waitingForReview) */
function waitingOf(r: ClaimRow, received: InboxRow | undefined, failedDocs: number, b: Board): ClaimView["waitingForReview"] {
  if (!received || received.status === "paid" || !received.waitingForReview) return null;
  const since = r.sentAt ?? received.receivedAt;
  const reading = r.reviewState === "queued" || r.reviewState === "running";
  const canRetry = !reading && (r.reviewState === "failed" || (r.reviewState === "partial" && failedDocs > 0));
  const base = { since, canRetry, failedDocs, confirmDocs: [] as NonNullable<ClaimView["waitingForReview"]>["confirmDocs"] };
  const holds = received.review?.holds ?? [];
  // 보험사가 담당자 확인으로 넘겼으면 그것이 먼저다 — 읽는 중이어도. 다만 본인 확인을 기다리는 서류가 있으면
  // 그 확인이 먼저 할 수 있는 일이라 아래 'confirm' 이 앞선다 (읽는 중에는 확인 칸이 열리지 않으므로 둘이 겹치지 않는다)
  if (reading && received.staffCheck === "needed") {
    return { what: "staff", ...base, text: staffWaitText(failedDocs, holds, received.review ? "again" : "first") };
  }
  if (reading) return { what: "reading", ...base, text: "서류를 읽는 중이라 지급을 기다려요. 다 읽으면 금액이 정해져요." };
  // 받은 서류에 확인이 필요한 곳이 있으면 본인(또는 가족)이 확인할 수 있다 — 확인하면 검토 결과가 다시 붙어 심사가 이어진다
  const confirmable = b.docs.filter((d) => d.claimId === r.id && d.source === "s24" && d.readState === "done" && d.status === "review");
  if (confirmable.length && receivedConfirmBlock(r.id) === null) {
    return {
      what: "confirm", ...base,
      confirmDocs: confirmable.map((d) => ({
        docId: d.id, caseId: d.caseId, docType: d.docType, label: d.docType === "unknown" ? "알 수 없는 서류" : DOC_LABEL[d.docType],
        href: d.caseId ? `/gaps/${d.caseId}#review` : "/claims",
      })),
      text: `보험사가 서류 확인을 기다려요 — 받은 서류 ${confirmable.length}장에 확인이 필요한 곳이 있어요. `
        + "서류를 확인하면 바로 심사가 이어지고, 그대로 두면 보험사 담당자가 원본을 확인해요(모의).",
    };
  }
  if (received.staffCheck === "needed") return { what: "staff", ...base, text: staffWaitText(failedDocs, holds) };
  if (holds.length && failedDocs === 0) {
    // 심사 단계 전(접수 직후): 담당자 확인으로 넘어갈 것을 미리 알린다
    return { what: "staff", ...base, text: `${staffWhy(0, holds)} 보험사 담당자가 확인한 뒤 지급해요(모의). 그동안 따로 하실 일은 없어요.` };
  }
  if (r.reviewState === "failed") {
    return { what: "failed", ...base, text: "받은 서류의 검토를 마치지 못해 지급을 기다려요. '다시 읽기'를 눌러 주세요." };
  }
  if (failedDocs > 0) {
    return {
      what: "unreadable", ...base,
      text: `받은 서류 ${failedDocs}장을 읽지 못했어요. '다시 읽기'를 누르거나, 그대로 두면 보험사 담당자가 원본을 확인해요(모의).`,
    };
  }
  return { what: "reading", ...base, text: "서류 검토 결과를 기다려요. 다 읽으면 금액이 정해져요." };
}

const nameOf = (id: string | null) => (id ? getUser(id)?.name ?? "알 수 없음" : null);

/** 지급액이 0원으로 끝난 청구의 제목 (알림·화면 공용) */
export const NOTHING_PAID_TITLE = "심사가 끝났어요 — 받을 보험금이 없어요";
/**
 * 왜 0원인지 한 문장. 검토 결과의 0원 사유 줄('병원 날짜 통원: 낸 돈이 공제금액보다 적어 …')에서 사유만 꺼낸다.
 * 진료마다 사유가 다르면 어디서 볼 수 있는지 말하고, 담당자가 원본으로 정했으면 그 사실을 말한다
 */
function nothingWhy(received: InboxRow): string {
  if (received.staff) return "보험사 담당자가 병원 기록으로 계산해 보니, 공제금액(본인이 내는 몫) 등을 빼면 받을 보험금이 없어요(모의).";
  const whys = new Set<string>();
  for (const f of received.review?.flags ?? []) {
    const hit = ZERO_TEXTS.find((t) => f.endsWith(`: ${t}`));
    if (hit) whys.add(hit);
  }
  if (whys.size === 1) return [...whys][0];
  if (whys.size > 1) return "진료마다 까닭이 달라요 — '청구 내역'의 서류 검토 결과에서 볼 수 있어요.";
  return "공제금액(본인이 내는 몫) 등을 빼면 받을 보험금이 없어요.";
}

function toView(b: Board, r: ClaimRow, now: Date): ClaimView {
  const byId = new Map(b.cases.map((c) => [c.id, c]));
  const sentEst = r.state === "sent" ? claimMeta(r.id).sentEst ?? null : null;
  const received = r.state === "sent" && r.receiptNo ? insurerClaim(r.receiptNo, now) : undefined;
  const status = received?.status ?? null;
  const staffCheck = received?.staffCheck ?? null;
  // 담당자가 원본으로 정해 지급한 청구: 건별 금액은 담당자가 정한 금액이다 — 지급 전의 어림·'고친 금액은 담당자가 확인해요'를
  // 그대로 두면 '지급된 보험금 3,280원' 아래에 '예상 보험금 (어림) 1,720원~1,960원'이 남는다. 저장된 caseEst 는 건드리지 않고 보기에서만 바꾼다
  const staffPaid = staffCheck === "done" && !!received?.staff;
  const staffAmounts = staffPaid ? received!.staff!.caseAmounts ?? null : null;
  const cases: ClaimCaseView[] = r.caseIds.flatMap((id, k) => {
    const c = byId.get(id);
    if (!c) return [];
    const live = b.est.get(id)?.estimate;
    const drafted = r.caseEst[id] ?? { amount: live?.amount ?? 0, low: live?.low ?? 0, high: live?.high ?? 0, exact: live?.exact ?? false };
    const decided = staffAmounts?.[k];
    // 담당자가 정한 금액을 모르는 건(예전 기록)은 지금 값 그대로 두되 확정이라고 하지 않는다
    const estimate: CaseEstSnap = !staffPaid ? drafted
      : decided != null ? { amount: decided, low: decided, high: decided, exact: true } : { ...drafted, exact: false };
    const heldDoc = b.docs.find((d) => d.caseId === id && isLive(d) && isHeld(d));
    const hold = heldDoc ? amountHoldOf(heldDoc.parsed) : null;
    return [{
      id, hospitalName: c.hospitalName, hospitalId: c.hospitalId, date: c.date, endDate: c.endDate, kind: c.kind, route: c.route,
      // 견줄 결제 기록이 없는 건은 찾을 때의 낸 돈이 없다 — 어림에 쓴 서류에서 읽은 금액을 보인다
      paid: hold ? hold.found ?? hold.ocrReceipt ?? c.paid : c.paid, heldPaid: hold && !staffPaid ? hold.receipt : null, estimate,
      belowRough: staffPaid ? null : belowRoughOf(c, estimate, sentEst?.[id]),
    }];
  });
  // 청구서 전체: 보낼 때의 어림 합계보다 확정 합계가 적으면 그 까닭을 모아 말한다
  const below = cases.filter((c) => c.belowRough);
  const sentLow = sentEst ? r.caseIds.reduce((t, id) => t + (sentEst[id]?.low ?? 0), 0) : 0;
  const sentHigh = sentEst ? r.caseIds.reduce((t, id) => t + (sentEst[id]?.high ?? 0), 0) : 0;
  const belowRough: BelowRough | null = below.length && r.estExact && r.estAmount < sentLow
    ? (() => {
      const items = below.flatMap((c) => c.belowRough!.items);
      return { roughLow: sentLow, roughHigh: sentHigh, amount: r.estAmount, items, text: belowRoughText(sentLow, sentHigh, r.estAmount, items) };
    })()
    : null;
  const failedDocs = b.docs.filter((d) => d.claimId === r.id && d.readState === "failed").length;
  const {
    estLow: rowLow, estHigh: rowHigh, estExact: rowExact, caseEst: _caseEst, reviewState, reviewTotal, reviewDone, reviewError, lastError, lastErrorAt: _at, state,
    leaseOwner: _owner, leaseUntil: _until, ...claim
  } = r;
  const sendingNow = state === "sending";
  const waiting = waitingOf(r, received, failedDocs, b);
  // 담당자가 정해 지급했으면 청구서의 금액도 지급액이다
  const settledByStaff = staffPaid && received!.paidAmount != null ? received!.paidAmount : null;
  const estLow = settledByStaff ?? rowLow, estHigh = settledByStaff ?? rowHigh, estExact = settledByStaff !== null ? true : rowExact;
  return {
    ...claim,
    ...(settledByStaff !== null ? { estAmount: settledByStaff } : {}),
    // 계약(Claim.state)은 draft·sent 둘뿐이다. 보내는 중은 아직 접수 전이라 draft 로 두고 sending 으로 알린다
    state: state === "sent" ? "sent" : "draft",
    status,
    statusLabel: waiting?.what === "confirm" ? CONFIRM_WAIT_LABEL
      : staffCheck === "needed" ? STAFF_WAIT_LABEL
        : status ? STAGE_LABELS[status].label : sendingNow ? "보내는 중" : "본인 보내기 대기",
    waitingForOwner: state !== "sent",
    sending: sendingNow,
    draftedByName: nameOf(r.draftedBy)!,
    draftedByOther: r.draftedBy !== r.userId,
    revisedBy: claimMeta(r.id).revisedBy ?? null,
    revisedByName: nameOf(claimMeta(r.id).revisedBy ?? null),
    sentByName: nameOf(r.sentBy),
    estLow, estHigh, estExact,
    cases,
    s24Cases: cases.filter((c) => c.route === "s24").length,
    paperCases: cases.filter((c) => c.route === "paper").length,
    // 진행 수는 읽기가 끝난 서류 수라 전체를 넘지 않는다 — 그래도 화면에는 넘게 보이지 않게 한 번 더 막는다
    review: { state: reviewState, total: reviewTotal, done: Math.min(reviewDone, reviewTotal), error: reviewError, result: received?.review ?? null },
    paidAmount: received?.paidAmount ?? null,
    paidAt: received?.paidAt ?? null,
    nothingPaid: status === "paid" && received?.paidAmount === 0 ? { title: NOTHING_PAID_TITLE, why: nothingWhy(received) } : null,
    payDue: received?.payDue ?? null,
    lastError,
    premium: r.state !== "sent" ? premiumNotice(b, r.caseIds) : null,
    belowRough,
    waitingForReview: waiting,
    staffCheck,
    // 사진 서류만 낸 청구에는 병원이 보낸 서류가 없다 — 담당자가 병원에 진료비 내역을 확인한 것으로 친다(모의)
    staffNote: staffCheck !== "done" ? null
      : r.transmissionNo ? "보험사 담당자가 원본 서류로 확인해 지급했어요(모의). 지급액은 병원이 보낸 원본 기록으로 산정한 금액이에요."
        : "보험사 담당자가 병원 진료비 내역으로 확인해 지급했어요(모의). 지급액은 담당자가 정한 금액이에요.",
    insurerChecks: cases.flatMap((c) => b.docs.filter((d) => d.caseId === c.id && isHeld(d)).map((d) => ({
      caseId: c.id, text: `${c.hospitalName} ${c.date}: ${heldShort(byId.get(c.id)!, amountHoldOf(d.parsed)!)}`,
    }))),
    partnerNotes: partnerNotesOf(b, r),
    sendBlock: r.state === "sent" ? null : sendBlockOf(b, r),
  };
}

/** 작성 중인 청구서를 보낼 수 없는 까닭 (담긴 건이 모두 '이 건만 보내면 0원'). 보낼 수 있으면 null */
function sendBlockOf(b: Board, r: ClaimRow): string | null {
  const cases = r.caseIds.map((id) => b.cases.find((c) => c.id === id)).filter((c): c is CaseRow => !!c);
  // 중복 의심 건은 청구서에 0원으로 적지만(draftSnap) 담당자가 정한다 — 고친 금액(held)처럼 막지 않는다
  return zeroAloneProblem(b, cases, (id) => ({
    high: r.caseEst[id]?.high ?? b.est.get(id)?.estimate.high ?? 0,
    held: b.est.get(id)?.reason === "held" || cases.some((c) => c.id === id && suspectIn(b, c)),
  }), "send");
}

/** 고친 금액 때문에 담당자에게 넘기는 진료의 짧은 말 */
const heldShort = (c: CaseRow, h: Pick<AmountHoldRecord, "kind">) => `${holdWhy(c, h)} — 보험사 담당자가 확인해요(모의)`;

/**
 * 이 건과 공제를 함께 나누는데 이 청구서에 없는 다른 건 — 청구서는 담긴 건만으로 계산하므로 이 건에서 공제를 따로 뺀다.
 * 짝의 금액이 정해졌는지와 상관없다 (전에는 금액이 정해지지 않은 짝만 셌는데, 고친 금액(held) 건은 '정해진' 것으로
 * 잘못 세어 경고 없이 0원이 지급됐고, 둘 다 확정된 짝을 따로 보내면 순서에 따라 지급액이 달랐다).
 * sent: 이미 따로 보낸 짝도 넣는다 (검토 결과의 '따로 청구해' 줄). 아니면 아직 함께 담을 수 있는 짝만 (청구서의 경고)
 */
function apartPartners(b: Board, c: CaseRow, inClaim: ReadonlySet<string>, sent = false): CaseRow[] {
  if (!c.groupKey) return [];
  return b.cases.filter((m) => m.id !== c.id && !inClaim.has(m.id) && m.groupKey === c.groupKey && !isDead(m) && (sent || m.stage !== "claimed")
    && sharesDeductible(c, m, b.policies));
}

/**
 * 청구서의 건 c 를 짝 건과 함께 보낼 때와 지금(이 청구서만으로)의 금액을 견준 말 — 달라질 때만. 같으면 빈 글.
 * 경고는 언제나 '따로 보내면 공제를 따로 빼서 덜 받을 수 있어요(모의 규칙 — …)'로 끝난다 (화면·전 구간 시험이 이 말을 본다)
 */
function apartAmounts(alone: CaseEstSnap | undefined, tog: Pick<Estimate, "low" | "high"> | undefined): string {
  if (!alone || !tog || (alone.low === tog.low && alone.high === tog.high)) return "";
  const here = alone.high <= 0 ? "이 건만 보내면 공제를 따로 빼서 0원이에요" : `이 건만 보내면 ${rangeIs(alone.low, alone.high)}`;
  return ` 함께 보내면 이 건은 ${rangeText(tog.low, tog.high)}, ${here}.`;
}

function partnerNotesOf(b: Board, r: ClaimRow): ClaimView["partnerNotes"] {
  const notes: ClaimView["partnerNotes"] = [];
  const byId = new Map(b.cases.map((c) => [c.id, c]));
  const added = claimMeta(r.id).partnersAdded ?? {};
  const callers = new Map<string, string[]>();
  for (const [partner, caller] of Object.entries(added)) if (r.caseIds.includes(partner)) callers.set(caller, [...(callers.get(caller) ?? []), partner]);
  for (const [caller, partners] of callers) {
    const names = [...new Set(partners.map((id) => byId.get(id)?.hospitalName).filter(Boolean))].join("·");
    notes.push({ kind: "added", caseId: caller, partnerIds: partners, text: `같은 날 ${names} 건도 함께 넣었어요 — 공제를 한 번만 빼요.` });
  }
  if (r.state === "sent") return notes;
  const inClaim = new Set(r.caseIds);
  const apart = r.caseIds.flatMap((id) => {
    const c = byId.get(id);
    const ps = c ? apartPartners(b, c, inClaim) : [];
    return c && ps.length ? [{ c, ps }] : [];
  });
  if (!apart.length) return notes;
  // 짝 건까지 한 청구서에 담았다면 얼마였을지 — 금액이 달라지면(특히 0원이 되면) 보내기 전에 그 금액과 까닭을 말한다
  const withPartners = estimateIfClaimed(b, new Set([...r.caseIds, ...apart.flatMap((x) => x.ps.map((m) => m.id))]), r.id);
  for (const { c, ps } of apart) {
    const names = [...new Set(ps.map((m) => m.hospitalName))].join("·");
    const alone = r.caseEst[c.id];
    const tog = withPartners.get(c.id)?.estimate;
    notes.push({
      kind: "separate", caseId: c.id, partnerIds: ps.map((m) => m.id),
      text: `같은 날 ${names} 건과 공제를 함께 나눠요.${apartAmounts(alone, tog)} ${SEPARATE_TEXT}`,
      ...(alone && tog ? { alone: { low: alone.low, high: alone.high }, together: { low: tog.low, high: tog.high } } : {}),
    });
  }
  return notes;
}

function viewOf(user: User, claimId: string): ClaimView {
  recoverStaleSending(user.id);
  const b = loadBoard(user);
  const r = b.claims.find((c) => c.id === claimId);
  if (!r) throw new AppError("그 청구서를 찾지 못했어요.", 404);
  return toView(b, r, new Date());
}

/**
 * 그 사람의 청구서 전부: 작성 중(본인 보내기 대기)인 것과 보낸 것, 최근 것부터.
 * 보기 전에 그 사람의 '때가 된 일'(settleClaimsFor — 지급·담당자 확인 알림, 멈춘 검토·보내기)을 한다. 서버 안 주기와 내부 tick(settleDueClaims)도
 * 같은 함수를 부르므로, 화면을 열지 않아도 알림이 가고 화면을 열어도 두 번 가지 않는다.
 */
export function claimsOf(userId: string): ClaimView[] {
  const user = getUser(userId);
  if (!user) return [];
  const now = new Date();
  settleClaimsFor(user, now);
  const b = loadBoard(user);
  return b.claims.map((r) => toView(b, r, now));
}

/** 알림 글의 '어디' — 병원 이름은 등록 기관의 것만, 아니면 '등록되지 않은 병원' */
const whereOf = (v: Pick<ClaimView, "cases">) =>
  v.cases.length > 1 ? `${noticeName(v.cases[0])} 등 ${v.cases.length}건` : v.cases[0] ? noticeName(v.cases[0]) : "청구하신 진료";

/**
 * 한 사람의 보낸 청구에서 때가 된 일을 한다 (settleDueClaims 와 화면 조회가 함께 쓰는 한 곳):
 *   ① 보내는 중에 멈춘 청구서 되살핌 ② 리스가 끝났거나 줄에서 사라진 서류 검토 다시 시작
 *   ③ 지급 완료 알림(본인·연결된 가족) — paidNotified 를 조건부 UPDATE(0 → 1)로 바꾼 호출만 보낸다. 알림 시각은 실제 지급 시각
 *   ④ 담당자 확인으로 넘어간 알림 — 알림 기록(ci_notices 'staff:<청구서>')을 처음 남긴 호출만 보낸다
 * 같은 순간 두 프로세스가 불러도 알림은 한 번이다(조건부 쓰기와 알림을 한 트랜잭션에 둔다).
 */
export function settleClaimsFor(user: User, now: Date = new Date()): { paid: number; notified: number; resumed: number } {
  const out = { paid: 0, notified: 0, resumed: 0 };
  recoverStaleSending(user.id);
  out.resumed = resumeReviews(user.id, now);
  // 알릴 것이 있을 만한 청구서만 우체국보험에 묻는다 (지급 알림 전이거나 담당자 확인 중)
  const due = claimsOfUser(user.id).filter((r) => {
    if (r.state !== "sent" || !r.receiptNo) return false;
    const got = insurerClaim(r.receiptNo, now);
    return !!got && ((got.status === "paid" && !r.paidNotified) || (got.staffCheck === "needed" && !noticeDays("staff", r.id).length));
  });
  if (!due.length) return out;
  const b = loadBoard(user);
  for (const d of due) {
    const r = b.claims.find((c) => c.id === d.id);
    if (!r) continue;
    const v = toView(b, r, now);
    // 지급 알림은 한 번만, 서류 검토 결과의 지급액으로 보낸다. 우체국보험은 실손24 서류를 다 읽은 검토 결과가 붙기 전에는
    // '심사 중'에 머문다(insurer). 그래도 이쪽에서 검토가 아직 도는 중이면 어림 금액이 나가지 않게 기다린다
    const reviewing = r.reviewState === "queued" || r.reviewState === "running";
    if (v.status === "paid" && v.paidAmount !== null && !reviewing) {
      const amount = v.paidAmount;
      const where = whereOf(v);
      const at = v.paidAt ?? undefined;
      const sent = tx(() => {
        if (!markPaidNotified(r.id)) return 0;
        let n = 0;
        if (v.nothingPaid) {
          // 들어온 돈이 없는데 '보험금 0원이 들어왔어요 … 계좌로 지급됐어요'라고 하지 않는다 — 심사가 끝났고 왜 0원인지 말한다
          const body = `${where}: ${v.nothingPaid.why} 모의 심사라 실제 결과는 아니에요.`;
          notify(user.id, "paid", v.nothingPaid.title, body, "/claims", at);
          n++;
          for (const h of helpersOf(user.id)) { notify(h.delegateId, "paid", `${user.name} 님의 청구 ${v.nothingPaid.title}`, body, "/family", at); n++; }
        } else {
          // 계좌번호는 알림에 넣지 않는다(가린 번호도 — 알림 문구 규칙). 어느 계좌인지는 청구 내역 화면에 있다
          notify(user.id, "paid", `보험금 ${josa(won(amount), "이/가")} 들어왔어요`, `${where}의 보험금이 본인 명의 계좌로 지급됐어요. 모의 심사라 실제 지급은 아니에요.`, "/claims", at);
          n++;
          for (const h of helpersOf(user.id)) {
            notify(h.delegateId, "paid", `${user.name} 님의 보험금이 지급됐어요`, `${where}, ${josa(won(amount), "이/가")} 본인 계좌로 들어갔어요. 모의 심사라 실제 지급은 아니에요.`, "/family", at);
            n++;
          }
        }
        return n;
      });
      if (sent) { out.paid++; out.notified += sent; }
    }
    // 받은 서류를 읽지 못해 담당자 확인으로 넘어가면 한 번 알린다 — 왜 지급이 멈췄는지 알 수 있게
    if (v.staffCheck === "needed") {
      const where = whereOf(v);
      const failed = v.waitingForReview?.failedDocs ?? 0;
      const body = `${where}: ${staffWhy(failed, v.review.result?.holds ?? [])} 우체국보험 담당자가 원본 서류로 확인한 뒤 지급해요`
        + "(모의 — 실제로는 보통 며칠 걸려요). "
        + (v.waitingForReview?.what === "confirm" ? "'청구 내역'에서 서류를 확인하면 바로 심사가 이어져요."
          : failed > 0 ? "'청구 내역'에서 다시 읽기를 누를 수도 있어요." : "'청구 내역'에서 진행을 볼 수 있어요.");
      const sent = tx(() => {
        if (!recordNotice(`staff:${r.id}`, user.id, "staff", r.id, today(now))) return 0;
        notify(user.id, "claim", "보험사 담당자가 원본 서류를 확인해요", body, "/claims");
        let n = 1;
        for (const h of helpersOf(user.id)) { notify(h.delegateId, "claim", `${user.name} 님의 청구를 보험사 담당자가 확인해요`, body, "/family"); n++; }
        return n;
      });
      out.notified += sent;
    }
  }
  return out;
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

/** 같은 진료로 보이는 짝 가운데 받을 돈에 세지 않는 쪽(중복 의심)인가 — 끝난 건은 아니다 (view.isSuspect 와 같은 판단) */
function suspectIn(b: Board, c: Pick<CaseRow, "id" | "stage" | "skipReason">): boolean {
  const a = b.anomalies.get(c.id);
  return !!a && !a.inTotal && !isDead(c);
}

/**
 * 청구서에 적는 건의 예상액 (draftClaim·removeFromDraft 가 함께 쓴다). 이 청구서에 담는 건만으로 계산한 금액(e)에서
 *   '받지 못할 수도 있어요' 건은 건 보기와 같이 작은 쪽(low·amount)을 0원으로 — 어림일 때만 (view.mayNotPayFor)
 *   중복 의심 건은 0원으로 센다 — 받을 돈 합계에 세지 않는 건이라 청구서에서도 같은 진료를 두 번 세지 않는다.
 *     보내면 보험사 담당자가 원본으로 확인해 정한다(모의) — 0원이라고 청구서를 막지는 않는다(sendBlockOf · zeroAloneProblem 의 held 와 같게)
 */
function draftSnap(b: Board, c: CaseRow, e: Pick<Estimate, "amount" | "low" | "high" | "exact">): CaseEstSnap {
  if (suspectIn(b, c)) return { amount: 0, low: 0, high: 0, exact: false };
  if (!e.exact && mayNotPayFor(b, c)) return { amount: 0, low: 0, high: e.high, exact: false };
  return { amount: e.amount, low: e.low, high: e.high, exact: e.exact };
}

/** 다른 건과 함께 골라 빼고 담은 중복 의심 건의 까닭 */
const EXCLUDED_TEXT = (n: number) => `같은 진료로 보이는 ${n}건은 빼고 담았어요 — 확인해 주세요. 그 건은 '받을 돈' 목록에 그대로 있어요.`;
/**
 * 청구서에 담는(담긴) 건이 모두 '이 건들만 보내면 0원'인가. 그렇다면 그 까닭을 말하는 글, 아니면 null.
 * 서류로 0원이 확정된 건은 청구 대상에서 빠진다(단계 skipped) — 짝 건 없이 보내 0원이 되는 건도 같은 규칙으로 청구서를 만들지 않고,
 * 만든 뒤 짝을 빼서 그렇게 된 청구서는 보낼 수 없다. 묶음 전체로는 받을 돈이 있어 건 자체는 청구 대상에 남고, 짝 건과 함께 담으면 된다.
 * 고친 금액 때문에 담당자가 금액을 정하는 건(held)은 어림이 0 이어도 보낼 수 있다— 그런 건이 있으면 막지 않는다.
 * est: 이 청구서만으로 계산한 건의 금액(큰 쪽)과 held 여부
 */
function zeroAloneProblem(b: Board, picked: readonly CaseRow[], est: (id: string) => { high: number; held: boolean } | undefined, doing: "draft" | "send"): string | null {
  if (!picked.length || picked.some((c) => (est(c.id)?.high ?? 0) > 0 || est(c.id)?.held)) return null;
  const inClaim = new Set(picked.map((c) => c.id));
  const first = picked.find((c) => apartPartners(b, c, inClaim, true).length) ?? picked[0];
  const partners = apartPartners(b, first, inClaim, true);
  const verb = doing === "draft" ? "청구서를 만들지 않았어요" : "보낼 수 없어요";
  if (!partners.length) return `${caseName(first)}는 받을 보험금이 없어 ${doing === "draft" ? "청구서를 만들 수 없어요" : "보낼 수 없어요"}.`;
  const names = [...new Set(partners.map((m) => m.hospitalName))].join("·");
  const open = partners.filter((m) => m.stage !== "claimed" && m.stage !== "drafted");
  // 짝 건과 함께 보낼 때의 금액: 만들기 전에는 지금의 건 계산(b.est)이 그것이고, 만든 뒤에는 짝을 함께 담았다고 치고 다시 계산한다
  const tog = doing === "draft" ? b.est.get(first.id)?.estimate
    : open.length === partners.length ? estimateIfClaimed(b, new Set([...inClaim, ...partners.map((m) => m.id)]), first.claimId ?? "(함께)").get(first.id)?.estimate : undefined;
  const withThem = tog && tog.high > 0 && open.length === partners.length ? ` ${names} 건과 함께 보내면 이 건은 ${rangeIs(tog.low, tog.high)}.` : "";
  const again = doing === "send" ? "이 청구서를 지우고 " : "";
  // 짝 건을 지금 바로 담을 수 있으면(서류가 갖춰졌거나 병원이 보내 주는 건) '서류를 갖춘 뒤'라고 하지 않는다
  const openNames = [...new Set(open.map((m) => m.hospitalName))].join("·");
  const how = open.length ? `${again}${open.every((m) => !stageProblem(m)) ? `${openNames} 건과` : `${openNames} 건의 서류를 갖춘 뒤`} 한 청구서에 함께 담아 주세요.`
    : partners.some((m) => m.stage === "drafted") ? `${names} 건이 다른 청구서에 담겨 있어요 — 두 청구서를 지우고 한 청구서에 함께 담아 주세요.`
      : `${names} 건을 이미 따로 청구했어요.`;
  return `${caseName(first)}는 같은 날 ${names} 건과 공제를 함께 나눠요.${withThem} 이 건만 보내면 공제를 따로 빼서 0원이라 ${verb}(${SEPARATE_RULE}). ${how}`;
}

/** 고른 진료가 작성 중인 청구서 여러 개에 나뉘어 있어 한 청구서로 고칠 수 없을 때 */
const SPLIT_DRAFTS_TEXT = "고른 진료가 작성 중인 청구서 여러 개에 나뉘어 있어요. 그 청구서를 열어 고치거나 지운 뒤 다시 골라 주세요.";

/**
 * 고른 진료와 겹치는 같은 사람의 작성 중 청구서.
 *   replace  고른 건 가운데 그 청구서에 담긴 것이 있다 → 청구서를 고른 대로 바꾼다
 *   append   고른 건은 아무 청구서에도 없고, 고른 건만으로는 받을 돈이 없는데(이 건만 보내면 0원) 공제를 함께 나누는 같은 날 짝이 그 청구서에 있다 → 더한다
 * 겹치지 않으면 null. 고칠 수 없으면(작성 중 청구서 둘에 나뉨 · 보내는 중) 409 + conflictClaimId 를 던진다
 */
function draftOverlapOf(ctx: Ctx, b: Board, ids: readonly string[]): { claim: ClaimRow; mode: "replace" | "append" } | null {
  const byId = new Map(b.cases.map((c) => [c.id, c]));
  const unsent = new Map(b.claims.filter((r) => r.state !== "sent").map((r) => [r.id, r]));
  const conflict = (r: ClaimRow, text: string) => new AppError(text, 409, { conflictClaimId: r.id });
  const pickedRows = ids.map((id) => byId.get(id)).filter((c): c is CaseRow => !!c);
  const direct = [...new Set(pickedRows.filter((c) => c.stage === "drafted" && !!c.claimId && unsent.has(c.claimId)).map((c) => c.claimId!))];
  if (direct.length > 1) throw conflict(unsent.get(direct[0])!, SPLIT_DRAFTS_TEXT);
  if (direct.length === 1) {
    const r = unsent.get(direct[0])!;
    if (r.state === "sending") throw conflict(r, SENDING_TEXT);
    if (r.draftedBy !== ctx.me.id) throw conflict(r, otherDraftText(r));
    return { claim: r, mode: "replace" };
  }
  // 고른 건만으로 받을 돈이 있거나 다른 까닭으로 담을 수 없으면 겹침이 아니다 (아래의 보통 검사가 까닭을 말한다)
  if (!pickedRows.length || pickedRows.some((c) => stageProblem(c))) return null;
  const trial = [...pickedRows];
  const trialIds = new Set(trial.map((c) => c.id));
  addPartners(b, trial, trialIds);
  const scoped = estimateIfClaimed(b, trialIds, "(겹침)");
  if (trial.some((c) => (scoped.get(c.id)?.estimate.high ?? 0) > 0 || scoped.get(c.id)?.reason === "held")) return null;
  const mateClaims = [...new Set(trial.flatMap((c) => b.cases
    .filter((m) => m.id !== c.id && !!c.groupKey && m.groupKey === c.groupKey && m.stage === "drafted" && !!m.claimId && unsent.has(m.claimId)
      && sharesDeductible(c, m, b.policies))
    .map((m) => m.claimId!)))];
  if (mateClaims.length !== 1) return null;
  const r = unsent.get(mateClaims[0])!;
  if (r.state === "sending") throw conflict(r, SENDING_TEXT);
  if (r.draftedBy !== ctx.me.id) throw conflict(r, otherDraftText(r));
  return { claim: r, mode: "append" };
}

/**
 * 다른 사람이 만든 작성 중 청구서와 겹칠 때의 409 글. 고르기 화면의 '뒤로 → 다음'으로는 만든 사람만 그 청구서를 고친다 —
 * 전에는 가족이 본인이 만든(그리고 본인이 내용을 보고 동의한) 청구서를 조용히 바꿨고, 본인은 본 것과 다른 청구를 보냈다(toctou).
 * 바꾸려면 그 청구서를 열어 '이 진료 빼기'(고친 사람이 남고 상대에게 알림)나 지우기를 한다
 */
const otherDraftText = (r: Pick<ClaimRow, "draftedBy">) =>
  `${nameOf(r.draftedBy) ?? "다른 분"} 님이 준비해 둔 청구서에 담긴 진료예요. 그 청구서를 열어 고치거나 지운 뒤 다시 골라 주세요.`;

/** 작성 중인 청구서의 건을 청구서를 만들기 전 단계로 돌린다 (청구서 행은 그대로 — draftClaim 이 같은 번호로 고쳐 쓴다). 트랜잭션 안에서 부른다 */
function releaseDraft(subject: User, claimId: string): void {
  const docs = docsOfUser(subject.id);
  for (const c of casesOfUser(subject.id)) {
    if (c.claimId !== claimId || c.stage !== "drafted") continue;
    updateCase(c.id, { stage: "found", skipReason: null, claimId: null });
    applyDocs({ ...c, stage: "found", claimId: null }, docs);
  }
  refreshStages(subject);
}

/**
 * 청구서를 만든다 (가족도 '작성까지' 허락받았으면 할 수 있다). 건은 "drafted" 가 되고 본인의 '보내기'를 기다린다.
 *   403 작성 권한 없음 · 400 고른 건이 없음 · 404 본인(subject)의 건이 아님 · 409 청구할 수 없는 단계
 *   409 MissingDocsError 서류가 모자람(.missing 에 목록)
 * 같은 사람의 작성 중 청구서와 겹치면 그 청구서를 고쳐 돌려준다(ClaimView.revised true — draftOverlapOf). 고칠 수 없으면 409 이고
 *   AppError.extra.conflictClaimId(API 본문의 conflictClaimId)에 그 청구서 번호가 실린다. 이미 보낸 진료를 고른 409 에도 그 청구서 번호가 실린다
 */
export function draftClaim(ctx: Ctx, caseIds: string[]): ClaimView {
  if (!ctx.canDraft) throw new AppError("내역 확인만 허락받은 상태라 청구서를 만들 수 없어요.", 403);
  if (!Array.isArray(caseIds)) throw new AppError("청구할 진료를 골라 주세요.");
  let ids = [...new Set(caseIds.map((x) => String(x ?? "").trim()).filter(Boolean))];
  if (!ids.length) throw new AppError("청구할 진료를 골라 주세요.");
  const subject = ctx.subject;
  // 멈춘 보내기를 먼저 되살핀다 — 겹치는 청구서가 '보내는 중'인지 바르게 보려고
  recoverStaleSending(subject.id);
  let revised: ClaimRow | null = null;
  let excluded: { caseId: string; why: string }[] = [];

  const claimId = tx(() => {
    refreshStages(subject);
    let b = loadBoard(subject);
    // 남의 건과 없는 건을 구별해 답하지 않는다
    if (ids.some((id) => !b.cases.some((c) => c.id === id))) throw new AppError("청구할 진료를 찾지 못했어요.", 404);
    // ── 같은 사람의 작성 중 청구서와 겹치면 새로 만들지 않고 그 청구서를 고친다 ──
    // 고른 건이 그 청구서에 있으면 고른 대로 바꾸고(뒤로 → 해제 → 다음: 뺀 건은 받을 돈으로 돌아간다), 고른 건만으로는 받을 돈이 없고 같은 날 짝이
    // 그 청구서에 있으면 그 청구서에 더한다. 그 청구서의 건을 잠시 풀어 아래의 같은 검사를 다시 하고, 걸리면 트랜잭션째 되돌려 청구서는 그대로 남는다.
    // 고칠 수 없으면(작성 중 청구서 둘에 나뉨 · 보내는 중) 409 와 conflictClaimId — 화면이 '그 청구서 열기'를 보인다
    const overlap = draftOverlapOf(ctx, b, ids);
    if (overlap) {
      revised = overlap.claim;
      releaseDraft(subject, overlap.claim.id);
      if (overlap.mode === "append") ids = [...new Set([...overlap.claim.caseIds, ...ids])];
      b = loadBoard(subject);
    }
    const byId = new Map(b.cases.map((c) => [c.id, c]));
    // 중복 의심 건(같은 진료로 보이는 짝 가운데 받을 돈에 세지 않는 쪽)을 다른 건과 함께 골랐으면 빼고 담는다 — 짝과 한 청구서에
    // 담겨 같은 진료가 두 번 세지고, 청구 전체(정상 건 포함)가 담당자 확인에 묶였다. 의심 건만 따로 고르면 그대로 만든다(그 청구서만 담당자 확인)
    const odd = ids.filter((id) => byId.has(id) && suspectIn(b, byId.get(id)!));
    if (odd.length && odd.length < ids.length) {
      excluded = odd.map((caseId) => ({ caseId, why: EXCLUDED_TEXT(odd.length) }));
      ids = ids.filter((id) => !odd.includes(id));
    }
    const picked = ids.map((id) => byId.get(id)!);
    const pickedIds = new Set(picked.map((c) => c.id));
    for (const c of picked) {
      const problem = stageProblem(c) ?? duplicateProblem(c, b.cases, pickedIds);
      if (problem) throw new AppError(problem, 409, c.claimId && c.stage === "claimed" ? { conflictClaimId: c.claimId } : undefined);
    }
    // 같은 날 공제를 함께 나누는 짝 건도 청구할 수 있으면 기본으로 함께 넣는다 — 청구서는 담긴 건만으로 계산하므로 따로 보내면 공제를
    // 따로 빼서 덜 받는다(0원이 될 수 있다) (이순돌 내당내과 1,150~1,320 → 0원). 사람이 빼면(removeFromDraft) 경고가 남는다.
    // 짝의 금액이 정해졌는지·고른 건이 왜 어림인지와 상관없이 넣는다 (전에는 고른 건이 서류로 확정됐고 짝만 어림일 때만
    // 넣어, 둘 다 실손24 경로인 짝이나 고친 금액(held) 건의 짝은 빠졌다)
    // 판단은 mates.addPartners 한 곳 — 건 보기의 waitMate(짝을 지금 함께 담을 수 없음)가 같은 판단을 쓴다
    const added = addPartners(b, picked, pickedIds);
    for (const id of added.keys()) ids.push(id);
    if (picked.filter((c) => c.route === "s24" && c.visitId).length > MAX_VISITS_PER_TRANSMISSION) {
      throw new AppError(`실손24로는 한 번에 ${MAX_VISITS_PER_TRANSMISSION}건까지 보낼 수 있어요. 나누어 청구해 주세요.`, 409);
    }

    // 서류: 올린 서류로 내는 건은 필요한 서류가 다 있어야 하고, 실손24 로 보내는 건은 병원이 보내지 않는 추가 서류가 미리 있어야 한다
    const together = new Set(ids);
    // 실손24 로 찾은 건인데 지금은 실손24 로 보낼 수 없으면(병원 연계가 풀림·준비 중 등) 종이 경로의 서류 요건을 본다.
    // 올린 사진으로 요건이 채워지면 사진으로 낸다. 응답 없음은 잠깐일 수 있어 사진이 다 있을 때만 바꾼다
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

    // 청구서의 예상액은 이 청구서에 담는 건만으로 계산한다 — 보험사가 계산하는 방식과 같게 (모의 규칙).
    // 전에는 묶음 전체 기준의 금액(짝 건이 빠져도 1,150~1,320원)을 적어, 보험사가 0원을 지급하는 것과 달랐다
    const id = `cl_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
    const scoped = estimateIfClaimed(b, pickedIds, id);
    const caseEst: Record<string, CaseEstSnap> = {};
    // 받지 못할 수도 있는 건은 작은 쪽 0원, 중복 의심 건은 0원 (draftSnap)
    for (const c of picked) caseEst[c.id] = draftSnap(b, c, scoped.get(c.id)!.estimate);
    const snaps = Object.values(caseEst);
    const estHigh = snaps.reduce((s, e) => s + e.high, 0);
    if (estHigh > ONLINE_CLAIM_LIMIT) throw new AppError("1,000만원이 넘는 청구는 우체국 창구에서 접수해야 해요. 진료를 나누어 청구하거나 창구를 찾아 주세요.", 409);
    const nothing = zeroAloneProblem(b, picked, (cid) => ({ high: scoped.get(cid)?.estimate.high ?? 0, held: scoped.get(cid)?.reason === "held" }), "draft");
    if (nothing) {
      // 짝이 작성 중인 다른 청구서에 있으면 그 청구서를 알려 준다 (그 청구서를 열어 고치거나 지울 수 있게)
      const mateClaim = b.cases.find((m) => m.stage === "drafted" && !!m.claimId && picked.some((c) => !!c.groupKey && m.groupKey === c.groupKey && m.id !== c.id))?.claimId;
      throw new AppError(nothing, 409, mateClaim ? { conflictClaimId: mateClaim } : undefined);
    }

    if (revised) {
      // 고친 청구서: 번호·작성한 사람·만든 때는 그대로, 담긴 건과 예상액만 바꾼다 (removeFromDraft 와 같다)
      const r: ClaimRow = revised;
      if (Number(setDraftCases(r.id, ids).changes) !== 1) throw new AppError(SENDING_TEXT, 409, { conflictClaimId: r.id });
      updateClaim(r.id, {
        estAmount: snaps.reduce((t, e) => t + e.amount, 0), estLow: snaps.reduce((t, e) => t + e.low, 0), estHigh,
        estExact: snaps.every((e) => e.exact), caseEst, lastError: null, lastErrorAt: null,
      });
      patchClaimMeta(r.id, { partnersAdded: added.size ? Object.fromEntries(added) : undefined, revisedBy: ctx.me.id });
      for (const c of picked) {
        const fb = fallback.get(c.id);
        updateCase(c.id, { stage: "drafted", skipReason: null, claimId: r.id, ...(fb?.paperReady ? { route: "paper" as const, blocked: fb.block } : {}) });
      }
      const rerouted = picked.filter((c) => fallback.get(c.id)?.paperReady).map((c) => c.id);
      audit(ctx.me.id, subject.id, "claim.revise", `${r.id} cases=${ids.join(",")} was=${r.caseIds.join(",")}${rerouted.length ? ` paper=${rerouted.join(",")}` : ""}${added.size ? ` partners=${[...added.keys()].join(",")}` : ""}${excluded.length ? ` excluded=${excluded.map((x) => x.caseId).join(",")}` : ""}`);
      return r.id;
    }

    insertClaim({
      id, userId: subject.id, policyId, caseIds: ids, draftedBy: ctx.me.id, account: subject.account,
      estAmount: snaps.reduce((s, e) => s + e.amount, 0), estLow: snaps.reduce((s, e) => s + e.low, 0), estHigh,
      estExact: snaps.every((e) => e.exact), caseEst,
    });
    if (added.size) patchClaimMeta(id, { partnersAdded: Object.fromEntries(added) });
    for (const c of picked) {
      const fb = fallback.get(c.id);
      updateCase(c.id, { stage: "drafted", skipReason: null, claimId: id, ...(fb?.paperReady ? { route: "paper" as const, blocked: fb.block } : {}) });
    }
    const rerouted = picked.filter((c) => fallback.get(c.id)?.paperReady).map((c) => c.id);
    audit(ctx.me.id, subject.id, "claim.draft", `${id} cases=${ids.join(",")}${rerouted.length ? ` paper=${rerouted.join(",")}` : ""}${added.size ? ` partners=${[...added.keys()].join(",")}` : ""}${excluded.length ? ` excluded=${excluded.map((x) => x.caseId).join(",")}` : ""}`);
    return id;
  });

  const view = viewOf(subject, claimId);
  if (revised) {
    // 작성한 사람과 고친 사람이 다르면 서로 알 수 있게 (removeFromDraft 와 같다)
    const other = otherParty(ctx, revised);
    if (other) {
      notify(
        other, "claim", `${ctx.me.name} 님이 준비해 둔 청구서를 고쳤어요`,
        `이제 ${view.cases.length}건, 예상 금액은 ${rangeIs(view.estLow, view.estHigh)}. 뺀 진료는 '받을 돈'에 다시 보여요.`,
        other === subject.id ? "/claims" : "/family",
      );
    }
    return { ...view, revised: true, ...(excluded.length ? { excluded } : {}) };
  }
  if (ctx.me.id !== subject.id) {
    notify(
      subject.id, "claim", `${ctx.me.name} 님이 청구서를 준비했어요`,
      // 계좌번호는 알림에 넣지 않는다(가린 번호도 — 알림 문구 규칙). 청구서 화면에 본인 계좌가 보인다
      `${view.cases.length}건, 예상 금액은 ${rangeIs(view.estLow, view.estHigh)}. 확인하고 보내기만 누르시면 돼요. 보험금은 본인 명의 계좌로만 들어와요.`,
      "/claims",
    );
  }
  return excluded.length ? { ...view, excluded } : view;
}

/**
 * 청구서를 고치거나 지운 것을 알릴 상대: 가족이 했으면 본인, 본인이 했으면 그 청구서를 작성한 가족.
 * 다만 연결을 끊은 가족에게는 알리지 않는다 — 끊은 뒤에도 남은 건수·예상 금액이 가면 '연결을 끊으면 다음부터 막힌다'는 약속과 어긋난다
 * (보내기·지급 알림은 처음부터 helpersOf 로 지금 이어진 가족에게만 간다)
 */
function otherParty(ctx: Ctx, r: Pick<ClaimRow, "draftedBy">): string | null {
  const subject = ctx.subject;
  if (ctx.me.id !== subject.id) return subject.id;
  if (r.draftedBy === subject.id) return null;
  return activeDelegation(subject.id, r.draftedBy) ? r.draftedBy : null;
}

/**
 * 작성해 둔 청구서를 지운다 (보낸 청구서는 지울 수 없다 — 409). 담겨 있던 건은 청구서를 만들기 전 단계로 돌아간다.
 * 본인과 작성 권한이 있는 가족이 할 수 있다.
 */
export function discardDraft(ctx: Ctx, claimId: string): { ok: true } {
  const subject = ctx.subject;
  recoverStaleSending(subject.id);
  const r = getClaimRow(String(claimId ?? ""), subject.id);
  if (!r) throw new AppError("그 청구서를 찾지 못했어요.", 404);
  if (!ctx.canDraft) throw new AppError("내역 확인만 허락받은 상태라 청구서를 지울 수 없어요.", 403);
  draftOnly(r, "지울");
  tx(() => {
    // 지우기는 작성 중인 청구서에만 된다 — 그 사이 보내기가 시작됐으면(보내는 중) 지우지 않는다
    if (!deleteDraftClaim(r.id)) draftOnly(getClaimRow(r.id) ?? r, "지울");
    const docs = docsOfUser(subject.id);
    for (const c of casesOfUser(subject.id)) {
      if (c.claimId !== r.id) continue;
      // 단계는 서류 상태에 따라 다시 정해진다 (refreshStages)
      updateCase(c.id, { stage: "found", skipReason: null, claimId: null });
      applyDocs({ ...c, stage: "found", claimId: null }, docs);
    }
    refreshStages(subject);
    audit(ctx.me.id, subject.id, "claim.discard", r.id);
  });
  // 상대방이 모르게 사라지지 않게 알린다
  const other = otherParty(ctx, r);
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
  recoverStaleSending(subject.id);
  const r = getClaimRow(String(claimId ?? ""), subject.id);
  if (!r) throw new AppError("그 청구서를 찾지 못했어요.", 404);
  if (!ctx.canDraft) throw new AppError("내역 확인만 허락받은 상태라 청구서를 고칠 수 없어요.", 403);
  draftOnly(r, "고칠");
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
    // 남는 건만으로 다시 계산한다 — 뺀 건이 짝이었으면 남은 건의 공제를 따로 뺀다 (전에는 빼기 전의 금액을 그대로 두었다)
    const scoped = estimateIfClaimed({ ...b, cases: b.cases.map((c) => (out.has(c.id) ? { ...c, claimId: null, stage: "found" as const } : c)) }, together, r.id);
    // 남은 건이 '이 건만 보내면 0원'이 되어도 빼기는 된다(뺄 때 이미 경고를 보고 눌렀다) — 그런 청구서는 보내기에서 막고(sendBlock) 까닭을 말한다
    const caseEst: Record<string, CaseEstSnap> = {};
    // 받지 못할 수도 있는 건·중복 의심 건은 draftClaim 과 같이 (draftSnap)
    for (const c of keep) {
      const e = scoped.get(c.id)?.estimate;
      if (e) caseEst[c.id] = draftSnap(b, c, e);
    }
    const snaps = Object.values(caseEst);
    // 작성 중일 때만 고친다 — 보내는 중이면 보내기가 읽은 건 목록과 어긋나지 않게 막는다
    if (Number(setDraftCases(r.id, rest).changes) !== 1) draftOnly(getClaimRow(r.id) ?? r, "고칠");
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
    const meta = claimMeta(r.id).partnersAdded;
    if (meta && [...out].some((id) => id in meta)) {
      patchClaimMeta(r.id, { partnersAdded: Object.fromEntries(Object.entries(meta).filter(([id, caller]) => !out.has(id) && !out.has(caller))) });
    }
    // 고친 사람을 남긴다 — 보내기 화면이 '○○ 님이 고쳤어요'를, 보내기는 화면이 본 판과 다르면 409 를 낸다
    patchClaimMeta(r.id, { revisedBy: ctx.me.id });
    audit(ctx.me.id, subject.id, "claim.remove", `${r.id} removed=${[...out].join(",")}`);
  });
  const view = viewOf(subject, r.id);
  // 작성한 사람과 고친 사람이 다르면 서로 알 수 있게
  const other = otherParty(ctx, r);
  if (other) {
    notify(
      other, "claim", `${ctx.me.name} 님이 청구서에서 ${out.size}건을 뺐어요`,
      `남은 ${view.cases.length}건, 예상 금액은 ${rangeIs(view.estLow, view.estHigh)}. 뺀 진료는 '받을 돈'에 다시 보여요.`,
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
 * 비동기 함수다 — silson24.transmit 이 서류를 그리는 동안 이벤트 루프를 내주므로두 요청이 겹칠 수 있다.
 * 그래서 같은 청구서를 보내는 중이면 409 로 막는다(프로세스 안의 잠금).
 *   409 기한이 지난 진료가 담김 (청구서를 지워야 한다) · 409 청구서의 진료가 바뀜 · 403 본인이 아님
 */
export async function sendClaim(ctx: Ctx, claimId: string, seen?: SeenDraft): Promise<SendResult> {
  const subject = ctx.subject;
  recoverStaleSending(subject.id);
  const r = getClaimRow(String(claimId ?? ""), subject.id);
  if (!r) throw new AppError("그 청구서를 찾지 못했어요.", 404);
  if (!ctx.canSend || ctx.me.id !== r.userId) throw new AppError("마지막 보내기는 본인만 할 수 있어요. 본인 휴대전화에서 '보내기'를 눌러 주세요.", 403);
  if (r.state === "sent") return sentResult(subject, r);
  // 두 번 누름·지우기와의 경쟁: 전송이 서류를 그리는 동안 이벤트 루프를 내주므로(비동기) 다른 요청이 끼어들 수 있다.
  // 잠금은 DB 의 조건부 UPDATE(draft → sending) 하나로 잡는다 — 지우기·빼기도 draft 일 때만 되므로 둘 중 하나만 이긴다
  if (!beginSending(r.id, ctx.me.id)) {
    const now = getClaimRow(r.id, subject.id);
    if (now?.state === "sent") return sentResult(subject, now);
    if (!now) throw new AppError("그 청구서를 찾지 못했어요.", 404);
    throw new AppError(SENDING_TEXT, 409);
  }
  try {
    return await sendLocked(ctx, r.id, seen);
  } finally {
    // 접수까지 가지 못했으면(실패·예외) 작성 중으로 되돌린다. 접수됐으면(sent) 이 조건부 UPDATE 는 아무것도 바꾸지 않는다
    claimTransition(r.id, "sending", "draft");
    endSending(r.id);
  }
}

const SENDING_TEXT = "이 청구서를 보내고 있어요. 끝나면 다시 해 주세요. 진행은 '청구 내역'에서 볼 수 있어요.";

/**
 * 보내기 화면이 본 청구서의 판 — 담긴 진료 건 id. 보내기 요청(POST /api/claims/{id}/send 본문 { caseIds })에 싣는다.
 * 지금 청구서와 다르면 409 { error: '청구서 내용이 바뀌었어요 — 다시 확인해 주세요. …', changed: true, caseIds } — 화면은 새로 읽어 다시 보인다
 */
export interface SeenDraft {
  caseIds?: readonly string[];
}
export const CHANGED_TEXT = "청구서 내용이 바뀌었어요 — 다시 확인해 주세요.";
const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join(",") === [...b].sort().join(",");

/** 작성 중인 청구서만 고치거나 지울 수 있다 — 보내는 중이면 기다리라고, 보냈으면 이미 보냈다고 (409) */
function draftOnly(r: Pick<ClaimRow, "state">, verb: "지울" | "고칠"): void {
  if (r.state === "sending") throw new AppError(SENDING_TEXT, 409);
  if (r.state !== "draft") throw new AppError(`이미 보낸 청구서는 ${verb} 수 없어요.`, 409);
}

function sentResult(subject: User, r: ClaimRow): SendResult {
  return { sent: true, claim: viewOf(subject, r.id), transmissionNo: r.transmissionNo, receiptNo: r.receiptNo!, docsToRead: r.reviewTotal };
}

// ── 보내는 중 표시 ──
// 이 프로세스가 지금 보내고 있는 청구서와 이 프로세스의 표. 서버가 보내는 중에 죽으면 청구서가 sending 에 남는데,
// 다음에 볼 때 '이 프로세스가 보내는 중이 아니고 (같은 프로세스가 잡았거나) 오래됐으면' 멈춘 것으로 보고 되살핀다.
// 프로세스의 표는 jobs.processToken — 서류 검토의 리스와 같은 표다
const gs = globalThis as unknown as { __claimIeumSending?: Set<string> };
const sending = () => (gs.__claimIeumSending ??= new Set());
/**
 * 이만큼(실제 시각) 지나도 보내는 중이면 다른 프로세스가 잡은 잠금이라도 멈춘 것으로 본다.
 * 정만복 13건(서류 26장)을 보내는 데 시험 부하에서 10초쯤 걸린다 — 넉넉히 90초 (모의 규칙)
 */
export const SENDING_STALE_SEC = 90;

function beginSending(id: string, by: string): boolean {
  return tx(() => {
    if (!claimTransition(id, "draft", "sending")) return false;
    // 경과 시간을 재는 값이라 실제 시계로 적는다 (화면에 보이는 시각이 아니다)
    patchClaimMeta(id, { sending: { at: new Date().toISOString(), by, token: processToken() } });
    sending().add(id);
    return true;
  });
}
function endSending(id: string): void {
  sending().delete(id);
  if (getClaimRow(id)) patchClaimMeta(id, { sending: null });
}

/**
 * 시험용: 다른(멈춘) 프로세스가 at 에 보내기를 시작한 것처럼 표시한다. 작성 중이면 보내는 중으로 바꾼다
 * @internal
 */
export function markSending(id: string, by: string, at: Date, token: string): void {
  claimTransition(id, "draft", "sending");
  patchClaimMeta(id, { sending: { at: at.toISOString(), by, token } });
}

/**
 * 서버가 보내는 중에 멈춰 sending 에 남은 청구서를 되살핀다.
 * 우체국보험 접수와 청구서의 '보냄' 기록은 한 트랜잭션이라, 접수 기록이 있으면 보낸 것으로 잇고 없으면 작성 중으로 되돌린다.
 * 실손24 전송은 끝났는데 접수 전에 멈췄다면 병원이 보낸 서류는 받지 못한 것이다 — 다시 보내면 새로 전송한다.
 */
function recoverStaleSending(userId: string): void {
  for (const r of sendingClaimsOf(userId)) {
    if (sending().has(r.id)) continue;
    const mark = claimMeta(r.id).sending ?? null;
    const age = mark ? (Date.now() - Date.parse(mark.at)) / 1000 : Infinity;
    // 다른 프로세스가 방금 잡은 잠금은 아직 보내는 중일 수 있다
    if (mark && mark.token !== processToken() && age < SENDING_STALE_SEC) continue;
    const got = insurerClaimsOf(userId).find((x) => x.claimId === r.id);
    tx(() => {
      if (got) {
        if (!claimTransition(r.id, "sending", "sent", {
          receiptNo: got.receiptNo, transmissionNo: got.transmissionNo, sentAt: r.sentAt ?? got.receivedAt, sentBy: r.sentBy ?? mark?.by ?? r.userId,
          lastError: null, lastErrorAt: null,
        })) return;
        for (const id of r.caseIds) updateCase(id, { stage: "claimed", skipReason: null, claimId: r.id });
        audit("system", userId, "claim.send.recovered", `${r.id} receipt=${got.receiptNo}`);
      } else {
        if (!claimTransition(r.id, "sending", "draft", {
          lastError: "지난번 보내기가 끝나지 않았어요(보내는 중에 서버가 멈췄어요). 우체국보험에는 접수되지 않았어요. 다시 보내 주세요.",
          lastErrorAt: demoNow().toISOString(),
        })) return;
        audit("system", userId, "claim.send.abandoned", r.id);
      }
      patchClaimMeta(r.id, { sending: null });
    });
  }
}

async function sendLocked(ctx: Ctx, claimId: string, seen?: SeenDraft): Promise<SendResult> {
  const subject = ctx.subject;
  // 잠금을 잡은 뒤에 청구서와 건 목록을 DB 에서 다시 읽는다 — 누르기 전에 읽어 둔 목록을 쓰면 그사이 뺀 건까지 접수된다
  const r = getClaimRow(claimId, subject.id);
  if (!r || r.state !== "sending") throw new AppError("그 청구서를 찾지 못했어요.", 404);
  // 화면이 본 판(담긴 진료)과 지금 청구서가 다르면 보내지 않는다 — 그사이 다른 사람이 고쳤다. 잠금(sending)을 잡은 뒤라
  // 이 비교와 접수 사이에는 아무도 고칠 수 없다(빼기·고치기는 작성 중일 때만 된다). 이 함수를 빠져나가면 청구서는 작성 중으로 돌아간다
  if (seen?.caseIds && !sameIds(seen.caseIds, r.caseIds)) {
    const by = claimMeta(r.id).revisedBy;
    throw new AppError(
      `${CHANGED_TEXT}${by && by !== ctx.me.id ? ` ${nameOf(by)} 님이 고쳤어요.` : ""} 지금 담긴 진료 ${r.caseIds.length}건을 확인하고 다시 보내 주세요.`,
      409, { changed: true, caseIds: r.caseIds },
    );
  }
  const board = loadBoard(subject);
  const cases = r.caseIds.map((id) => board.cases.find((c) => c.id === id)).filter((c): c is CaseRow => !!c);
  if (cases.length !== r.caseIds.length || cases.some((c) => c.stage !== "drafted" || c.claimId !== r.id)) {
    throw new AppError("청구서의 진료 내역이 바뀌었어요. 청구서를 지우고 다시 만들어 주세요.", 409);
  }
  const policy = board.policies.find((p) => p.id === r.policyId);
  if (!policy) throw new AppError("보험 계약을 찾지 못했어요.", 409);
  // 어림이면 범위의 큰 쪽으로 본다 (보험사도 범위의 큰 쪽이 한도를 넘으면 받지 않는다)
  if (Math.max(r.estAmount, r.estHigh) > ONLINE_CLAIM_LIMIT) throw new AppError("1,000만원이 넘는 청구는 우체국 창구에서 접수해야 해요.", 409);
  // 청구서에 담긴 뒤에도 기한은 흐른다. 가족이 준비해 둔 청구서를 기한이 지난 뒤 보내면 막는다
  const lapsed = cases.find((c) => isExpired(deadlineOf(c), today()));
  if (lapsed) {
    throw new AppError(
      `${caseName(lapsed)}는 청구 기한(${koDate(deadlineOf(lapsed))})이 지나 보낼 수 없어요. 아무것도 접수하지 않았어요. 청구서를 지워 주세요. 사정이 있으면 우체국 창구에 물어보세요.`,
      409,
    );
  }
  // 담긴 건이 모두 '짝 건 없이 이 건만 보내면 0원'인 청구서는 보내지 않는다 — 서류로 0원이 확정된 건을 청구 대상에서 빼는 것과 같은 규칙
  const nothing = sendBlockOf(board, r);
  if (nothing) throw new AppError(`${nothing} 아무것도 접수하지 않았어요.`, 409);
  const drafter = getUser(r.draftedBy);

  // 실손24 로 찾은 건인데 지금은 실손24 로 보낼 수 없고(연계가 풀림·준비 중·응답 없음) 올린 사진으로 요건이 채워졌으면
  // 사진으로 낸다 (전에는 경로가 s24 로 남아 다시 보내도 늘 실패했다)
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
      // 아무것도 접수하지 않았으니 바로 작성 중으로 되돌린다 — 돌려주는 청구서 보기가 '보내는 중'으로 보이지 않게
      claimTransition(r.id, "sending", "draft", { lastError: reason, lastErrorAt: demoNow().toISOString() });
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
  // 낸 서류: 통과한 서류와, 고친 금액 때문에 보험사 담당자가 확인할 영수증(isHeld)
  const uploaded = board.docs.filter((d) => d.caseId && isLive(d) && usableDoc(d) && d.source !== "s24"
    && (caseIds.has(d.caseId) || (mateIds.has(d.caseId) && (d.docType === "prescription" || d.docType === "visit_cert"))));

  const allExact = cases.every((c) => !!r.caseEst[c.id]?.exact);
  // S3 보관(BLOB_STORE=s3)이면 받은 서류의 이미지를 접수 트랜잭션 전에 쓴다 — 쓰는 동안 쓰기 잠금을 쥐지 않게. 접수하지 못하면 지운다
  const keptReceived = blobDriver() === "s3" ? await keepReceivedImages(subject.id, received) : received.map((d) => ({ id: undefined, image: d.image }));
  const receiptNo = undoKeptOnError(keptReceived, () => tx(() => {
    // 보내는 동안 청구서가 사라졌으면(시연 초기화 등) 접수하지 않는다
    if (getClaimRow(r.id)?.state !== "sending") throw new AppError("보내는 사이에 청구서가 바뀌었어요. 아무것도 접수하지 않았어요.", 409);
    const done = receiveClaim({
      claimId: r.id, userId: subject.id, insuredName: subject.name, policyId: policy.id, product: policy.product,
      // 보험금은 누가 작성했든 계약자 본인 명의 계좌로만 지급한다
      account: subject.account,
      // 청구인의 예상액: 서류로 정한 금액만 '금액'으로 보낸다. 어림 건은 까닭(서류를 읽기 전 · 같은 날 짝 건)과 경로(실손24 · 사진)에
      // 상관없이 금액 없이(null) 범위만 보낸다 — 어림의 작은 쪽을 금액처럼 보내면 0 근처 숫자가 청구액으로 보이고,
      // 사진 청구는 보험사가 그 금액을 지급했다 (전에는 사진 청구에 작은 쪽을 보냈다). 보험사는 검토 결과로 지급한다
      estAmount: allExact ? r.estAmount : null,
      estRange: allExact ? null : { low: r.estLow, high: r.estHigh },
      transmissionNo,
      cases: cases.map((c) => {
        const e = r.caseEst[c.id];
        const exact = !!e?.exact;
        return {
          hospitalName: c.hospitalName, date: c.date, kind: c.kind, paid: c.paid,
          estimate: exact ? e?.amount ?? 0 : null,
          estimateRange: exact || !e ? null : { low: e.low, high: e.high },
          // 실손24 로 보낸 진료는 병원의 진료 번호를 함께 — 담당자 확인(모의)이 이름·날짜 대신 번호로 맞춘다
          visitId: c.route === "s24" ? c.visitId : null,
        };
      }),
      docs: [
        ...uploaded.map((d) => ({ docType: d.docType, source: d.source, sha256: d.sha256 })),
        // 전송 봉투의 지문을 그대로 적어 실손24 전송 이력과 맞춰 볼 수 있게 한다
        ...received.map((d) => ({ docType: d.docType, source: "s24", sha256: d.sha256 })),
      ],
      draftedByName: drafter && drafter.id !== subject.id ? drafter.name : null,
    }, now);

    // 보낼 때의 건별 예상액(어림이면 범위)을 남겨 둔다 — 서류를 읽어 금액이 어림보다 줄면 그 까닭을 보여 주려고
    patchClaimMeta(r.id, { sentEst: r.caseEst });
    // 받은 서류를 보관함에 넣는다(아직 읽지 않음). 읽기는 접수 뒤에 한다
    received.forEach((d, i) => {
      const c = s24Cases.find((k) => k.visitId === d.visitId);
      insertDoc({
        id: keptReceived[i].id, caseId: c?.id ?? null, userId: subject.id, uploadedBy: ctx.me.id, source: "s24", docType: d.docType, status: "review",
        issues: ["받은 서류를 읽는 중이에요"], confidence: 0, image: keptReceived[i].image, mime: "image/png",
        sha256: d.imageSha256 ?? createHash("sha256").update(d.image).digest("hex"), parsed: null, reviewFields: [],
        hospitalId: c?.hospitalId ?? null, hospitalName: c?.hospitalName ?? null, receiptNo: null, rxNo: null, chartNo: null,
        periodStart: null, periodEnd: null, claimId: r.id, transferSha256: d.sha256, readState: "pending",
      });
    });
    const moved = claimTransition(r.id, "sending", "sent", {
      sentBy: ctx.me.id, sentAt, transmissionNo, receiptNo: done.receiptNo,
      reviewState: received.length ? "queued" : "none", reviewTotal: received.length, reviewDone: 0, reviewError: null,
      lastError: null, lastErrorAt: null,
    });
    // 바로 위에서 sending 임을 확인했고 같은 트랜잭션 안이라 실패할 수 없다. 그래도 어긋나면 접수째 되돌린다
    if (!moved) throw new AppError("보내는 사이에 청구서가 바뀌었어요. 아무것도 접수하지 않았어요.", 409);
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
  }));

  // ③ 서류 검토: 전송받은 서류가 있으면 백그라운드에서 읽고, 없으면(이미 다 읽은 서류뿐) 바로 결과를 붙인다
  if (received.length) enqueueReview(r.id);
  else finishReview(r.id, false);

  // ④ 본인이 보냈음을 연결된 가족에게 알린다
  const view = viewOf(subject, r.id);
  for (const h of helpersOf(subject.id)) {
    notify(
      h.delegateId, "claim", `${subject.name} 님이 청구서를 보냈어요`,
      `${view.cases.length}건이 우체국보험에 접수됐어요 (접수번호 ${receiptNo}). 예상 금액은 ${rangeIs(view.estLow, view.estHigh)}.`, "/family",
    );
  }
  return { sent: true, claim: view, transmissionNo, receiptNo, docsToRead: received.length };
}

// ───────────────────────── 전송받은 서류 검토 (백그라운드) ─────────────────────────
//
// 누가 검토를 도는가는 DB 의 리스로 정한다 (jobs.ts). 이 프로세스의 작업 줄은 '이 프로세스가 해 볼 순서'일 뿐이고,
// 줄에 오른 청구서도 리스를 잡지 못하면(다른 프로세스가 살아 있는 리스로 돌고 있으면) 아무것도 하지 않고 넘어간다.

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
/**
 * 받은 서류 한 장을 읽어 보는 횟수 (처음 + 자동 다시 읽기). 다 써도 읽지 못하면 검토 결과를 '읽지 못함'으로 붙인다 —
 * 우체국보험은 그 건을 담당자 확인(모의)으로 넘긴다. 사람이 '다시 읽기'를 누르면 같은 횟수로 또 읽는다 (모의 규칙)
 */
export const READ_ATTEMPTS = 2;

/** 이 프로세스의 작업 줄에 세운다. 이미 줄에 있으면 세우지 않는다. 세웠으면 true. 리스는 차례가 왔을 때 잡는다 */
function enqueueReview(claimId: string): boolean {
  const state = jobs();
  if (state.active.has(claimId)) return false;
  // 표는 지금 잡아 둔다 — 차례가 왔을 때 이 프로세스의 표로 리스를 잡는다
  const owner = processToken();
  state.active.add(claimId);
  state.chain = state.chain
    .then(() => runReview(claimId, owner))
    .catch((e) => {
      // 작업이 실패해도 접수는 그대로다. 실패를 적어 두고 화면에 드러낸다 — 아직 이 프로세스가 리스를 쥐고 있을 때만 (다른 프로세스가 이어받았으면 그쪽의 일이다)
      console.error("서류 검토 작업 실패", claimId, e);
      try {
        const r = getClaimRow(claimId);
        if (r && failReviewLease(claimId, owner, e instanceof Error ? e.message : String(e))) {
          notify(r.userId, "ocr", "받은 서류를 다 읽지 못했어요", "접수는 그대로 돼 있어요. 금액 확정이 늦어질 수 있어요. '청구 내역'에서 다시 읽기를 눌러 주세요.", "/claims");
        }
      } catch (inner) {
        console.error(inner);
      }
    })
    .finally(() => { state.active.delete(claimId); });
  return true;
}

/** 줄 서 있는 서류 검토 작업이 모두 끝날 때까지 기다린다 (테스트와 스크립트용). S3 보관이면 미뤄 둔 객체 지우기도 */
export async function flushJobs(): Promise<void> {
  let seen: Promise<void>;
  do {
    seen = jobs().chain;
    await seen;
  } while (seen !== jobs().chain);
  if (blobDriver() === "s3") await flushBlobJobs();
}

/**
 * 서류 검토를 (다시) 시작해야 하는 청구서를 이 프로세스의 줄에 세운다: 대기 중이거나, 리스가 끝났다(돌던 프로세스가 멈췄다).
 * 다른 프로세스가 살아 있는 리스로 읽고 있는 청구서는 세우지 않는다. 새로 세운 수를 돌려준다
 */
function resumeReviews(userId: string, now: Date = new Date()): number {
  let n = 0;
  for (const r of claimsToResume(userId, now.getTime())) if (enqueueReview(r.id)) n++;
  return n;
}

/**
 * 실패했거나 일부만 확정된 서류 검토를 다시 돌린다. 본인과 작성 권한이 있는 가족이 할 수 있다.
 * 읽지 못한 서류만 다시 읽는다. 읽지 못한 서류가 없으면(다 읽었지만 사람이 확인할 곳이 있는 '일부만 확정') 409 —
 * 다시 읽어도 같은 결과라 알림만 쌓였다. 그런 서류는 심사에서 사람이 확인한다.
 */
export function retryReview(ctx: Ctx, claimId: string): ClaimView {
  const r = getClaimRow(String(claimId ?? ""), ctx.subject.id);
  if (!r) throw new AppError("그 청구서를 찾지 못했어요.", 404);
  if (!ctx.canDraft) throw new AppError("내역 확인만 허락받은 상태라 다시 읽기를 할 수 없어요.", 403);
  if (r.state !== "sent") throw new AppError("아직 보내지 않은 청구서예요.", 409);
  if (r.reviewState !== "failed" && r.reviewState !== "partial") throw new AppError("다시 읽을 서류가 없어요.", 409);
  // 담당자 확인 등으로 이미 지급을 마쳤으면 검토 결과를 붙일 수 없다 — 다시 읽기가 '실패'로 끝나지 않게 미리 막는다
  if (r.receiptNo && insurerClaim(r.receiptNo)?.status === "paid") {
    throw new AppError("이미 지급을 마친 청구라 다시 읽을 필요가 없어요.", 409);
  }
  const again = docsOfClaim(r.id).filter((d) => d.readState === "failed");
  // 검토 작업 자체가 실패(failed)한 경우는 서류가 모두 읽혔어도 결과를 다시 붙여야 하므로 그대로 돌린다
  if (!again.length && r.reviewState === "partial") {
    // 받은 서류에 확인할 곳이 있으면 본인(또는 작성 권한 가족)이 확인할 수 있다 — 할 일이 없다고 말하지 않는다
    const confirmable = docsOfClaim(r.id).some((d) => d.source === "s24" && d.readState === "done" && d.status === "review");
    throw new AppError(
      confirmable && receivedConfirmBlock(r.id) === null
        ? "다시 읽을 서류가 없어요. 서류는 모두 읽었어요 — 받은 서류의 확인할 곳을 확인해 주세요('서류 확인하러 가기'). "
          + "확인하면 바로 심사가 이어지고, 그대로 두면 보험사 담당자가 원본을 확인해요(모의)."
        : "다시 읽을 서류가 없어요. 서류는 모두 읽었고, 남은 확인은 보험사 담당자가 원본으로 해요(모의).",
      409,
    );
  }
  tx(() => {
    for (const d of again) updateDoc(d.id, { readState: "pending", status: "review", issues: ["받은 서류를 읽는 중이에요"], leaseOwner: null, leaseUntil: null });
    updateClaim(r.id, { reviewState: "queued", reviewError: null, leaseOwner: null, leaseUntil: null });
    syncReviewDone(r.id);
  });
  enqueueReview(r.id);
  return viewOf(ctx.subject, r.id);
}

/**
 * 보낸 청구의 받은 서류(실손24)를 사람이 지금 확인할 수 없는 까닭. 확인할 수 있으면 null.
 * 지급 전이고, 담당자가 아직 확인하지 않았고, 서류를 읽는 중이 아니어야 한다 — 그래야 다시 만든 검토 결과를 붙일 수 있다
 */
export function receivedConfirmBlock(claimId: string): string | null {
  const r = getClaimRow(claimId);
  if (!r || r.state !== "sent" || !r.receiptNo) return "아직 보내지 않은 청구서예요.";
  if (r.reviewState === "queued" || r.reviewState === "running") return "받은 서류를 읽는 중이에요. 다 읽은 뒤에 확인해 주세요.";
  const got = insurerClaim(r.receiptNo);
  if (!got) return "우체국보험 접수 기록을 찾지 못했어요.";
  if (got.status === "paid" || got.staffCheck === "done") return "이미 지급을 마친 청구라 서류를 고칠 수 없어요.";
  return null;
}

/**
 * S3 보관: 받은 서류마다 서류 번호를 미리 정해 객체를 쓰고 가리킴을 돌려준다(blob.keepImage). 하나라도 못 쓰면 쓴 것을 지우고 던진다.
 * (db 보관은 부르지 않는다 — 바이트를 그대로 넣고 insertDoc 이 번호를 만든다)
 */
async function keepReceivedImages(userId: string, received: ReceivedDoc[]): Promise<{ id?: string; image: Uint8Array }[]> {
  const out: { id?: string; image: Uint8Array }[] = [];
  try {
    for (const d of received) {
      const id = newDocId();
      out.push({ id, image: await keepImage(userId, id, d.image, "image/png") });
    }
  } catch (e) {
    for (const k of out) await discardObject(k.image);
    throw e;
  }
  return out;
}

/** 접수 트랜잭션이 실패하면(아무것도 접수하지 않음) 미리 쓴 객체를 지운다 */
function undoKeptOnError<T>(kept: { id?: string; image: Uint8Array }[], fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    for (const k of kept) if (k.id) void discardObject(k.image);
    throw e;
  }
}

/** 받은 서류를 사람이 확인한 뒤 서류 검토 결과를 다시 만들어 붙인다 (confirmDoc 이 부른다). 결과가 바뀌면 알린다 */
export function reviewReceivedAgain(claimId: string): void {
  finishReview(claimId, true);
}

/** 전송받은 서류 한 장을 읽어 보관함에 쓸 기록을 만든다 (쓰기는 리스를 확인하며 runReview 가 한다). 이미지가 없으면 null */
async function readReceived(d: DocRow, subject: User): Promise<Partial<DocRow> | null> {
  const img = await getDocImageAsync(d.id, d.userId);
  if (!img) return null;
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
  return {
    status, issues, reviewFields, parsed: stored, confidence: parsed.confidence, readState: "done",
    receiptNo: strField(stored, "receiptNo"), rxNo: strField(stored, "rxNo"), chartNo: strField(stored, "chartNo"),
    periodStart: start, periodEnd: end ?? start,
  };
}

/**
 * 받은 서류를 읽는다 — owner(프로세스 표)가 이 청구서의 검토 리스를 잡았을 때만.
 * 서류도 한 장씩 리스로 잡아(takeDocLease) 같은 프로세스의 두 일꾼이나 다른 프로세스가 같은 장을 함께 읽지 않는다.
 * 읽은 결과는 아직 그 장의 리스를 쥐고 있을 때만 쓴다(finishDocRead) — 멈췄다 깨어난 프로세스의 늦은 결과는 버린다.
 * 진행 수는 읽기가 끝난 서류 수로 센다(syncReviewDone). 리스를 잃으면 검토를 끝맺지 않고 물러난다(이어받은 쪽이 끝맺는다).
 */
async function runReview(claimId: string, owner: string): Promise<void> {
  const r = getClaimRow(claimId);
  if (!r || r.state !== "sent") return;
  const subject = getUser(r.userId);
  if (!subject) return;
  if (!takeReviewLease(claimId, owner, Date.now(), leaseEnd())) return;
  const stop = heartbeat(owner);
  let lost = false;
  try {
    // 한 장씩 기다리며 읽는다 — 서버가 다른 요청을 받을 틈이 생긴다
    const worker = async () => {
      for (;;) {
        if (!holdsReviewLease(claimId, owner)) { lost = true; return; }
        const now = Date.now();
        const d = freeReceivedDocs(claimId, now).find((x) => takeDocLease(x.id, owner, now, leaseEnd(now)));
        if (!d) return;
        // 읽다가 실패하면 그 자리에서 한 번 더 읽는다(자동 다시 읽기). 그래도 실패하면 '읽지 못함'으로 둔다
        let patch: Partial<DocRow> | null = null;
        let error: unknown = null;
        for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
          try {
            patch = await readReceived(d, subject);
            error = null;
            break;
          } catch (e) {
            error = e;
            console.error(`전송받은 서류 판독 실패 (${attempt + 1}/${READ_ATTEMPTS})`, d.id, e);
            if (!getClaimRow(claimId)) return;
          }
        }
        // 그사이 시연 데이터를 처음으로 돌렸으면(청구서가 사라졌으면) 멈춘다
        if (!getClaimRow(claimId)) return;
        const out: Partial<DocRow> = error || !patch
          ? { readState: "failed", status: "review", issues: [`서류를 읽는 중에 문제가 생겼어요 (${error instanceof Error ? error.message : String(error ?? "이미지가 없어요")})`.slice(0, 200)] }
          : patch;
        if (!finishDocRead(d.id, owner, out)) {
          // 이 장의 리스를 잃었다(멈춘 사이 다른 프로세스가 이어받음) — 이 결과는 버린다
          if (!holdsReviewLease(claimId, owner)) { lost = true; return; }
          continue;
        }
        syncReviewDone(claimId);
      }
    };
    await Promise.all(Array.from({ length: READ_CONCURRENCY }, worker));
    if (lost || !getClaimRow(claimId)) return;
    finishReview(claimId, true, 0, owner);
  } finally {
    stop();
  }
}

/** 채워지지 않은 '부드러운' 서류 요건을 검토 결과의 한 줄로 (보완 요청 단계가 없는 시연임을 함께 밝힌다) */
function softNeedText(need: { id: DocRequirementId; label: string }): string {
  const tail = "실제로는 보험사가 보완을 요청할 수 있어요(이 시연에는 보완 요청 단계가 없어요).";
  if (need.id === "kcd") return `질병분류기호가 적힌 서류(처방전·통원확인서)가 없어요 — ${tail}`;
  if (need.id === "diagnosis") return `진단명을 확인할 서류(통원확인서·진단서 등)가 없어요 — ${tail}`;
  return `${josa(need.label, "이/가")} 받은 서류에 없어요 — ${tail}`;
}

/**
 * 서류로 금액을 확정해 접수 건에 '서류 검토 결과'를 붙이고 청구서의 예상액을 고친다.
 * announce: 전송받은 서류를 읽은 뒤라면 본인과 가족에게 알린다.
 * owner: 서류 검토 작업(runReview)이 부를 때의 프로세스 표 — 아직 그 리스를 쥐고 있을 때만 끝맺고 리스를 놓는다.
 */
function finishReview(claimId: string, announce: boolean, failedDocs = 0, owner: string | null = null): void {
  const r = getClaimRow(claimId);
  if (!r || r.state !== "sent" || !r.receiptNo) return;
  const subject = getUser(r.userId);
  if (!subject) return;

  // 지난번에 붙인 검토 결과 (처음이면 없음) — 다시 읽어도 결과가 같으면 알림을 또 보내지 않으려고
  const before = insurerClaim(r.receiptNo)?.review ?? null;
  const result = tx(() => {
    // 리스를 잃었으면(다른 프로세스가 이어받았으면) 끝맺지 않는다 — 이어받은 쪽이 끝맺는다
    if (owner && !holdsReviewLease(claimId, owner)) return null;
    // 읽은 서류에서 건의 금액·세부 항목을 뽑는다 (보낸 건의 단계는 바뀌지 않는다)
    const docs = docsOfUser(subject.id);
    let unnamed = 0;
    for (const c of casesOfUser(subject.id)) if (r.caseIds.includes(c.id)) unnamed += applyDocs(c, docs).unnamedNoncovered;
    refreshStages(subject);

    const b = loadBoard(subject);
    const cases = r.caseIds.map((id) => b.cases.find((c) => c.id === id)).filter((c): c is CaseRow => !!c);
    const claimDocs = b.docs.filter((d) => d.caseId && r.caseIds.includes(d.caseId) && d.status !== "rejected");
    const together = new Set(r.caseIds);
    const caseEst: Record<string, CaseEstSnap> = {};
    const lines: ClaimReview["lines"] = [];
    const flags: string[] = [];
    // 보험사가 저절로 지급하지 않고 사람이 확인하게 할 것
    const holds: ReviewHold[] = [];
    const heldKinds: AmountHoldKind[] = [];
    const detailed = cases.length <= 8;
    for (const c of cases) {
      const e = b.est.get(c.id)!;
      const est = e.estimate;
      caseEst[c.id] = { amount: est.amount, low: est.low, high: est.high, exact: c.confirmed && est.exact };
      const head = `${c.hospitalName} ${c.date} ${KIND_LABEL[c.kind]}`;
      if (!c.confirmed) {
        lines.push({ label: `${head} — 서류로 금액을 확정하지 못함 (낸 돈 ${won(c.paid)} 기준 어림)`, amount: est.amount });
        flags.push(`${head}: 서류를 다 읽지 못해 금액을 확정하지 못했어요. 심사에서 사람이 확인해야 해요.`);
        holds.push({ reason: "unconfirmed", hospitalName: c.hospitalName, date: c.date, text: `${head}: 서류로 금액을 정하지 못했어요 — 어림 금액으로는 지급하지 않아요` });
      } else if (detailed) {
        for (const l of est.lines) lines.push({ label: `${head} · ${l.label}`, amount: l.amount });
      } else {
        // 금액 칸에는 예상 보험금이 들어간다 — 이름에 낸 돈만 적으면 그 숫자를 낸 돈으로 읽게 된다
        lines.push({ label: `${head} — 예상 보험금 (낸 돈 ${won(c.paid)})`, amount: est.amount });
      }
      for (const x of c.excludedWhy) flags.push(`${head}: 보상 제외로 본 항목 — ${x.label} ${won(x.amount)}`);
      if (c.confirmed && est.amount <= 0 && e.zeroReason) flags.push(`${head}: ${zeroText(e.zeroReason)}`);
      // 실손24 로 보냈지만 병원이 보낸 서류로는 채워지지 않은 요건(예: 질병분류기호가 적힌 처방전이 없는 3만원 초과 통원).
      // 청구를 막지는 않았지만 '걸리는 것이 없다'고 하면 거짓이다 — 사실과 실제 절차를 적는다
      for (const need of docNeeds(c, b.cases, b.docs, together).soft) flags.push(`${head}: ${softNeedText(need)}`);
      // 영수증 금액이 찾을 때의 낸 돈과 달랐던 것: 판독한 그대로의 금액에 까닭을 골라 통과했으면 그 사실을, 고친 금액이면 담당자 확인을
      for (const d of claimDocs.filter((x) => x.caseId === c.id)) {
        const why = paidReasonOf(d.parsed);
        const hold = amountHoldOf(d.parsed);
        if (d.status === "ok" && why) {
          flags.push(`${head}: 영수증 금액 ${won(why.receipt)}이 ${josa(`${foundShort(c)} ${won(why.found)}`, "과/와")} 달라요 — `
            + `${nameOf(why.by) ?? "청구인"} 님이 고른 까닭: ${paidReasonLabel(why.reason)} (서류에서 읽은 금액 그대로)`);
        } else if (hold && isHeld(d)) {
          // 견줄 결제 기록이 없거나 나눔만 옮긴 경우에는 찾을 때의 낸 돈·고른 까닭이 없다
          const text = `${head}: ${heldShort(c, hold)}. 영수증 금액 ${won(hold.receipt)}`
            + `${hold.found !== null ? ` · ${foundShort(c)} ${won(hold.found)}` : ""}`
            + `${hold.ocrReceipt !== null ? ` · 서류에서 읽은 금액 ${won(hold.ocrReceipt)}` : ""}`
            + `${hold.reason ? ` · 고른 까닭: ${paidReasonLabel(hold.reason)}` : ""}`;
          flags.push(text);
          holds.push({ reason: "amount_changed", hospitalName: c.hospitalName, date: c.date, text });
          heldKinds.push(holdKindOf(hold));
        } else if (d.status === "review" && d.readState === "done") {
          const label = d.docType === "unknown" ? "알 수 없는 서류" : DOC_LABEL[d.docType];
          holds.push({
            reason: "doc_review", hospitalName: c.hospitalName, date: c.date,
            text: `${head}: ${label}에 확인이 필요한 곳이 있어요 — 본인이 청구이음에서 확인하거나 보험사 담당자가 원본으로 확인해요(모의)`,
          });
        }
      }
      // 이상 신호가 붙은 건: 보험사가 저절로 지급하지 않고 담당자가 원본으로 확인한다(모의 — 자동 거절 없음)
      // 담당자 확인은 중복 의심 건(받을 돈에 세지 않는 쪽)과 짝 없는 신호(고친 병원 정보·등록되지 않은 기관의 큰 금액)에 건다.
      // 같은 진료로 보이는 짝의 원래 건(합계에 세는 쪽)은 짝이 이미 청구됐을 때만 건다 — 전에는 원래 건이 든 청구 전체(정상 건 포함)가 담당자 확인에
      // 묶였다. 의심 건이 나중에 청구되면 그 청구가 담당자 확인으로 가고, 담당자는 다른 접수 건에 같은 진료가 있으면 지급에서 뺀다(insurer staffAssess)
      const odd = b.anomalies.get(c.id);
      if (odd) {
        const text = `${head}: ${odd.why}`;
        flags.push(text);
        const mate = odd.mateId ? b.cases.find((m) => m.id === odd.mateId) : undefined;
        if (!odd.inTotal || !odd.mateId || mate?.stage === "claimed") {
          holds.push({ reason: "anomaly", kind: odd.kind, hospitalName: c.hospitalName, date: c.date, text });
        }
      }
      // 같은 날 공제를 함께 나누는 짝 건을 이 청구에 넣지 않았다 — 이 건에서 공제를 따로 뺐다
      const apart = apartPartners(b, c, together, true);
      if (apart.length) {
        flags.push(`${head}: 같은 날 ${[...new Set(apart.map((m) => m.hospitalName))].join("·")} 건과 공제를 함께 나누는데 따로 청구해, `
          + "이 건에서 공제를 따로 뺐어요(모의 규칙 — 실제로는 보험사가 합쳐 볼 수 있어요, 약관 확인 필요).");
      }
    }
    const payable = Object.values(caseEst).reduce((s, e) => s + e.amount, 0);
    lines.push({ label: "지급 예정액 합계", amount: payable });
    if (unnamed > 0) flags.push(`세부내역서에서 이름을 읽지 못한 비급여 항목(${won(unnamed)})이 있어요. 보상 여부는 심사에서 정해져요.`);
    const unsure = claimDocs.filter((d) => d.status === "review" && d.readState === "done" && !isHeld(d));
    if (unsure.length) flags.push(`사람이 확인해야 하는 서류가 ${unsure.length}장 있어요.`);
    if (failedDocs > 0 || claimDocs.some((d) => d.readState === "failed")) flags.push("읽지 못한 서류가 있어요. 다시 읽기를 눌러 주세요.");
    flags.push("모의 산식으로 계산한 예상 금액이에요. 실제 지급액은 약관과 심사 결과에 따라 달라질 수 있어요.");

    // 끝맺음: 자동 다시 읽기까지 다 쓰고도 읽지 못한 서류가 있으면 '읽지 못함' — 보험사는 담당자 확인으로 넘긴다
    const unreadable = claimDocs.some((d) => d.readState === "failed");
    const state: NonNullable<ClaimReview["state"]> = unreadable ? "unreadable" : claimDocs.some((d) => d.readState === "pending") ? "partial" : "complete";
    const review: ClaimReview = {
      payable,
      lines,
      docs: claimDocs.map((d) => ({
        docType: d.docType, status: d.readState === "failed" ? "failed" : d.readState === "pending" ? "pending" : d.status,
        issues: d.issues,
      })),
      flags: [...new Set(flags)],
      state,
      ...(holds.length ? { holds } : {}),
    };
    // 담당자 확인(모의)으로 이미 지급을 마쳤으면 검토 결과를 바꾸지 않는다 (지급액과 어긋나지 않게 — insurer 도 409 로 막는다)
    const paidAlready = insurerClaim(r.receiptNo!)?.status === "paid";
    if (!paidAlready) attachReview(r.receiptNo!, review);
    patchClaimMeta(r.id, { unreadable, unreadableAt: unreadable ? demoNow().toISOString() : null });

    const snaps = Object.values(caseEst);
    // 서류는 다 읽었다. 그래도 고친 금액 때문에 담당자가 산정할 건(held)이 있으면 금액은 확정이 아니다 — 읽기 상태(done)와 따로 본다
    const docsDone = cases.length > 0 && cases.every((c) => c.confirmed) && !claimDocs.some((d) => d.readState !== "done");
    const heldAny = holds.some((h) => h.reason === "amount_changed");
    const anomalyAny = holds.some((h) => h.reason === "anomaly");
    const allExact = docsDone && !heldAny;
    updateClaim(r.id, {
      estAmount: payable, estLow: snaps.reduce((s, e) => s + e.low, 0), estHigh: snaps.reduce((s, e) => s + e.high, 0), estExact: allExact,
      caseEst, reviewState: docsDone ? "done" : "partial", reviewError: null, leaseOwner: null, leaseUntil: null,
    });
    return {
      payable, allExact, docsDone, heldAny, anomalyAny, read: claimDocs.filter((d) => d.source === "s24" && d.readState === "done").length, total: r.reviewTotal, flags: review.flags, review,
      failed: claimDocs.filter((d) => d.readState === "failed").length,
      estLow: snaps.reduce((s, e) => s + e.low, 0), estHigh: snaps.reduce((s, e) => s + e.high, 0),
      heldMismatch: heldKinds.every((k) => k === "mismatch"),
      // 본인(또는 작성 권한 가족)이 확인하면 되는 받은 서류 — waitingOf 의 'confirm' 과 같은 기준
      confirmable: claimDocs.filter((d) => d.source === "s24" && d.readState === "done" && d.status === "review" && !isHeld(d)).length,
    };
  });

  if (!result || !announce) return;
  audit("system", subject.id, "claim.review", `${r.id} payable=${result.payable} exact=${result.allExact} docs=${result.read}/${result.total}`);
  // 다시 읽어도 금액과 서류별 결과가 그대로면 같은 알림을 또 보내지 않는다
  if (before && before.payable === result.payable && JSON.stringify(before.docs) === JSON.stringify(result.review.docs)) return;
  const cut = result.flags.some((f) => f.includes("보상 제외")) ? " 보상되지 않는 항목이 있어 처음 어림보다 줄었을 수 있어요." : "";
  // 받은 서류에 본인이 확인할 곳이 있으면 그것부터 말한다 — 청구는 '서류 확인 대기'인데 알림이 '2장 가운데 2장을 읽었어요 …
  // 예상 지급액은 약 0원'이라 무엇을 해야 하는지 알 수 없었다. 금액도 어림이면 작은 쪽 하나가 아니라 범위로 말한다
  const confirm = result.confirmable > 0 && result.failed === 0;
  const title = confirm ? "받은 서류에 확인할 곳이 있어요"
    : result.docsDone || (result.failed === 0 && result.read === result.total) ? `서류 ${result.read}장을 읽었어요`
      : result.failed > 0 ? `받은 서류 ${result.total}장 가운데 ${result.failed}장을 읽지 못했어요`
        : `서류 ${result.total}장 가운데 ${result.read}장을 읽었어요`;
  const body = confirm
    ? `받은 서류 ${result.confirmable}장을 확인하면 바로 심사가 이어져요. 그대로 두면 보험사 담당자가 원본을 확인해요(모의). `
      + (result.allExact ? `예상 지급액은 약 ${won(result.payable)}이에요.${cut}`
        : `금액을 확정하지 못한 진료가 있어 아직 어림이에요 — 예상 지급액은 ${rangeIs(result.estLow, result.estHigh)}`)
    : result.anomalyAny && !result.heldAny && result.docsDone
    // 이상 신호가 붙은 진료가 있으면 담당자가 원본으로 확인한 뒤 지급한다 — 금액을 지급액처럼 말하지 않는다
    ? `${staffWhy(0, result.review.holds ?? [])} 보험사 담당자가 원본으로 확인한 뒤 지급해요(모의). 그동안 따로 하실 일은 없어요.`
    : result.heldAny && result.docsDone
    // 고친 금액은 담당자가 병원 기록으로 산정한다 — 어림 합계를 지급액처럼 말하지 않는다
    ? `${result.heldMismatch ? "고친 영수증 금액이 찾을 때의 낸 돈과 달라" : "사람이 고친 영수증 금액이 있어"}, 보험사 담당자가 병원 기록으로 확인한 뒤 지급해요(모의). 그동안 따로 하실 일은 없어요.`
    : result.allExact
    ? `예상 지급액은 약 ${won(result.payable)}이에요.${cut} 실제 금액은 심사 결과에 따라 달라질 수 있어요.`
    : result.failed > 0
      // 읽지 못한 서류의 금액은 어림이라 지급액으로 말하지 않는다 — 그 건은 지급되지 않고 기다린다
      ? `한 번 더 읽어 봤지만 읽지 못했어요. 접수는 그대로 돼 있고, 서류를 다 읽을 때까지 지급을 기다려요. `
        + "'청구 내역'에서 다시 읽기를 누르거나, 그대로 두면 보험사 담당자가 원본 서류로 확인해요(모의)."
      // 어림의 작은 쪽을 '약 …원'이라고 하지 않는다 — 범위로 (작은 쪽이 0원이면 '많게는 …까지')
      : `읽은 서류 기준으로 예상 지급액은 ${rangeIs(result.estLow, result.estHigh)} 금액을 확정하지 못한 진료가 있어 심사에서 달라질 수 있어요.`;
  notify(subject.id, "ocr", title, body, "/claims");
  for (const h of helpersOf(subject.id)) {
    notify(h.delegateId, "ocr", `${subject.name} 님의 ${title}`, body, "/family");
  }
}
