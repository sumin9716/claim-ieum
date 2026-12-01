#!/usr/bin/env node
/**
 * 시연 대본 리허설 (6차 A20 · 6차 검증 P5). docs/DEMO.md 의 '10분 대본'을 브라우저 두 개(휴대전화 폭 청구이음 · 넓은 화면 가상 기관)로
 * 차례대로 눌러 본다: ①~③ 찾기·바로 보내기(5분 대본의 앞부분) → ④ 종이 서류 K1 → ⑤ 목록에 없는 진료 K5 → ⑥ 가족 → ⑦ 병원 화면 → 마무리.
 * 구간마다 걸린 시간·누른 수·서류 읽기와 보내기를 기다린 시간, 대본과 화면이 어긋난 곳, 요청 수 제한(429)·서버 오류(5xx)·화면 예외를 센다.
 * 화면의 말이 기준이다 — 화면이 바뀌면 이 스크립트를 화면에 맞추고, 대본(DEMO.md)도 같이 고친다.
 *
 *   BASE=http://localhost:3000 node scripts/rehearse-demo.mjs          기계 속도로 (1분 안팎)
 *   REAL=1 BASE=… node scripts/rehearse-demo.mjs                       대본의 시각(0:00 · 4:00 · 6:00 · 7:00 · 9:00 · 10:00)에 맞춰 기다리며
 *   OUT=rehearsal.json …                                                결과를 파일로도 남긴다
 *   ITEMS=cheap …                                                       ⑦ 병원 새 수납을 재진진찰료 하나로 (기본: 대본의 세 항목)
 *
 * 종료 코드: 대본과 어긋난 곳·429·5xx·화면 예외가 하나라도 있으면 1.
 * 서버의 자료를 '시연 자료 처음으로 되돌리기'로 되돌린 뒤 찾기·청구·수납을 실제로 한다 — 리허설이 끝나면 시연 전에 다시 되돌리세요.
 * DEMO_OPERATOR_TOKEN 이 있는 서버면 OPERATOR_TOKEN 에 같은 값을 주세요(되돌리기에 쓴다).
 * playwright 는 package.json 에 넣지 않았다(e2e 와 같다): npm install --no-save playwright && npx playwright install chromium
 */
import fs from "node:fs";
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
const REAL = process.env.REAL === "1";
const ITEMS = process.env.ITEMS === "cheap" ? "cheap" : "script";
const SENIORS = ["김영자", "이순돌", "정만복", "한옥분", "박말순"];
const clean = (s) => String(s ?? "").replace(/​/g, "").replace(/\s+/g, " ").trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const out = { base: BASE, mode: REAL ? "real" : "fast", items: ITEMS, segs: [], mismatches: [], waits: [], status429: 0, status5xx: 0, problems: [] };
const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 100) / 10;
/** 대본의 시각(분:초)까지 기다린다 — REAL=1 일 때만 */
const at = async (mmss) => {
  if (!REAL) return;
  const [m, s] = mmss.split(":").map(Number);
  const w = (m * 60 + s) * 1000 - (Date.now() - t0);
  if (w > 0) await sleep(w);
};
let seg = null;
const begin = async (mmss, name) => { await at(mmss); seg = { script: mmss, name, start: sec(), clicks: 0, checks: 0, selects: 0, notes: [] }; };
const end = () => { seg.end = sec(); seg.dur = Math.round((seg.end - seg.start) * 10) / 10; out.segs.push(seg); };
/** 대본이 말하는 것이 화면에 있는가 — 없으면 멈추지 않고 어긋남으로 적는다 */
const want = async (desc, fn) => {
  try {
    const v = await fn();
    if (v === false) throw new Error("false");
    return v;
  } catch (e) {
    out.mismatches.push({ seg: seg?.script, desc, err: String(e.message).slice(0, 220) });
    return null;
  }
};
const timed = async (what, fn) => { const t = Date.now(); const v = await fn(); out.waits.push({ seg: seg.script, what, ms: Date.now() - t }); return v; };

const { chromium } = playwright();
const browser = await chromium.launch();

/** 휴대전화(또는 넓은 화면) 하나. 429·5xx·화면 예외를 센다 */
async function phone(label, width = 390) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, locale: "ko-KR", timezoneId: "Asia/Seoul" });
  ctx.setDefaultTimeout(30_000);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => out.problems.push(`${label} pageerror ${page.url()} ${e.message.slice(0, 200)}`));
  page.on("response", (r) => {
    if (r.status() === 429) { out.status429++; out.problems.push(`${label} HTTP 429 ${r.url()}`); }
    if (r.status() >= 500) { out.status5xx++; out.problems.push(`${label} HTTP ${r.status()} ${r.url()}`); }
  });
  page.on("dialog", (d) => d.accept().catch(() => {}));
  const P = {
    page,
    async go(p) { await page.goto(BASE + p); await P.settle(); },
    async settle() { await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {}); },
    async text(loc) { return clean(await loc.innerText()); },
  };
  return P;
}

// 시연 자료를 처음으로 (입구의 '↺ 시연 자료 처음으로 되돌리기'와 같다)
{
  const headers = { "content-type": "application/json", origin: BASE };
  if (process.env.OPERATOR_TOKEN) headers.authorization = `Bearer ${process.env.OPERATOR_TOKEN}`;
  const r = await fetch(BASE + "/api/demo/reset", { method: "POST", headers, body: "{}" });
  if (r.status === 429) out.status429++;
  if (r.status !== 200) { console.error(`시연 자료 되돌리기 실패: HTTP ${r.status}`); process.exit(1); }
}

const L = await phone("휴대전화");
const W = await phone("넓은 화면", 1280);
const p = L.page, w = W.page;

/** 받을 돈 목록의 접힌 칸('나머지 N건 보기' · 작은 금액 묶음 'N건 펼쳐 보기')을 편다 — 대본의 카드가 '지금 할 일' 밖에 있을 때 */
const unfold = async (pg) => {
  for (let i = 0; i < 30; i++) {
    const cl = pg.getByRole("main").locator("details:not([open]) > summary").filter({ hasText: /나머지 \d+건 보기|\d+건 펼쳐 보기/ }).filter({ visible: true });
    if (!(await cl.count().catch(() => 0))) return;
    await cl.first().click().catch(() => {});
  }
};
const C = async (P, loc, what) => { if (!(await loc.count().catch(() => 1))) await unfold(P.page); await loc.click(); seg.clicks++; seg.notes.push(what); };
const K = async (P, loc) => { if (!(await loc.count().catch(() => 1))) await unfold(P.page); await loc.check(); seg.checks++; };
/** 청구서 2단계·보내기 화면의 동의 칸을 모두 표시한다 */
const consents = async () => {
  const b = p.getByRole("group", { name: /동의/ }).getByRole("checkbox");
  const n = await b.count();
  for (let i = 0; i < n; i++) await K(L, b.nth(i));
  return n;
};
const enter = async (name) => {
  const list = SENIORS.includes(name) ? "계약자 고르기" : "가족 고르기";
  await L.go("/");
  await C(L, p.getByRole("list", { name: list }).getByRole("button", { name: new RegExp(`^${name}`) }), `입구 ${name}`);
  await p.waitForURL(/\/(home|family)/);
  await L.settle();
};
const leave = async () => {
  await C(L, p.getByRole("navigation", { name: "주 메뉴" }).getByRole("button", { name: "나가기" }), "나가기");
  await p.waitForURL((u) => u.pathname === "/");
};
/** 동의 전 처음 화면: 세 가지 동의 → 놓친 보험금 찾기 → 결과 보기. 찾기 결과 글을 돌려준다 */
const consentFind = async () => {
  for (const re of [/^1\. 카드 결제내역/, /^2\. 보험금 청구·지급 이력/, /^3\. 실손24 진료내역 조회/]) await K(L, p.getByRole("checkbox", { name: re }));
  await C(L, p.getByRole("button", { name: "놓친 보험금 찾기" }), "놓친 보험금 찾기");
  await timed("찾기", () => p.getByRole("heading", { name: "다 찾았어요" }).waitFor({ timeout: 90_000 }));
  const t = await L.text(p.getByRole("status").first());
  await C(L, p.getByRole("button", { name: "결과 보기" }), "결과 보기");
  await p.getByRole("region", { name: "받을 수 있는 돈" }).waitFor();
  return t;
};
/** 서류 한 장을 읽는 동안의 '읽는 중' 표시가 사라질 때까지 */
const waitRead = async () => {
  const r = p.locator(".reading");
  await r.first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
  await r.first().waitFor({ state: "detached", timeout: 120_000 });
};
/** 청구서 1단계 → 2단계(동의) → 보내기 화면 */
const toSendScreen = async () => {
  await p.getByRole("heading", { name: "어떤 진료를 청구할까요?" }).waitFor(); await L.settle();
  await C(L, p.getByRole("button", { name: "다음: 내용 확인하기" }), "다음: 내용 확인하기");
  await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor(); await L.settle();
  await consents();
  await C(L, p.getByRole("button", { name: "다음: 보내기 화면으로" }), "다음: 보내기 화면으로");
  await p.getByRole("heading", { name: "확인하고 보내 주세요" }).waitFor({ timeout: 60_000 }); await L.settle();
};

try {
  // ───── ①~③ 찾기 · 바로 보내기 (5분 대본 0:00~3:15) ─────
  await begin("0:00", "①~③ 찾기·바로 보내기");
  await L.go("/");
  await W.go("/hospital");
  await C(L, p.getByRole("button", { name: /김영자 님으로 시작하기/ }), "김영자 님으로 시작하기");
  await p.waitForURL(/\/home/); await L.settle();
  const kimFind = await consentFind();
  await want("김영자 10건", async () => /받을 수 있는 진료 10건/.test(kimFind));
  await want("K1 기한 46일", async () => /46일/.test(await L.text(p.getByRole("main"))));
  await C(L, p.getByRole("navigation", { name: "주 메뉴" }).getByRole("link", { name: "받을 돈" }), "받을 돈");
  await p.getByRole("heading", { name: "받을 돈", level: 1 }).waitFor(); await L.settle();
  const card = (h, d) => p.getByRole("article", { name: h }).filter({ hasText: d });
  await K(L, card("달구벌대학교병원", "2026년 4월 16일").getByRole("checkbox"));
  await K(L, card("범어든든내과의원", "2026년 7월 30일").getByRole("checkbox"));
  await C(L, p.getByRole("region", { name: "고른 건" }).getByRole("link", { name: "한꺼번에 청구서 준비" }), "한꺼번에 청구서 준비");
  await toSendScreen();
  await C(L, p.getByRole("button", { name: "보내기", exact: true }), "보내기");
  await timed("보내기", () => p.getByRole("heading", { name: "보냈어요" }).waitFor({ timeout: 120_000 }));
  await want("접수번호·실손24 전송번호", async () => /EP-\d{8}-\d{5}/.test(await L.text(p.getByRole("region", { name: "접수 내용" }))) && /실손24 전송번호/.test(await L.text(p.getByRole("region", { name: "접수 내용" }))));
  end();

  // ───── ④ 종이 서류 K1 (2분) ─────
  await begin("4:00", "④ 종이 서류 K1");
  await L.go("/gaps");
  await want("'수성튼튼정형외과의원 2024년 1월 12일' → 자세히 보기", async () => { await C(L, p.getByRole("link", { name: "자세히 보기 — 수성튼튼정형외과의원 2024년 1월 12일" }), "자세히 보기"); });
  await p.waitForURL(/\/gaps\/gc_/); await L.settle();
  await want("'서류가 더 필요해요'", async () => { await p.getByRole("region", { name: /서류가 더 필요해요/ }).waitFor({ timeout: 5000 }); return true; });
  await want("전산 청구 시행 전이라 종이 서류", async () => /전산 청구가 시작되기 전/.test(await L.text(p.getByRole("main"))));
  const photo = (label) => p.getByRole("button", { name: `📷 종이 사진 흉내(시연) — ${label}`, exact: true });
  for (const label of ["진료비 계산서·영수증", "진료비 세부내역서", "처방전"]) {
    const ok = await want(`'${label}' 사진 흉내 단추`, async () => { await photo(label).waitFor({ timeout: 8000 }); return true; });
    if (!ok) continue;
    await C(L, photo(label), `📷 ${label}`);
    await timed(`서류 읽기 ${label}`, waitRead);
    const verdict = await p.getByRole("article", { name: new RegExp(`^${label} — `) }).first().getAttribute("aria-label").catch(() => null);
    seg.notes.push(`판독 ${verdict}`);
  }
  await want("'청구서를 준비할 수 있어요'", async () => { await p.getByRole("heading", { name: /청구서를 준비할 수 있어요/ }).waitFor({ timeout: 10_000 }); return true; });
  await C(L, p.getByRole("main").getByRole("link", { name: /청구서 준비하기/ }).first(), "청구서 준비하기");
  await toSendScreen();
  await C(L, p.getByRole("button", { name: "보내기", exact: true }), "보내기");
  await timed("보내기(K1)", () => p.getByRole("heading", { name: "보냈어요" }).waitFor({ timeout: 120_000 }));
  await want("종이 서류만 — 실손24 전송번호 없음", async () => !/실손24 전송번호/.test(await L.text(p.getByRole("region", { name: "접수 내용" }))));
  await W.go("/hospital/37300015"); // (선택) 병원 화면의 그 날 수납 기록과 비교
  end();

  // ───── ⑤ 목록에 없는 진료 K5 (1분) ─────
  await begin("6:00", "⑤ 목록에 없는 진료 K5");
  await L.go("/gaps");
  await want("/gaps 아래 '목록에 없는 진료가 있나요?'", async () => { await C(L, p.getByRole("link", { name: /목록에 없는 진료가 있나요/ }), "목록에 없는 진료가 있나요?"); });
  await p.getByRole("heading", { name: "목록에 없는 진료 올리기" }).waitFor(); await L.settle();
  await C(L, p.getByRole("region", { name: /시연 도우미/ }).getByRole("button", { name: "📷 간이 외래 영수증 사진 흉내(시연)" }), "📷 간이 외래 영수증");
  await timed("서류 읽기 K5 → 새 건", () => p.waitForURL(/\/gaps\/gc_\w+\?up=new/, { timeout: 90_000 }));
  await L.settle();
  await want("올린 서류로 새 진료", async () => /올린 서류로 이 진료를 새로 찾았어요/.test(await L.text(p.getByRole("main"))));
  end();

  // ───── ⑥ 가족 — 최은서 → 이순돌 (2분). (미리) 이순돌 찾기도 이 구간 안에서 ─────
  await begin("7:00", "⑥ 가족");
  await leave();
  await enter("이순돌");
  const leeFind = await consentFind();
  await want("이순돌 18건", async () => /18건/.test(leeFind));
  await leave();
  await enter("최은서");
  await want("최은서는 바로 가족 화면", async () => /\/family/.test(p.url()));
  const fam = p.getByRole("listitem").filter({ hasText: "이순돌 님 (나는 딸)" });
  await C(L, fam.getByRole("button", { name: "이순돌 님 화면으로 들어가기" }), "이순돌 님 화면으로 들어가기");
  await p.waitForURL(/\/home/); await L.settle();
  const tile = p.getByRole("link", { name: /^\d+건 바로 보낼 수 있어요/ });
  // 같은 날 다른 건과 공제를 함께 나누는데 짝 건을 아직 담을 수 없는 건(내당약국)은 '바로 보낼 수 있어요'에서 따로 센다(waitMate)
  await want("'같은 날 다른 건과 함께 N건은 따로 셌어요'", async () => /같은 날 다른 건과 함께 \d+건은 따로 셌어요/.test(await L.text(tile)));
  seg.notes.push(`바로 보낼 수 있어요: ${(await L.text(tile)).slice(0, 60)}`);
  await C(L, tile, "N건 바로 보낼 수 있어요");
  await p.getByRole("heading", { name: "이순돌 님이 받을 돈" }).waitFor(); await L.settle();
  await C(L, p.getByRole("button", { name: /^바로 보낼 수 있는 \d+건 모두 고르기/ }), "바로 보낼 수 있는 N건 모두 고르기");
  await C(L, p.getByRole("region", { name: "고른 건" }).getByRole("link", { name: "한꺼번에 청구서 준비" }), "한꺼번에 청구서 준비");
  await p.getByRole("heading", { name: "이순돌 님의 청구서 준비" }).waitFor(); await L.settle();
  await C(L, p.getByRole("button", { name: "다음: 내용 확인하기" }), "다음: 내용 확인하기");
  await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor(); await L.settle();
  await C(L, p.getByRole("button", { name: "청구서 준비 끝내기" }), "청구서 준비 끝내기");
  await p.waitForURL(/\/claim\/cl_/, { timeout: 60_000 }); await L.settle();
  await want("딸에게는 보내기 단추가 없다 — '이순돌 님의 보내기를 기다리고 있어요'", async () => (await p.getByRole("button", { name: "보내기", exact: true }).count()) === 0
    && /이순돌 님의 보내기를 기다리고 있어요/.test(await L.text(p.getByRole("main"))));
  await leave();
  await enter("이순돌");
  await C(L, p.getByRole("banner").getByRole("link", { name: /^알림/ }), "알림(종)");
  await p.getByRole("heading", { name: "알림", level: 1 }).waitFor(); await L.settle();
  await C(L, p.getByRole("main").getByRole("link").filter({ hasText: "청구서를 준비했어요" }).first(), "그 알림");
  await p.waitForURL(/\/claims/); await L.settle();
  await C(L, p.getByRole("link", { name: "확인하고 보내기" }).first(), "확인하고 보내기");
  await p.getByRole("heading", { name: "확인하고 보내 주세요" }).waitFor(); await L.settle();
  await want("딸이 준비했다는 한 줄", async () => /딸 최은서 님이 준비했어요/.test(await L.text(p.getByRole("main"))));
  const nb = await consents();
  await want("동의 두 칸(가족이 대신 표시해 둘 수 없다 — 비어 있었다)", async () => nb === 2);
  await C(L, p.getByRole("button", { name: "보내기", exact: true }), "보내기");
  await timed("보내기(가족 준비)", () => p.getByRole("heading", { name: "보냈어요" }).waitFor({ timeout: 120_000 }));
  end();

  // ───── ⑦ 병원 화면 — 한옥분 (1분). (미리) 한옥분 찾기도 이 구간 안에서 ─────
  await begin("9:00", "⑦ 병원 화면");
  await leave();
  await enter("한옥분");
  const hanFind = await consentFind();
  await want("한옥분 13건", async () => /13건/.test(hanFind));
  await W.go("/hospital");
  await C(W, w.getByRole("link", { name: "수성튼튼정형외과의원" }).first(), "수성튼튼정형외과의원");
  await w.getByRole("heading", { name: "수성튼튼정형외과의원 원무 창구" }).waitFor();
  await want("'＋ 새 수납 등록'", async () => { await C(W, w.getByRole("link", { name: /새 수납 등록/ }).first(), "＋ 새 수납 등록"); });
  await w.getByRole("heading", { name: /1\. 환자와 진료/ }).waitFor(); await W.settle();
  const patient = w.getByRole("combobox", { name: /^환자/ });
  await patient.selectOption({ label: await patient.locator("option", { hasText: "한옥분" }).innerText() }); seg.selects++;
  await w.getByRole("combobox", { name: "결제 수단" }).selectOption({ index: 0 }); seg.selects++;
  const lines = ITEMS === "cheap" ? [/^재진진찰료\(의원\) AA254/] : [/^재진진찰료\(의원\) AA254/, /^무릎 X선\(2매\) GA410/, /^도수치료\(30분\) ZR121/];
  for (const re of lines) await C(W, w.getByRole("button", { name: re }), String(re));
  const submit = w.getByRole("button", { name: "수납 등록 · 서류 발급" });
  for (let i = 0; i < 40 && (await submit.isDisabled()); i++) await w.waitForTimeout(250);
  await C(W, submit, "수납 등록 · 서류 발급");
  await w.waitForURL(/\/visit\//, { timeout: 60_000 }); await W.settle();
  seg.visit = (await W.text(w.getByRole("main"))).match(/환자부담 총액\s*[\d,]+원/)?.[0] ?? null;
  await L.go("/home");
  await C(L, p.getByRole("button", { name: "다시 찾기" }), "다시 찾기");
  const res = p.getByRole("status").filter({ hasText: /받을 수 있는 진료|새로 찾은|찾지 못했/ }).first();
  await timed("다시 찾기", () => res.waitFor({ timeout: 60_000 }));
  seg.refind = await L.text(res);
  const newCase = await want("방금 진료가 새 건으로", async () => /새로 찾은 건은 1건/.test(seg.refind));
  if (newCase) {
    await L.go("/gaps");
    const jc = p.getByRole("article", { name: "수성튼튼정형외과의원" }).filter({ hasText: "2026년 11월 27일" });
    await C(L, jc.getByRole("link", { name: "청구서 준비하기" }), "청구서 준비하기");
    await toSendScreen();
    // 병원의 전산 응답 스위치를 끄고 보내면 아무것도 접수되지 않는다
    await W.go("/hospital/37300015?tab=link");
    const sw = w.getByRole("checkbox", { name: /실손24의 진료내역 조회와 서류 전송은 병원 전산에 그때그때 묻습니다/ });
    await want("실손24 연계 설정 탭의 스위치 끄기", async () => {
      await C(W, w.locator("label").filter({ has: sw }).getByText(/지금 응답함|응답 안 함/), "스위치 끄기");
      await w.locator("label").filter({ has: sw }).getByText("운영시간 외 · 점검 중 (응답 안 함)").waitFor();
      return true;
    });
    await p.reload(); await L.settle();
    await consents();
    await C(L, p.getByRole("button", { name: "보내기", exact: true }), "보내기(병원이 닫힘)");
    await want("'보내지 못했어요'", async () => { await p.getByRole("heading", { name: "보내지 못했어요" }).waitFor({ timeout: 60_000 }); return true; });
    await C(W, w.locator("label").filter({ has: sw }).getByText(/지금 응답함|응답 안 함/), "스위치 켜기");
    await w.locator("label").filter({ has: sw }).getByText("지금 응답함").waitFor();
    await C(L, p.getByRole("button", { name: /다시 보내 보기/ }), "다시 보내 보기");
    await want("다시 보내 접수", async () => { await p.getByRole("heading", { name: "보냈어요" }).waitFor({ timeout: 60_000 }); return true; });
  }
  end();

  await begin("10:00", "마무리");
  end();
} catch (e) {
  out.mismatches.push({ seg: seg?.script ?? null, desc: "리허설이 멈춤", err: String(e?.message ?? e).split("\n")[0].slice(0, 300) });
  if (seg && seg.end === undefined) end();
}
out.total = sec();
await browser.close();
if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(out, null, 2));

for (const s of out.segs) console.log(`${s.script.padStart(5)} ${s.name} — ${s.dur}초 · 누름 ${s.clicks} · 표시 ${s.checks}${s.selects ? ` · 고름 ${s.selects}` : ""}`);
for (const x of out.waits) console.log(`  기다림 ${x.seg} ${x.what}: ${(x.ms / 1000).toFixed(1)}초`);
console.log(JSON.stringify({ base: BASE, mode: out.mode, total: out.total, status429: out.status429, status5xx: out.status5xx, mismatches: out.mismatches, problems: out.problems.slice(0, 10) }, null, 1));
process.exit(out.mismatches.length || out.problems.length || out.status429 ? 1 : 0);
