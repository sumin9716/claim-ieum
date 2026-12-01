/**
 * 6차 A13·A16 — 모든 요청의 첫 관문 src/proxy.ts (Next 16 proxy).
 *   - 모든 응답에 보안 머리 5종(CSP — 운영 빌드는 전체 정책 강제, 개발 서버는 강제 넷 + 나머지 Report-Only · X-Frame-Options · nosniff · Referrer-Policy ·
 *     Permissions-Policy), HTTPS 면 HSTS, X-Powered-By 없음(next.config). 원래 재현(ENG-06): 머리 0/5, X-Powered-By 노출
 *   - handler 를 거치지 않는 API(로그인·가상 기관·실험실)도 같은 입구 검사(403·415·413). 실험실 서류 읽기의 chunked 우회(ENG-05)
 *   - DEMO_CONSOLES=off 면 가상 기관·실험실·시연 경로 404, 청구이음은 그대로 (ENG-10)
 *   - DEMO_OPERATOR_TOKEN 이 있으면 시연 자료 되돌리기에 토큰 (ENG-10: 무인증 reset)
 */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../next.config";
import { proxy, config } from "@/proxy";

const req = (path: string, init: { method?: string; body?: BodyInit | null; headers?: Record<string, string> } = {}) =>
  new NextRequest(`http://localhost:3000${path}`, { duplex: "half", ...init } as ConstructorParameters<typeof NextRequest>[1]);
const passed = (res: Response) => res.headers.get("x-middleware-next") === "1";
const rewrittenTo = (res: Response) => res.headers.get("x-middleware-rewrite");

afterEach(() => vi.unstubAllEnvs());

describe("보안 머리", () => {
  // (6차 검증 P4) 빌드 서버에서 Report-Only 위반 0 을 확인했다(check-csp·넓힌 점검·카메라·말로 묻기) — 운영 빌드(개발 서버가 아닐 때)는
  // 전체 정책을 강제(Content-Security-Policy)로 보낸다. 개발 서버는 React 가 eval·HMR 을 써서 지금처럼 강제 4개 + Report-Only 다.
  // 전에는 어느 쪽이든 '강제는 틀에 넣기·base·object·form 만'이었다 — 단언을 운영/개발로 나눈다
  const FULL = ["default-src 'self'", "script-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "connect-src 'self'",
    "media-src 'self' blob: mediastream:", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'", "form-action 'self'"];
  it("운영 빌드: 화면·API·없는 주소 모두 5종 + 요청 번호, CSP 는 전체 정책을 강제 (Report-Only 없음)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    for (const path of ["/", "/home", "/api/gaps", "/hospital", "/nope"]) {
      const res = await proxy(req(path));
      const h = res.headers;
      for (const d of FULL) expect(h.get("content-security-policy"), `${path} ${d}`).toContain(d);
      expect(h.get("content-security-policy")).not.toContain("unsafe-eval");
      expect(h.get("content-security-policy")).not.toContain("ws:");
      expect(h.get("content-security-policy-report-only"), path).toBeNull();
      expect(h.get("x-frame-options")).toBe("DENY");
      expect(h.get("x-content-type-options")).toBe("nosniff");
      expect(h.get("referrer-policy")).toBe("same-origin");
      expect(h.get("permissions-policy")).toMatch(/camera=\(self\), microphone=\(self\), geolocation=\(\)/);
      expect(h.get("strict-transport-security")).toBeNull();
      expect(h.get("x-request-id")).toMatch(/^[0-9a-f]{12}$/);
      expect(h.get("x-powered-by")).toBeNull();
    }
  });

  it("개발 서버: CSP 강제는 틀에 넣기·base·object·form 만, 나머지 전체는 Report-Only (React 개발 도구의 eval·웹소켓 허락)", async () => {
    vi.stubEnv("NODE_ENV", "development");
    for (const path of ["/", "/home", "/api/gaps"]) {
      const h = (await proxy(req(path))).headers;
      expect(h.get("content-security-policy"), path).toBe("frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'");
      for (const d of FULL) expect(h.get("content-security-policy-report-only"), `${path} ${d}`).toContain(d);
      expect(h.get("content-security-policy-report-only")).toContain("'unsafe-eval'");
      expect(h.get("content-security-policy-report-only")).toContain("ws: wss:");
    }
  });

  it("HTTPS(앞단의 X-Forwarded-Proto 포함)면 HSTS", async () => {
    expect((await proxy(req("/home", { headers: { "x-forwarded-proto": "https" } }))).headers.get("strict-transport-security")).toBe("max-age=15552000");
    expect((await proxy(new NextRequest("https://claim.example/home"))).headers.get("strict-transport-security")).toBe("max-age=15552000");
  });

  // (6차 검증 P4) 운영 빌드는 Report-Only 줄이 없어졌다 — 같은 뜻(운영 정책에 eval·웹소켓 없음)을 강제 정책에서 본다
  it("개발 서버에서만 eval·웹소켓을 허락한다 (React 개발 도구)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect((await proxy(req("/"))).headers.get("content-security-policy")).not.toContain("unsafe-eval");
    vi.stubEnv("NODE_ENV", "development");
    expect((await proxy(req("/"))).headers.get("content-security-policy-report-only")).toContain("'unsafe-eval'");
  });

  it("X-Powered-By 를 끄고(next.config), 정적 파일 말고 모든 경로에 proxy 가 돈다", () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    expect(config.matcher).toEqual(["/((?!_next/|favicon.ico).*)"]);
    // proxy 가 본문을 복제해 두는 한도(기본 10MB)가 사진 한도(10MB + 64KB)보다 커야 사진이 잘리지 않는다
    expect(Number(nextConfig.experimental?.proxyClientMaxBodySize)).toBeGreaterThan(10 * 1024 * 1024 + 64 * 1024);
  });

  it("받은 요청 번호는 모양이 맞을 때만 이어 쓴다 (로그에 아무 글이나 들어가지 않게)", async () => {
    expect((await proxy(req("/home", { headers: { "x-request-id": "abc123def456" } }))).headers.get("x-request-id")).toBe("abc123def456");
    expect((await proxy(req("/home", { headers: { "x-request-id": "<script>" } }))).headers.get("x-request-id")).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe("handler 를 거치지 않는 API 의 입구 검사", () => {
  it("로그인(/api/session)·가상 기관 API: 다른 사이트 403, text/plain·폼 415, 밝힌 1MB 413", async () => {
    for (const path of ["/api/session", "/api/hospital/online", "/api/insurer/staff-check", "/api/demo/reset", "/api/acting"]) {
      const cross = await proxy(req(path, { method: "POST", body: "{}", headers: { "content-type": "application/json", origin: "http://evil.example", host: "localhost:3000" } }));
      expect(cross.status, path).toBe(403);
      const plain = await proxy(req(path, { method: "POST", body: "{}", headers: { "content-type": "text/plain" } }));
      expect(plain.status, path).toBe(415);
      const form = await proxy(req(path, { method: "POST", body: "a=1", headers: { "content-type": "application/x-www-form-urlencoded" } }));
      expect(form.status, path).toBe(415);
      const big = await proxy(req(path, { method: "POST", body: "{}", headers: { "content-type": "application/json", "content-length": String(1024 * 1024) } }));
      expect(big.status, path).toBe(413);
      expect((await big.json()).error).toBe("보낸 내용이 너무 커요.");
    }
  });

  it("크기를 밝히지 않은 1MB JSON(chunked)도 413 — 0.1초 안 (예전에는 64MB 가 200)", async () => {
    const chunk = new Uint8Array(16 * 1024).fill(0x61);
    const stream = new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(chunk); } });
    const t0 = performance.now();
    const res = await proxy(req("/api/session", { method: "POST", body: stream, headers: { "content-type": "application/json" } }));
    expect(res.status).toBe(413);
    expect(performance.now() - t0).toBeLessThan(100);
  });

  it("실험실 서류 읽기(/api/lab/read)의 chunked 우회: 크기를 밝히지 않은 12MB 사진은 세다가 413 — 10MB 사진은 통과", async () => {
    let pulls = 0;
    const mb = new Uint8Array(1024 * 1024);
    const stream = new ReadableStream<Uint8Array>({ pull(c) { pulls++; c.enqueue(mb); if (pulls >= 12) c.close(); } });
    const res = await proxy(req("/api/lab/read", { method: "POST", body: stream, headers: { "content-type": "multipart/form-data; boundary=x" } }));
    expect(res.status).toBe(413);
    expect(pulls).toBeLessThanOrEqual(12);
    let n = 0;
    const ok = new ReadableStream<Uint8Array>({ pull(c) { n++; c.enqueue(mb); if (n >= 10) c.close(); } });
    expect(passed(await proxy(req("/api/lab/read", { method: "POST", body: ok, headers: { "content-type": "multipart/form-data; boundary=x" } })))).toBe(true);
  });

  it("같은 출처의 화면·Origin 없는 서버 호출·본문 없는 POST·읽기는 지나간다", async () => {
    expect(passed(await proxy(req("/api/session", { method: "POST", body: "{}", headers: { "content-type": "application/json", origin: "http://localhost:3000", host: "localhost:3000", "sec-fetch-site": "same-origin" } })))).toBe(true);
    expect(passed(await proxy(req("/api/internal/tick", { method: "POST", headers: { authorization: "Bearer x".padEnd(30, "y") } })))).toBe(true);
    expect(passed(await proxy(req("/api/claims/cl_1/send", { method: "POST" })))).toBe(true);
    expect(passed(await proxy(req("/api/hospital/docs/v_1/receipt", { headers: { "sec-fetch-site": "cross-site" } })))).toBe(true);
  });
});

describe("DEMO_CONSOLES (기본 on)", () => {
  it("off 면 가상 기관·실험실 화면은 없는 주소 화면으로, 그 API 와 시연 API 는 404", async () => {
    vi.stubEnv("DEMO_CONSOLES", "off");
    for (const path of ["/hospital", "/hospital/h_1/visit/v_2", "/silson24", "/insurer", "/insurer/R123", "/lab", "/mydata"]) {
      const res = await proxy(req(path));
      expect(rewrittenTo(res), path).toContain("/__demo-consoles-off");
    }
    for (const [method, path] of [["GET", "/api/hospital/docs/v_1/receipt"], ["POST", "/api/hospital/visits"], ["POST", "/api/insurer/staff-check"], ["POST", "/api/lab/read"], ["GET", "/api/lab/image"], ["POST", "/api/demo/reset"], ["POST", "/api/demo/photo"], ["GET", "/api/demo/unlisted"]]) {
      const res = await proxy(req(path, { method, ...(method === "POST" ? { body: "{}", headers: { "content-type": "application/json" } } : {}) }));
      expect(res.status, path).toBe(404);
    }
  });

  it("off 여도 청구이음 화면과 API 는 그대로, 이름이 비슷한 경로(/hospitality)도 그대로", async () => {
    vi.stubEnv("DEMO_CONSOLES", "off");
    for (const path of ["/", "/home", "/gaps/gc_1", "/claims", "/hospitality", "/api/gaps", "/api/health"]) {
      const res = await proxy(req(path));
      expect(passed(res), path).toBe(true);
    }
  });

  it("기본(없음)·on 이면 가상 기관이 열린다", async () => {
    expect(passed(await proxy(req("/hospital")))).toBe(true);
    vi.stubEnv("DEMO_CONSOLES", "on");
    expect(passed(await proxy(req("/insurer")))).toBe(true);
  });
});

describe("DEMO_OPERATOR_TOKEN", () => {
  const reset = (headers: Record<string, string> = {}) => proxy(req("/api/demo/reset", { method: "POST", body: "{}", headers: { "content-type": "application/json", ...headers } }));

  it("없으면 지금처럼 같은 출처의 되돌리기를 받는다", async () => {
    expect(passed(await reset())).toBe(true);
  });

  it("있으면 'Authorization: Bearer <토큰>' 이 맞을 때만 — 없거나 틀리면 403", async () => {
    vi.stubEnv("DEMO_OPERATOR_TOKEN", "operator-secret-0123456789");
    const none = await reset();
    expect(none.status).toBe(403);
    expect((await none.json()).error).toBe("시연 자료 되돌리기는 운영자만 할 수 있어요.");
    expect((await reset({ authorization: "Bearer operator-secret-012345678" })).status).toBe(403);
    expect(passed(await reset({ authorization: "Bearer operator-secret-0123456789" }))).toBe(true);
    // 다른 시연 API(사진 흉내 등)는 토큰과 상관없다 — 로그인한 사람 자기 자료만 바꾼다
    expect(passed(await proxy(req("/api/demo/photo", { method: "POST", body: "{}", headers: { "content-type": "application/json" } })))).toBe(true);
  });
});
