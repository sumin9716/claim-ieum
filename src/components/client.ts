"use client";

import { spokenText } from "./speech";

/**
 * 가족 연결이 끊겨 '어르신 화면'이 닫혔다는 응답(403 actingEnded)이면 가족 화면으로 옮긴다.
 * 서버는 이미 그 쿠키를 지웠다 — 열어 둔 어르신 화면에서 계속 누르면 같은 오류만 되풀이되므로 화면을 바꾼다.
 */
function leaveIfActingEnded(res: Response, json: unknown) {
  if (res.status === 403 && (json as { actingEnded?: boolean }).actingEnded) window.location.assign("/family?acting=ended");
}

/**
 * 요청이 거절됐을 때의 오류. 글(message)은 서버가 준 한국어 그대로다.
 * retryAfter: 요청이 너무 잦아(429) 또는 붐벼서(503) 잠시 뒤에 다시 하라는 초 — 화면은 그동안 단추를 막는다 (6차 A13 계약)
 */
export class ApiError extends Error {
  /**
   * body: 응답 본문 전체 (6차 A12 — 409 의 conflictClaimId 처럼 error 와 함께 오는 값을 화면이 쓰게). 본문이 없으면 {}
   */
  constructor(message: string, readonly status: number, readonly retryAfter: number | null, readonly body: Record<string, unknown> = {}) {
    super(message);
    this.name = "ApiError";
  }
}

function errorOf(res: Response, json: unknown): ApiError {
  const body = json as { error?: string; retryAfter?: number };
  const ra = Number(body.retryAfter ?? res.headers.get("retry-after") ?? NaN);
  const msg = body.error ?? (res.status === 429 ? "요청이 잠깐 많았어요. 잠시 뒤에 다시 해 주세요." : "잠시 문제가 생겼어요.");
  const all = json && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : {};
  return new ApiError(msg, res.status, Number.isFinite(ra) && ra > 0 ? Math.ceil(ra) : res.status === 429 ? 10 : null, all);
}

export async function api<T = unknown>(path: string, method = "GET", data?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: data ? { "Content-Type": "application/json" } : undefined,
    body: data ? JSON.stringify(data) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    leaveIfActingEnded(res, json);
    throw errorOf(res, json);
  }
  return json as T;
}

/** 파일을 올리는 요청 (multipart/form-data). 오류 문구는 api() 와 같은 방식으로 꺼낸다 */
export async function apiForm<T = unknown>(path: string, form: FormData): Promise<T> {
  const res = await fetch(path, { method: "POST", body: form });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) leaveIfActingEnded(res, json);
  if (!res.ok) throw errorOf(res, json);
  return json as T;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 서류 사진 올리기 (6차 A05 계약): 'Prefer: respond-async' 로 올리면 판독을 기다리지 않고 202 { ticket, docId, queued } 가 온다 —
 * 그 표로 GET /api/docs/progress 를 물어 phase 'done' 의 result(UploadResult)를 받는다.
 * 판독 전에 알 수 있는 거절(같은 사진 200 · 400 · 413 · 429 '한 사람 3장' · 503 대기열 가득)은 바로 온다 — 200 이면 그것이 결과다.
 */
export async function uploadDoc<T = unknown>(form: FormData, opts: { pollMs?: number; timeoutMs?: number } = {}): Promise<T> {
  const res = await fetch("/api/docs", { method: "POST", body: form, headers: { Prefer: "respond-async" } });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    leaveIfActingEnded(res, json);
    throw errorOf(res, json);
  }
  if (res.status !== 202) return json as T;
  const ticket = String((json as { ticket?: string }).ticket ?? "");
  const until = Date.now() + (opts.timeoutMs ?? 180_000);
  for (;;) {
    await sleep(opts.pollMs ?? 700);
    const r = await fetch(`/api/docs/progress?ticket=${encodeURIComponent(ticket)}`);
    const j = (await r.json().catch(() => ({}))) as { progress?: { phase: string; result: unknown } | null };
    if (!r.ok) throw errorOf(r, j);
    if (!j.progress) throw new ApiError("올린 서류를 찾지 못했어요. 화면을 새로 고쳐 서류 목록을 확인해 주세요.", 404, null);
    if (j.progress.phase === "done" && j.progress.result) return j.progress.result as T;
    if (Date.now() > until) throw new ApiError("서류를 읽는 데 오래 걸리고 있어요. 잠시 뒤 화면을 새로 고쳐 서류 목록을 확인해 주세요.", 504, null);
  }
}

/** 브라우저 음성 합성으로 글을 읽어 준다. 지원하지 않는 브라우저에서는 false. 금액·남은 날은 말로 다듬어 읽는다 (6차 A03) */
export function speak(text: string): boolean {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return false;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(spokenText(text));
  u.lang = "ko-KR";
  u.rate = 0.9;
  window.speechSynthesis.speak(u);
  return true;
}
