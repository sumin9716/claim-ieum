"use client";

/**
 * 가족 연결이 끊겨 '어르신 화면'이 닫혔다는 응답(403 actingEnded)이면 가족 화면으로 옮긴다.
 * 서버는 이미 그 쿠키를 지웠다 — 열어 둔 어르신 화면에서 계속 누르면 같은 오류만 되풀이되므로 화면을 바꾼다.
 */
function leaveIfActingEnded(res: Response, json: unknown) {
  if (res.status === 403 && (json as { actingEnded?: boolean }).actingEnded) window.location.assign("/family?acting=ended");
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
    throw new Error((json as { error?: string }).error ?? "잠시 문제가 생겼어요.");
  }
  return json as T;
}

/** 파일을 올리는 요청 (multipart/form-data). 오류 문구는 api() 와 같은 방식으로 꺼낸다 */
export async function apiForm<T = unknown>(path: string, form: FormData): Promise<T> {
  const res = await fetch(path, { method: "POST", body: form });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) leaveIfActingEnded(res, json);
  if (!res.ok) throw new Error((json as { error?: string }).error ?? "잠시 문제가 생겼어요.");
  return json as T;
}

/** 브라우저 음성 합성으로 글을 읽어 준다. 지원하지 않는 브라우저에서는 false. */
export function speak(text: string): boolean {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return false;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "ko-KR";
  u.rate = 0.9;
  window.speechSynthesis.speak(u);
  return true;
}
