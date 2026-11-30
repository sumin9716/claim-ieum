#!/usr/bin/env node
/**
 * 보안 머리와 CSP 'Report-Only' 위반 점검 (6차 A13). 떠 있는 서버의 주요 화면을 브라우저(chromium)로 열어
 *   ① 응답 머리 5종(CSP·X-Frame-Options·nosniff·Referrer-Policy·Permissions-Policy)과 X-Powered-By 없음
 *   ② Report-Only 정책이 어긋났다고 브라우저가 알린 횟수(securitypolicyviolation)
 * 를 센다. 위반이 0 이어야 Report-Only 를 강제(Content-Security-Policy)로 옮길 수 있다 — src/lib/limits/headers.ts.
 *
 *   BASE=http://localhost:3000 node scripts/check-csp.mjs        종료 코드: 머리가 빠졌거나 위반이 있으면 1
 *
 * playwright 는 package.json 에 넣지 않았다(e2e 와 같다): npm install --no-save playwright && npx playwright install chromium
 * 그 서버의 자료로 찾기를 한 번 한다(김영자) — 시연 서버에는 쓰지 마세요(e2e 처럼 전용 서버에).
 */
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
function playwright() {
  const tries = ["playwright"];
  for (const dir of (process.env.NODE_PATH || "").split(path.delimiter).filter(Boolean)) tries.push(path.join(dir, "playwright"));
  tries.push(path.join(path.dirname(process.execPath), "..", "lib", "node_modules", "playwright"));
  for (const t of tries) {
    try {
      return require(t);
    } catch {
      // 다음 자리
    }
  }
  console.error("playwright 를 찾지 못했습니다: npm install --no-save playwright && npx playwright install chromium");
  process.exit(2);
}

const BASE = (process.env.BASE || "http://localhost:3000").replace(/\/$/, "");
const NEED = ["content-security-policy", "content-security-policy-report-only", "x-frame-options", "x-content-type-options", "referrer-policy", "permissions-policy"];
const { chromium } = playwright();
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ko-KR" })).newPage();
const violations = [];
const missing = [];
page.on("console", (m) => {
  const t = m.text();
  if (t.startsWith("CSPV ")) violations.push(`${page.url()} ${t.slice(5)}`);
});
await page.addInitScript(() => {
  document.addEventListener("securitypolicyviolation", (e) => console.log(`CSPV ${e.disposition} ${e.violatedDirective} ${e.blockedURI}`));
});
async function open(p) {
  const res = await page.goto(BASE + p, { waitUntil: "networkidle" });
  const h = res?.headers() ?? {};
  for (const k of NEED) if (!h[k]) missing.push(`${p} ${k}`);
  if (h["x-powered-by"]) missing.push(`${p} x-powered-by 가 있음`);
  console.log(`${res?.status()} ${p}`);
}

for (const p of ["/", "/hospital", "/silson24", "/insurer", "/lab", "/nope"]) await open(p);
await page.request.post(BASE + "/api/session", { data: { userId: "u_kim" } });
for (const p of ["/home", "/gaps", "/upload", "/claim", "/claims", "/family", "/alerts", "/assistant"]) await open(p);
await page.request.post(BASE + "/api/gaps", { data: { consents: ["card", "history", "s24"] } });
await open("/gaps");
const first = await page.locator("a[href^='/gaps/']").first().getAttribute("href").catch(() => null);
if (first) await open(first);
await browser.close();

console.log(JSON.stringify({ base: BASE, missingHeaders: missing, violations: violations.length, examples: violations.slice(0, 10) }, null, 1));
process.exit(missing.length || violations.length ? 1 : 0);
