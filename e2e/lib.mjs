/**
 * 전 구간 시험의 뼈대: 시나리오·단계 등록, 실행, 단언, 갈무리.
 *
 * 시나리오는 단계의 차례다. 단계 하나가 실패하면 그 시나리오의 남은 단계는 '앞 단계 실패로 실행 못 함'으로 적고
 * 다음 시나리오로 넘어간다(시나리오끼리는 되도록 서로 기대지 않게 썼다). 실패가 하나라도 있으면 종료 코드 1.
 * 단계를 일부러 건너뛰는 기능은 두지 않았다 — 화면이 막히면 실패로 남아야 한다.
 */
import fs from "node:fs";
import path from "node:path";

export const scenarios = [];

/** 시나리오 등록. define(s) 안에서 s.step(이름, async (c) => …) 으로 단계를 차례로 적는다 */
export function scenario(key, title, define, opts = {}) {
  const steps = [];
  define({ step: (name, fn) => steps.push({ name, fn }) });
  scenarios.push({ key, title, steps, width: opts.width ?? 420, height: opts.height ?? 900, fontStep: opts.fontStep ?? null, speech: !!opts.speech });
}

export class Check extends Error {}

/** 단언: 거짓이면 그 단계를 실패로 만든다 */
export function ok(cond, message) {
  if (!cond) throw new Check(message);
}
export function eq(actual, expected, what) {
  if (actual !== expected) throw new Check(`${what}: 기대 ${JSON.stringify(expected)} / 실제 ${JSON.stringify(actual)}`);
}
export function match(text, re, what) {
  if (!re.test(String(text ?? ""))) throw new Check(`${what}: ${re} 와 맞지 않음 — 실제 ${JSON.stringify(String(text ?? "").slice(0, 300))}`);
}

/** 화면 문구 비교용: 줄바꿈 자리(U+200B)와 겹친 공백을 지운다 (금액 범위에 보이지 않는 줄바꿈 자리가 들어 있다) */
export const clean = (s) => String(s ?? "").replace(/​/g, "").replace(/\s+/g, " ").trim();

const slug = (s) => s.replace(/[^\w가-힣]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

export function makeRunner({ base, browser, shotsDir, log }) {
  const results = [];
  /** 시나리오 사이에 넘겨줄 값 (예: A 에서 보낸 청구서 번호를 A2 가 본다) */
  const shared = {};
  /** 화면 예외와 서버 5xx — 마지막에 한꺼번에 본다 */
  const problems = [];

  /**
   * height: 창 높이(기본 900). fontStep: 글씨 크기 단계(2 = 130%)를 처음부터 둔다. speech: 읽어 주기를 소리 대신 window.__spoken 에 쌓는다
   * (6차 A03 — 어르신 검토 스크립트의 360×740·130% 와 읽어 주기 글 검사)
   */
  async function newPage(width, height = 900, fontStep = null, speech = false) {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, locale: "ko-KR", timezoneId: "Asia/Seoul" });
    if (fontStep !== null) await ctx.addInitScript((n) => { try { localStorage.setItem("fontStep", String(n)); } catch { /* 저장 못 해도 된다 */ } }, fontStep);
    if (speech) {
      await ctx.addInitScript(() => {
        window.__spoken = [];
        const fake = { speaking: false, cancel() {}, speak(u) { window.__spoken.push(u.text); }, getVoices() { return []; } };
        Object.defineProperty(window, "speechSynthesis", { value: fake, configurable: true });
        window.SpeechSynthesisUtterance = function SpeechSynthesisUtterance(t) { this.text = t; };
      });
    }
    ctx.setDefaultTimeout(20_000);
    // 개발 서버는 처음 여는 경로를 그때 컴파일하므로 화면 이동은 넉넉히 기다린다
    ctx.setDefaultNavigationTimeout(90_000);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => problems.push(`화면 예외 ${page.url().replace(base, "")} — ${e.message.slice(0, 200)}`));
    page.on("response", (r) => {
      if (r.status() >= 500) problems.push(`HTTP ${r.status()} ${r.request().method()} ${r.url().replace(base, "")}`);
    });
    // '연결 끊기' 같은 확인 창은 받아들인다
    page.on("dialog", (d) => d.accept().catch(() => {}));
    return { ctx, page };
  }

  function helpers(page, key, state) {
    const c = {
      base, page, state, shared,
      /** 지금 돌고 있는 단계의 번호 (A-03 같은) — 갈무리 파일 이름에 쓴다 */
      stepId: key,
      /** 화면 이동. 개발 서버에서는 화면이 그려진 뒤 단추가 살아나기까지(하이드레이션) 잠깐 걸려, 조용해질 때까지 기다린다 */
      async go(pathname) {
        await page.goto(base + pathname);
        await c.settle();
      },
      async settle() {
        await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
      },
      /**
       * 쿠키가 같이 가는 API 호출.
       * 연결을 다시 쓰지 않는다(connection: close): 서버가 쉬던 keep-alive 연결을 닫는 순간 그 연결로 요청이 나가면
       * ECONNRESET 이 나는데(첫 전체 실행의 C-05), 이는 앱이 아니라 시험 쪽 연결 재사용 문제다.
       * 그래도 끊기면 읽기(GET)만 한 번 다시 묻는다 — 쓰기 요청은 두 번 보내지 않는다.
       */
      async api(method, pathname, data) {
        const send = () => page.request.fetch(base + pathname, {
          method, data, failOnStatusCode: false, headers: { connection: "close" },
        });
        let r;
        try {
          r = await send();
        } catch (e) {
          if (method !== "GET" || !/ECONNRESET|socket hang up/.test(String(e?.message))) throw e;
          r = await send();
        }
        let json = null;
        try { json = await r.json(); } catch { /* 본문이 JSON 이 아닐 수 있다(이미지 등) */ }
        return { status: r.status(), json, headers: r.headers() };
      },
      /** 글이 화면에 보일 때까지 기다린다 */
      async see(text, opts = {}) {
        const loc = (opts.in ?? page).getByText(text, { exact: opts.exact ?? false }).first();
        try {
          await loc.waitFor({ state: "visible", timeout: opts.timeout ?? 20_000 });
        } catch {
          throw new Check(`화면에 보여야 하는 글이 없음: ${text}`);
        }
        return loc;
      },
      /** 글이 화면에 없어야 한다 */
      async notSee(text, opts = {}) {
        const n = await (opts.in ?? page).getByText(text, { exact: opts.exact ?? false }).count();
        if (n > 0) throw new Check(`화면에 없어야 하는 글이 있음: ${text}`);
      },
      async text(locator) {
        return clean(await locator.innerText());
      },
      /** 통과한 화면도 남겨 둔다 (문서·시연 준비에 쓴다) */
      async shot(name) {
        await c.settle();
        const file = path.join(shotsDir, `${c.stepId}-${slug(name)}.png`);
        await page.screenshot({ path: file, fullPage: true }).catch(() => {});
      },
    };
    return c;
  }

  async function runScenario(sc) {
    const { ctx, page } = await newPage(sc.width, sc.height, sc.fontStep, sc.speech);
    const c = helpers(page, sc.key, {});
    log(`\n■ ${sc.key}. ${sc.title}`);
    let broken = null;
    for (let i = 0; i < sc.steps.length; i++) {
      const st = sc.steps[i];
      const id = `${sc.key}-${String(i + 1).padStart(2, "0")}`;
      if (broken) {
        results.push({ id, scenario: sc.key, name: st.name, status: "blocked", by: broken });
        log(`  · ${id} ${st.name} — 앞 단계(${broken}) 실패로 실행 못 함`);
        continue;
      }
      const t0 = Date.now();
      c.stepId = id;
      try {
        await st.fn(c);
        const ms = Date.now() - t0;
        results.push({ id, scenario: sc.key, name: st.name, status: "pass", ms });
        log(`  ✓ ${id} ${st.name} (${(ms / 1000).toFixed(1)}초)`);
      } catch (e) {
        const ms = Date.now() - t0;
        const shot = path.join(shotsDir, `FAIL-${id}.png`);
        await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
        // 접근성 트리도 남긴다 — 어떤 문구·단추가 실제로 있었는지 바로 볼 수 있다
        const tree = await page.locator("body").ariaSnapshot({ timeout: 5000 }).catch(() => "(접근성 트리를 읽지 못함)");
        fs.writeFileSync(path.join(shotsDir, `FAIL-${id}.txt`), `${page.url()}\n\n${tree}\n`);
        const message = (e instanceof Check ? e.message : String(e?.message ?? e)).split("\n").slice(0, 6).join("\n      ");
        results.push({ id, scenario: sc.key, name: st.name, status: "fail", ms, message, url: page.url().replace(base, ""), shot });
        log(`  ✗ ${id} ${st.name} (${(ms / 1000).toFixed(1)}초)`);
        log(`      실패: ${message}`);
        log(`      화면: ${page.url().replace(base, "")}`);
        log(`      갈무리: ${path.relative(process.cwd(), shot)} (+ 같은 이름의 .txt)`);
        broken = id;
      }
    }
    await ctx.close();
  }

  return { results, shared, problems, runScenario };
}
