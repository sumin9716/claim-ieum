/**
 * 6차 A13 — 요청 입구 방어 (엔지니어링 검토 ENG-05·06·07). handler(src/lib/http.ts) 한 곳이 경로 표(src/lib/limits/routes.ts)를 보고:
 *   ① 본문 한도 — JSON 64KB. 밝힌 크기가 넘으면 읽지 않고 413, 크기를 밝히지 않은(chunked) 본문은 세다가 넘는 순간 413 (0.1초 안)
 *      원래 재현: 로그인 없이 64MB JSON 이 200, 서버 메모리 +175MB
 *   ② 같은 출처 — 다른 사이트의 Origin·Sec-Fetch-Site 면 403. Origin 없는 서버 사이 호출(Bearer)은 막지 않는다
 *   ③ 형식 — JSON(사진 올리기는 multipart)만. text/plain·폼 415. 원래 재현: 교차 출처 text/plain POST 를 처리
 *   ④ 요청 수 제한 — 사람마다 DB 토큰 통, 넘으면 429 + Retry-After. RATE_LIMIT_* 로 조정·끄기. 원래 재현: 같은 사진 20번 1초, 제한 없음
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`NEXT_REDIRECT ${to}`); } }));

import { all, resetDemo } from "@/lib/db";
import { body, handler } from "@/lib/http";
import { parseRate, RATE_DEFAULTS, rateFor } from "@/lib/limits/config";
import { JSON_MAX, routeName, ruleFor, UPLOAD_MAX } from "@/lib/limits/routes";
import { POST as docsPost } from "@/app/api/docs/route";

const login = (id: string | null) => {
  jar.cookies.clear();
  if (id) jar.cookies.set("sid", id);
};

/** 받은 본문을 그대로 돌려주는 API — 경로 표는 주소로 고른다 */
let calls = 0;
const echo = handler(async (_ctx, req: Request) => {
  calls++;
  return req.method === "GET" || !req.body ? { ok: true } : { got: await body<Record<string, unknown>>(req) };
});

/** 당길 때마다 chunk 바이트를 주는 끝없는 본문. 몇 번 당겼는지 센다 */
function endless(chunk = 16 * 1024): { stream: ReadableStream<Uint8Array>; pulls: () => number } {
  let n = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      n++;
      c.enqueue(new Uint8Array(chunk).fill(0x61));
    },
  });
  return { stream, pulls: () => n };
}

const post = (path: string, init: { body?: BodyInit | null; headers?: Record<string, string> } = {}) =>
  new Request(`http://localhost:3000${path}`, { method: "POST", duplex: "half", ...init } as RequestInit);
const jsonPost = (path: string, data: unknown, headers: Record<string, string> = {}) =>
  post(path, { body: JSON.stringify(data), headers: { "content-type": "application/json", ...headers } });

beforeEach(() => {
  resetDemo();
  login("u_kim");
  calls = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("① 본문 한도 (JSON 64KB)", () => {
  it("밝힌 크기가 한도를 넘으면 본문을 읽지 않고 413 — route 는 불리지 않는다", async () => {
    const t = endless(1024 * 1024);
    const res = await echo(post("/api/claims", { body: t.stream, headers: { "content-type": "application/json", "content-length": String(1024 * 1024) } }));
    expect(res.status).toBe(413);
    expect((await res.json()).error).toBe("보낸 내용이 너무 커요.");
    expect(t.pulls()).toBeLessThanOrEqual(1);
    expect(calls).toBe(0);
  });

  it("크기를 밝히지 않은(chunked) 본문은 세며 읽다가 64KB 를 넘는 순간 413 — 끝없는 본문도 0.1초 안", async () => {
    const t = endless();
    const t0 = performance.now();
    const res = await echo(post("/api/claims", { body: t.stream, headers: { "content-type": "application/json" } }));
    const ms = performance.now() - t0;
    expect(res.status).toBe(413);
    expect(ms).toBeLessThan(100);
    // 64KB / 16KB = 4번 + 넘는 한 번 + 미리 당기기 몇 번
    expect(t.pulls()).toBeLessThanOrEqual(8);
    expect(calls).toBe(0);
  });

  it("로그인하지 않은 1MB 본문도 413 (예전에는 64MB 가 200)", async () => {
    login(null);
    const res = await echo(jsonPost("/api/gaps", { pad: "a".repeat(1024 * 1024) }));
    expect(res.status).toBe(413);
  });

  it("한도 안의 JSON 은 그대로 route 에 간다 (64KB 바로 아래)", async () => {
    const pad = "가".repeat(Math.floor((JSON_MAX - 200) / 3));
    const res = await echo(jsonPost("/api/claims", { pad, n: 7 }));
    expect(res.status).toBe(200);
    expect((await res.json()).got).toEqual({ pad, n: 7 });
  });

  it("사진 올리기(/api/docs)는 multipart 10MB — 밝힌 11MB 는 읽지 않고 413, JSON 은 415", async () => {
    const t = endless(1024 * 1024);
    const big = await docsPost(post("/api/docs", { body: t.stream, headers: { "content-type": "multipart/form-data; boundary=x", "content-length": String(11 * 1024 * 1024) } }));
    expect(big.status).toBe(413);
    expect(t.pulls()).toBeLessThanOrEqual(1);
    expect((await docsPost(jsonPost("/api/docs", { image: "x" }))).status).toBe(415);
    expect(ruleFor("/api/docs").body).toMatchObject({ kinds: ["multipart"], max: UPLOAD_MAX, selfCount: true });
  });
});

describe("② 같은 출처", () => {
  it("다른 사이트의 Origin·Sec-Fetch-Site(cross-site·same-site)·깨진 Origin 은 403 — route 는 불리지 않는다", async () => {
    const cases: Record<string, string>[] = [
      { origin: "http://evil.example", host: "localhost:3000" },
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
      { origin: "null", host: "localhost:3000" },
    ];
    for (const h of cases) {
      const res = await echo(jsonPost("/api/claims", {}, h));
      expect(res.status, JSON.stringify(h)).toBe(403);
      expect((await res.json()).error).toBe("청구이음 화면에서만 할 수 있는 요청이에요.");
    }
    expect(calls).toBe(0);
  });

  it("같은 출처의 화면(Origin = Host, same-origin)과 Origin 없는 서버 사이 호출('Authorization: Bearer')은 통과", async () => {
    expect((await echo(jsonPost("/api/claims", { a: 1 }, { origin: "http://localhost:3000", host: "localhost:3000", "sec-fetch-site": "same-origin" }))).status).toBe(200);
    expect((await echo(jsonPost("/api/claims", { a: 1 }, { origin: "https://claim.example", "x-forwarded-host": "claim.example", host: "10.0.0.5:3000" }))).status).toBe(200);
    expect((await echo(jsonPost("/api/claims", { a: 1 }, { authorization: "Bearer internal-token-1234567890" }))).status).toBe(200);
    expect(calls).toBe(3);
  });

  it("읽기(GET)는 막지 않는다 — 다른 사이트에서 연 링크도 화면이 열려야 한다", async () => {
    const res = await echo(new Request("http://localhost:3000/api/claims", { headers: { "sec-fetch-site": "cross-site" } }));
    expect(res.status).toBe(200);
  });
});

describe("③ 형식", () => {
  it("text/plain·폼(urlencoded)·JSON 경로의 multipart 는 415 — 다른 사이트의 폼이 보낼 수 있는 형식", async () => {
    for (const type of ["text/plain", "text/plain;charset=UTF-8", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
      const res = await echo(post("/api/claims", { body: "{}", headers: { "content-type": type } }));
      expect(res.status, type).toBe(415);
      expect((await res.json()).error).toBe("요청 형식이 올바르지 않아요.");
    }
    expect(calls).toBe(0);
  });

  it("형식을 밝히지 않은 본문은 415, 본문이 없는 POST(보내기·다시 읽기 단추)는 통과", async () => {
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode("{}")); c.close(); } });
    expect((await echo(post("/api/claims", { body: stream }))).status).toBe(415);
    expect((await echo(post("/api/claims", { headers: { "content-length": "3" } }))).status).toBe(415);
    expect((await echo(post("/api/claims"))).status).toBe(200);
    expect((await echo(new Request("http://localhost:3000/api/claims/x", { method: "DELETE" }))).status).toBe(200);
  });
});

describe("④ 요청 수 제한 (사람마다, DB 토큰 통)", () => {
  it(`찾기(POST /api/gaps)는 한꺼번에 ${RATE_DEFAULTS.find.burst}번 — 다음은 429 와 Retry-After, 어르신이 읽을 말`, async () => {
    const codes: number[] = [];
    for (let i = 0; i < RATE_DEFAULTS.find.burst + 2; i++) codes.push((await echo(jsonPost("/api/gaps", {}))).status);
    expect(codes.slice(0, RATE_DEFAULTS.find.burst).every((c) => c === 200)).toBe(true);
    expect(codes.slice(RATE_DEFAULTS.find.burst)).toEqual([429, 429]);
    const res = await echo(jsonPost("/api/gaps", {}));
    expect(res.status).toBe(429);
    const sec = Number(res.headers.get("retry-after"));
    expect(sec).toBeGreaterThanOrEqual(1);
    expect(sec).toBeLessThanOrEqual(60);
    expect((await res.json()).error).toMatch(/^너무 빨리 여러 번 했어요\. \d+초쯤 뒤에 다시 해 주세요\.$/);
    expect(calls).toBe(RATE_DEFAULTS.find.burst);
  });

  it("사람마다 따로 센다 — 김영자가 다 써도 이순돌은 된다. 읽기(GET)는 세지 않는다", async () => {
    for (let i = 0; i < RATE_DEFAULTS.find.burst; i++) await echo(jsonPost("/api/gaps", {}));
    expect((await echo(jsonPost("/api/gaps", {}))).status).toBe(429);
    for (let i = 0; i < 20; i++) expect((await echo(new Request("http://localhost:3000/api/gaps"))).status).toBe(200);
    login("u_lee");
    expect((await echo(jsonPost("/api/gaps", {}))).status).toBe(200);
  });

  it("시간이 지나면 다시 찬다 (분당 perMin)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-27T10:00:00+09:00"));
    for (let i = 0; i < RATE_DEFAULTS.find.burst; i++) await echo(jsonPost("/api/gaps", {}));
    expect((await echo(jsonPost("/api/gaps", {}))).status).toBe(429);
    vi.setSystemTime(new Date(Date.now() + Math.ceil(60_000 / RATE_DEFAULTS.find.perMin) + 50));
    expect((await echo(jsonPost("/api/gaps", {}))).status).toBe(200);
    expect((await echo(jsonPost("/api/gaps", {}))).status).toBe(429);
  });

  it("RATE_LIMIT_FIND=2/2 로 조정, RATE_LIMIT_FIND=0 이나 RATE_LIMIT=off 면 끈다", async () => {
    vi.stubEnv("RATE_LIMIT_FIND", "2/2");
    const a = [];
    for (let i = 0; i < 3; i++) a.push((await echo(jsonPost("/api/gaps", {}))).status);
    expect(a).toEqual([200, 200, 429]);
    vi.stubEnv("RATE_LIMIT_FIND", "0");
    for (let i = 0; i < 10; i++) expect((await echo(jsonPost("/api/gaps", {}))).status).toBe(200);
    vi.stubEnv("RATE_LIMIT_FIND", "");
    vi.stubEnv("RATE_LIMIT", "off");
    for (let i = 0; i < 10; i++) expect((await echo(jsonPost("/api/gaps", {}))).status).toBe(200);
  });

  it("통은 DB 에 있다(서버가 여럿이어도 함께 센다) — 시연 자료 되돌리기 때 비운다", async () => {
    await echo(jsonPost("/api/gaps", {}));
    expect(all<{ k: string }>("SELECT k FROM rate_buckets").map((r) => r.k)).toEqual(["find:u_kim"]);
    resetDemo();
    expect(all("SELECT k FROM rate_buckets")).toHaveLength(0);
  });

  it("기본값은 본체의 올리기 시험(같은 사진 21장·23장 동시+1)과 e2e 를 막지 않을 만큼 넉넉하다", () => {
    // tests/claims.upload.async.test.ts(6차 A05): 한 사람이 몇 초 안에 21장·24장을 올린다 — 몰아치기는 본체의 '한 사람 대기 3장'이 막는다
    expect(RATE_DEFAULTS.upload.burst).toBeGreaterThanOrEqual(24);
    expect(rateFor("upload", {})).toEqual(RATE_DEFAULTS.upload);
    expect(ruleFor("/api/demo/photo").rate?.key).toBe("upload");
    expect(ruleFor("/api/docs").rate?.key).toBe("upload");
    expect(ruleFor("/api/assistant").rate?.key).toBe("assistant");
  });
});

describe("경로 표", () => {
  it("로그의 경로 이름은 번호 칸을 [id] 로 — 사람·건 번호를 남기지 않는다", () => {
    expect(routeName("/api/claims/cl_1a2b/send")).toBe("/api/claims/[id]/send");
    expect(routeName("/api/docs/d_9f8e/image")).toBe("/api/docs/[id]/image");
    expect(routeName("/api/cases/gc_00058")).toBe("/api/cases/[id]");
    expect(routeName("/api/cases/x'%20OR%201=1")).toBe("/api/cases/[id]");
    expect(routeName("/gaps/gc_00058?tab=docs")).toBe("/gaps/[id]");
    expect(routeName("/api/hospital/docs/v_123/receipt")).toBe("/api/hospital/docs/[id]/receipt");
  });

  it("'분당' · '분당/한꺼번에' · off", () => {
    expect(parseRate("30")).toEqual({ perMin: 30, burst: 30 });
    expect(parseRate("20/10")).toEqual({ perMin: 20, burst: 10 });
    expect(parseRate("off")).toBe("off");
    expect(parseRate("0")).toBe("off");
    expect(parseRate("lots")).toBeNull();
  });
});
