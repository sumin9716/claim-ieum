/**
 * 6차 A16 — 운영 바탕 (엔지니어링 검토 ENG-09·ENG-11):
 *   - 요청마다 JSON 한 줄(reqId·method·route·status·ms, 사람 번호는 해시) — 원래: 로그에 요청·지연·상태 없음
 *   - 쓰기 없는 /api/health, 지표(판독 대기·검토 실패·요청 상태)
 *   - 입구 GET 의 쓰기 0 — 원래: 입구(/)를 열 때마다 UPDATE delegations 3번(expireOld). 허락 기한은 조회 조건으로 거른다
 *   - 시작할 때 설정 검사(DEMO_TODAY 형식이 틀리면 말하고 멈춤)
 *   - 한국어 오류 화면(error.tsx·global-error.tsx)
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`NEXT_REDIRECT ${to}`); },
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}));

import Entrance from "@/app/page";
import ErrorPage from "@/app/error";
import GlobalError from "@/app/global-error";
import { GET as healthGet } from "@/app/api/health/route";
import { POST as sessionPost } from "@/app/api/session/route";
import { activeDelegation, delegationsOf, expireDelegations, getUser, helpersOf, requestDelegation } from "@/lib/core";
import { countStatements, get, resetDemo, run } from "@/lib/db";
import { body, handler } from "@/lib/http";
import { assertStartup, hashId, metrics, setLogSink, startupCheck } from "@/lib/obs";
import { getCtx } from "@/lib/session";

const login = (id: string | null, acting?: string) => {
  jar.cookies.clear();
  if (id) jar.cookies.set("sid", id);
  if (acting) jar.cookies.set("acting", acting);
};
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

let lines: Record<string, unknown>[] = [];
beforeEach(() => {
  resetDemo();
  login("u_kim");
  lines = [];
  setLogSink((_line, e) => lines.push(e));
});
afterEach(() => {
  setLogSink(null);
  vi.unstubAllEnvs();
});

describe("요청 로그 (JSON 한 줄)", () => {
  const api = handler(async (ctx, req: Request) => (req.method === "POST" ? body(req) : { me: ctx.me.name }));

  it("reqId·method·route·status·ms 와 사람 번호의 해시만 — 이름·번호·물음표 뒤는 적지 않는다", async () => {
    const res = await api(new Request("http://localhost:3000/api/claims/cl_7f3a2b/send?ticket=tk-secret-0001", { headers: { "x-request-id": "abcdef123456" } }));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toBe("abcdef123456");
    const req = lines.find((l) => l.ev === "req")!;
    expect(req).toMatchObject({ lvl: "info", ev: "req", reqId: "abcdef123456", method: "GET", route: "/api/claims/[id]/send", status: 200, actor: hashId("u_kim") });
    expect(typeof req.ms).toBe("number");
    expect(typeof req.t).toBe("string");
    const raw = JSON.stringify(lines);
    for (const secret of ["u_kim", "김영자", "cl_7f3a2b", "tk-secret-0001"]) expect(raw).not.toContain(secret);
    expect(hashId("u_kim")).toMatch(/^h:[0-9a-f]{12}$/);
  });

  it("가족이 어르신 화면에서 하면 actor(가족)와 subject(어르신)를 따로 해시로", async () => {
    login("u_choi", "u_lee");
    await api(new Request("http://localhost:3000/api/gaps"));
    expect(lines.find((l) => l.ev === "req")).toMatchObject({ actor: hashId("u_choi"), subject: hashId("u_lee") });
  });

  it("입구에서 막은 요청은 까닭과 함께(413·415·403·429), 로그인 없으면 401", async () => {
    await api(new Request("http://localhost:3000/api/claims", { method: "POST", body: "{}", headers: { "content-type": "text/plain" } }));
    login(null);
    await api(new Request("http://localhost:3000/api/claims"));
    const req = lines.filter((l) => l.ev === "req");
    expect(req.map((l) => l.status)).toEqual([415, 401]);
    expect(req[0].reason).toBe("415 type text/plain");
  });

  it("LOG_REQUESTS=off 면 요청 줄을 쓰지 않는다 — 500 은 그래도 남긴다", async () => {
    vi.stubEnv("LOG_REQUESTS", "off");
    const boom = handler((_ctx, _req: Request) => {
      throw new Error("x");
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await api(new Request("http://localhost:3000/api/gaps"));
    expect((await boom(new Request("http://localhost:3000/api/gaps"))).status).toBe(500);
    err.mockRestore();
    expect(lines.filter((l) => l.ev === "req").map((l) => l.status)).toEqual([500]);
    expect(lines[0]).toMatchObject({ lvl: "error", reason: "Error" });
  });

  it("handler 를 거치지 않는 로그인 API 도 한 줄 (사람은 해시)", async () => {
    await sessionPost(new Request("http://localhost:3000/api/session", { method: "POST", body: JSON.stringify({ userId: "u_lee" }), headers: { "content-type": "application/json" } }));
    expect(lines.find((l) => l.ev === "req")).toMatchObject({ method: "POST", route: "/api/session", status: 200, actor: hashId("u_lee") });
  });
});

// 시험 DB 의 저널: 기본 실행은 메모리 SQLite, test:pg(DATABASE_URL)는 PostgreSQL (STACK-SPEC §4)
const JOURNAL = process.env.DATABASE_URL ? "postgresql" : "memory";

describe("/api/health · 지표", () => {
  it("200 이고 DB 에 쓰지 않는다 (문장 계측)", async () => {
    await healthGet(new Request("http://localhost:3000/api/health")); // 연결을 먼저 연다
    const { result, statements, writes } = await countStatements(() => healthGet(new Request("http://localhost:3000/api/health")));
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
    const j = await result.json();
    expect(j).toMatchObject({ ok: true, status: "ok", today: "2026-11-27", db: { journal: JOURNAL }, consoles: true });
    expect(j.metrics).toBeUndefined();
    expect(statements.length).toBeGreaterThan(0);
    expect(writes).toEqual([]);
  });

  it("?detail=1 이면 지표(요청·판독 대기·검토 상태·DB 빈 쪽) — INTERNAL_TICK_TOKEN 이 있으면 그 토큰을 실은 요청에만", async () => {
    const j = await (await healthGet(new Request("http://localhost:3000/api/health?detail=1"))).json();
    expect(j.metrics).toMatchObject({
      process: { pid: process.pid }, ocr: { active: 0, waiting: 0 }, reviews: { queued: 0, running: 0, partial: 0, failed: 0 },
      db: { journal: JOURNAL }, requests: { byClass: expect.any(Object) },
    });
    vi.stubEnv("INTERNAL_TICK_TOKEN", "tick-token-0123456789abcdef");
    expect((await (await healthGet(new Request("http://localhost:3000/api/health?detail=1"))).json()).metrics).toBeNull();
    const ok = await healthGet(new Request("http://localhost:3000/api/health?detail=1", { headers: { authorization: "Bearer tick-token-0123456789abcdef" } }));
    expect((await ok.json()).metrics.ocr).toEqual(expect.objectContaining({ waiting: 0 }));
  });

  it("지표의 요청 수는 handler 가 센 것 — 5xx·입구에서 막은 까닭이 남는다", async () => {
    const before = metrics().requests;
    const api = handler((_ctx, _req: Request) => ({ ok: true }));
    await api(new Request("http://localhost:3000/api/claims", { method: "POST", body: "a=1", headers: { "content-type": "application/x-www-form-urlencoded" } }));
    const after = metrics().requests;
    expect(after.total).toBe(before.total + 1);
    expect(after.byClass["4xx"]).toBe(before.byClass["4xx"] + 1);
    expect(after.rejected["415 type application/x-www-form-urlencoded"]).toBeGreaterThanOrEqual(1);
  });

  it("받은 서류 검토가 실패·대기인 보낸 청구를 센다 (DB 전체, 읽기만)", async () => {
    const add = (id: string, state: string, review: string) =>
      run(
        "INSERT INTO ci_claims (id,userId,policyId,caseIds,state,draftedBy,estAmount,account,createdAt,reviewState) VALUES (?,?,?,?,?,?,?,?,?,?)",
        id, "u_kim", "p", "[]", state, "u_kim", 0, "x", "2026-11-27T00:00:00Z", review,
      );
    add("c_m1", "sent", "failed");
    add("c_m2", "sent", "failed");
    add("c_m3", "sent", "queued");
    add("c_m4", "draft", "failed"); // 보내지 않은 청구는 세지 않는다
    const { result, writes } = await countStatements(() => metrics());
    expect(result.reviews).toEqual({ queued: 1, running: 0, partial: 0, failed: 2 });
    expect(writes).toEqual([]);
  });
});

describe("입구 GET 의 쓰기 0 — 허락 기한은 조회 조건으로", () => {
  /** 최은서(u_choi)의 이순돌 연결(시드)의 기한을 어제로 */
  const expireChoi = () => run("UPDATE delegations SET expiresAt = '2026-11-26' WHERE delegateId = 'u_choi' AND status = 'active'");

  it("입구 화면(/)을 그려도 DB 에 쓰지 않는다 — 기한이 지난 연결이 있어도 (예전에는 UPDATE 3번)", async () => {
    login(null);
    expireChoi();
    Entrance(); // 연결을 먼저 연다
    const { result, writes, statements } = await countStatements(() => renderToStaticMarkup(Entrance()));
    expect(writes).toEqual([]);
    expect(statements.length).toBeGreaterThan(0);
    // 기한이 지난 연결은 '허락받음'으로 보이지 않는다
    expect(text(result)).not.toMatch(/이순돌 님의 딸 · ‘[^’]+’ 허락받음/);
  });

  it("어르신 화면을 보는 가족의 요청(getCtx)도 쓰지 않는다. 기한이 지나면 연결이 끊긴 것으로 본다(행은 아직 active)", async () => {
    login("u_choi", "u_lee");
    const live = await countStatements(() => getCtx());
    expect(live.writes).toEqual([]);
    expect(live.result?.subject.id).toBe("u_lee");
    expireChoi();
    const gone = await countStatements(() => getCtx());
    expect(gone.writes).toEqual([]);
    expect(gone.result?.actingExpired).toBe(true);
    expect(activeDelegation("u_lee", "u_choi")).toBeUndefined();
    expect(helpersOf("u_lee").some((d) => d.delegateId === "u_choi")).toBe(false);
    expect(delegationsOf("u_choi").some((d) => d.seniorId === "u_lee")).toBe(false);
    expect(get<{ status: string }>("SELECT status FROM delegations WHERE delegateId = 'u_choi'")!.status).toBe("active");
  });

  it("정리(expireDelegations)는 때가 된 일이 한다 — 지난 연결만 '해제'로, 오늘이 기한인 연결은 그대로", () => {
    expireChoi();
    run("UPDATE delegations SET expiresAt = '2026-11-27' WHERE delegateId = 'u_yoon' AND status = 'active'");
    expect(expireDelegations()).toBe(1);
    expect(get<{ status: string }>("SELECT status FROM delegations WHERE delegateId = 'u_choi'")!.status).toBe("revoked");
    expect(activeDelegation("u_parkms", "u_yoon")).toBeDefined();
    expect(expireDelegations()).toBe(0);
  });

  it("기한이 지난 연결이 남아 있어도 다시 요청할 수 있다 ('이미 연결된 가족' 으로 막지 않음)", () => {
    expireChoi();
    const lee = getUser("u_lee")!;
    expect(() => requestDelegation(getUser("u_choi")!, lee.phone, "딸", "claim")).not.toThrow();
  });
});

describe("시작할 때 설정 검사", () => {
  it("아무것도 없으면 통과", () => {
    expect(startupCheck({})).toEqual({ ok: true, errors: [], warnings: [] });
    expect(startupCheck({ DEMO_TODAY: "2026-11-27", RATE_LIMIT_FIND: "10/6", DEMO_CONSOLES: "off", SETTLE_TICK_MS: "0" }).ok).toBe(true);
  });

  it("DEMO_TODAY 가 달력에 없는 날·모양이 틀리면 말하고 멈춘다 (예전에는 조용히 오늘 날짜로 자료를 만들었다)", () => {
    for (const bad of ["2026-13-01", "2026-02-30", "26-11-27", "2026/11/27"]) {
      const r = startupCheck({ DEMO_TODAY: bad });
      expect(r.ok, bad).toBe(false);
      expect(r.errors[0]).toContain("DEMO_TODAY");
    }
    expect(() => assertStartup({ DEMO_TODAY: "2026-13-01" })).toThrow(/청구이음 설정이 틀렸어요:\n- DEMO_TODAY/);
  });

  it("요청 수 제한·스위치·주기의 모양이 틀리면 오류, 운영 빌드에 가상 기관이 켜져 있거나 토큰이 짧으면 경고", () => {
    expect(startupCheck({ RATE_LIMIT_FIND: "lots" }).errors[0]).toContain("RATE_LIMIT_FIND");
    expect(startupCheck({ RATE_LIMIT: "maybe" }).ok).toBe(false);
    expect(startupCheck({ DEMO_CONSOLES: "sometimes" }).ok).toBe(false);
    expect(startupCheck({ SETTLE_TICK_MS: "soon" }).ok).toBe(false);
    expect(startupCheck({ NODE_ENV: "production" }).warnings.join()).toContain("DEMO_CONSOLES=off");
    expect(startupCheck({ DEMO_OPERATOR_TOKEN: "short" }).warnings.join()).toContain("DEMO_OPERATOR_TOKEN");
    expect(startupCheck({ RATE_LIMIT_UPLOADS: "10" }).warnings.join()).toContain("쓰지 않는 이름");
  });

  it("경고는 로그 한 줄로 남기고 서버는 뜬다", () => {
    expect(assertStartup({ RATE_LIMIT: "off" }).ok).toBe(true);
    expect(lines.some((l) => l.ev === "startup" && l.lvl === "warn")).toBe(true);
  });
});

describe("한국어 오류 화면", () => {
  it("화면 오류: 무슨 일인지·이미 한 일은 그대로·어디로 가면 되는지, 서버 메시지는 보이지 않고 문제 번호만", () => {
    const err = Object.assign(new Error("SQLITE_CORRUPT: secret detail"), { digest: "1234567" });
    const html = renderToStaticMarkup(createElement(ErrorPage, { error: err, retry: () => {} }));
    const t = text(html);
    expect(t).toContain("잠시 문제가 생겼어요");
    expect(t).toContain("이미 보낸 청구와 올린 서류는 그대로 있어요");
    expect(t).toContain("다시 해 보기");
    expect(t).toContain("청구이음 첫 화면으로");
    expect(t).toContain("문제 번호 1234567");
    expect(t).not.toContain("SQLITE_CORRUPT");
    expect(html).toContain('role="alert"');
  });

  it("맨 바깥 틀의 오류: 한국어 문서(html lang=ko)를 스스로 그린다", () => {
    const html = renderToStaticMarkup(createElement(GlobalError, { error: new Error("boom"), retry: () => {} }));
    expect(html).toContain('<html lang="ko">');
    expect(text(html)).toContain("잠시 문제가 생겼어요");
    expect(html).not.toContain("boom");
  });
});
