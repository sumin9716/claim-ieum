/**
 * 서류 판독의 문(gate) — 동시에 읽는 사진 수를 제한한다 (v3 2차 검토 R2-16).
 *
 * OCR(전처리 + Tesseract)은 사진 한 장에 CPU 를 몇 초씩 쓴다. 여러 사람이(또는 한 사람이 여러 장을) 한꺼번에 올리면
 * 서버 전체가 느려지고 다른 화면의 응답까지 늦어진다. 그래서 동시에 읽는 사진은 READ_CONCURRENCY 장까지만 두고,
 * 나머지는 온 순서대로 기다리게 한다. 기다리는 사진이 READ_QUEUE_MAX 장을 넘으면 더 받지 않고 '잠시 뒤 다시'를 알린다.
 * 두 수는 이 시연 서버(한 프로세스)에 맞춘 모의 한도다 — 실제 서비스라면 판독 서버의 수와 처리량으로 정한다.
 *
 * 화면은 올리기 요청에 표(ticket)를 함께 보내고, 그 표로 readProgress 를 물어 '차례를 기다려요'(앞에 몇 장) ·
 * '서류를 읽고 있어요'를 보여 줄 수 있다. 표는 올린 사람(지금 보고 있는 가입자)의 것만 보인다.
 * 상태는 이 프로세스의 메모리에만 있다(개발 서버가 모듈을 다시 읽어도 같은 문을 쓰도록 globalThis 에 둔다).
 *
 * (6차 A05 · ENG-02) 한 사람이 동시에 기다릴 수 있는 장수는 MAX_PER_PERSON(3장, 모의 규칙) — 한 사람이 23장을 한꺼번에 올려 대기열을 다 차지하자
 * 다른 사람의 한 장이 503 을 받았다. 상한은 DB 의 '읽는 중인 올린 사진' 수로 센다(store.inflightUploads — 여러 프로세스여도 같은 수).
 * 올리기를 받을 때(판독 전) 대기열이 가득 찼는지 먼저 보고(gateFull), 받은 사진은 대기열 한도와 상관없이 차례를 기다린다(admitted).
 */
import { AppError } from "../core";

/** 동시에 읽는 사진 수 (모의 한도) */
export const READ_CONCURRENCY = 2;
/** 기다릴 수 있는 사진 수. 넘으면 503 (모의 한도) */
export const READ_QUEUE_MAX = 20;
/** 한 사람이 동시에 기다릴 수 있는(받았지만 아직 결과가 없는) 사진 수. 넘으면 429 (모의 규칙 — 6차 A05) */
export const MAX_PER_PERSON = 3;
/** 끝난 표를 얼마나 남겨 두나 (화면이 마지막 상태를 한 번 더 물을 수 있게) */
const DONE_KEEP_MS = 60_000;

export type ReadPhase = "waiting" | "reading" | "done";

export interface ReadProgress {
  phase: ReadPhase;
  /** 기다리는 중이면 내 앞에 기다리는 사진 수 (0 이면 다음 차례). 그 밖에는 0 */
  ahead: number;
  /** 화면에 그대로 쓸 수 있는 말 */
  label: string;
}

interface Waiter {
  ticket: string | null;
  start: () => void;
}
interface TicketState {
  subjectId: string;
  phase: ReadPhase;
  at: number;
  /** (6차 A05) 이 표로 올린 서류와, 판독이 끝난 뒤의 붙인 결과(upload.ts 가 적는다 — 진행표가 결과를 돌려줄 때 쓴다) */
  docId?: string;
  outcome?: unknown;
  /** (6차 A09) 판독 전에 사진만 보고 낸 안내(@/lib/ocr precheckPhoto 의 advice) — 기다리는 동안 화면이 보여 준다 */
  advice?: string[];
}
interface GateState {
  active: number;
  queue: Waiter[];
  tickets: Map<string, TicketState>;
  /** 시험용: 지금까지 동시에 읽은 최대 수 */
  peak: number;
}

const g = globalThis as unknown as { __claimIeumReadGate?: GateState };
const state = (): GateState => (g.__claimIeumReadGate ??= { active: 0, queue: [], tickets: new Map(), peak: 0 });

/** 표의 모양: 화면이 만든 무작위 문자열 (8~64자의 영문·숫자·-·_) */
const TICKET = /^[A-Za-z0-9_-]{8,64}$/;
export const validTicket = (t: unknown): t is string => typeof t === "string" && TICKET.test(t);

function setPhase(ticket: string | null, subjectId: string, phase: ReadPhase) {
  if (!ticket) return;
  const s = state();
  const before = s.tickets.get(ticket);
  // 같은 사람이 같은 표로 올린 서류의 기록(docId·결과)은 이어 둔다 (끝난 뒤 결과를 다시 적는 것은 noteTicket 의 일)
  const keep = before && before.subjectId === subjectId
    ? { docId: before.docId, outcome: phase === "done" ? before.outcome : undefined, advice: before.advice }
    : {};
  s.tickets.set(ticket, { subjectId, phase, at: Date.now(), ...keep });
  // 오래된 끝난 표는 치운다
  if (s.tickets.size > 200) {
    const now = Date.now();
    for (const [k, v] of s.tickets) if (v.phase === "done" && now - v.at > DONE_KEEP_MS) s.tickets.delete(k);
  }
}

/**
 * 문을 지나 fn 을 부른다: 빈자리가 있으면 바로, 없으면 차례가 올 때까지 기다린다. fn 이 끝나면(실패해도) 자리를 넘긴다.
 * 기다리는 사진이 이미 READ_QUEUE_MAX 장이면 기다리지 않고 503 을 던진다.
 * subjectId 는 표를 볼 수 있는 가입자, ticket 은 화면이 보낸 표(없으면 null — 문은 똑같이 지난다).
 */
export async function withReadSlot<T>(subjectId: string, ticket: string | null, fn: () => Promise<T>, opts: { admitted?: boolean } = {}): Promise<T> {
  const s = state();
  const t = validTicket(ticket) ? ticket : null;
  if (s.active >= READ_CONCURRENCY) {
    // 이미 받은 사진(admitted — 받을 때 gateFull 로 보았다)은 한도와 상관없이 차례를 기다린다
    if (!opts.admitted && s.queue.length >= READ_QUEUE_MAX) {
      throw new AppError(QUEUE_FULL, 503);
    }
    setPhase(t, subjectId, "waiting");
    await new Promise<void>((resolve) => s.queue.push({ ticket: t, start: resolve }));
    // 자리는 넘겨준 쪽이 이미 세어 두었다 (release 참고)
  } else {
    s.active++;
  }
  s.peak = Math.max(s.peak, s.active);
  setPhase(t, subjectId, "reading");
  try {
    return await fn();
  } finally {
    setPhase(t, subjectId, "done");
    release();
  }
}

const QUEUE_FULL = "지금 읽을 서류가 많이 밀려 있어요. 잠시 뒤에 다시 올려 주세요.";

/** 지금 받으면 대기열 한도를 넘는가 — 넘으면 503 (받기 전에, 판독 전에 묻는다) */
export function assertGateOpen(): void {
  const s = state();
  if (s.active >= READ_CONCURRENCY && s.queue.length >= READ_QUEUE_MAX) throw new AppError(QUEUE_FULL, 503);
}

/** 지금 받으면 내 앞에 기다리는 사진 수 (빈자리가 있으면 0) */
export function queuedAhead(): number {
  const s = state();
  return s.active >= READ_CONCURRENCY ? s.queue.length : 0;
}

/** (6차 A05) 표에 올린 서류를 적어 둔다 — 받자마자 '차례를 기다려요'로 */
export function openTicket(ticket: string | null, subjectId: string, docId: string): void {
  if (!ticket || !validTicket(ticket)) return;
  setPhase(ticket, subjectId, "waiting");
  const t = state().tickets.get(ticket)!;
  t.docId = docId;
  t.outcome = undefined;
  t.advice = undefined;
}

/** (6차 A09) 표에 판독 전 사진 안내를 적는다 (빈 배열이면 '그대로 읽어 봐요') — 끝난 뒤에도 남겨 결과와 함께 보일 수 있게 한다 */
export function noteAdvice(ticket: string | null, subjectId: string, advice: readonly string[]): void {
  if (!ticket || !validTicket(ticket)) return;
  const t = state().tickets.get(ticket);
  if (!t || t.subjectId !== subjectId) return;
  t.advice = [...advice];
}

/** (6차 A05) 판독이 끝난 표에 결과를 적는다 (upload.ts 가 정한 모양) */
export function noteTicket(ticket: string | null, subjectId: string, outcome: unknown): void {
  if (!ticket || !validTicket(ticket)) return;
  const t = state().tickets.get(ticket);
  if (!t || t.subjectId !== subjectId) return;
  t.phase = "done";
  t.at = Date.now();
  t.outcome = outcome;
}

/** (6차 A05) 표의 서류와 결과 (지금 보고 있는 가입자의 표만) */
export function ticketInfo(subjectId: string, ticket: string): { phase: ReadPhase; docId: string | null; outcome: unknown; advice: string[] } | null {
  if (!validTicket(ticket)) return null;
  const t = state().tickets.get(ticket);
  if (!t || t.subjectId !== subjectId) return null;
  return { phase: t.phase, docId: t.docId ?? null, outcome: t.outcome, advice: t.advice ?? [] };
}

/** 자리 하나를 다음 기다리는 사진에 넘긴다 (없으면 자리를 비운다) */
function release() {
  const s = state();
  const next = s.queue.shift();
  if (next) next.start(); // active 수는 그대로 — 나간 자리에 다음 사진이 들어간다
  else s.active = Math.max(0, s.active - 1);
}

/** 화면이 보낸 표의 진행 상황. 모르는 표이거나 다른 가입자의 표면 null */
export function readProgress(subjectId: string, ticket: string): ReadProgress | null {
  if (!validTicket(ticket)) return null;
  const s = state();
  const t = s.tickets.get(ticket);
  if (!t || t.subjectId !== subjectId) return null;
  if (t.phase === "waiting") {
    const ahead = Math.max(0, s.queue.findIndex((w) => w.ticket === ticket));
    return { phase: "waiting", ahead, label: ahead > 0 ? `차례를 기다려요 (앞에 ${ahead}장)` : "차례를 기다려요 (다음 차례예요)" };
  }
  if (t.phase === "reading") return { phase: "reading", ahead: 0, label: "서류를 읽고 있어요" };
  return { phase: "done", ahead: 0, label: "다 읽었어요" };
}

/** 지금 문의 상태 (시험·점검용) */
export function readGateStats(): { active: number; waiting: number; peak: number } {
  const s = state();
  return { active: s.active, waiting: s.queue.length, peak: s.peak };
}

/** 시험용: 최대 동시 판독 수 기록을 지운다 */
export function resetReadGatePeak(): void {
  state().peak = state().active;
}
