/**
 * 구조화 로그 (6차 A16 · ENG-11). 한 사건 = JSON 한 줄(표준 출력, 오류는 표준 오류).
 *
 *   {"t":"2026-11-30T10:00:00.000Z","lvl":"info","ev":"req","reqId":"…","method":"POST","route":"/api/claims/[id]/send","status":200,"ms":41,"actor":"h:…"}
 *
 * 개인정보 원칙: 사람 번호는 hashId 로만(HMAC-SHA256 앞 12자리 — 소금은 LOG_SALT, 없으면 프로세스마다 새로), 경로의 번호 칸은 [id],
 * 물음표 뒤(검색어·표)와 본문은 적지 않는다. 이름·전화·금액·질병분류기호를 넣지 않는다.
 * 끄기: LOG_REQUESTS=off (요청 줄만 끈다 — 경고·오류 줄은 남는다). vitest 안에서는 setLogSink 로 받을 때만 쓴다.
 * 이 파일은 node 전용 모듈을 쓰지 않는다(proxy 에서도 쓴다). 사람 번호 가리기(hashId)는 obs/hash.ts.
 */

export type LogLevel = "info" | "warn" | "error";
export interface LogEvent {
  ev: string;
  lvl?: LogLevel;
  [key: string]: unknown;
}
type Sink = (line: string, event: LogEvent & { t: string; lvl: LogLevel }) => void;

const g = globalThis as unknown as { __claimIeumLogSink?: Sink | null };

/** 시험용: 로그 줄을 받는 곳을 바꾼다 (null 이면 원래대로) */
export function setLogSink(sink: Sink | null): void {
  g.__claimIeumLogSink = sink;
}

/** 요청 줄을 쓰는가 (LOG_REQUESTS=off 면 아니다) */
export function requestLogOn(env: Record<string, string | undefined> = process.env): boolean {
  const v = env.LOG_REQUESTS?.trim().toLowerCase();
  return !(v === "0" || v === "off" || v === "false" || v === "no");
}

/** 한 줄 쓴다. 쓰다가 실패해도 요청을 망치지 않는다 */
export function log(event: LogEvent): void {
  try {
    const rec = { t: new Date().toISOString(), lvl: event.lvl ?? "info", ...event } as LogEvent & { t: string; lvl: LogLevel };
    const line = JSON.stringify(rec);
    const sink = g.__claimIeumLogSink;
    if (sink) sink(line, rec);
    else if (!process.env.VITEST) (rec.lvl === "info" ? process.stdout : process.stderr).write(`${line}\n`);
  } catch {
    // 로그 때문에 요청이 실패하지 않게
  }
}

/** 요청 번호 (로그 줄을 잇는 데만 쓴다) */
export function newReqId(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 12);
}

/** 요청 번호 머리 이름 — proxy 가 만들어 요청에 붙이고, handler 가 로그에 적고 응답에도 싣는다 */
export const REQ_ID_HEADER = "x-request-id";

/** 바깥에서 온 요청 번호는 모양이 맞을 때만 쓴다 (로그에 아무 글이나 들어오지 않게) */
export function reqIdOf(h: Headers | null | undefined): string {
  const v = h?.get(REQ_ID_HEADER);
  return v && /^[A-Za-z0-9-]{6,64}$/.test(v) ? v : newReqId();
}
