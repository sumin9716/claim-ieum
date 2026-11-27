/**
 * 청구이음의 바탕: 사용자, 알림, 감사 기록, 가족(대리인) 연결.
 * 다른 가상 시스템(병원·실손24·우체국보험)에 기대지 않는다.
 */
import { all, get, run, today } from "./db";
import { addDays, ageOn } from "./dates";
import type { Delegation, Notification, Policy, User } from "./types";

export class AppError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

// ── 사용자 ──────────────────────────────────────────────
export const listUsers = () => all<User>("SELECT * FROM users ORDER BY role DESC, id");
export const getUser = (id?: string | null) =>
  id ? get<User>("SELECT * FROM users WHERE id = ?", id) : undefined;

export const age = (u: User) => ageOn(u.birth, today());
export const policiesOf = (userId: string) => all<Policy>("SELECT * FROM policies WHERE userId = ?", userId);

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
    `${delegate.name} 님이 보험금 ${scope === "claim" ? "확인과 청구서 작성을 돕" : "내역을 함께 확인하"}겠다고 요청했어요. 허락하셔도 마지막 보내기는 본인만 할 수 있어요. 아는 분이 맞으면 허락해 주세요.`,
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

/** 지금 화면을 누가(me) 누구 것으로(subject) 보고 있는가 */
export interface Ctx {
  me: User;
  subject: User;
  /** 가족이 어르신 화면을 보고 있을 때의 연결. 본인 화면이면 null */
  delegation: Delegation | null;
  /** 청구서를 작성할 수 있는가 (본인이거나 '작성까지' 허락받은 가족) */
  canDraft: boolean;
  /** 최종 전송을 할 수 있는가 — 언제나 본인만 */
  canSend: boolean;
}

/** 이 어르신에게 연결된(허락된) 가족들 */
export const helpersOf = (seniorId: string) =>
  all<Delegation>("SELECT * FROM delegations WHERE seniorId = ? AND status = 'active'", seniorId);
