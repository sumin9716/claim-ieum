import { all, get, run, today } from "./db";
import { addDays, detectGaps, type Detection } from "./rules";
import { ingestRelayed, knownReceipts } from "./ingest";
import { claimStatus, pullDocuments, submitToInsurer } from "./silson24";
import type { Claim, ClaimStatus, Delegation, Notification, Policy, Treatment, User } from "./types";
import { won } from "./format";

export class AppError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

// ── 사용자 ──────────────────────────────────────────────
export const listUsers = () => all<User>("SELECT * FROM users ORDER BY role DESC, id");
export const getUser = (id?: string | null) =>
  id ? get<User>("SELECT * FROM users WHERE id = ?", id) : undefined;

export function age(u: User): number {
  const t = today();
  const a = Number(t.slice(0, 4)) - Number(u.birth.slice(0, 4));
  return t.slice(5) < u.birth.slice(5) ? a - 1 : a;
}

// ── 알림 · 감사 기록 ─────────────────────────────────────
export function notify(userId: string, kind: string, title: string, body: string, href: string) {
  run(
    "INSERT INTO notifications (userId,kind,title,body,href,createdAt) VALUES (?,?,?,?,?,?)",
    userId, kind, title, body, href, new Date().toISOString(),
  );
}
export const notificationsFor = (userId: string) =>
  all<Notification>("SELECT * FROM notifications WHERE userId = ? ORDER BY id DESC LIMIT 50", userId);
export const unreadCount = (userId: string) =>
  get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE userId = ? AND read = 0", userId)!.n;
export const markAllRead = (userId: string) =>
  run("UPDATE notifications SET read = 1 WHERE userId = ?", userId);

export function audit(actorId: string, subjectId: string, action: string, detail: string) {
  run(
    "INSERT INTO audit (at,actorId,subjectId,action,detail) VALUES (?,?,?,?,?)",
    new Date().toISOString(), actorId, subjectId, action, detail,
  );
}

// ── 대리인(가족) ─────────────────────────────────────────
function expireOld() {
  run("UPDATE delegations SET status = 'revoked' WHERE status = 'active' AND expiresAt < ?", today());
}
export function activeDelegation(seniorId: string, delegateId: string) {
  expireOld();
  return get<Delegation>(
    "SELECT * FROM delegations WHERE seniorId = ? AND delegateId = ? AND status = 'active'",
    seniorId, delegateId,
  );
}
export type DelegationView = Delegation & { seniorName: string; delegateName: string };
export function delegationsOf(userId: string): DelegationView[] {
  expireOld();
  return all<DelegationView>(
    `SELECT d.*, s.name AS seniorName, g.name AS delegateName
       FROM delegations d JOIN users s ON s.id = d.seniorId JOIN users g ON g.id = d.delegateId
      WHERE (d.seniorId = ? OR d.delegateId = ?) AND d.status IN ('pending','active')
      ORDER BY d.requestedAt DESC`,
    userId, userId,
  );
}

export function requestDelegation(delegate: User, seniorPhone: string, relation: string, scope: string) {
  const senior = get<User>("SELECT * FROM users WHERE phone = ?", seniorPhone.trim());
  if (!senior) throw new AppError("그 전화번호로 가입한 분을 찾지 못했어요.", 404);
  if (senior.id === delegate.id) throw new AppError("본인에게는 요청할 수 없어요.");
  if (scope !== "view" && scope !== "claim") throw new AppError("권한 범위가 올바르지 않아요.");
  const dup = get<Delegation>(
    "SELECT * FROM delegations WHERE seniorId = ? AND delegateId = ? AND status IN ('pending','active')",
    senior.id, delegate.id,
  );
  if (dup) throw new AppError("이미 요청했거나 연결된 가족이에요.");
  const id = `d_${crypto.randomUUID().slice(0, 8)}`;
  run(
    "INSERT INTO delegations VALUES (?,?,?,?,?,'pending',?,NULL,NULL)",
    id, senior.id, delegate.id, relation.trim().slice(0, 10) || "가족", scope, new Date().toISOString(),
  );
  notify(
    senior.id, "delegation", `${delegate.name} 님이 도와드리고 싶어 해요`,
    `${delegate.name} 님이 보험금 ${scope === "claim" ? "확인과 청구를 대신" : "내역을 함께 확인"}하겠다고 요청했어요. 아는 분이 맞으면 허락해 주세요.`,
    "/family",
  );
  audit(delegate.id, senior.id, "delegation.request", scope);
  return id;
}

export function decideDelegation(actor: User, id: string, action: string) {
  const d = get<Delegation>("SELECT * FROM delegations WHERE id = ?", id);
  if (!d) throw new AppError("요청을 찾지 못했어요.", 404);
  const isSenior = d.seniorId === actor.id;
  const isDelegate = d.delegateId === actor.id;
  const now = new Date().toISOString();
  if (action === "approve" || action === "reject") {
    // 허락·거절은 계약자 본인만 할 수 있다
    if (!isSenior || d.status !== "pending") throw new AppError("본인만 허락하거나 거절할 수 있어요.", 403);
    const status = action === "approve" ? "active" : "rejected";
    run(
      "UPDATE delegations SET status = ?, decidedAt = ?, expiresAt = ? WHERE id = ?",
      status, now, action === "approve" ? addDays(today(), 365) : null, id,
    );
    notify(
      d.delegateId, "delegation",
      action === "approve" ? `${actor.name} 님이 허락했어요` : `${actor.name} 님이 요청을 거절했어요`,
      action === "approve" ? "이제 보험금 내역을 함께 볼 수 있어요." : "필요하면 직접 연락해 다시 요청해 주세요.",
      "/family",
    );
  } else if (action === "revoke") {
    if (!isSenior && !isDelegate) throw new AppError("권한이 없어요.", 403);
    run("UPDATE delegations SET status = 'revoked', decidedAt = ? WHERE id = ?", now, id);
    notify(
      isSenior ? d.delegateId : d.seniorId, "delegation", "가족 연결이 끊어졌어요",
      `${actor.name} 님이 가족 연결을 해제했어요.`, "/family",
    );
  } else {
    throw new AppError("알 수 없는 요청이에요.");
  }
  audit(actor.id, d.seniorId, `delegation.${action}`, id);
}

// ── 진료내역 동기화 · 미청구 탐지 ─────────────────────────
export const policiesOf = (userId: string) => all<Policy>("SELECT * FROM policies WHERE userId = ?", userId);
/** 실손24 가 보내 줬지만 OCR 로 읽지 못해 등록하지 못한 서류 수 */
export const unreadableDocs = (userId: string) =>
  get<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE userId = ? AND source = 'silson24' AND status = 'rejected'", userId)!.n;
export const treatmentsOf = (userId: string) =>
  all<Treatment>("SELECT * FROM treatments WHERE userId = ? ORDER BY date DESC", userId);

export function detect(userId: string): Detection {
  return detectGaps(
    treatmentsOf(userId),
    all<Claim>("SELECT * FROM claims WHERE userId = ?", userId),
    policiesOf(userId),
    today(),
  );
}

/**
 * 실손24(모의)가 연계 병원에서 받아 온 영수증 이미지를 OCR 로 읽어 진료내역으로 등록하고,
 * 새로 찾은 미청구가 있으면 본인과 가족에게 알린다.
 */
export async function syncTreatments(subject: User, actor: User) {
  const before = detect(subject.id).gaps.length;
  // 지난번에 읽지 못한 중계 서류는 지우고 이번에 다시 받아 읽는다
  run("DELETE FROM documents WHERE userId = ? AND source = 'silson24' AND status = 'rejected'", subject.id);
  const docs = pullDocuments(subject, actor, knownReceipts(subject.id));
  let added = 0;
  let unreadable = 0;
  for (const doc of docs) {
    const res = await ingestRelayed(subject, actor, doc.image);
    if (res.status === "registered") added += 1;
    else unreadable += 1;
  }
  run("UPDATE users SET linked = 1, lastSyncAt = ? WHERE id = ?", new Date().toISOString(), subject.id);
  if (unreadable > 0) {
    notify(
      subject.id, "ocr", `서류 ${unreadable}장은 읽지 못했어요`,
      "병원에서 온 영수증 가운데 글씨를 읽지 못한 것이 있어요. 놓친 보험금이 있을 수 있으니 우체국 창구에서 확인해 주세요.", "/home",
    );
  }
  const d = detect(subject.id);
  const found = d.gaps.length - before;
  if (found > 0) {
    const urgent = d.urgentCount ? ` 그중 ${d.urgentCount}건은 청구 기한이 얼마 남지 않았어요.` : "";
    notify(
      subject.id, "gap", `받지 못한 보험금 ${d.gaps.length}건을 찾았어요`,
      `모두 받으면 약 ${won(d.total)}이에요.${urgent}`, "/gaps",
    );
    const helpers = all<Delegation>(
      "SELECT * FROM delegations WHERE seniorId = ? AND status = 'active'", subject.id,
    );
    for (const h of helpers) {
      notify(
        h.delegateId, "gap", `${subject.name} 님이 받지 못한 보험금 ${d.gaps.length}건`,
        `약 ${won(d.total)}이에요.${urgent}`, "/family",
      );
    }
  }
  audit(actor.id, subject.id, "sync", `docs=${docs.length} added=${added} unreadable=${unreadable} gaps=${d.gaps.length}`);
  return { added, unreadable, found, detection: d };
}

// ── 청구 ────────────────────────────────────────────────
export type ClaimView = Claim & {
  status: ClaimStatus;
  hospital: string;
  date: string;
  diagnosis: string;
  submittedByName: string;
};

export function claimsOf(userId: string): ClaimView[] {
  const now = new Date();
  const rows = all<Omit<ClaimView, "status">>(
    `SELECT c.*, t.hospital, t.date, t.diagnosis, u.name AS submittedByName
       FROM claims c JOIN users u ON u.id = c.submittedBy
       LEFT JOIN treatments t ON t.id = c.treatmentId
      WHERE c.userId = ? ORDER BY c.submittedAt DESC`,
    userId,
  );
  return rows.map((c) => {
    const status = claimStatus(c.submittedAt, now);
    if (status === "paid" && !c.paidNotified) {
      run("UPDATE claims SET paidNotified = 1 WHERE id = ?", c.id);
      notify(
        userId, "paid", `보험금 ${won(c.estAmount)}이 들어왔어요`,
        `${c.hospital ?? "병원"} 진료 건이 ${c.account} 계좌로 지급됐어요.`, "/claims",
      );
    }
    return { ...c, hospital: c.hospital ?? "(진료내역 없음)", date: c.date ?? "", diagnosis: c.diagnosis ?? "", status };
  });
}

export interface Ctx {
  me: User;
  subject: User;
  delegation: Delegation | null;
  canClaim: boolean;
}

export function submitClaims(ctx: Ctx, treatmentIds: string[]) {
  if (!ctx.canClaim) throw new AppError("조회만 허락받은 상태라 대신 청구할 수 없어요.", 403);
  if (!Array.isArray(treatmentIds) || treatmentIds.length === 0) throw new AppError("청구할 진료를 골라 주세요.");
  const gaps = detect(ctx.subject.id).gaps;
  const picked = treatmentIds.map((id) => {
    const gap = gaps.find((x) => x.treatment.id === id);
    if (!gap) throw new AppError("이미 청구했거나 청구할 수 없는 진료가 들어 있어요.", 409);
    return gap;
  });
  const at = new Date();
  const receipts = picked.map((gap) => {
    const receiptNo = submitToInsurer(at);
    run(
      "INSERT INTO claims (id,userId,policyId,treatmentId,estAmount,receiptNo,submittedAt,submittedBy,account,docs) VALUES (?,?,?,?,?,?,?,?,?,?)",
      `c_${crypto.randomUUID().slice(0, 8)}`, ctx.subject.id, gap.policy.id, gap.treatment.id, gap.estimate.amount,
      receiptNo, at.toISOString(), ctx.me.id,
      // 보험금은 누가 청구하든 계약자 본인 계좌로만 지급한다
      ctx.subject.account,
      gap.treatment.linked ? "실손24 전자 전송" : "영수증 사진 첨부(OCR)",
    );
    return receiptNo;
  });
  const total = picked.reduce((s, x) => s + x.estimate.amount, 0);
  if (ctx.delegation) {
    notify(
      ctx.subject.id, "claim", `${ctx.me.name} 님이 대신 청구했어요`,
      `${picked.length}건, 약 ${won(total)}을 청구했어요. 보험금은 본인 계좌(${ctx.subject.account})로 들어와요.`,
      "/claims",
    );
  }
  audit(ctx.me.id, ctx.subject.id, "claim.submit", receipts.join(","));
  return { receipts, total, count: picked.length };
}
