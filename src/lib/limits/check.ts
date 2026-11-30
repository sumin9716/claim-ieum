/**
 * 요청 입구 검사 (6차 A13 · ENG-05·06): 같은 출처, 본문 형식(Content-Type), 본문 크기(밝힌 크기와 chunked 모두).
 * proxy(모든 요청)와 handler(청구이음 API)가 같은 함수를 쓴다. 순수 함수 — DB·node 전용 모듈 없음.
 */
import type { BodyKind, RouteRule } from "./routes";

export interface EntryProblem {
  status: 403 | 413 | 415;
  /** 화면에 보일 한국어 안내 */
  error: string;
  /** 로그에 남길 까닭 (사람 정보 없음) */
  reason: string;
}

export const CROSS_SITE_TEXT = "청구이음 화면에서만 할 수 있는 요청이에요.";
export const TOO_LARGE_TEXT = "보낸 내용이 너무 커요.";
export const BAD_TYPE_TEXT = "요청 형식이 올바르지 않아요.";

/**
 * 다른 사이트의 페이지가 보낸 요청인가 (src/app/api/demo/reset 의 규칙과 같다).
 *   - 브라우저가 붙이는 Sec-Fetch-Site 가 same-origin(또는 주소창에서 직접 연 none)이 아니면 거부
 *   - Origin 이 있으면 이 서버의 주소(X-Forwarded-Host 또는 Host)와 같아야 한다
 * Origin·Sec-Fetch-Site 를 붙이지 않는 서버 사이 요청(curl, 시험 스크립트, 'Authorization: Bearer' 를 쓰는 내부 호출)은 막지 않는다.
 */
export function sameOriginProblem(h: Headers): string | null {
  const site = h.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return `cross-site (${site})`;
  const origin = h.get("origin");
  if (origin) {
    const host = h.get("x-forwarded-host")?.split(",")[0].trim() || h.get("host");
    let originHost = "";
    try {
      originHost = new URL(origin).host;
    } catch {
      return "bad origin";
    }
    if (!host || originHost !== host) return "origin mismatch";
  }
  return null;
}

/** Content-Type 의 형식 이름만 (소문자, ; 뒤는 버린다). 없으면 "" */
export const mimeOf = (h: Headers): string => (h.get("content-type") ?? "").split(";")[0].trim().toLowerCase();

const KIND_MIME: Record<BodyKind, string> = { json: "application/json", multipart: "multipart/form-data" };

/** 밝힌 본문 크기. 밝히지 않았거나 숫자가 아니면 null */
export function declaredLength(h: Headers): number | null {
  const raw = h.get("content-length");
  if (raw === null || !/^\d{1,15}$/.test(raw.trim())) return null;
  return Number(raw.trim());
}

/** 본문이 있다고 밝힌 요청인가 (크기 > 0 또는 chunked) */
export const announcesBody = (h: Headers): boolean => (declaredLength(h) ?? 0) > 0 || h.has("transfer-encoding");

/**
 * 쓰기 요청의 입구 검사 — 본문을 읽기 전에 머리만 본다. 문제가 없으면 null.
 *   403 다른 사이트에서 온 요청
 *   415 받지 않는 형식(text/plain·폼 등 — 다른 사이트의 폼이 보낼 수 있는 형식), 또는 형식을 밝히지 않은 본문
 *   413 밝힌 크기가 한도를 넘음 (본문을 읽지 않는다)
 */
export function entryProblem(h: Headers, rule: RouteRule): EntryProblem | null {
  const cross = sameOriginProblem(h);
  if (cross) return { status: 403, error: CROSS_SITE_TEXT, reason: cross };
  const mime = mimeOf(h);
  if (mime) {
    if (!rule.body.kinds.some((k) => KIND_MIME[k] === mime)) return { status: 415, error: BAD_TYPE_TEXT, reason: `type ${mime.slice(0, 40)}` };
  } else if (announcesBody(h)) {
    return { status: 415, error: BAD_TYPE_TEXT, reason: "type missing" };
  }
  const n = declaredLength(h);
  if (n !== null && n > rule.body.max) return { status: 413, error: rule.body.tooLarge ?? TOO_LARGE_TEXT, reason: `declared ${n} > ${rule.body.max}` };
  return null;
}

/** 본문이 한도를 넘었다 */
export class BodyTooLarge extends Error {
  constructor(public readonly max: number) {
    super(`body over ${max} bytes`);
  }
}

/**
 * 본문을 한도까지만 읽는다. 크기를 밝히지 않은(chunked) 본문도 읽으면서 세다가 한도를 넘는 순간 멈추고(BodyTooLarge),
 * 남은 본문은 읽지 않는다 — 한도의 몇 배인 본문도 메모리에 올라가지 않는다.
 */
export async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!body) return new Uint8Array(new ArrayBuffer(0));
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new BodyTooLarge(max);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(new ArrayBuffer(size));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** 본문을 끝까지 세기만 한다(버리면서). 한도를 넘는 순간 멈춘다 — proxy 가 chunked 본문을 검사할 때 */
export async function countCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<number> {
  if (!body) return 0;
  const reader = body.getReader();
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return size;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new BodyTooLarge(max);
    }
  }
}
