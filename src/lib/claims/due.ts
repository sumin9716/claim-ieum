/**
 * '때가 된 일' 한곳 (6차 A04 · A14r) — settleDueClaims(now).
 *
 * 시간이 지나야 일어나는 일을 누군가 화면을 열 때만 계산하던 것(엔지니어링 검토 ENG-08 — 지급 완료 뒤 아무도 화면을 열지 않으면
 * 본인도 가족도 지급 알림을 받지 못했다)을 한 함수로 모은다. 서버 안 30초 주기(src/instrumentation.ts)와 POST /api/internal/tick 이 부르고,
 * 화면 조회(claimsOf)는 같은 일 가운데 그 사람의 청구 몫(claim.settleClaimsFor)을 부른다.
 *
 *   ① 판독 중에 멈춘 올리기(리스가 끝남)를 '다시 올려 주세요'로 끝낸다 (upload.recoverStaleUploads)
 *   ② 사람마다 보낸 청구: 멈춘 보내기 되살핌 · 끊긴 서류 검토 다시 시작 · 지급 알림 · 담당자 확인 알림 (claim.settleClaimsFor)
 *   ③ 청구 기한 알림: 기한 30·14·7일 전에 한 번씩(모의 규칙), 본인과 연결된 가족에게. 같은 날 걸린 건은 한 알림으로
 *   ④ 준비된 청구서를 3일 동안 보내지 않으면 다시 알림: 하루 한 번까지, 3일마다, 세 번까지(모의 규칙). 본인과 준비한 가족에게
 * 알림은 '한 번만' 기록(ci_notices INSERT … ON CONFLICT DO NOTHING, paidNotified 조건부 UPDATE)이 1행일 때만 보낸다 —
 * 같은 순간 두 프로세스가 불러도, 같은 날 여러 번 불러도 알림은 한 번이다.
 *
 * 시각: 경과 시간(지급 60초·리스)은 실제 시각 now 로, 날짜로 세는 것(기한·미전송 일수)은 시연 날짜 today(now)(DEMO_TODAY 가 있으면 그 날)로 잰다.
 */
import { AppError, activeDelegation, expireDelegations, getUser, helpersOf } from "../core";
import { kstDate, today, tx } from "../db";
import { addDays, daysBetween } from "../dates";
import { koDate, rangeIs } from "../format";
import { settleClaimsFor } from "./claim";
import { loadBoard } from "./board";
import { noticeName, notify } from "./notice";
import { draftClaimsAll, noticeDays, recordNotice, usersWithCases, usersWithDueClaims } from "./store";
import { recoverStaleUploads } from "./upload";
import { isSuspect, viewsOf, type CaseView } from "./view";

/** 청구 기한 알림을 보내는 남은 날 (모의 규칙 — 큰 것부터) */
export const DEADLINE_NOTICE_DAYS = [30, 14, 7] as const;
/** 준비된 청구서를 다시 알리기까지 보내지 않은 날, 다시 알리는 간격, 최대 횟수 (모의 규칙) */
export const UNSENT_REMIND_AFTER_DAYS = 3;
export const UNSENT_REMIND_EVERY_DAYS = 3;
export const UNSENT_REMIND_MAX = 3;

export interface SettleResult {
  /** 이번에 지급 알림을 보낸 청구서 수 */
  paid: number;
  /** 이번에 보낸 알림 수 (본인·가족 모두) */
  notified: number;
  /** 이번에 이 프로세스가 다시 시작한 서류 검토 수 (리스가 끝났거나 줄에서 사라진 것) */
  resumed: number;
}

/**
 * 때가 된 일을 모두 한다. now: 기준 실제 시각(ISO, 생략하면 지금). 몇 번 불러도 같은 알림을 두 번 보내지 않는다.
 * 서류 검토는 이 프로세스의 작업 줄에 세우기만 하고 기다리지 않는다(끝나면 그 작업이 알린다).
 */
export function settleDueClaims(now?: string): SettleResult {
  const at = now === undefined ? new Date() : new Date(now);
  if (Number.isNaN(at.getTime())) throw new AppError("시각이 올바르지 않아요.");
  const out: SettleResult = { paid: 0, notified: 0, resumed: 0 };
  // ⓪ 허락 기한이 지난 가족 연결 정리(조회는 이미 기한으로 거른다 — 행만 정리)
  expireDelegations(today(at));
  // ① 멈춘 올리기
  recoverStaleUploads(at);
  // ② 보낸 청구
  for (const userId of usersWithDueClaims()) {
    const user = getUser(userId);
    if (!user) continue;
    const r = settleClaimsFor(user, at);
    out.paid += r.paid;
    out.notified += r.notified;
    out.resumed += r.resumed;
  }
  // ③ 기한 · ④ 미전송
  const day = today(at);
  out.notified += deadlineNotices(day);
  out.notified += unsentReminders(day);
  return out;
}

// ───────────────────────── ③ 청구 기한 ─────────────────────────

/** 남은 날에 맞는 알림 단계 (30·14·7). 알릴 때가 아니면(30일보다 많이 남았거나 지났으면) null */
function stepOf(left: number): number | null {
  if (left < 0) return null;
  let step: number | null = null;
  for (const d of DEADLINE_NOTICE_DAYS) if (left <= d) step = d;
  return step;
}

const leftText = (left: number) => (left === 0 ? "오늘이 청구 기한인 진료가 있어요" : `청구 기한이 ${left}일 남은 진료가 있어요`);

function deadlineNotices(day: string): number {
  let sent = 0;
  for (const userId of usersWithCases()) {
    const user = getUser(userId);
    if (!user) continue;
    // 청구할 수 있는 건과, 청구서에 담겨 본인의 보내기를 기다리는 건 (요약의 '기한 임박'과 같은 범위).
    // 같은 진료로 보이는 짝 가운데 받을 돈에 세지 않는 쪽(중복 의심 — anomaly.inTotal false)은 뺀다 — 원래 건의 알림 하나면 된다 (6차 검증 ADV-03)
    const views = viewsOf(loadBoard(user)).filter((v) => (v.open || v.stage === "drafted") && !isSuspect(v));
    const due = views
      .map((v) => ({ v, left: daysBetween(day, v.deadline) }))
      .map((x) => ({ ...x, step: stepOf(x.left) }))
      .filter((x): x is { v: CaseView; left: number; step: number } => x.step !== null);
    if (!due.length) continue;
    sent += tx(() => {
      // 이 단계를 아직 알리지 않은 건만 (늦게 찾아 처음부터 14일 남았으면 30일 단계는 건너뛴다)
      const fresh = due.filter((x) => recordNotice(`deadline:${x.v.id}:${x.step}`, user.id, "deadline", x.v.id, day));
      if (!fresh.length) return 0;
      fresh.sort((a, b) => a.left - b.left || a.v.deadline.localeCompare(b.v.deadline));
      const first = fresh[0];
      const n = fresh.length;
      const drafted = fresh.filter((x) => x.v.stage === "drafted").length;
      // 병원 이름은 등록 기관의 것만 — 사람이 고친(등록 기관에 풀리지 않은) 이름은 '등록되지 않은 병원'과 날짜로 (6차 검증 ADV-01)
      const what = `${noticeName(first.v)} ${koDate(first.v.date)} 진료${n > 1 ? ` 등 ${n}건` : ""}의 청구 기한이 ${koDate(first.v.deadline)}까지예요.`;
      const todo = drafted === n
        ? "보내기를 기다리는 청구서에 담긴 진료예요 — 청구이음을 열어 청구서를 보내 주세요."
        : drafted > 0
          ? `그중 ${drafted}건은 보내기를 기다리는 청구서에 담겨 있어요. 청구이음을 열어 청구서를 보내고, 남은 진료도 청구해 주세요.`
          : "청구이음을 열어 '받을 돈'에서 청구해 주세요.";
      const tail = " 기한이 지나면 청구할 수 없어요. (알림 시점 30·14·7일 전은 모의 규칙이에요)";
      notify(user.id, "deadline", leftText(first.left), `${what} ${todo}${tail}`, drafted === n ? "/claims" : "/gaps");
      let k = 1;
      for (const h of helpersOf(user.id)) {
        const help = h.scope === "claim" ? "청구서 준비를 도와드릴 수 있어요. 마지막 보내기는 본인이 해요." : "본인께 한 번 알려 드려 주세요.";
        notify(
          h.delegateId, "deadline", `${user.name} 님의 진료 청구 기한이 ${first.left === 0 ? "오늘까지예요" : `${first.left}일 남았어요`}`,
          `${what} ${help}${tail}`, "/family",
        );
        k++;
      }
      return k;
    });
  }
  return sent;
}

// ───────────────────────── ④ 준비된 청구서를 보내지 않음 ─────────────────────────

function unsentReminders(day: string): number {
  let sent = 0;
  for (const r of draftClaimsAll()) {
    const created = kstDate(new Date(r.createdAt));
    const waited = daysBetween(created, day);
    if (waited < UNSENT_REMIND_AFTER_DAYS) continue;
    const before = noticeDays("remind", r.id);
    if (before.length >= UNSENT_REMIND_MAX) continue;
    const last = before[before.length - 1];
    if (last && daysBetween(last, day) < UNSENT_REMIND_EVERY_DAYS) continue;
    const user = getUser(r.userId);
    if (!user) continue;
    sent += tx(() => {
      // 같은 날 두 번 불러도(두 프로세스여도) 하루 한 번
      if (!recordNotice(`remind:${r.id}:${day}`, user.id, "remind", r.id, day)) return 0;
      const drafter = r.draftedBy !== user.id ? getUser(r.draftedBy) : null;
      const what = `${drafter ? `${drafter.name} 님이 준비한` : "준비해 두신"} 청구서(${r.caseIds.length}건, 예상 금액은 ${rangeIs(r.estLow, r.estHigh)})`;
      const nth = before.length + 1;
      const rule = `(다시 알림은 ${UNSENT_REMIND_EVERY_DAYS}일마다 ${UNSENT_REMIND_MAX}번까지 — 모의 규칙, 이번이 ${nth}번째)`;
      notify(
        user.id, "remind", "준비해 둔 청구서를 아직 보내지 않았어요",
        `${what}가 ${waited}일째 보내기를 기다려요. 청구이음을 열어 '청구서'에서 내용을 확인하고 보내기를 눌러 주세요. 보내지 않으려면 지워도 돼요. ${rule}`,
        "/claims",
      );
      let k = 1;
      // 준비한 가족이 아직 연결돼 있으면 그 가족에게도 — 마지막 보내기는 본인만 할 수 있다
      if (drafter && activeDelegation(user.id, drafter.id)) {
        notify(
          drafter.id, "remind", `${user.name} 님이 청구서를 아직 보내지 않았어요`,
          `준비해 드린 청구서(${r.caseIds.length}건)가 ${waited}일째 보내기를 기다려요. 마지막 보내기는 본인만 할 수 있어요 — 한 번 여쭤 봐 주세요. ${rule}`,
          "/family",
        );
        k++;
      }
      return k;
    });
  }
  return sent;
}

/** 시험·점검용: 기한 알림이 걸릴 날 (그 건의 기한에서 단계만큼 앞선 날들) */
export const deadlineNoticeDays = (deadline: string): string[] => DEADLINE_NOTICE_DAYS.map((d) => addDays(deadline, -d));
