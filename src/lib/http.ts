import { NextRequest, NextResponse } from "next/server";
import { ACTING, getCtx } from "./session";
import { AppError, type Ctx } from "./core";
import { BodyTooLarge, BAD_TYPE_TEXT, entryProblem, mimeOf, readCapped, TOO_LARGE_TEXT } from "./limits/check";
import { rateFor } from "./limits/config";
import { takeToken } from "./limits/rate";
import { isWrite, ruleFor, type RouteRule } from "./limits/routes";
import { hashId } from "./obs/hash";
import { log, reqIdOf, requestLogOn, REQ_ID_HEADER } from "./obs/log";
import { recordRequest } from "./obs/metrics";
import { syncSoon } from "./search";

/**
 * 청구이음 API 의 응답에는 건·서류·청구서 같은 개인 자료(이름·금액·질병분류기호)가 실린다.
 * 서류 이미지 응답과 같은 정책으로, 어디에도(브라우저·중간 프록시) 저장하지 않게 한다 (v3 검토 access-11).
 */
const NO_STORE = "private, no-store";

function json(data: unknown, status = 200): NextResponse {
  const res = NextResponse.json(data, { status });
  res.headers.set("Cache-Control", NO_STORE);
  return res;
}

/** 요청 수 제한에 걸렸을 때의 안내 (어르신이 읽을 말) */
export function tooManyText(sec: number): string {
  return sec <= 60 ? `너무 빨리 여러 번 했어요. ${sec}초쯤 뒤에 다시 해 주세요.` : `너무 빨리 여러 번 했어요. ${Math.ceil(sec / 60)}분쯤 뒤에 다시 해 주세요.`;
}

/** 입구에서 막았다 — 로그에 까닭을 남기고 바로 돌려준다 */
class Rejected extends Error {
  constructor(public readonly res: NextResponse, public readonly reason: string) {
    super(reason);
  }
}

/**
 * 쓰기 요청의 입구 (6차 A13): 같은 출처·형식·크기를 본문을 읽기 전에 보고, JSON 본문은 한도까지만 받아 둔 새 요청으로 바꾼다.
 * 사진처럼 route 가 직접 세며 읽는 본문(rule.body.selfCount)은 건드리지 않는다(밝힌 크기만 본다).
 */
async function guardEntry(req: Request, rule: RouteRule): Promise<Request> {
  const p = entryProblem(req.headers, rule);
  if (p) throw new Rejected(json({ error: p.error }, p.status), `${p.status} ${p.reason}`);
  if (rule.body.selfCount || !req.body) return req;
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = await readCapped(req.body, rule.body.max);
  } catch (e) {
    if (e instanceof BodyTooLarge) throw new Rejected(json({ error: rule.body.tooLarge ?? TOO_LARGE_TEXT }, 413), `413 body over ${rule.body.max}`);
    throw new Rejected(json({ error: BAD_TYPE_TEXT }, 400), "400 body unreadable");
  }
  // 형식을 밝히지 않은 본문은 받지 않는다 (밝힌 크기 없이 보낸 본문 — 머리만으로는 몰랐던 것)
  if (bytes.byteLength > 0 && !mimeOf(req.headers)) throw new Rejected(json({ error: BAD_TYPE_TEXT }, 415), "415 type missing");
  const headers = new Headers(req.headers);
  headers.delete("content-length");
  headers.delete("transfer-encoding");
  return new NextRequest(req.url, { method: req.method, headers, body: bytes.byteLength ? bytes : null });
}

/**
 * 로그인 확인과 오류 변환을 한곳에서 처리하는 API 핸들러 래퍼.
 * 6차 A13·A16 — 경로 표(src/lib/limits/routes.ts) 하나를 보고 이 한 곳에서:
 *   ① 쓰기 요청의 입구 검사: 다른 사이트 403 · 받지 않는 형식 415 · 본문 한도(JSON 64KB, chunked 도 세며 읽다가 넘는 순간) 413
 *   ② 로그인(401)·끊긴 가족 연결(403)
 *   ③ 요청 수 제한(사람마다 DB 토큰 통, RATE_LIMIT_* 로 조정) 429 + Retry-After
 *   ④ 요청 로그 한 줄(reqId·method·route·status·ms, 사람은 해시)과 지표
 * route 파일은 바꾸지 않는다.
 */
export function handler<A extends unknown[]>(fn: (ctx: Ctx, ...args: A) => Promise<unknown> | unknown) {
  return async (...args: A) => {
    const started = performance.now();
    const req = args[0] instanceof Request ? (args[0] as Request) : null;
    const method = req?.method ?? "GET";
    const rule = ruleFor(req ? new URL(req.url).pathname : "");
    const reqId = reqIdOf(req?.headers);
    let ctx: Ctx | null = null;
    let reason: string | undefined;
    let res: NextResponse;
    try {
      if (req && isWrite(method)) (args as unknown[])[0] = await guardEntry(req, rule);
      ctx = await getCtx();
      if (!ctx) {
        res = json({ error: "먼저 들어와 주세요." }, 401);
      } else if (ctx.actingExpired) {
        // 가족 연결이 끊긴 뒤 남은 '어르신 화면' 쿠키: 조용히 내 계정으로 바꿔 처리하지 않는다 (v3 검토 access-2).
        // 쿠키를 지워, 다시 시도하면 내 화면으로 처리된다
        res = json({ error: "가족 연결이 끊어져서 그분 화면을 더 볼 수 없어요. 내 화면으로 돌아갈게요.", actingEnded: true }, 403);
        res.cookies.delete(ACTING);
      } else {
        const cfg = rule.rate && rule.rate.methods.includes(method) ? rateFor(rule.rate.key) : null;
        const verdict = cfg && rule.rate ? takeToken(rule.rate.key, ctx.me.id, cfg) : { ok: true as const };
        if (!verdict.ok) {
          reason = `429 rate ${rule.rate!.key}`;
          res = json({ error: tooManyText(verdict.retryAfterSec), retryAfter: verdict.retryAfterSec }, 429);
          res.headers.set("Retry-After", String(verdict.retryAfterSec));
        } else {
          res = json((await fn(ctx, ...args)) ?? { ok: true });
          // 쓰기가 끝났으면 그 사람의 검색 색인을 맞춰 달라고 알린다 (STACK-SPEC §7 — 기다리지 않음, SEARCH_API_URL 이 없으면 아무 일도 안 함)
          if (isWrite(method) && res.status < 400) syncSoon(ctx.subject.id);
        }
      }
    } catch (e) {
      if (e instanceof Rejected) {
        res = e.res;
        reason = e.reason;
      } else if (e instanceof AppError) {
        res = json({ ...e.extra, error: e.message }, e.status);
      } else {
        console.error(e);
        reason = e instanceof Error ? e.name : "error";
        res = json({ error: "잠시 문제가 생겼어요. 다시 해 주세요." }, 500);
      }
    }
    const ms = Math.round(performance.now() - started);
    res.headers.set(REQ_ID_HEADER, reqId);
    recordRequest(res.status, ms, reason);
    if (requestLogOn() || res.status >= 500) {
      log({
        ev: "req", lvl: res.status >= 500 ? "error" : "info", reqId, method, route: rule.name, status: res.status, ms,
        ...(ctx ? { actor: hashId(ctx.me.id) } : {}),
        ...(ctx && ctx.subject.id !== ctx.me.id ? { subject: hashId(ctx.subject.id) } : {}),
        ...(reason ? { reason } : {}),
      });
    }
    return res;
  };
}

/**
 * 요청 본문(JSON 객체). JSON 이 아니거나, 객체가 아니면(null·배열·숫자·글자) 400.
 * 받는 쪽이 바로 구조 분해하므로 null 이 그대로 넘어가면 500 이 났다 (v3 검토 flow-11).
 * 크기 한도는 handler 가 먼저 지킨다(받아 둔 본문을 읽는다).
 */
export async function body<T>(req: Request): Promise<T> {
  let v: unknown;
  try {
    v = await req.json();
  } catch {
    throw new AppError("요청 형식이 올바르지 않아요.");
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw new AppError("요청 형식이 올바르지 않아요.");
  return v as T;
}

/**
 * handler 를 쓰지 않는 API(가상 기관·로그인 등)의 요청 로그 한 줄 (6차 A16). 사람 번호는 해시로.
 * 입구 검사(같은 출처·형식·크기)는 src/proxy.ts 가 이 API 들 앞에서 한다.
 */
export function logRequest(req: Request, status: number, started: number, extra: { actor?: string | null; reason?: string } = {}): void {
  const ms = Math.round(performance.now() - started);
  recordRequest(status, ms, extra.reason);
  if (!requestLogOn() && status < 500) return;
  log({
    ev: "req", lvl: status >= 500 ? "error" : "info", reqId: reqIdOf(req.headers), method: req.method,
    route: ruleFor(new URL(req.url).pathname).name, status, ms,
    ...(extra.actor ? { actor: hashId(extra.actor) } : {}),
    ...(extra.reason ? { reason: extra.reason } : {}),
  });
}
