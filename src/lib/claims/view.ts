/**
 * 화면이 바로 쓸 수 있는 모양 만들기: 건 보기(CaseView), 가족 화면용 요약(Summary).
 * 여기서는 읽기만 한다. 실손24 조회처럼 이력이 남는 호출은 하지 않는다.
 */
import { AppError, getUser, type Ctx } from "../core";
import { won } from "../format";
import { getHospital } from "../hospital";
import {
  daysLeft as daysLeftOf, deadlineOf, isUrgent, needsExtraDoc, needsPaperDoc, planSpec, premiumTier, riskScore,
  type DocRequirement, type PremiumNotice, type Risk,
} from "../rules";
import { blockReason } from "../silson24";
import { DOC_LABEL, type CaseDoc, type DocType, type Estimate, type FieldKey, type GapCase, type LinkStatus, type S24Block, type SkipReason, type User } from "../types";
import { docNeeds, isClaimable, isDead, isOpen, loadBoard, zeroText, type Board } from "./board";
import type { CaseRow, DocRow, ExcludedWhy } from "./store";

/**
 * 다음에 할 일.
 * send 바로 보낼 수 있음(청구서를 만들 수 있거나, 만든 청구서가 본인의 보내기를 기다림) /
 * need_docs 서류가 더 필요함 / review 읽은 값을 확인해야 함 / none 할 일 없음
 */
export type NextAction = "send" | "need_docs" | "review" | "none";

/** 건에 붙은 서류 한 장의 요약 (이미지·판독 원문은 docView·docImage 로 따로 받는다) */
export interface CaseDocView extends CaseDoc {
  /** 서류 이름 (진료비 계산서·영수증 …) */
  label: string;
  /** pending: 받았지만 아직 읽는 중 */
  readState: DocRow["readState"];
  /** 사람이 확인해야 하는 항목 */
  reviewFields: FieldKey[];
  hospitalName: string | null;
  periodStart: string | null;
  periodEnd: string | null;
}

export interface CaseView extends GapCase {
  /** found·review 단계는 낸 돈 기준의 범위(exact=false), 서류 확인 뒤에는 확정값 */
  estimate: Estimate;
  /** 예상 보험금이 0 일 때의 사유 (건너뛴 건은 skipReason 과 같다) */
  zeroReason: SkipReason | null;
  /** 청구할 수 있는 마지막 날과 남은 날 (음수면 지났다) */
  deadline: string;
  daysLeft: number;
  /** 기한이 90일 이하로 남았다 */
  urgent: boolean;
  risk: Risk;
  /** 청구에 필요한 서류와 아직 없는 서류 */
  required: DocRequirement[];
  missing: DocRequirement[];
  docNotes: string[];
  /** 실손24 로 보내면 병원이 전송할 서류 종류 (종이 경로면 빈 배열) */
  s24DocTypes: DocType[];
  docs: CaseDocView[];
  nextAction: NextAction;
  /** 지금 상태를 쉬운 말로 */
  explain: string;
  /** 덧말 (예: 금액이 커서 입원일 수 있음). 없으면 null */
  note: string | null;
  /** 서류로 금액이 확정됐는가 */
  confirmed: boolean;
  /** 보상 제외로 본 항목 내역 */
  excludedWhy: ExcludedWhy[];
  /** 같은 묶음(같은 날 같은 질병의 외래·약국)의 다른 건 id — 함께 청구하면 공제가 한 번만 적용된다 */
  groupMates: string[];
  /** 이 건이 담긴 청구서 (없으면 null) */
  claimId: string | null;
  /** 청구 대상으로 세는 건인가 (찾음 · 확인 필요 · 준비됨) */
  open: boolean;
  /** 병원 정보 (찾지 못한 병원이면 null). hasApp 이면 병원 앱에서 서류를 받을 수 있다 */
  hospital: { hasApp: boolean; linkStatus: LinkStatus; online: boolean; phone: string } | null;
  /** 실손24 경로 건을 지금 보낼 수 없는 사유 (병원이 응답하지 않음 등). 보낼 수 있으면 null */
  s24Now: S24Block | null;
  /** 적용한 약관 판 이름 (계약이 없으면 null) */
  planLabel: string | null;
  /** 4세대 비급여 보험료 차등제 안내 (해당 없으면 null) */
  premium: PremiumNotice | null;
}

const BLOCK_TEXT: Record<S24Block, string> = {
  NOT_LINKED: "실손24에 연결되지 않은 병원이라, 병원에서 서류를 받아 사진으로 올려야 해요.",
  LINK_IN_PROGRESS: "병원이 실손24 연결을 준비하고 있어요. 지금은 병원에서 서류를 받아 사진으로 올려야 해요.",
  BEFORE_LAUNCH: "실손24 전산 청구가 시작되기 전의 진료라, 병원에서 서류를 받아 사진으로 올려야 해요.",
  BEFORE_LINK: "병원이 실손24에 연결되기 전의 진료라, 병원에서 서류를 받아 사진으로 올려야 해요.",
  HOSPITAL_OFFLINE: "지금은 병원이 응답하지 않아요. 나중에 다시 찾으면 바로 보낼 수 있어요. 급하면 병원에서 서류를 받아 사진으로 올려도 돼요.",
};
export const blockText = (b: S24Block) => BLOCK_TEXT[b];

const labels = (list: readonly DocRequirement[]) => [...new Set(list.map((r) => r.label))].join(", ");

/** 금액 범위를 말로: 같으면 "약 12,000원", 다르면 "8,000원~12,000원" */
export function rangeText(low: number, high: number): string {
  return low === high ? `약 ${won(low)}` : `${won(low)}~${won(high)}`;
}

function explainOf(c: CaseRow, action: NextAction, missing: readonly DocRequirement[], est: Estimate, s24Now: S24Block | null): string {
  switch (c.stage) {
    case "skipped": {
      const why = c.skipReason ?? "below_deductible";
      if (why === "excluded_item" && c.excludedWhy.length) {
        return `보상하지 않는 항목(${c.excludedWhy.map((x) => x.label).join(", ")})이라 받을 보험금이 없어요. 치료 목적이었다면 보험사에 확인해 보세요.`;
      }
      return zeroText(why);
    }
    case "claimed": return "청구를 보냈어요. 진행 상황은 '청구 내역'에서 볼 수 있어요.";
    case "drafted": return "청구서가 준비됐어요. 본인이 '보내기'를 누르면 접수돼요.";
    case "review": return "올린 서류에 확인할 곳이 있어요. 읽은 값이 맞는지 봐 주세요.";
    case "reading": return "서류를 읽고 있어요. 잠시만 기다려 주세요.";
    case "ready":
      return action === "need_docs"
        ? `서류를 읽었어요. 예상 보험금은 ${rangeText(est.low, est.high)}이에요. 청구하려면 ${labels(missing)}이(가) 더 필요해요.`
        : `서류 확인이 끝났어요. 예상 보험금은 ${rangeText(est.low, est.high)}이에요. 청구서를 만들어 보내면 돼요.`;
    default:
      if (c.route === "s24") {
        if (s24Now === "HOSPITAL_OFFLINE") return "지금은 병원이 응답하지 않아요. 병원 운영시간에 다시 보내 주세요.";
        if (s24Now) return BLOCK_TEXT[s24Now];
        return action === "need_docs"
          ? `영수증은 병원이 바로 보내 주지만, ${labels(missing)}은(는) 병원에서 받아 사진으로 올려야 해요.`
          : "병원이 서류를 바로 보내 줄 수 있어요. 청구서를 만들어 보내기만 하면 돼요.";
      }
      // 영수증은 읽었는데 다른 서류가 모자란 경우
      if (c.coveredSelf != null && missing.length) return `영수증을 읽었어요. 청구하려면 ${labels(missing)}이(가) 더 필요해요.`;
      return c.blocked ? BLOCK_TEXT[c.blocked] : "실손24로 조회되지 않은 진료예요. 병원에서 영수증을 받아 사진으로 올려 주세요.";
  }
}

function docView(d: DocRow): CaseDocView {
  return {
    id: d.id, caseId: d.caseId, userId: d.userId, uploadedBy: d.uploadedBy, source: d.source, docType: d.docType, status: d.status,
    issues: d.issues, confidence: d.confidence, createdAt: d.createdAt,
    label: d.docType === "unknown" ? "알 수 없는 서류" : DOC_LABEL[d.docType],
    readState: d.readState, reviewFields: d.reviewFields, hospitalName: d.hospitalName, periodStart: d.periodStart, periodEnd: d.periodEnd,
  };
}
export const caseDocView = docView;

/** 최근 1년 동안 청구이음으로 보낸 청구의 비급여 보험금 누계 (4세대 차등제 안내용) */
function noncoveredReceived(b: Board): number {
  const since = new Date(Date.now() - 365 * 86400000).toISOString();
  const recent = new Set(b.claims.filter((cl) => cl.state === "sent" && (cl.sentAt ?? "") >= since).flatMap((cl) => cl.caseIds));
  let sum = 0;
  for (const c of b.cases) if (recent.has(c.id)) sum += b.est.get(c.id)?.noncoveredPay ?? 0;
  return sum;
}

/** 4세대 계약이면 이번에 더하는 비급여 보험금으로 할증 구간이 어떻게 되는지 알려 준다. 그 밖의 계약은 null */
export function premiumNotice(b: Board, caseIds: readonly string[]): PremiumNotice | null {
  const policyIds = new Set(caseIds.map((id) => b.est.get(id)?.policyId).filter((x): x is string => !!x));
  const policy = b.policies.find((p) => policyIds.has(p.id));
  if (!policy || policy.plan !== "gen4") return null;
  const adding = caseIds.reduce((s, id) => s + (b.est.get(id)?.noncoveredPay ?? 0), 0);
  return premiumTier({ plan: policy.plan, received: noncoveredReceived(b), adding });
}

export function buildCaseView(b: Board, c: CaseRow): CaseView {
  const e = b.est.get(c.id)!;
  const needs = docNeeds(c, b.cases, b.docs);
  const deadline = deadlineOf(c);
  const left = daysLeftOf(deadline, b.today);
  const hospital = c.hospitalId ? getHospital(c.hospitalId) : undefined;
  const s24Now = c.route === "s24" && hospital ? blockReason(hospital, c.date) : c.route === "s24" ? "NOT_LINKED" : null;
  const open = isClaimable(c);

  let nextAction: NextAction = "none";
  if (c.stage === "drafted") nextAction = "send";
  else if (c.stage === "review") nextAction = "review";
  else if (c.stage === "ready") nextAction = needs.missing.length ? "need_docs" : "send";
  else if (c.stage === "found") nextAction = c.route === "s24" && !needs.missing.length ? "send" : "need_docs";

  const policy = b.policies.find((p) => p.id === e.policyId);
  const risk = riskScore({
    daysLeft: left, amount: e.estimate.amount, paperRoute: c.route === "paper",
    extraDocs: needsExtraDoc(needs.required), paidDoc: needsPaperDoc(needs.required),
    age: b.age, hasFamily: b.hasFamily, everClaimed: b.everClaimed,
  });
  const { cardPaymentId: _card, s24DocTypes, rxNo: _rx, receiptNo: _receipt, ...rest } = c;
  return {
    ...rest,
    estimate: e.estimate,
    zeroReason: e.zeroReason,
    deadline, daysLeft: left, urgent: open && isUrgent(deadline, b.today),
    risk,
    required: needs.required, missing: open || c.stage === "drafted" ? needs.missing : [], docNotes: needs.notes,
    s24DocTypes: c.route === "s24" ? s24DocTypes ?? [] : [],
    docs: b.docs.filter((d) => d.caseId === c.id).map(docView),
    nextAction,
    explain: explainOf(c, nextAction, needs.missing, e.estimate, open ? s24Now : null),
    groupMates: c.groupKey ? b.cases.filter((m) => m.id !== c.id && m.groupKey === c.groupKey && !isDead(m)).map((m) => m.id) : [],
    open,
    hospital: hospital ? { hasApp: hospital.hasApp === 1, linkStatus: hospital.linkStatus, online: hospital.online === 1, phone: hospital.phone } : null,
    s24Now: open ? s24Now : null,
    planLabel: policy ? planSpec(policy).label : null,
    premium: c.confirmed && isOpen(c) ? premiumNotice(b, [c.id]) : null,
  };
}

/** 정렬: 할 일이 있는 건을 위험도 높은 순(동점이면 기한이 가까운 순)으로, 그다음 청구서에 담긴 건, 보낸 건, 건너뛴 건(최근 진료부터) */
function order(a: CaseView, b: CaseView): number {
  const rank = (v: CaseView) => (v.open ? 0 : v.stage === "drafted" ? 1 : v.stage === "claimed" ? 2 : 3);
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0) return b.risk.score - a.risk.score || a.deadline.localeCompare(b.deadline) || a.id.localeCompare(b.id);
  return b.date.localeCompare(a.date) || a.id.localeCompare(b.id);
}

export function viewsOf(b: Board): CaseView[] {
  return b.cases.map((c) => buildCaseView(b, c)).sort(order);
}

/** 그 사람의 건 전부. 화면은 open(청구 대상) · stage 로 걸러 쓴다 */
export function casesOf(userId: string): CaseView[] {
  const user = getUser(userId);
  return user ? viewsOf(loadBoard(user)) : [];
}

/** 건 하나. 지금 보고 있는 사람(ctx.subject)의 건이 아니면 404 */
export function caseView(ctx: Ctx, caseId: string): CaseView {
  const b = loadBoard(ctx.subject);
  const c = b.cases.find((x) => x.id === String(caseId ?? ""));
  if (!c) throw new AppError("그 진료 건을 찾지 못했어요.", 404);
  return buildCaseView(b, c);
}

// ───────────────────────── 요약 ─────────────────────────

export interface Summary {
  userId: string;
  /** 조회 동의를 마치고 '찾기'를 한 번이라도 했는가 */
  linked: boolean;
  lastSyncAt: string | null;
  /** 청구할 수 있는 건 수와 예상 금액 범위 */
  open: number;
  low: number;
  high: number;
  /** 모든 건의 금액이 서류로 확정됐는가 */
  exact: boolean;
  /** 기한이 90일 이하로 남은 건 수와 가장 가까운 기한 */
  urgent: number;
  nearestDeadline: string | null;
  /** 바로 청구서를 만들 수 있는 건 / 서류가 더 필요한 건 / 읽은 값을 확인해야 하는 건 */
  sendable: number;
  needDocs: number;
  review: number;
  /** 실손24 로 보낼 수 있는 건 / 종이 서류가 필요한 건 */
  s24: number;
  paper: number;
  /** 본인의 '보내기'를 기다리는 청구서 수 */
  drafts: number;
  /** 보낸 건 수와 청구 대상이 아닌 건 수 */
  claimed: number;
  skipped: number;
}

export function summaryOfBoard(b: Board, views: readonly CaseView[] = viewsOf(b)): Summary {
  const open = views.filter((v) => v.open);
  const urgent = open.filter((v) => v.urgent);
  return {
    userId: b.user.id,
    linked: b.user.linked === 1,
    lastSyncAt: b.user.lastSyncAt,
    open: open.length,
    low: open.reduce((s, v) => s + v.estimate.low, 0),
    high: open.reduce((s, v) => s + v.estimate.high, 0),
    exact: open.every((v) => v.estimate.exact),
    urgent: urgent.length,
    nearestDeadline: open.length ? open.map((v) => v.deadline).sort()[0] : null,
    sendable: open.filter((v) => v.nextAction === "send").length,
    needDocs: open.filter((v) => v.nextAction === "need_docs").length,
    review: open.filter((v) => v.nextAction === "review").length,
    s24: open.filter((v) => v.route === "s24").length,
    paper: open.filter((v) => v.route === "paper").length,
    drafts: b.claims.filter((c) => c.state === "draft").length,
    claimed: views.filter((v) => v.stage === "claimed").length,
    skipped: views.filter((v) => v.stage === "skipped").length,
  };
}

/** 가족 화면·첫 화면용 요약: 건수 · 금액 범위 · 임박 건수 · 보내기를 기다리는 청구서 수 */
export function summaryFor(userId: string): Summary | null {
  const user = getUser(userId);
  return user ? summaryOfBoard(loadBoard(user)) : null;
}

/** 요약을 한 문장으로 (알림·도우미가 쓴다) */
export function summaryText(s: Pick<Summary, "open" | "low" | "high" | "urgent">, who?: User): string {
  if (!s.open) return "지금은 받지 못한 보험금이 없어요.";
  const head = who ? `${who.name} 님이 ` : "";
  const urgent = s.urgent ? ` 그중 ${s.urgent}건은 청구 기한이 석 달도 남지 않았어요.` : "";
  return `${head}청구할 수 있는 진료가 ${s.open}건, 모두 받으면 ${rangeText(s.low, s.high)}이에요.${urgent}`;
}
