/**
 * 청구이음의 바탕: 사용자, 알림, 감사 기록, 가족(대리인) 연결.
 * 다른 가상 시스템(병원·실손24·우체국보험)에 기대지 않는다.
 */
import { all, demoNow, get, run, today, tx } from "./db";
import { addDays, ageOn } from "./dates";
import type { Delegation, Notification, Policy, User } from "./types";

export class AppError extends Error {
  /**
   * extra: 응답 본문에 error 와 함께 실을 값 (6차 LOGIC-b — 예: 청구서 겹침 409 의 { conflictClaimId }). http.ts handler 가 펼쳐 싣는다
   */
  constructor(message: string, public status = 400, public extra?: Record<string, unknown>) {
    super(message);
  }
}

// ── 사용자 ──────────────────────────────────────────────
export const listUsers = () => all<User>("SELECT * FROM users ORDER BY role DESC, id");
export const getUser = (id?: string | null) =>
  id ? get<User>("SELECT * FROM users WHERE id = ?", id) : undefined;

export const age = (u: User) => ageOn(u.birth, today());
export const policiesOf = (userId: string) => all<Policy>("SELECT * FROM policies WHERE userId = ? ORDER BY rowid", userId);

// ── 알림 · 감사 기록 ─────────────────────────────────────
/** at: 알림에 적을 시각(시연 시계 ISO). 생략하면 지금 — 지급 알림처럼 일이 일어난 때를 적을 때만 준다 (6차 A04) */
export function notify(userId: string, kind: string, title: string, body: string, href: string, at?: string) {
  run(
    "INSERT INTO notifications (userId,kind,title,body,href,createdAt) VALUES (?,?,?,?,?,?)",
    // 화면에 보이는 시각은 시연 시계(날짜는 today(), 시각은 실제)로 — 접수·전송 시각과 같은 날짜가 되게
    userId, kind, title, body, href, at ?? demoNow().toISOString(),
  );
}
export const notificationsFor = (userId: string) =>
  all<Notification>("SELECT * FROM notifications WHERE userId = ? ORDER BY id DESC LIMIT 50", userId);
export const unreadCount = (userId: string) =>
  get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE userId = ? AND read = 0", userId)!.n;
export const markAllRead = (userId: string) =>
  run("UPDATE notifications SET read = 1 WHERE userId = ?", userId);
/** 알림 하나만 읽음으로. 그 사람의 알림이 아니면 아무것도 바꾸지 않고 false */
export function markRead(userId: string, notificationId: number): boolean {
  if (!Number.isInteger(notificationId)) return false;
  return Number(run("UPDATE notifications SET read = 1 WHERE id = ? AND userId = ?", notificationId, userId).changes) > 0;
}

export function audit(actorId: string, subjectId: string, action: string, detail: string) {
  run(
    "INSERT INTO audit (at,actorId,subjectId,action,detail) VALUES (?,?,?,?,?)",
    demoNow().toISOString(), actorId, subjectId, action, detail,
  );
}

export interface AuditEntry {
  at: string;
  actorId: string;
  /** 한 사람의 이름. 청구이음이 스스로 한 일(서류 검토 등)은 '청구이음' */
  actorName: string;
  action: string;
  detail: string;
}
/** 그 사람(subject)의 자료에 대해 남은 감사 기록, 최근 것부터 (가족 화면의 '가족이 한 일' 등) */
export function auditOf(subjectId: string, limit = 50): AuditEntry[] {
  const n = Math.max(1, Math.min(500, Math.floor(Number(limit) || 50)));
  return all<AuditEntry>(
    `SELECT a.at, a.actorId, COALESCE(u.name, CASE WHEN a.actorId = 'system' THEN '청구이음' ELSE '알 수 없음' END) AS actorName, a.action, a.detail
       FROM audit a LEFT JOIN users u ON u.id = a.actorId
      WHERE a.subjectId = ? ORDER BY a.id DESC LIMIT ?`,
    subjectId, n,
  );
}

// ── 대리인(가족) ─────────────────────────────────────────
/**
 * 가입하지 않은 번호로 보낸 요청은 seniorId 에 이 접두어 + 번호 숫자를 적어 둔다.
 * 가입한 번호인지 아닌지를 요청한 사람이 알 수 없게, 두 경우 모두 같은 '기다리는 요청'으로 보이게 하려는 것이다 (v3 검토 access-4).
 * 그런 요청은 아무도 허락할 수 없어 기다리는 채로 남고, 요청한 사람이 취소할 수 있다.
 */
const UNREGISTERED = "phone:";
const digitsOf = (phone: string) => phone.replace(/\D/g, "");
/** 010-1234-5678 → 010-****-5678 */
export function maskPhone(phone: string): string {
  const d = digitsOf(phone);
  if (d.length < 8) return "***";
  return `${d.slice(0, 3)}-****-${d.slice(-4)}`;
}

/** 거절된 같은 요청을 이 기간 안에 이만큼 받았으면 더 보내지 못하게 한다 (반복 요청으로 어르신께 알림이 쌓이지 않게 — 모의 규칙) */
const REJECT_WINDOW_DAYS = 30;
const MAX_REJECTED = 3;

/**
 * 허락 기한이 지난 연결을 '해제'로 바꾼다 (쓰기). 때가 된 일(claims.settleDueClaims)이 부를 자리다 — 화면 조회는 이것을 부르지 않고
 * 아래의 조회 조건(LIVE)으로 지난 연결을 거른다. 입구 화면(GET /)이 열 때마다 UPDATE 를 3번 하던 것을 없앴다 (6차 A16 · ENG-09).
 * 바꾼 행 수를 돌려준다.
 */
export function expireDelegations(day: string = today()): number {
  return Number(run("UPDATE delegations SET status = 'revoked' WHERE status = 'active' AND expiresAt < ?", day).changes);
}
/** 쓰기 요청(허락·거절·해제·요청) 안에서만 부른다 */
const expireOld = () => expireDelegations();

/** 살아 있는 연결: active 이고 허락 기한(expiresAt)이 오늘을 넘지 않았다 — 기한이 지났지만 아직 정리되지 않은 행도 끊긴 것으로 본다 */
const LIVE = "status = 'active' AND (expiresAt IS NULL OR expiresAt >= ?)";

export function activeDelegation(seniorId: string, delegateId: string) {
  return get<Delegation>(
    `SELECT * FROM delegations WHERE seniorId = ? AND delegateId = ? AND ${LIVE} ORDER BY rowid`,
    seniorId, delegateId, today(),
  );
}
export type DelegationView = Delegation & {
  seniorName: string;
  delegateName: string;
  /** 요청한 사람에게 보이는 상대 번호(가린 것). 아직 허락받지 않은 요청에서만 있다 */
  maskedPhone?: string;
};
/**
 * 내가 요청했거나 나에게 들어온 가족 연결 (기다리는 것과 연결된 것).
 * 요청한 사람에게는, 허락받기 전까지 상대의 이름과 사용자 번호를 보여 주지 않는다 — 번호만 알면 누구의 이름이든
 * 알아낼 수 있었다 (v3 검토 access-4). 대신 자기가 적은 번호를 가려서 보여 준다.
 */
export function delegationsOf(userId: string): DelegationView[] {
  // 화면 조회라 쓰지 않는다 — 기한이 지난 연결은 조건으로 거른다 (6차 A16)
  const rows = all<DelegationView & { seniorPhone: string | null }>(
    `SELECT d.*, s.name AS seniorName, s.phone AS seniorPhone, g.name AS delegateName
       FROM delegations d LEFT JOIN users s ON s.id = d.seniorId JOIN users g ON g.id = d.delegateId
      WHERE (d.seniorId = ? OR d.delegateId = ?)
        AND (d.status = 'pending' OR (d.status = 'active' AND (d.expiresAt IS NULL OR d.expiresAt >= ?)))
      ORDER BY d.requestedAt DESC, d.rowid`,
    userId, userId, today(),
  );
  return rows.map(({ seniorPhone, ...d }) => {
    if (d.delegateId !== userId || d.status !== "pending") return { ...d, seniorName: d.seniorName ?? "" };
    const phone = d.seniorId.startsWith(UNREGISTERED) ? d.seniorId.slice(UNREGISTERED.length) : seniorPhone ?? "";
    const masked = maskPhone(phone);
    return { ...d, seniorId: "", seniorName: masked, maskedPhone: masked };
  });
}

/**
 * 가족이 어르신께 연결을 요청한다. 가입한 번호든 아니든 같은 응답(요청 번호)을 돌려준다 (v3 검토 access-4).
 * 같은 분께 이미 기다리거나 연결된 요청이 있으면 400, 거절이 잦으면 429.
 */
export function requestDelegation(delegate: User, seniorPhone: string, relation: string, scope: string) {
  if (scope !== "view" && scope !== "claim") throw new AppError("권한 범위가 올바르지 않아요.");
  const digits = digitsOf(seniorPhone.trim());
  if (digits.length < 9) throw new AppError("휴대전화 번호를 010-0000-0000 처럼 적어 주세요.");
  if (digitsOf(delegate.phone) === digits) throw new AppError("본인에게는 요청할 수 없어요.");
  const senior = get<User>("SELECT * FROM users WHERE REPLACE(phone, '-', '') = ?", digits);
  const seniorId = senior?.id ?? `${UNREGISTERED}${digits}`;
  // 기한이 지난 연결이 '이미 연결된 가족'으로 막지 않게 먼저 정리한다 (쓰기 요청이라 여기서는 써도 된다)
  expireOld();
  const dup = get<Delegation>(
    "SELECT * FROM delegations WHERE seniorId = ? AND delegateId = ? AND status IN ('pending','active') ORDER BY rowid",
    seniorId, delegate.id,
  );
  if (dup) throw new AppError("이미 요청했거나 연결된 가족이에요.");
  const since = new Date(demoNow().getTime() - REJECT_WINDOW_DAYS * 86400000).toISOString();
  const rejected = get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM delegations WHERE seniorId = ? AND delegateId = ? AND status = 'rejected' AND decidedAt >= ?",
    seniorId, delegate.id, since,
  )!.n;
  if (rejected >= MAX_REJECTED) {
    throw new AppError(`같은 분께 보낸 요청이 최근 ${REJECT_WINDOW_DAYS}일 동안 ${rejected}번 거절됐어요. 직접 연락해 이야기를 나눈 뒤 나중에 다시 요청해 주세요.`, 429);
  }
  const id = `d_${crypto.randomUUID().slice(0, 8)}`;
  run(
    "INSERT INTO delegations VALUES (?,?,?,?,?,'pending',?,NULL,NULL)",
    id, seniorId, delegate.id, relation.trim().slice(0, 10) || "가족", scope, demoNow().toISOString(),
  );
  if (senior) {
    notify(
      senior.id, "delegation", `${delegate.name} 님이 도와드리고 싶어 해요`,
      `${delegate.name} 님이 보험금 ${scope === "claim" ? "확인과 청구서 작성을 돕" : "내역을 함께 확인하"}겠다고 요청했어요. 허락하셔도 마지막 보내기는 본인만 할 수 있어요. 아는 분이 맞으면 허락해 주세요.`,
      "/family",
    );
  }
  audit(delegate.id, seniorId, "delegation.request", scope);
  return id;
}

/**
 * 가족 연결을 허락·거절·해제한다.
 *   approve·reject: 계약자 본인만, 기다리는 요청에만. 허락할 때 scope 를 주면 그 권한으로 허락한다(요청과 다르게 — 대개 더 좁게)
 *   revoke: 두 사람 모두. 연결된 것은 '연결 해제', 기다리는 요청은 요청한 가족의 '요청 취소'.
 *           이미 끝난(거절·해제·만료) 연결은 409 — 다시 끊었다는 알림이 가지 않게 (v3 검토 access-5)
 */
export function decideDelegation(actor: User, id: string, action: string, scope?: "view" | "claim") {
  tx(() => {
    expireOld();
    const d = get<Delegation>("SELECT * FROM delegations WHERE id = ?", id);
    if (!d) throw new AppError("요청을 찾지 못했어요.", 404);
    const isSenior = d.seniorId === actor.id;
    const isDelegate = d.delegateId === actor.id;
    // 두 사람이 아니면 있는지 없는지도 알려 주지 않는다
    if (!isSenior && !isDelegate) throw new AppError("요청을 찾지 못했어요.", 404);
    const now = demoNow().toISOString();
    if (action === "approve" || action === "reject") {
      // 허락·거절은 계약자 본인만 할 수 있다
      if (!isSenior) throw new AppError("본인만 허락하거나 거절할 수 있어요.", 403);
      if (d.status !== "pending") throw new AppError("이미 정해진 요청이에요.", 409);
      if (scope !== undefined && scope !== "view" && scope !== "claim") throw new AppError("권한 범위가 올바르지 않아요.");
      const status = action === "approve" ? "active" : "rejected";
      const granted = action === "approve" && scope ? scope : d.scope;
      run(
        "UPDATE delegations SET status = ?, scope = ?, decidedAt = ?, expiresAt = ? WHERE id = ?",
        status, granted, now, action === "approve" ? addDays(today(), 365) : null, id,
      );
      if (granted !== d.scope) audit(actor.id, d.seniorId, "delegation.scope", `${id} ${d.scope}→${granted}`);
      notify(
        d.delegateId, "delegation",
        // 거절이면 이름을 알리지 않는다 — 번호만 아는 낯선 사람에게 이름이 드러나지 않게.
        // 가린 번호도 넣지 않는다 — 알림에는 전화번호·계좌번호·링크를 넣지 않는다(6차 A14r 알림 문구 규칙). 어느 요청인지는 가족 화면에 가린 번호로 보인다
        action === "approve" ? `${actor.name} 님이 허락했어요` : "보낸 가족 연결 요청이 거절됐어요",
        action === "approve"
          ? granted === "claim" ? "이제 보험금 내역을 함께 보고 청구서 작성을 도울 수 있어요." : "이제 보험금 내역을 함께 볼 수 있어요."
          : "필요하면 직접 연락해 다시 요청해 주세요.",
        "/family",
      );
    } else if (action === "revoke") {
      if (d.status === "active") {
        run("UPDATE delegations SET status = 'revoked', decidedAt = ? WHERE id = ?", now, id);
        notify(
          isSenior ? d.delegateId : d.seniorId, "delegation", "가족 연결이 끊어졌어요",
          `${actor.name} 님이 가족 연결을 해제했어요.`, "/family",
        );
      } else if (d.status === "pending") {
        // 기다리는 요청은 요청한 가족이 취소한다. 어르신은 '거절'을 쓴다
        if (!isDelegate) throw new AppError("기다리는 요청은 '거절'을 눌러 주세요.", 409);
        run("UPDATE delegations SET status = 'revoked', decidedAt = ? WHERE id = ?", now, id);
        if (!d.seniorId.startsWith(UNREGISTERED)) {
          notify(d.seniorId, "delegation", `${actor.name} 님이 요청을 취소했어요`, "가족 연결 요청이 취소됐어요. 따로 하실 일은 없어요.", "/family");
        }
      } else {
        throw new AppError("이미 끝난 연결이에요.", 409);
      }
    } else {
      throw new AppError("알 수 없는 요청이에요.");
    }
    audit(actor.id, d.seniorId, `delegation.${action}`, id);
  });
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
  /**
   * 어르신 화면을 보던 쿠키가 남았는데 그 가족 연결이 끊겼거나 만료됐다 (그때 subject 는 me).
   * API(handler)는 403 과 함께 쿠키를 지우고, 화면(requireCtx)은 가족 화면으로 보낸다
   */
  actingExpired?: boolean;
}

/** 이 어르신에게 연결된(허락된) 가족들 */
export const helpersOf = (seniorId: string) =>
  all<Delegation>(`SELECT * FROM delegations WHERE seniorId = ? AND ${LIVE} ORDER BY rowid`, seniorId, today());

/**
 * 계약자의 자료를 찾았다고 적는다(조회 동의 뒤 찾기). 본체(claims/find.ts)가 users 표를 직접 고치던 것을 대신할 공개 함수 (6차 A16 계약) —
 * 호출부를 바꾸는 것은 본체 담당.
 */
export function markLinked(userId: string, at: string): void {
  run("UPDATE users SET linked = 1, lastSyncAt = ? WHERE id = ?", at, userId);
}
