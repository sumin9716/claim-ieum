#!/usr/bin/env node
/**
 * 보안 머리와 CSP 위반 점검 (6차 A13 · 6차 검증 O3·P4). 떠 있는 서버의 주요 화면을 브라우저(chromium)로 열어
 *   ① 응답 머리 5종(CSP·X-Frame-Options·nosniff·Referrer-Policy·Permissions-Policy)과 X-Powered-By 없음.
 *      CSP 는 운영 빌드(next start)면 전체 정책이 강제(Content-Security-Policy), 개발 서버면 강제 4개 + 전체가 Report-Only 여야 한다
 *   ② 브라우저가 CSP 위반(강제·알리기 모두)을 알린 횟수(securitypolicyviolation)
 * 를 센다. 화면만 여는 것이 아니라 6차 화면(/me·/print), 청구 상세(/claims/[id])·보험사 접수 상세(/insurer/[접수번호])를 열고,
 * 사진 찍기 칸에 사진을 넣어 올리기·실험실의 서류 미리 보기(blob:)·도우미 '말로 묻기'(마이크)를 한 번씩 누른다 —
 * 크로뮴의 가짜 장치(--use-fake-device-for-media-stream · --use-fake-ui-for-media-stream)로 카메라·마이크 허락 창 없이.
 *
 *   BASE=http://localhost:3000 node scripts/check-csp.mjs        종료 코드: 머리가 빠졌거나 위반이 있으면 1
 *
 * playwright 는 package.json 에 넣지 않았다(e2e 와 같다): npm install --no-save playwright && npx playwright install chromium
 * 그 서버의 자료로 찾기·청구서 보내기·사진 올리기를 한 번씩 한다(김영자) — 시연 서버에는 쓰지 마세요(e2e 처럼 전용 서버에).
 */
import { createRequire } from "node:module";
import path from "node:path";
import zlib from "node:zlib";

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
const NEED = ["content-security-policy", "x-frame-options", "x-content-type-options", "referrer-policy", "permissions-policy"];
/** 64×64 회색 PNG — 사진 칸·실험실 미리 보기에 넣는다 (판독은 '쓸 수 없는 사진'이 되어도 된다 — 보는 것은 CSP 다) */
function grayPng(size = 64) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 0; // 8비트 회색
  const raw = Buffer.alloc(size * (size + 1), 0xc8);
  for (let y = 0; y < size; y++) raw[y * (size + 1)] = 0; // 줄마다 거르기 없음
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const PNG = grayPng();
const { chromium } = playwright();
const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ko-KR" });
await context.grantPermissions(["camera", "microphone"], { origin: BASE }).catch(() => {});
const page = await context.newPage();
page.on("dialog", (d) => d.accept().catch(() => {}));
const violations = [];
const missing = [];
const modes = new Set();
const did = [];
page.on("console", (m) => {
  const t = m.text();
  if (t.startsWith("CSPV ")) violations.push(`${page.url()} ${t.slice(5)}`);
});
await page.addInitScript(() => {
  document.addEventListener("securitypolicyviolation", (e) => console.log(`CSPV ${e.disposition} ${e.violatedDirective} ${e.blockedURI}`));
  // 인쇄 창은 띄우지 않는다 (한 장 요약의 '인쇄하기' 단추)
  window.print = () => {};
});
async function open(p) {
  // 개발 서버는 앞 화면의 HMR 이 이동을 가로채 응답이 비는 때가 있다 — 한 번 더 연다
  const res = (await page.goto(BASE + p, { waitUntil: "networkidle" })) ?? (await page.goto(BASE + p, { waitUntil: "networkidle" }));
  const h = res?.headers() ?? {};
  for (const k of NEED) if (!h[k]) missing.push(`${p} ${k}`);
  if (h["x-powered-by"]) missing.push(`${p} x-powered-by 가 있음`);
  // 운영 빌드: 전체 정책 강제. 개발 서버: 강제 4개 + 전체 Report-Only — 둘 중 하나여야 한다
  const enforced = /default-src/.test(h["content-security-policy"] ?? "");
  if (!enforced && !/default-src/.test(h["content-security-policy-report-only"] ?? "")) missing.push(`${p} CSP 전체 정책(강제도 Report-Only 도 아님)`);
  modes.add(enforced ? "enforce" : "report-only");
  console.log(`${res?.status()} ${p}`);
  return res;
}
const api = async (method, p, data) => {
  const r = await page.request.fetch(BASE + p, { method, data, failOnStatusCode: false, headers: { origin: BASE } });
  let json = null;
  try { json = await r.json(); } catch { /* 본문 없음 */ }
  return { status: r.status(), json };
};

for (const p of ["/", "/hospital", "/silson24", "/insurer", "/lab", "/nope"]) await open(p);
await api("POST", "/api/session", { userId: "u_kim" });
for (const p of ["/home", "/gaps", "/upload", "/claim", "/claims", "/family", "/alerts", "/assistant"]) await open(p);
await api("POST", "/api/gaps", { consents: ["card", "history", "s24"] });
await open("/gaps");
const first = await page.locator("a[href^='/gaps/']").first().getAttribute("href").catch(() => null);
if (first) await open(first);
// 6차에 생긴 화면 — 내 정보(동의 거두기)·한 장 요약(인쇄)
for (const p of ["/me", "/print"]) await open(p);
// 운영 구성 — 찾아보기(검색은 서버가 한다: web → ops 라 connect-src 를 넓히지 않는다). 빈 화면과 결과 화면
for (const p of ["/search", `/search?q=${encodeURIComponent("정형외과")}`]) await open(p);
await page.getByRole("button", { name: /인쇄/ }).first().click({ timeout: 3000 }).then(() => did.push("인쇄 단추")).catch(() => {});

// 청구 상세·보험사 접수 상세: 실손24 로 바로 보낼 수 있는 건 하나를 보낸다
const cases = (await api("GET", "/api/gaps")).json?.cases ?? [];
const one = cases.find((c) => c.open && c.route === "s24" && c.nextAction === "send" && !c.waitMate);
if (one) {
  const d = await api("POST", "/api/claims", { caseIds: [one.id] });
  const id = d.json?.claim?.id;
  const sent = id ? await api("POST", `/api/claims/${id}/send`, { caseIds: [one.id] }) : null;
  if (id) await open(`/claims/${id}`);
  const receiptNo = sent?.json?.receiptNo;
  if (receiptNo) await open(`/insurer/${receiptNo}`);
  else missing.push(`청구서를 보내지 못해 /insurer/[접수번호] 를 열지 못함 (${sent?.status ?? d.status})`);
} else missing.push("바로 보낼 수 있는 건이 없어 /claims/[id]·/insurer/[접수번호] 를 열지 못함");

// 사진 찍기(휴대전화에서는 카메라가 열리는 칸)에 사진을 넣어 올린다 — 올린 뒤의 결과·작은 사진까지
await open("/upload");
const camera = page.locator("input[type=file][capture]").first();
if (await camera.count()) {
  const done = page.waitForResponse((r) => r.url().includes("/api/docs") && r.request().method() === "POST", { timeout: 30_000 }).catch(() => null);
  await camera.setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: PNG });
  await done;
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(1500);
  did.push("사진 찍기 칸에 사진 올리기");
}
// 실험실: '내 이미지 올리기'에서 고른 서류의 미리 보기(blob:)
const lab = await open("/lab");
if (lab?.status() === 200) await page.getByRole("button", { name: "내 이미지 올리기" }).click({ timeout: 5000 }).catch(() => {});
if (lab?.status() === 200 && (await page.locator("input[type=file]").count())) {
  await page.locator("input[type=file]").first().setInputFiles({ name: "doc.png", mimeType: "image/png", buffer: PNG });
  await page.locator("img[src^='blob:']").first().waitFor({ timeout: 10_000 }).then(() => did.push("실험실 미리 보기(blob:)")).catch(() => missing.push("실험실 미리 보기(blob:) 가 보이지 않음"));
}
// 도우미 '말로 묻기' (마이크 — 가짜 장치)
await open("/assistant");
const mic = page.getByRole("button", { name: "말로 묻기" });
if (await mic.count()) {
  await mic.click();
  await page.getByRole("button", { name: "알겠어요, 말할게요" }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(2000);
  did.push("말로 묻기");
}
await browser.close();

console.log(JSON.stringify({ base: BASE, cspMode: [...modes], did, missingHeaders: missing, violations: violations.length, examples: violations.slice(0, 10) }, null, 1));
process.exit(missing.length || violations.length ? 1 : 0);
