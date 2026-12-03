/**
 * 검색 — ops 를 쓰도록 설정했을 때(SEARCH_API_URL·SEARCH_API_TOKEN)의 web 쪽 동작. 가짜 ops(HTTP 서버)를 띄워 본다.
 * (실제 ops + Elasticsearch 와의 연동은 tests/search.ops.test.ts — SEARCH_OPS_URL 이 있을 때만)
 *   - 찾기 직전에 그 사람의 색인을 맞추고(POST /ops/api/index/sync {subject}), Bearer 토큰으로 묻는다. subject 는 언제나 ctx.subject
 *   - ops 결과 가운데 그 사람의 지금 행에 없는 건·서류(색인이 늦은 것·남의 것)는 뺀다
 *   - 503·401·시간 초과·연결 실패·모양이 다른 응답 → 내장 검색으로 대신하고 fallback 에 까닭
 *   - 쓰기 API 가 끝나면 기다리지 않고 맞추기를 부른다(가족이 대신 쓰면 그분의 id)
 *   - /api/health 의 search 칸과 status degraded
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`NEXT_REDIRECT ${to}`); } }));

import { resetDemo } from "@/lib/db";
import { decideDelegation, getUser, requestDelegation, type Ctx } from "@/lib/core";
import { casesOf, findGaps } from "@/lib/claims";
import { flushSearchSync, forgetSearchHealth, search, searchHealth } from "@/lib/search";
import { GET as healthGet } from "@/app/api/health/route";
import { POST as gapsPost } from "@/app/api/gaps/route";
import { POST as elsewherePost } from "@/app/api/cases/[id]/elsewhere/route";

const TOKEN = "test-search-token-0123456789";
type Mode = "ok" | "503" | "401" | "slow" | "garbage" | "down";
const ops = { mode: "ok" as Mode, calls: [] as { method: string; path: string; auth?: string; body?: unknown }[], hits: [] as unknown[] };
let server: http.Server;
let base = "";

const login = (id: string, acting?: string) => {
  jar.cookies.clear();
  jar.cookies.set("sid", id);
  if (acting) jar.cookies.set("acting", acting);
};
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const json = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const url = new URL(req.url!, "http://x");
      ops.calls.push({ method: req.method!, path: url.pathname + url.search, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : undefined });
      if (url.pathname === "/ops/healthz") {
        return ops.mode === "down" || ops.mode === "503"
          ? json(res, 200, { ok: true, service: "ops", db: { ok: true }, search: { engine: "elasticsearch", ok: false } })
          : json(res, 200, { ok: true, service: "ops", db: { ok: true }, search: { engine: "elasticsearch", ok: true, analyzer: "standard+ngram" } });
      }
      if (req.headers.authorization !== `Bearer ${TOKEN}` || ops.mode === "401") return json(res, 401, { error: { code: "unauthorized", message: "서비스 토큰" } });
      if (url.pathname === "/ops/api/index/sync") return json(res, 200, { indexed: 0, deleted: 0, took: 3 });
      if (url.pathname === "/ops/api/search") {
        if (ops.mode === "503") return json(res, 503, { error: { code: "search_unavailable", message: "Elasticsearch 에 닿지 못했어요" } });
        if (ops.mode === "garbage") return json(res, 200, { hello: "world" });
        const send = () => json(res, 200, { engine: "elasticsearch", took: 4, total: ops.hits.length, counts: { cases: ops.hits.filter((h) => (h as { type: string }).type === "cases").length, hospitals: 1 }, hits: ops.hits });
        if (ops.mode === "slow") return void setTimeout(send, 2500);
        return send();
      }
      json(res, 404, { error: { code: "not_found", message: "?" } });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

beforeEach(() => {
  resetDemo();
  vi.unstubAllEnvs();
  vi.stubEnv("SEARCH_API_URL", base + "/");
  vi.stubEnv("SEARCH_API_TOKEN", TOKEN);
  ops.mode = "ok";
  ops.calls = [];
  forgetSearchHealth();
  login("u_kim");
});

const hit = (type: string, id: string, title: string, fields: Record<string, unknown> = {}) =>
  ({ type, id, title, snippet: `<em>${title}</em>`, date: "2026-04-16", score: 3.2, fields });

describe("ops 로 찾기", () => {
  it("찾기 직전에 그 사람의 색인을 맞추고 Bearer 토큰·subject·types·limit 으로 묻는다 — engine elasticsearch, 결과에 화면 주소", async () => {
    findGaps(self("u_kim"));
    const c = casesOf("u_kim")[0];
    ops.hits = [hit("cases", c.id, c.hospitalName, { state: null }), hit("hospitals", "37300015", "수성튼튼정형외과의원", { linkStatus: "linked" })];
    const r = await search(self("u_kim"), "정형외과", { types: ["cases", "hospitals"], limit: 7 });
    expect(r).toMatchObject({ engine: "elasticsearch", fallback: null, q: "정형외과" });
    expect(r.hits.map((h) => [h.type, h.id, h.href])).toEqual([["cases", c.id, `/gaps/${c.id}`], ["hospitals", "37300015", "/upload"]]);
    const [sync, find] = ops.calls;
    expect(sync).toMatchObject({ method: "POST", path: "/ops/api/index/sync", auth: `Bearer ${TOKEN}`, body: { subject: "u_kim" } });
    expect(find.method).toBe("GET");
    const qs = new URL(find.path, "http://x").searchParams;
    expect(Object.fromEntries(qs)).toEqual({ q: "정형외과", subject: "u_kim", types: "cases,hospitals", limit: "7" });
  });

  it("그 사람의 지금 행에 없는 건·서류(남의 것·색인이 늦은 것)는 결과에서 빼고 건수도 줄인다", async () => {
    findGaps(self("u_kim"));
    findGaps(self("u_lee"));
    const mine = casesOf("u_kim")[0];
    const other = casesOf("u_lee")[0];
    ops.hits = [hit("cases", mine.id, mine.hospitalName), hit("cases", other.id, other.hospitalName), hit("docs", "doc_gone", "영수증"), hit("hospitals", "h1", "가상병원")];
    const r = await search(self("u_kim"), "병원");
    expect(r.hits.map((h) => h.id)).toEqual([mine.id, "h1"]);
    expect(r.counts.cases).toBe(1);
  });

  it.each([
    ["503", "unavailable"],
    ["401", "unauthorized"],
    ["garbage", "bad_response"],
  ] as const)("ops 가 %s 이면 내장 검색으로 대신한다 (fallback %s)", async (mode, reason) => {
    findGaps(self("u_kim"));
    ops.mode = mode;
    const r = await search(self("u_kim"), "정형외과");
    expect(r).toMatchObject({ engine: "builtin", fallback: reason });
    expect(r.hits.some((h) => h.type === "cases" && h.title === "수성튼튼정형외과의원")).toBe(true);
  });

  it("시간 안에 답이 없으면(1.5초) 내장 검색으로 — 요청이 오래 붙잡히지 않는다", async () => {
    findGaps(self("u_kim"));
    ops.mode = "slow";
    const t0 = Date.now();
    const r = await search(self("u_kim"), "정형외과");
    expect(r).toMatchObject({ engine: "builtin", fallback: "timeout" });
    expect(Date.now() - t0).toBeLessThan(2400);
  });

  it("연결이 안 되면 맞추기에서 바로 알고 찾기를 묻지 않는다", async () => {
    vi.stubEnv("SEARCH_API_URL", "http://127.0.0.1:9");
    findGaps(self("u_kim"));
    const r = await search(self("u_kim"), "정형외과");
    expect(r).toMatchObject({ engine: "builtin", fallback: "unreachable" });
    expect(ops.calls).toEqual([]);
  });

  it("SEARCH_API_URL 만 있고 토큰이 없으면 ops 를 쓰지 않는다", async () => {
    vi.stubEnv("SEARCH_API_TOKEN", "");
    findGaps(self("u_kim"));
    expect((await search(self("u_kim"), "정형외과")).engine).toBe("builtin");
    expect(ops.calls).toEqual([]);
  });
});

describe("쓰기 뒤 색인 맞추기", () => {
  it("쓰기 API 가 끝나면 그 사람의 맞추기를 부른다 — 읽기·실패한 쓰기는 부르지 않는다", async () => {
    const res = await gapsPost(new Request("http://localhost:3000/api/gaps", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ consents: ["card", "history", "s24"] }) }));
    expect(res.status).toBe(200);
    await flushSearchSync();
    expect(ops.calls.filter((c) => c.path === "/ops/api/index/sync").map((c) => c.body)).toEqual([{ subject: "u_kim" }]);
    ops.calls = [];
    const bad = await elsewherePost(new Request("http://localhost:3000/api/cases/gc_none/elsewhere", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), { params: Promise.resolve({ id: "gc_none" }) });
    expect(bad.status).toBe(404);
    await flushSearchSync();
    expect(ops.calls).toEqual([]);
  });

  it("가족이 대신 쓰면 그분(subject)의 색인을 맞춘다", async () => {
    findGaps(self("u_han"));
    decideDelegation(getUser("u_han")!, requestDelegation(getUser("u_park")!, getUser("u_han")!.phone, "아들", "claim"), "approve");
    login("u_park", "u_han");
    const c = casesOf("u_han").find((x) => x.open && x.stage !== "skipped")!;
    const res = await elsewherePost(new Request(`http://localhost:3000/api/cases/${c.id}/elsewhere`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), { params: Promise.resolve({ id: c.id }) });
    expect(res.status).toBe(200);
    await flushSearchSync();
    expect(ops.calls.filter((x) => x.path === "/ops/api/index/sync").map((x) => x.body)).toEqual([{ subject: "u_han" }]);
  });

  it("ops 가 꺼져 있어도 쓰기는 그대로 성공한다", async () => {
    vi.stubEnv("SEARCH_API_URL", "http://127.0.0.1:9");
    const res = await gapsPost(new Request("http://localhost:3000/api/gaps", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ consents: ["card", "history", "s24"] }) }));
    expect(res.status).toBe(200);
    await flushSearchSync();
  });
});

describe("/api/health 의 search 칸", () => {
  it("ops 의 /ops/healthz search.ok — 꺼져 있으면 status degraded(200, ok true), 10초 기억", async () => {
    expect(await searchHealth()).toEqual({ engine: "elasticsearch", ok: true });
    ops.mode = "down";
    expect(await searchHealth()).toEqual({ engine: "elasticsearch", ok: true }); // 기억
    forgetSearchHealth();
    const res = await healthGet(new Request("http://localhost:3000/api/health"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, status: "degraded", search: { engine: "elasticsearch", ok: false, error: "search_down" } });
    vi.stubEnv("SEARCH_API_URL", "http://127.0.0.1:9");
    forgetSearchHealth();
    expect(await searchHealth()).toEqual({ engine: "elasticsearch", ok: false, error: "unreachable" });
    // 비밀값(토큰)·ops 주소는 응답에 나가지 않는다
    forgetSearchHealth();
    const text = JSON.stringify(await (await healthGet(new Request("http://localhost:3000/api/health"))).json());
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("127.0.0.1");
  });
});
