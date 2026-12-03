/**
 * 전 구간 시나리오 A~J (I 는 폭 360px·글씨 130% 의 사용성, J 는 2~5차 검토의 새 항목). 가상 인물과 기준일(2026-11-27)이 고정이라 건수·금액·남은 날수를 그대로 단언한다.
 * 선택자는 역할·이름(접근성 트리) 기준이다 — 어르신이 화면에서 읽는 말이 바뀌면 시험도 같이 알게 된다.
 *
 * 닻 진료(가상 데이터에 일부러 심어 둔 건 — docs/DATA.md):
 *   K1  김영자 · 수성튼튼정형외과의원 · 2024-01-12 · 의원 전산 청구 시행 전 → 종이 서류, 기한 46일 남음
 *   K3a 김영자 · 달구벌대학교병원 · 2026-04-16 외래(백내장 수술 전 검사) · 실손24 로 바로 보냄
 *   K7  김영자 · 범어든든내과의원 · 2026-07-30 · 영양주사(보상 제외)가 섞여 서류를 읽으면 금액이 줄어든다
 *   K5  김영자 · 수성맑은빛안과의원 · 2026-10-28 · 현금·미연계 → 찾기에 안 나오고 영수증 사진으로만
 */
import { createRequire } from "node:module";
import { clean, eq, match, ok, scenario } from "./lib.mjs";

// ───────────────────────── 여러 시나리오가 같이 쓰는 동작 ─────────────────────────

const SENIORS = ["김영자", "이순돌", "정만복", "한옥분", "박말순"];
const USER_ID = { 김영자: "u_kim", 이순돌: "u_lee", 정만복: "u_jung", 한옥분: "u_han", 박말순: "u_parkms", 박지훈: "u_park", 최은서: "u_choi", 윤서연: "u_yoon" };
const ALL_CONSENTS = { consents: ["card", "history", "s24"] };

/** 입구에서 인물을 눌러 들어간다 (본인확인은 모의) */
async function enter(c, name) {
  const list = SENIORS.includes(name) ? "계약자 고르기" : "가족 고르기";
  // 개발 서버에서는 단추가 살아나기 전에 누르면 아무 일도 일어나지 않을 수 있어 몇 번 다시 눌러 본다
  for (let i = 0; ; i++) {
    await c.go("/");
    await c.page.getByRole("list", { name: list }).getByRole("button", { name: new RegExp(`^${name}`) }).click();
    try {
      await c.page.waitForURL(/\/(home|family)(\?|$)/, { timeout: 15_000 });
      break;
    } catch (e) {
      if (i >= 2) throw e;
    }
  }
  await c.settle();
}

/** 화면을 거치지 않고 들어간다 — 준비 단계에서만 쓴다 */
async function enterQuick(c, name, actingFor) {
  const r = await c.api("POST", "/api/session", { userId: USER_ID[name] });
  eq(r.status, 200, `${name} 으로 들어가기`);
  if (actingFor) eq((await c.api("POST", "/api/acting", { seniorId: USER_ID[actingFor] })).status, 200, `${actingFor} 화면으로 들어가기`);
}

/** 첫 화면에서 세 가지에 동의하고 '놓친 보험금 찾기'를 누른다 */
async function consentAndFind(c) {
  const p = c.page;
  const find = p.getByRole("button", { name: "놓친 보험금 찾기" });
  ok(await find.isDisabled(), "동의 전에는 찾기 단추가 꺼져 있어야 한다");
  await p.getByRole("checkbox", { name: /^1\. 카드 결제내역/ }).check();
  await p.getByRole("checkbox", { name: /^2\. 보험금 청구·지급 이력/ }).check();
  ok(await find.isDisabled(), "두 가지만 동의하면 찾기 단추가 꺼져 있어야 한다");
  await c.see("지금 2/3");
  await p.getByRole("checkbox", { name: /^3\. 실손24 진료내역 조회/ }).check();
  ok(await find.isEnabled(), "세 가지 모두 동의하면 찾기 단추가 켜져야 한다");
  await find.click();
  await p.getByRole("heading", { name: "다 찾았어요" }).waitFor({ timeout: 60_000 });
}

/** 받을 돈 목록의 카드 하나 (병원 이름 + 날짜 글로 고른다) */
const card = (c, hospital, dateText) => c.page.getByRole("article", { name: hospital }).filter({ hasText: dateText });

/**
 * 받을 돈 목록의 접힌 칸('나머지 N건 보기' · 작은 금액 묶음 'N건 펼쳐 보기')을 모두 편다.
 * (6차 A03) 목록은 맨 위 '지금 할 일' 몇 건만 먼저 보여 주고 나머지는 접어 둔다 — 카드를 고르거나 세는 단계는 먼저 편다
 */
async function openList(c) {
  const p = c.page;
  for (let i = 0; i < 30; i++) {
    const closed = p.getByRole("main").locator("details:not([open]) > summary").filter({ hasText: /나머지 \d+건 보기|\d+건 펼쳐 보기/ }).filter({ visible: true });
    if (!(await closed.count())) return;
    await closed.first().click();
  }
}

/** 그 사람의 건을 API 로 읽는다 (화면에 안 나오는 id 를 얻거나 상태를 확인할 때) */
async function casesOf(c) {
  const r = await c.api("GET", "/api/gaps");
  eq(r.status, 200, "GET /api/gaps");
  return r.json.cases;
}

/** 서류 한 장을 읽는 동안의 '읽는 중' 표시가 사라질 때까지 */
async function waitRead(c) {
  const reading = c.page.locator(".reading");
  await reading.first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
  await reading.first().waitFor({ state: "detached", timeout: 90_000 });
}

/** 청구서 준비 2단계(내용 확인)의 동의 칸을 모두 표시한다 */
async function checkAllConsents(c) {
  const boxes = c.page.getByRole("group", { name: /동의/ }).getByRole("checkbox");
  const n = await boxes.count();
  ok(n >= 1, "동의 칸이 있어야 한다");
  for (let i = 0; i < n; i++) await boxes.nth(i).check();
}

// ───────────────────────── A. 김영자: 찾기 → 실손24 건 2개 청구 → 접수 ─────────────────────────

scenario("A", "김영자(본인) — 찾기 → 연결된 병원 진료 2건 청구 → 접수·서류 검토", (s) => {
  s.step("입구에서 김영자로 들어가면 동의 화면이 나온다", async (c) => {
    await c.go("/");
    await c.see("시연용 모의 화면");
    await enter(c, "김영자");
    await c.page.getByRole("heading", { name: "김영자 님, 안녕하세요" }).waitFor();
    // (6차 검증 P2) 동의 칸·찾기 단추가 큰 글씨에서도 첫 화면 안에 들게 카드 제목을 한 줄로 줄였다 — 전에는 '먼저 세 가지 조회에 동의해 주세요'
    await c.page.getByRole("heading", { name: "세 가지 조회 동의" }).waitFor();
    // 금융위 발표 방식(카드 결제 × 청구 이력)에 무엇을 더한 모의 화면인지 밝힌다 — '같은 방식'이라고 하지 않는다 (v3 검토 fidelity-15)
    await c.see("카드 결제내역 × 신용정보원 청구 이력 대조");
    await c.see("실손24 연결 병원의 진료내역 조회를 더한 모의 화면이에요");
    await c.notSee("와 같은 방식");
    await c.shot("동의 전");
  });

  s.step("세 가지에 동의해야 찾기가 켜지고, 찾으면 받을 수 있는 진료 10건이 나온다", async (c) => {
    await consentAndFind(c);
    const found = await c.text(c.page.getByRole("status").first());
    match(found, /받을 수 있는 진료 10건/, "찾기 결과");
    // 찾은 직후의 금액은 어림이라는 단서 (v3 검토 fidelity-5)
    match(found, /약 936,140원이에요\. 서류를 읽기 전의 어림이라 서류와 심사에 따라 달라질 수 있어요/, "찾기 결과의 어림 단서");
    await c.shot("찾기 결과");
    await c.page.getByRole("button", { name: "결과 보기" }).click();
    await c.page.getByRole("region", { name: "받을 수 있는 돈" }).waitFor();
  });

  s.step("요약: 10건 · 약 936,140원 · 기한 임박 1건(46일 남음) · 바로 보냄 3건 · 서류 필요 7건", async (c) => {
    const p = c.page;
    const hero = await c.text(p.getByRole("region", { name: "받을 수 있는 돈" }));
    match(hero, /약 936,140원/, "받을 수 있는 돈");
    match(hero, /청구하지 않은 진료 ?10건/, "미청구 건수");
    const urgent = p.getByRole("region", { name: /기한이 얼마 남지 않았어요/ });
    eq(await urgent.getByRole("listitem").count(), 1, "기한 임박 건수");
    const u = await c.text(urgent);
    match(u, /수성튼튼정형외과의원/, "임박 건의 병원");
    match(u, /2027년 1월 12일까지/, "임박 건의 기한");
    match(u, /46일 남음/, "임박 건의 남은 날");
    await p.getByRole("link", { name: /^3건 바로 보낼 수 있어요/ }).waitFor();
    await p.getByRole("link", { name: /^7건 서류가 필요해요/ }).waitFor();
    // 기한일 당일까지 청구할 수 있다 — 'N일 뒤면 청구할 수 없어요'는 하루 앞당긴 말이었다 (v3 검토 fidelity-10)
    const next = await c.text(p.getByRole("region", { name: "다음 할 일" }));
    match(next, /수성튼튼정형외과의원 진료는 2027년 1월 12일까지 청구할 수 있어요\(46일 남음\)/, "다음 할 일");
    ok(!/뒤면 청구할 수 없어요/.test(next), "다음 할 일이 기한을 하루 앞당겨 말하면 안 된다");
    await c.shot("요약");
  });

  s.step("받을 돈 목록: 맨 위는 청구공백 점수 1위(달구벌대학교병원 4/30 입원), 기한이 임박한 K1 은 위 3건 안, 청구 대상이 아닌 30건은 사유별로", async (c) => {
    const p = c.page;
    await p.getByRole("navigation", { name: "주 메뉴" }).getByRole("link", { name: "받을 돈" }).click();
    await p.getByRole("heading", { name: "받을 돈", level: 1 }).waitFor();
    await c.settle();
    const cards = p.getByRole("main").getByRole("article");
    // (6차 A03) 맨 위 '지금 할 일 3건'만 먼저 보이고 나머지 7건은 접혀 있다 — 펴면 10건
    await p.getByRole("heading", { name: "지금 할 일 3건", level: 2 }).waitFor();
    eq(await cards.count(), 3, "먼저 보이는 건수");
    // (6차 A08) 순서는 청구공백 점수 v2 — 1위는 받을 돈이 큰 입원(달구벌대학교병원 2026-04-30), 기한 46일의 K1 은 위 3건 안
    const first = await c.text(cards.first());
    match(first, /달구벌대학교병원/, "맨 위 건의 병원");
    match(first, /2026년 4월 30일/, "맨 위 건의 진료일(입원)");
    const top3 = (await cards.allInnerTexts()).map(clean);
    const k1 = top3.find((t) => /수성튼튼정형외과의원/.test(t) && /2024년 1월 12일/.test(t));
    ok(k1, `K1 이 위 3건 안에 있어야 한다 — ${top3.map((t) => t.slice(0, 30)).join(" / ")}`);
    match(k1, /청구 기한 46일 남음/, "K1 의 기한 표시");
    match(k1, /전산 청구가 시작되기 전의 진료/, "K1 이 종이 서류 경로인 까닭");
    match(k1, /청구 기한이 46일 남았어요/, "K1 이 위에 있는 까닭(우선순위 한 줄)");
    await openList(c);
    eq(await cards.count(), 10, "목록의 건수(편 뒤)");
    // 작은 금액 3건(범어든든내과의원 300원씩)은 한 줄 묶음 (6차 A08 batchKey)
    await p.getByRole("region", { name: /범어든든내과의원 작은 금액 3건 묶음/ }).waitFor();
    // 거르기
    await p.getByRole("button", { name: /^기한 임박 1/ }).click();
    eq(await cards.count(), 1, "기한 임박으로 거른 건수");
    await p.getByRole("button", { name: /^바로 보낼 수 있는 건 3/ }).click();
    eq(await cards.count(), 3, "바로 보낼 수 있는 건으로 거른 건수");
    await p.getByRole("button", { name: /^전체 10/ }).click();
    await openList(c);
    eq(await cards.count(), 10, "전체로 되돌린 건수");
    const skipped = p.getByRole("region", { name: /청구 대상이 아닌 진료 30건/ });
    await skipped.getByText("이미 청구했어요 — 2건").waitFor();
    await skipped.getByText("내가 내는 몫보다 적어요 — 28건").waitFor();
    await c.shot("받을 돈 목록");
  });

  s.step("연결된 병원 진료 2건(달구벌대학교병원 4/16, 범어든든내과 7/30)을 골라 청구서를 준비한다", async (c) => {
    const p = c.page;
    await openList(c);
    await card(c, "달구벌대학교병원", "2026년 4월 16일").getByRole("checkbox").check();
    await card(c, "범어든든내과의원", "2026년 7월 30일").getByRole("checkbox").check();
    const bar = p.getByRole("region", { name: "고른 건" });
    match(await c.text(bar), /2건을 골랐어요/, "고른 건 띠");
    await bar.getByRole("link", { name: "한꺼번에 청구서 준비" }).click();
    await p.getByRole("heading", { name: "어떤 진료를 청구할까요?" }).waitFor();
    await c.settle();
    eq(await p.getByRole("main").getByRole("checkbox", { checked: true }).count(), 2, "미리 표시된 진료 수");
    const total = await c.text(p.getByRole("region", { name: "고른 진료 합계" }));
    match(total, /2건/, "고른 진료 수");
    match(total, /약 104,800원/, "보내기 전 어림 (63,300 + 41,500)");
    await p.getByRole("button", { name: "다음: 내용 확인하기" }).click();
    await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor();
    match(await c.text(p.getByRole("region", { name: "보험금 받는 계좌와 보험" })), /우체국 7014\*\*-02-\*\*\*123/, "본인 명의 계좌");
    await c.shot("내용 확인");
    // 동의하지 않으면 넘어가지 않는다
    await p.getByRole("button", { name: "다음: 보내기 화면으로" }).click();
    await p.getByRole("alert").filter({ hasText: /동의/ }).first().waitFor();
    await checkAllConsents(c);
    await p.getByRole("button", { name: "다음: 보내기 화면으로" }).click();
    await p.waitForURL(/\/claim\/cl_/, { timeout: 60_000 });
    await p.getByRole("heading", { name: "확인하고 보내 주세요" }).waitFor();
    c.shared.claimA = p.url().match(/\/claim\/(cl_[a-z0-9]+)/)[1];
  });

  s.step("보내기 → 접수번호와 실손24 전송번호가 나온다", async (c) => {
    const p = c.page;
    await c.settle();
    await p.getByRole("button", { name: "보내기", exact: true }).click();
    await p.getByRole("heading", { name: "보냈어요" }).waitFor({ timeout: 120_000 });
    await c.see("우체국보험에 접수됐어요.");
    const box = await c.text(p.getByRole("region", { name: "접수 내용" }));
    const receipt = box.match(/EP-\d{8}-\d{5}/);
    ok(receipt, `접수번호(EP-날짜-일련번호)가 보여야 한다 — 실제: ${box}`);
    const tx = box.match(/실손24 전송번호\s*(\S+)/);
    ok(tx, `실손24 전송번호가 보여야 한다 — 실제: ${box}`);
    match(box, /우체국 7014\*\*-02-\*\*\*123/, "받는 계좌");
    c.shared.receiptA = receipt[0];
    c.shared.txA = tx[1];
    c.shared.sentAtA = Date.now();
    await c.shot("보냈어요");
  });

  s.step("받은 서류 4장을 읽고 나면 예상액이 104,800원 → 63,300원으로 확정된다(영양주사 제외)", async (c) => {
    const p = c.page;
    const read = p.getByRole("region", { name: "서류 읽기" });
    await read.getByText("서류 4장을 모두 읽었어요").waitFor({ timeout: 150_000 });
    const t = await c.text(read);
    match(t, /보내기 전 어림: 약 104,800원/, "보내기 전 어림");
    match(t, /서류를 읽은 뒤: 약 63,300원/, "서류를 읽은 뒤 금액");
    await c.shot("서류 읽기 끝");
  });

  s.step("청구 내역: 접수된 청구에 서류 읽기 완료와 확정 예상액이 보인다", async (c) => {
    const p = c.page;
    await p.getByRole("link", { name: "청구 내역에서 진행 보기" }).click();
    await p.waitForURL(new RegExp(`/claims/${c.shared.claimA}`));
    await c.settle();
    const main = await c.text(p.getByRole("main"));
    match(main, new RegExp(c.shared.receiptA), "청구 상세의 접수번호");
    match(main, /63,300원/, "청구 상세의 확정 예상액");
    match(main, /영양/, "보상 제외 사유(영양주사)가 진료별 계산에 보여야 한다");
    await c.shot("청구 상세");
    await p.getByRole("navigation", { name: "주 메뉴" }).getByRole("link", { name: "청구 내역" }).click();
    await p.getByRole("heading", { name: "청구 내역", level: 1 }).waitFor();
    await c.settle();
    const list = await c.text(p.getByRole("main"));
    match(list, new RegExp(c.shared.receiptA), "청구 내역의 접수번호");
    match(list, /확정 예상액 약 63,300원/, "청구 내역의 확정 예상액");
    match(list, /서류를 읽고 계산했어요/, "청구 내역의 서류 읽기 완료 표시");
    await c.shot("청구 내역");
  });

  s.step("실손24 중계 화면: 전송 이력에 그 전송번호가 있고 이름은 가려져 있다", async (c) => {
    const p = c.page;
    await c.go("/silson24#transmissions");
    await c.see("실제 실손24·보험개발원과 연결되지 않습니다");
    const row = p.getByRole("row").filter({ hasText: c.shared.txA }).first();
    await row.waitFor();
    const t = await c.text(row);
    ok(!t.includes("김영자"), `전송 이력에 이름이 그대로 나오면 안 된다 — 실제: ${t}`);
    match(t, /김[*＊○●]자|김\*+/, "가린 이름");
    match(t, /우체국보험/, "받는 보험사");
    await c.shot("실손24 전송 이력");
  });

  s.step("우체국보험 접수함: 접수 건과 청구이음이 붙인 서류 검토 결과가 보인다", async (c) => {
    const p = c.page;
    await c.go("/insurer");
    await c.see("실제 우체국보험");
    await p.getByRole("link", { name: c.shared.receiptA }).first().click();
    await p.waitForURL(new RegExp(`/insurer/${c.shared.receiptA}`));
    await c.settle();
    const t = await c.text(p.getByRole("main"));
    match(t, /서류 검토 결과/, "서류 검토 결과 구역");
    match(t, /63,300원/, "검토 뒤 예상액");
    match(t, /달구벌대학교병원/, "접수된 진료");
    match(t, /범어든든내과의원/, "접수된 진료");
    match(t, new RegExp(c.shared.txA), "실손24 전송번호");
    // (6차 A10) 담당자 점검표 — 같은 진료·이상 신호·금액·출처·전송 다섯 줄, 확인할 줄은 '⚠ 확인 필요'
    const checks = p.getByRole("region", { name: "점검표 (모의)" });
    eq(await checks.getByRole("listitem").count(), 5, "점검표 줄 수");
    match(await c.text(checks), /자동으로 거절하지 않고/, "점검표의 모의 안내");
    await c.shot("우체국보험 접수 건");
  });
});

/** 찾기를 아직 안 한 사람이면 API 로 동의·찾기를 해 둔다 (다른 시나리오에 기대지 않으려는 준비) */
async function ensureFound(c) {
  const r = await c.api("GET", "/api/gaps");
  eq(r.status, 200, "GET /api/gaps");
  if (!r.json.summary?.linked) eq((await c.api("POST", "/api/gaps", ALL_CONSENTS)).status, 200, "동의하고 찾기");
}

/** 건 상세 화면의 시연 단추: 그 진료의 가상 서류를 종이 사진처럼 만들어 올린다 */
const demoPhoto = (c, label) => c.page.getByRole("button", { name: `📷 종이 사진 흉내(시연) — ${label}`, exact: true });
/** 올린 서류 카드 (이름은 "서류 종류 — 판정") */
const docCard = (c, label, verdict) => c.page.getByRole("article", { name: `${label} — ${verdict}` });
/** (6차 A09) 서류 카드의 읽은 값·검산 결과는 '✓ 맞게 읽었어요 — 읽은 값 보기'로 접혀 있다 — 펴서 읽는다 */
async function openDocMore(doc) {
  const d = doc.locator("details.doc-more");
  if (!(await d.evaluate((el) => el.open))) await d.locator("summary").click();
}
/** "… 17,200원" 같은 글에서 금액만 */
const wonIn = (text, label) => {
  const m = clean(text).match(new RegExp(`${label}\\s*([\\d,]+)원`));
  return m ? Number(m[1].replace(/,/g, "")) : null;
};

// ───────────────────────── B. 김영자: 종이 서류 경로 ─────────────────────────

scenario("B", "김영자 — 시행 전 진료(K1)를 종이 사진으로, 현금·미연계 진료(K5)를 영수증 올리기로", (s) => {
  s.step("병원 창구(가상)의 K1 수납 기록을 적어 둔다 — 뒤에서 읽은 값과 견준다", async (c) => {
    const p = c.page;
    await c.go(`/hospital/37300015?q=${encodeURIComponent("김영자")}`);
    await p.getByRole("row").filter({ hasText: "2024-01-12" }).getByRole("link", { name: "김영자" }).click();
    await p.getByRole("heading", { name: /김영자 2024-01-12 · 외래/ }).waitFor();
    const t = await c.text(p.getByRole("main"));
    match(t, /전산 청구 불가 — 제도 시행 전 진료/, "병원 화면의 전산 청구 가능 여부");
    c.state.hosp = {
      total: wonIn(t, "진료비 총액"), coveredSelf: wonIn(t, "급여 본인부담금"), coveredInsurer: wonIn(t, "급여 공단부담금"),
      fullSelf: wonIn(t, "급여 전액본인부담"), noncovered: wonIn(t, "비급여"), patientTotal: wonIn(t, "환자부담 총액"),
      receiptNo: t.match(/영수증번호\s*(\S+)/)?.[1],
    };
    eq(c.state.hosp.patientTotal, 97200, "병원 기록의 환자부담 총액");
    ok(c.state.hosp.receiptNo, "병원 기록의 영수증번호");
  });

  s.step("K1 상세: 전산 청구 시행 전 진료라 서류 사진이 필요하다고 안내한다", async (c) => {
    const p = c.page;
    await enterQuick(c, "김영자");
    await ensureFound(c);
    await c.go("/gaps");
    await p.getByRole("link", { name: "자세히 보기 — 수성튼튼정형외과의원 2024년 1월 12일" }).click();
    await p.waitForURL(/\/gaps\/gc_/);
    await p.getByRole("heading", { name: "수성튼튼정형외과의원", level: 1 }).waitFor();
    await c.settle();
    c.state.k1 = p.url().match(/\/gaps\/(gc_\w+)/)[1];
    const next = await c.text(p.getByRole("region", { name: /서류가 더 필요해요/ }));
    match(next, /실손24 전산 청구가 시작되기 전의 진료라, 병원에서 서류를 받아 사진으로 올려야 해요/, "종이 경로 안내");
    match(next, /2027년 1월 12일까지 청구해야 해요 — 46일 남았어요/, "기한 안내");
    const docs = await c.text(p.getByRole("region", { name: "필요한 서류" }));
    match(docs, /진료비 계산서·영수증 아직 없어요/, "영수증이 아직 없음");
    await c.shot("K1 상세");
  });

  s.step("영수증 사진을 올리면 읽은 값이 병원 기록과 같고 검산을 통과한다", async (c) => {
    const p = c.page;
    await demoPhoto(c, "진료비 계산서·영수증").click();
    await waitRead(c);
    const doc = docCard(c, "진료비 계산서·영수증", "통과");
    await doc.waitFor({ timeout: 30_000 });
    match(await c.text(doc), /✓ 맞게 읽었어요 — 읽은 값 보기/, "통과한 서류는 한 줄로 접힘");
    await openDocMore(doc);
    const t = await c.text(doc);
    const h = c.state.hosp;
    eq(wonIn(t, "\\(본인부담금\\)"), h.coveredSelf, "읽은 본인부담금 = 병원 기록");
    eq(wonIn(t, "\\(공단부담금\\)"), h.coveredInsurer, "읽은 공단부담금 = 병원 기록");
    eq(wonIn(t, "\\(비급여\\)"), h.noncovered, "읽은 비급여 = 병원 기록");
    eq(wonIn(t, "진료비 총액"), h.total, "읽은 진료비 총액 = 병원 기록");
    eq(wonIn(t, "\\(환자부담 총액\\)"), h.patientTotal, "읽은 환자부담 총액 = 병원 기록");
    match(t, new RegExp(`영수증 번호 ${h.receiptNo}`), "읽은 영수증 번호 = 병원 기록");
    match(t, /환자 이름 김영자/, "읽은 환자 이름");
    match(t, /진료받은 날 2024년 1월 12일/, "읽은 진료일");
    match(t, /금액 네 가지를 더하면 진료비 총액과 같아요/, "검산: 진료비 총액");
    match(t, /내가 낸 돈 세 가지를 더하면 낸 돈 합계와 같아요/, "검산: 환자부담 총액");
    match(t, /서류의 환자 이름이 본인과 같아요/, "검산: 환자 이름");
    // 영수증에서 비급여가 보였으니 세부내역서가 새로 필요해진다
    match(await c.text(p.getByRole("region", { name: "필요한 서류" })), /진료비 세부내역서 아직 없어요/, "비급여가 있어 세부내역서 요구");
    await c.shot("영수증 읽음");
  });

  s.step("세부내역서를 올리면 항목 합계가 영수증과 맞는다", async (c) => {
    await demoPhoto(c, "진료비 세부내역서").click();
    await waitRead(c);
    const doc = docCard(c, "진료비 세부내역서", "통과");
    await doc.waitFor({ timeout: 30_000 });
    await openDocMore(doc);
    const t = await c.text(doc);
    // (6차 A06) 화면의 서류 이름은 '진료비 세부내역서' 하나 — 줄 수 이름표도 '세부내역서 줄 수'
    match(t, /세부내역서 줄 수 7줄/, "읽은 세부내역서 줄 수 (병원 기록은 7줄)");
    eq(wonIn(t, "\\(비급여\\)"), c.state.hosp.noncovered, "세부내역의 비급여 합계 = 병원 기록");
    eq(wonIn(t, "진료비 총액"), c.state.hosp.total, "세부내역의 총액 = 병원 기록");
    match(t, /세부내역서 줄을 모두 더하면 아래 합계와 같아요/, "검산: 줄 합계 = 하단 합계");
    match(t, /세부내역서의 줄마다 금액이 맞아요/, "검산: 금액×횟수×일수");
    await c.shot("세부내역 읽음");
  });

  s.step("처방전까지 올리면 '청구서를 준비할 수 있어요'로 바뀌고 예상액이 확정된다", async (c) => {
    const p = c.page;
    await demoPhoto(c, "처방전").click();
    await waitRead(c);
    await docCard(c, "처방전", "통과").waitFor({ timeout: 30_000 });
    await openDocMore(docCard(c, "처방전", "통과"));
    match(await c.text(docCard(c, "처방전", "통과")), /M17\.9/, "처방전에서 읽은 질병분류기호");
    await p.getByRole("heading", { name: /청구서를 준비할 수 있어요/ }).waitFor();
    const r = await c.api("GET", `/api/cases/${c.state.k1}`);
    eq(r.json.case.nextAction, "send", "K1 의 다음 할 일");
    eq(r.json.case.estimate.exact, true, "K1 예상액 확정 여부");
    c.state.k1Est = r.json.case.estimate.amount;
    // 2세대 초기(2012년 가입): 통원은 의원 공제 1만원만 빼고, 도수치료(비급여)도 특약 없이 보장된다
    eq(c.state.k1Est, 87200, "K1 확정 예상액 (낸 돈 97,200 − 의원 통원 공제 10,000)");
    await c.shot("K1 준비 완료");
  });

  s.step("K1 청구서를 만들어 보내면 접수된다 (종이 서류만이라 실손24 전송번호는 없다)", async (c) => {
    const p = c.page;
    await p.getByRole("main").getByRole("link", { name: /청구서 준비하기/ }).first().click();
    await p.getByRole("heading", { name: "어떤 진료를 청구할까요?" }).waitFor();
    await c.settle();
    eq(await p.getByRole("main").getByRole("checkbox", { checked: true }).count(), 1, "미리 표시된 진료 수");
    await p.getByRole("button", { name: "다음: 내용 확인하기" }).click();
    await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor();
    await checkAllConsents(c);
    await p.getByRole("button", { name: "다음: 보내기 화면으로" }).click();
    await p.waitForURL(/\/claim\/cl_/, { timeout: 60_000 });
    await p.getByRole("heading", { name: "확인하고 보내 주세요" }).waitFor();
    await c.settle();
    await p.getByRole("button", { name: "보내기", exact: true }).click();
    await p.getByRole("heading", { name: "보냈어요" }).waitFor({ timeout: 120_000 });
    const box = await c.text(p.getByRole("region", { name: "접수 내용" }));
    match(box, /EP-\d{8}-\d{5}/, "접수번호");
    ok(!/실손24 전송번호/.test(box), "종이 서류만 낸 청구에는 실손24 전송번호가 없어야 한다");
    const est = await c.text(p.getByRole("region", { name: "예상 보험금" }));
    match(est, new RegExp(`약 ${c.state.k1Est.toLocaleString("ko-KR")}원`), "보낸 뒤의 예상 보험금");
    c.state.k1Receipt = box.match(/EP-\d{8}-\d{5}/)[0];
    await c.shot("K1 접수");
    // 우체국보험 접수함에도 서류 3장으로 들어와 있다
    await c.go(`/insurer/${c.state.k1Receipt}`);
    const t = await c.text(p.getByRole("main"));
    match(t, /수성튼튼정형외과의원/, "접수된 진료");
    match(t, /서류 3장|3장/, "접수된 서류 수");
  });

  s.step("영수증보다 먼저 올린 통원확인서(K5, 흔한 사진)는 건에 붙지 못해도 /upload 의 '확인을 기다리는 서류'에 남는다 (5차 D5-1)", async (c) => {
    const p = c.page;
    const before = (await casesOf(c)).length;
    await c.go("/upload");
    const demo = p.getByRole("region", { name: /시연 도우미/ });
    // 사진 상태 '보통'(흔한 사진): 병원 이름이 또렷하지 않게 읽혀 '확인 필요'가 된다 — 같은 사진은 늘 같게 읽힌다
    await demo.getByText("보통", { exact: true }).first().click();
    await demo.getByRole("button", { name: "📷 통원확인서 사진 흉내(시연)" }).click();
    await waitRead(c);
    const res = p.getByRole("status").filter({ hasText: /확인 필요 — 통원확인서/ }).first();
    await res.waitFor({ timeout: 30_000 });
    const t = await c.text(res);
    match(t, /이 서류에 맞는 진료 건을 아직 찾지 못했어요/, "건에 붙지 못했다는 말");
    match(t, /바로 아래 ‘확인을 기다리는 서류’에서 표시된 값을 확인하고 ‘확정’을 눌러 주세요/, "확인 칸이 있는 곳");
    // 전에는 '아래 서류에서 확정을 눌러 주세요'라고만 하고 서류 카드도 확정 단추도 없었다
    const loose = p.locator("#loose");
    await loose.getByRole("heading", { name: /확인을 기다리는 서류 1장/ }).waitFor();
    eq(await loose.getByRole("button", { name: "확인했어요, 이 값으로 확정" }).count(), 1, "확정 단추 수");
    eq((await casesOf(c)).length, before, "확인서만으로는 새 건이 생기지 않는다");
    await c.shot("확인을 기다리는 서류");
    // 화면을 떠났다 와도 남아 있다
    await c.go("/gaps");
    await c.go("/upload");
    await p.locator("#loose").getByRole("heading", { name: /확인을 기다리는 서류 1장/ }).waitFor();
  });

  s.step("현금·미연계 진료(K5)는 목록에 없다가, /upload 에 영수증 사진을 올리면 새 건이 된다", async (c) => {
    const p = c.page;
    const before = await casesOf(c);
    ok(!before.some((x) => x.hospitalName === "수성맑은빛안과의원"), "K5 는 찾기 결과에 없어야 한다(현금 + 미연계)");
    await c.go("/home");
    await p.getByRole("link", { name: /목록에 없는 진료가 있나요/ }).click();
    await p.getByRole("heading", { name: "목록에 없는 진료 올리기" }).waitFor();
    await c.settle();
    const demo = p.getByRole("region", { name: /시연 도우미/ });
    match(await c.text(demo), /수성맑은빛안과의원 2026년 10월 28일 · 외래 · 현금으로 낸 돈 68,400원/, "시연용 미등록 진료");
    await demo.getByRole("button", { name: "📷 간이 외래 영수증 사진 흉내(시연)" }).click();
    await p.waitForURL(/\/gaps\/gc_\w+\?up=new/, { timeout: 90_000 });
    await p.getByRole("heading", { name: "수성맑은빛안과의원", level: 1 }).waitFor();
    await c.settle();
    const main = await c.text(p.getByRole("main"));
    match(main, /2026년 10월 28일/, "새 건의 진료일");
    match(main, /68,400원/, "새 건의 낸 돈");
    const after = await casesOf(c);
    eq(after.length, before.length + 1, "건수가 하나 늘어야 한다");
    const k5 = after.find((x) => x.hospitalName === "수성맑은빛안과의원");
    eq(k5.paid, 68400, "K5 낸 돈");
    eq(k5.route, "paper", "K5 경로");
    eq(k5.foundBy, "upload", "K5 를 찾은 곳");
    await c.shot("K5 새 건");
  });

  s.step("/upload 로 돌아가 기다리던 통원확인서를 확정하면 영수증으로 생긴 K5 건에 붙는다 (5차 D5-1)", async (c) => {
    const p = c.page;
    await c.go("/upload");
    const loose = p.locator("#loose");
    await loose.getByRole("heading", { name: /확인을 기다리는 서류 1장/ }).waitFor();
    await loose.getByRole("button", { name: "확인했어요, 이 값으로 확정" }).click();
    await p.waitForURL(/\/gaps\/gc_\w+/, { timeout: 60_000 });
    await p.getByRole("heading", { name: "수성맑은빛안과의원", level: 1 }).waitFor();
    await c.see("올린 서류를 이 진료에 붙였어요");
    await c.settle();
    const k5 = (await casesOf(c)).find((x) => x.hospitalName === "수성맑은빛안과의원");
    const cert = k5.docs.find((d) => d.docType === "visit_cert" && d.status !== "rejected");
    eq(cert?.status, "ok", "K5 건에 붙은 통원확인서");
    await c.shot("확인서가 K5 건에 붙음");
    await c.go("/upload");
    await c.notSee("확인을 기다리는 서류");
  });
});

// ───────────────────────── A2. 시간이 지나 지급 완료 → 다시 찾기 ─────────────────────────

scenario("A2", "김영자 — (A 에 이어) 시간이 지나 지급 완료, 다시 찾아도 '이미 청구함'", (s) => {
  s.step("A 에서 보낸 청구가 1분쯤 뒤 '지급 완료'로 바뀐다", async (c) => {
    const p = c.page;
    ok(c.shared.claimA, "시나리오 A 가 청구서를 보내지 못해 이어서 볼 수 없다");
    await enterQuick(c, "김영자");
    await c.go(`/claims/${c.shared.claimA}`);
    // 화면이 스스로 새로 고쳐진다(3초마다). 접수 60초 뒤 지급 완료
    await p.getByRole("main").getByText(/지급 완료/).first().waitFor();
    const left = Math.max(0, 75_000 - (Date.now() - c.shared.sentAtA));
    await p.getByRole("list", { name: "진행 상태: 지급 완료" }).waitFor({ timeout: left + 60_000 });
    const t = await c.text(p.getByRole("main"));
    match(t, /63,300원/, "지급액");
    await c.shot("지급 완료");
    const r = await c.api("GET", `/api/claims/${c.shared.claimA}`);
    eq(r.json.claim.status, "paid", "청구 상태");
    eq(r.json.claim.paidAmount, 63300, "지급액");
  });

  s.step("알림에 서류를 읽은 결과와 지급 소식이 와 있다", async (c) => {
    const p = c.page;
    await p.getByRole("banner").getByRole("link", { name: /^알림/ }).click();
    await p.getByRole("heading", { name: "알림", level: 1 }).waitFor();
    const t = await c.text(p.getByRole("main"));
    match(t, /서류 4장을 읽었어요/, "서류 읽기 알림");
    match(t, /예상 지급액은 약 63,300원이에요/, "서류를 읽은 뒤의 예상액 알림");
    match(t, /보험금 63,300원이 들어왔어요/, "지급 알림");
    // (6차 A14r) 알림 문구에 계좌번호를 넣지 않는다 — '본인 명의 계좌로 지급됐어요'
    match(t, /본인 명의 계좌로 지급됐어요/, "본인 계좌로 지급");
    ok(!/7014/.test(t), "알림에 계좌번호가 없어야 한다");
    await c.shot("김영자 알림");
  });

  s.step("다시 찾기를 해도 보낸 2건은 다시 나오지 않는다 — '청구를 보낸 진료'로 남는다", async (c) => {
    const p = c.page;
    await c.go("/home");
    await p.getByRole("button", { name: "다시 찾기" }).click();
    await p.getByRole("status").filter({ hasText: /찾/ }).first().waitFor({ timeout: 60_000 });
    await c.shot("다시 찾기 결과");
    await c.go("/gaps");
    const cards = p.getByRole("main").getByRole("article");
    eq(await card(c, "달구벌대학교병원", "2026년 4월 16일").count(), 0, "보낸 건(달구벌대학교병원 4/16)이 받을 돈 목록에 다시 나오면 안 된다");
    eq(await card(c, "범어든든내과의원", "2026년 7월 30일").count(), 0, "보낸 건(범어든든내과 7/30)이 받을 돈 목록에 다시 나오면 안 된다");
    ok((await cards.count()) >= 1, "남은 건은 그대로 보여야 한다");
    await p.getByRole("main").getByText(/청구를 보낸 진료 \d+건/).waitFor();
    const mine = (await casesOf(c)).filter((x) => x.claimId === c.shared.claimA);
    eq(mine.length, 2, "청구서에 담긴 건수");
    ok(mine.every((x) => !x.open && x.stage === "claimed"), `보낸 건의 상태가 '이미 청구함'이어야 한다 — 실제 ${mine.map((x) => x.stage).join(",")}`);
    // 가상 신용정보원의 청구 이력에도 쌓여, 지우고 다시 찾아도 걸러진다
    await c.go(`/gaps/${mine[0].id}`);
    match(await c.text(p.getByRole("main")), /청구/, "보낸 건의 상세");
  });
});

/** 아래 메뉴의 '나가기' */
async function leave(c) {
  await c.page.getByRole("navigation", { name: "주 메뉴" }).getByRole("button", { name: "나가기" }).click();
  await c.page.waitForURL((u) => u.pathname === "/", { timeout: 15_000 });
}

/** 보내기 화면에서 동의하고 '보내기'를 눌러 접수까지 */
async function agreeAndSend(c) {
  const p = c.page;
  await c.settle();
  await checkAllConsents(c);
  await p.getByRole("button", { name: "보내기", exact: true }).click();
  await p.getByRole("heading", { name: "보냈어요" }).waitFor({ timeout: 120_000 });
  const box = await c.text(p.getByRole("region", { name: "접수 내용" }));
  match(box, /EP-\d{8}-\d{5}/, "접수번호");
  return { receiptNo: box.match(/EP-\d{8}-\d{5}/)[0], transmissionNo: box.match(/실손24 전송번호\s*(\S+)/)?.[1] ?? null };
}

// ───────────────────────── C. 가족이 준비하고 본인이 보낸다 ─────────────────────────

scenario("C", "최은서(딸, 작성 권한) → 이순돌 — 가족이 청구서를 준비하고, 보내기는 본인이", (s) => {
  s.step("이순돌 본인이 먼저 조회에 동의하고 찾는다 — 18건, 기한 임박 2건(16일 남음)", async (c) => {
    const p = c.page;
    await enter(c, "이순돌");
    await consentAndFind(c);
    // 18건: 폐렴 입원(L2)의 낸 돈이 노후실손 입원 공제(30만원)를 넘는다 (v3 검토 money-9 — 전에는 17건, L2 는 공제 미만).
    // 2차 검토 R2-9 로 L2 에서 보상 제외 항목을 빼 낸 돈이 435,820원(어림 95,070~108,650원)이 되어 합계도 그만큼 줄었다
    // 금액 범위는 찾은 직후의 어림이 약관 구성을 다 덮도록 넓어진 값이다 (v3 검토 money-1~3)
    match(await c.text(p.getByRole("status").first()), /받을 수 있는 진료 18건/, "찾기 결과");
    await p.getByRole("button", { name: "결과 보기" }).click();
    const hero = await c.text(p.getByRole("region", { name: "받을 수 있는 돈" }));
    // (6차 A02) 받지 못할 수도 있는 건(칠곡효사랑병원 2026-01-31, 검진 진료과가 있는 병원의 큰 결제)의 작은 쪽을 0원으로 — 합계는 두 겹
    match(hero, /약 458,580~764,090원/, "받을 수 있는 돈(범위)");
    match(hero, /받을 것이 분명한 돈 약 458,580원/, "합계 두 겹 — 분명한 돈");
    match(hero, /받지 못할 수도 있는 돈 1건, 많게는 240,000원/, "합계 두 겹 — 받지 못할 수도 있는 돈");
    const urgent = await c.text(p.getByRole("region", { name: /기한이 얼마 남지 않았어요/ }));
    match(urgent, /서구중앙병원/, "임박 건(L1)의 병원");
    match(urgent, /2026년 12월 13일까지 — 16일 남음/, "임박 건(L1)의 기한");
    await leave(c);
  });

  s.step("최은서로 들어가면 가족 화면에 이순돌 님이 '청구서 준비까지'로 연결돼 있다", async (c) => {
    const p = c.page;
    await enter(c, "최은서");
    await p.getByRole("heading", { name: "가족", level: 1 }).waitFor();
    const mine = p.getByRole("listitem").filter({ hasText: "이순돌 님 (나는 딸)" });
    const t = await c.text(mine);
    match(t, /청구서 준비까지/, "권한");
    match(t, /받지 못한 보험금 ?18건/, "어르신의 미청구 건수");
    // (6차) 같은 날 짝 건을 함께 담을 수 없어 혼자 0원인 내당약국 2026-06-30(waitMate)은 '바로 보낼 수 있음'에서 빠진다 (5 → 4)
    match(t, /바로 보낼 수 있음 4건/, "바로 보낼 수 있는 건수");
    await c.shot("가족 화면");
    await mine.getByRole("button", { name: "이순돌 님 화면으로 들어가기" }).click();
    await p.waitForURL(/\/home/);
    await c.settle();
    match(await c.text(p.getByRole("banner")), /이순돌 님 화면을 딸\(최은서\)로서 보고 있어요/, "누구 화면인지 알리는 띠");
    match(await c.text(p.getByRole("region", { name: "받을 수 있는 돈" })), /이순돌 님이 받을 수 있는 돈/, "어르신 화면의 요약");
  });

  s.step("딸이 바로 보낼 수 있는 4건으로 청구서 준비를 끝낸다 (waitMate 1건은 '같은 날 다른 건과 함께'로 따로)", async (c) => {
    const p = c.page;
    match(await c.text(p.getByRole("link", { name: /^4건 바로 보낼 수 있어요/ })), /같은 날 다른 건과 함께 1건은 따로 셌어요/, "처음 화면의 waitMate 건수");
    await p.getByRole("link", { name: /^4건 바로 보낼 수 있어요/ }).click();
    await p.getByRole("heading", { name: "이순돌 님이 받을 돈" }).waitFor();
    await c.settle();
    match(await c.text(p.getByRole("note").first()), /마지막 보내기는 이순돌 님 본인만 할 수 있어요/, "가족에게 보이는 안내");
    await p.getByRole("button", { name: "바로 보낼 수 있는 4건 모두 고르기" }).click();
    await p.getByRole("region", { name: "고른 건" }).getByRole("link", { name: "한꺼번에 청구서 준비" }).click();
    await p.getByRole("heading", { name: "이순돌 님의 청구서 준비" }).waitFor();
    await c.settle();
    eq(await p.getByRole("main").getByRole("checkbox", { checked: true }).count(), 4, "미리 표시된 진료 수");
    await p.getByRole("button", { name: "다음: 내용 확인하기" }).click();
    await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor();
    await c.see("동의와 보내기는 이순돌 님이 직접 해요");
    await p.getByRole("button", { name: "청구서 준비 끝내기" }).click();
    await p.waitForURL(/\/claim\/cl_/, { timeout: 60_000 });
    c.state.claim = p.url().match(/\/claim\/(cl_[a-z0-9]+)/)[1];
  });

  s.step("딸에게는 보내기 단추가 없고 '본인만' 안내가 나온다 — API 로 직접 보내도 403", async (c) => {
    const p = c.page;
    await p.getByRole("heading", { name: "이순돌 님의 보내기를 기다리고 있어요" }).waitFor();
    await c.settle();
    eq(await p.getByRole("button", { name: "보내기", exact: true }).count(), 0, "가족 화면의 보내기 단추 수");
    await c.see(/본인만 할 수 있어요/);
    await c.shot("가족에게는 보내기 없음");
    const r = await c.api("POST", `/api/claims/${c.state.claim}/send`);
    eq(r.status, 403, "가족이 API 로 보내기");
    match(r.json?.error, /본인/, "거부 사유");
    await leave(c);
  });

  s.step("이순돌에게 알림이 와 있고, 알림을 따라가 본인이 보내면 접수된다", async (c) => {
    const p = c.page;
    await enter(c, "이순돌");
    await p.getByRole("banner").getByRole("link", { name: /^알림, 안 읽은 것/ }).click();
    await p.getByRole("heading", { name: "알림", level: 1 }).waitFor();
    const note = p.getByRole("main").getByRole("link").filter({ hasText: "청구서를 준비했어요" }).first();
    match(await c.text(note), /최은서/, "누가 준비했는지");
    await c.shot("이순돌 알림");
    await note.click();
    await p.waitForURL(/\/claims/);
    await p.getByRole("link", { name: "확인하고 보내기" }).first().click();
    await p.waitForURL(new RegExp(`/claim/${c.state.claim}`));
    await p.getByRole("heading", { name: "확인하고 보내 주세요" }).waitFor();
    match(await c.text(p.getByRole("main")), /최은서/, "준비한 사람 표시");
    // 동의하지 않고 누르면 보내지지 않는다
    await c.settle();
    await p.getByRole("button", { name: "보내기", exact: true }).click();
    await p.getByRole("alert").filter({ hasText: /동의/ }).first().waitFor();
    const sent = await agreeAndSend(c);
    ok(sent.transmissionNo, "실손24 전송번호가 있어야 한다");
    await c.shot("이순돌 접수");
    const r = await c.api("GET", `/api/claims/${c.state.claim}`);
    eq(r.json.claim.state, "sent", "청구서 상태");
    eq(r.json.claim.sentByName, "이순돌", "보낸 사람");
    eq(r.json.claim.draftedByName, "최은서", "준비한 사람");
    eq(r.json.claim.account, "우체국 7002**-01-***884", "지급 계좌는 본인 명의");
    await leave(c);
  });

  s.step("딸에게 '보냈다'는 알림이 간다", async (c) => {
    const p = c.page;
    await enter(c, "최은서");
    await p.getByRole("banner").getByRole("link", { name: /^알림, 안 읽은 것/ }).click();
    await p.getByRole("heading", { name: "알림", level: 1 }).waitFor();
    const t = await c.text(p.getByRole("main"));
    match(t, /이순돌 님이.*(보냈|접수)/, "딸이 받은 알림");
    await c.shot("최은서 알림");
    await leave(c);
  });

  s.step("이순돌의 가족 화면 '가족이 한 일'에 딸이 들어와 본 것과 청구서를 준비한 것이 남아 있다 (감사 기록)", async (c) => {
    const p = c.page;
    await enter(c, "이순돌");
    await c.go("/family");
    const log = await c.text(p.getByRole("list", { name: "가족이 최근에 한 일" }));
    match(log, /최은서 님이 .*청구서를 준비했어요/, "딸이 청구서를 준비한 기록");
    match(log, /최은서 님이 .*내 화면에 들어와 봤어요/, "딸이 들어와 본 기록");
    ok(!/cl_|gc_|d_/.test(log), "내부 번호는 보이지 않는다");
    await c.shot("이순돌 가족이 한 일");
  });
});

// ───────────────────────── D. 조회만 허락받은 가족 ─────────────────────────

scenario("D", "박지훈(조회만) → 김영자 — 볼 수는 있지만 준비·보내기는 막힌다", (s) => {
  s.step("박지훈이 김영자 님 전화번호로 '보기만' 요청을 보낸다 — 허락 전에는 들어갈 수 없다(403)", async (c) => {
    const p = c.page;
    await enter(c, "박지훈");
    await p.getByRole("heading", { name: "가족", level: 1 }).waitFor();
    await p.getByRole("button", { name: /^김영자 010-0000-0001/ }).click();
    eq(await p.getByLabel("도와드릴 분의 휴대전화 번호").inputValue(), "010-0000-0001", "시연 번호가 칸에 들어가야 한다");
    await p.getByRole("radio", { name: /^보기만/ }).check();
    await p.getByRole("button", { name: "허락 요청 보내기" }).click();
    await c.see("허락을 기다리는 중");
    eq((await c.api("POST", "/api/acting", { seniorId: "u_kim" })).status, 403, "허락 전에 들어가기");
    await leave(c);
  });

  s.step("김영자가 가족 화면에서 '보기만'으로 허락한다", async (c) => {
    const p = c.page;
    await enter(c, "김영자");
    await ensureFound(c);
    await p.getByRole("navigation", { name: "주 메뉴" }).getByRole("link", { name: "가족" }).click();
    const req = p.getByRole("region", { name: "들어온 요청" });
    match(await c.text(req), /박지훈 님이 ‘보기만’ 도와드리고 싶다고 요청했어요/, "들어온 요청");
    await req.getByRole("button", { name: "허락하기 (보기만)" }).click();
    await c.see("연결됨");
    match(await c.text(p.getByRole("main")), /박지훈/, "연결된 가족");
    // 뒤에서 조회만 가족이 남의 청구서를 건드려 보도록 본인이 청구서를 하나 준비해 둔다.
    // 다른 시나리오가 바로 보낼 수 있는 건을 이미 써 버렸을 수 있어, 영수증만 있으면 되는 옛 진료(2024-05-28)에 영수증을 올려 그 건으로 만든다
    const old = (await casesOf(c)).find((x) => x.hospitalName === "범어든든내과의원" && x.date === "2024-05-28");
    ok(old?.open, "김영자의 범어든든내과 2024-05-28 건이 열려 있어야 한다");
    const up = await c.api("POST", "/api/demo/photo", { caseId: old.id, docType: "simple_receipt", level: 0 });
    eq(up.json?.case?.nextAction, "send", "영수증을 올린 뒤의 다음 할 일");
    const d = await c.api("POST", "/api/claims", { caseIds: [old.id] });
    eq(d.json?.ok, true, "본인이 청구서 준비");
    c.state.draft = d.json.claim.id;
    const rest = (await casesOf(c)).filter((x) => x.open);
    ok(rest.some((x) => x.nextAction === "send"), "김영자에게 바로 보낼 수 있는 건이 하나는 남아 있어야 한다");
    c.state.needDocs = rest.find((x) => x.nextAction === "need_docs").id;
    await leave(c);
  });

  s.step("박지훈이 김영자 님 화면에 들어가 받을 돈을 볼 수 있다", async (c) => {
    const p = c.page;
    await enter(c, "박지훈");
    const mine = p.getByRole("listitem").filter({ hasText: "김영자 님 (나는 아들)" });
    match(await c.text(mine), /보기만/, "권한");
    await mine.getByRole("button", { name: "김영자 님 화면으로 들어가기" }).click();
    await p.waitForURL(/\/home/);
    await c.settle();
    match(await c.text(p.getByRole("banner")), /김영자 님 화면을 아들\(박지훈\)로서 보고 있어요/, "누구 화면인지 알리는 띠");
    match(await c.text(p.getByRole("region", { name: "받을 수 있는 돈" })), /김영자 님이 받을 수 있는 돈/, "어르신 화면의 요약");
    await c.go("/gaps");
    await openList(c);
    ok((await p.getByRole("main").getByRole("article").count()) >= 5, "받을 돈 목록이 보여야 한다");
    await c.shot("조회만 - 받을 돈");
  });

  s.step("화면: 준비 단추는 꺼져 있고 고르는 칸이 없으며, 서류 올리기도 꺼져 있다", async (c) => {
    const p = c.page;
    // 받을 돈 목록: 고르는 칸 없음, 준비 단추 꺼짐 + 까닭
    eq(await p.getByRole("main").getByRole("checkbox", { name: /한꺼번에 청구하려면/ }).count(), 0, "목록의 고르는 칸 수");
    eq(await p.getByRole("main").getByRole("link", { name: "청구서 준비하기" }).count(), 0, "목록의 준비 링크 수");
    ok((await p.getByRole("main").getByRole("button", { name: /청구서 준비하기/, disabled: true }).count()) >= 1, "꺼진 준비 단추가 보여야 한다");
    match(await c.text(p.getByRole("note").first()), /내역 확인만 허락받았어요\. 청구서 준비는 김영자 님 본인이나/, "막힌 까닭");
    // 청구서 준비 화면: 고르는 칸·다음 단추 없음
    await c.go("/claim");
    eq(await p.getByRole("main").getByRole("checkbox").count(), 0, "청구서 준비 화면의 고르는 칸 수");
    eq(await p.getByRole("button", { name: "다음: 내용 확인하기" }).count(), 0, "다음 단추 수");
    match(await c.text(p.getByRole("main")), /보기만/, "청구서 준비 화면의 까닭");
    await c.shot("조회만 - 청구서 준비 막힘");
    // 서류가 필요한 건: 올리기 꺼짐, 시연 상자 없음
    await c.go(`/gaps/${c.state.needDocs}`);
    ok(await p.getByRole("button", { name: "사진 찍기" }).isDisabled(), "사진 찍기 단추가 꺼져 있어야 한다");
    eq(await p.getByRole("region", { name: /시연 도우미/ }).count(), 0, "시연 도우미 상자 수");
    // 본인이 준비한 청구서: 볼 수는 있지만 보내기 단추는 없다
    await c.go(`/claim/${c.state.draft}`);
    eq(await p.getByRole("button", { name: "보내기", exact: true }).count(), 0, "보내기 단추 수");
    await c.shot("조회만 - 남의 청구서");
  });

  s.step("API: 조회는 200, 준비·서류 올리기·보내기·지우기는 403", async (c) => {
    eq((await c.api("GET", "/api/gaps")).status, 200, "조회");
    const open = (await casesOf(c)).filter((x) => x.open);
    ok(open.every((x) => x.userId === "u_kim"), "김영자 님 건만 보여야 한다");
    const sendable = open.find((x) => x.nextAction === "send");
    const draft = await c.api("POST", "/api/claims", { caseIds: [sendable.id] });
    eq(draft.status, 403, "조회만 가족의 청구서 준비");
    eq((await c.api("POST", "/api/demo/photo", { caseId: c.state.needDocs, docType: "receipt", level: 1 })).status, 403, "조회만 가족의 서류 올리기(시연 단추)");
    eq((await c.api("POST", `/api/claims/${c.state.draft}/send`)).status, 403, "조회만 가족의 보내기");
    eq((await c.api("DELETE", `/api/claims/${c.state.draft}`)).status, 403, "조회만 가족의 청구서 지우기");
    // 청구서는 그대로 남아 있다
    eq((await c.api("GET", `/api/claims/${c.state.draft}`)).json?.claim?.state, "draft", "본인이 준비한 청구서 상태");
  });
});

// ───────────────────────── E. 쓸 수 없는 서류 ─────────────────────────

scenario("E", "거부 사례 — 카드 전표 · 남의 서류 · 같은 서류 두 번", (s) => {
  s.step("카드 전표를 올리면 사유와 함께 거부한다", async (c) => {
    const p = c.page;
    await enterQuick(c, "김영자");
    await ensureFound(c);
    c.state.before = (await casesOf(c)).length;
    await c.go("/upload");
    await p.getByRole("button", { name: "💳 카드 전표 올려 보기(시연)" }).click();
    await waitRead(c);
    const res = p.getByRole("status").filter({ hasText: /카드 전표/ }).first();
    await res.waitFor({ timeout: 30_000 });
    const t = await c.text(res);
    match(t, /쓸 수 없/, "판정");
    match(t, /카드 전표로는 청구할 수 없어요/, "사유");
    await c.shot("카드 전표 거부");
  });

  s.step("다른 사람의 영수증을 올리면 '다른 분의 서류'라고 거부한다", async (c) => {
    const p = c.page;
    await p.getByRole("button", { name: "👤 다른 사람의 영수증 올려 보기(시연)" }).click();
    await waitRead(c);
    const res = p.getByRole("status").filter({ hasText: /다른 분의 서류/ }).first();
    await res.waitFor({ timeout: 30_000 });
    const t = await c.text(res);
    match(t, /다른 분의 서류예요/, "사유");
    match(t, /서류의 환자 이름: /, "서류에서 읽은 이름을 알려 준다");
    // 남의 서류 사진은 보관하지 않는다(그림 주소 404) — 알림에 깨진 그림을 두지 않는다 (5차 D5-6)
    let broken = -1;
    for (let i = 0; i < 20 && broken !== 0; i++) {
      broken = await res.locator("img").evaluateAll((imgs) => imgs.filter((x) => x.complete && x.naturalWidth === 0).length + imgs.filter((x) => !x.complete).length);
      if (broken !== 0) await p.waitForTimeout(250);
    }
    eq(broken, 0, "알림 안의 깨졌거나 불러오지 못한 그림 수");
    await c.shot("남의 서류 거부");
    eq((await casesOf(c)).length, c.state.before, "거부된 서류로는 새 건이 생기지 않아야 한다");
  });

  s.step("같은 서류를 두 번 올리면 두 번째는 '이미 올린 서류'로 거부한다", async (c) => {
    const p = c.page;
    await c.go("/gaps");
    await openList(c);
    await p.getByRole("link", { name: "자세히 보기 — 범어든든내과의원 2025년 10월 23일" }).click();
    await p.getByRole("heading", { name: "범어든든내과의원", level: 1 }).waitFor();
    await c.settle();
    const btn = p.getByRole("button", { name: /^📷 종이 사진 흉내\(시연\) — .*영수증$/ }).first();
    await btn.click();
    await waitRead(c);
    await p.getByRole("article", { name: /영수증 — 통과$/ }).waitFor({ timeout: 30_000 });
    await btn.click();
    await waitRead(c);
    const res = p.getByRole("status").filter({ hasText: /이미 올린 서류/ }).first();
    await res.waitFor({ timeout: 30_000 });
    match(await c.text(res), /이미 올린 서류예요/, "사유");
    eq(await p.getByRole("article", { name: /영수증 — 통과$/ }).count(), 1, "통과한 영수증은 한 장만 남아야 한다");
    await c.shot("같은 서류 두 번");
  });
});

// ───────────────────────── H. 가입 시기가 다른 세 사람 ─────────────────────────

/**
 * 처음 화면의 '내 보험' 카드 글. 가입한 날·세대·자기부담·특약은 '가입한 날·자기부담·특약 보기'로 접혀 있다 —
 * 펼친 뒤에 읽는다 (보험 이름은 접지 않는다).
 * '결과 보기'는 router.refresh() 로 첫 화면을 새로 그리는데, 동의 화면에도 같은 카드가 있다. 새로 그리기 전에 옛 카드를 펼치면 새 카드가 접힌 채로
 * 들어와 접힌 글을 읽었다(한 번 실패). 그래서 '결과 보기' 단추가 사라지고(새로 그리기 끝) 카드가 보인 뒤에 펼치고, 펼친 내용('가입한 날' 칸)이
 * 보일 때까지 기다린다 — 그새 다시 그려져 접히면 한 번 더 편다. 끝내 펼쳐지지 않으면 접힌 글을 읽지 않고 실패한다
 */
async function policyText(c) {
  const p = c.page;
  await p.getByRole("button", { name: "결과 보기" }).waitFor({ state: "detached", timeout: 30_000 });
  const card = p.getByRole("region", { name: "내 보험" });
  await card.waitFor({ state: "visible" });
  await c.settle();
  const details = card.locator("details.policy-more");
  const body = details.locator("dl.fields");
  for (let i = 0; i < 3 && !(await body.isVisible()); i++) {
    if (!(await details.evaluate((d) => d.open))) await details.locator("> summary").click();
    await body.waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
  }
  ok(await body.isVisible(), "'내 보험' 카드의 '가입한 날·자기부담·특약 보기'가 펼쳐지지 않음");
  return c.text(card);
}

/** 청구 대상이 아닌 진료의 사유 묶음을 펼쳐 그 안의 글을 읽는다 */
async function skippedGroup(c, label) {
  const region = c.page.getByRole("region", { name: /청구 대상이 아닌 진료/ });
  const group = region.getByRole("group").filter({ hasText: label });
  await group.locator("summary").click();
  return clean(await group.innerText());
}

scenario("H", "정만복(3세대 선택형) · 한옥분(4세대) · 박말순(간편) — 건너뛴 사유", (s) => {
  s.step("정만복: 30건을 찾고, 이미 청구한 도수치료 3건과 소액 13건은 사유와 함께 빠진다", async (c) => {
    const p = c.page;
    await enter(c, "정만복");
    await consentAndFind(c);
    match(await c.text(p.getByRole("status").first()), /받을 수 있는 진료 30건/, "찾기 결과");
    await p.getByRole("button", { name: "결과 보기" }).click();
    const policy = await policyText(c);
    match(policy, /3세대/, "가입 시기");
    match(policy, /비급여 주사 특약 — 가입하지 않았어요/, "특약 안내(비급여 주사 없음)");
    // 특약이 없어도 항암제·항생제 주사는 기본형에서 보장한다 — '보험금이 나오지 않아요'라고 다 막지 않는다 (v3 검토 fidelity-13)
    match(policy, /항암제·항생제 주사는 기본 보장/, "특약 안내의 기본 보장 예외");
    await c.go("/gaps");
    await p.getByRole("heading", { name: "청구 대상이 아닌 진료 16건" }).waitFor();
    const claimed = await skippedGroup(c, "이미 청구했어요 — 3건");
    match(claimed, /수성튼튼정형외과의원/, "이미 청구한 건의 병원");
    match(claimed, /2026년 1월 31일/, "이미 청구한 건의 날짜(도수치료 첫 회)");
    const small = await skippedGroup(c, "내가 내는 몫보다 적어요 — 13건");
    match(small, /범어든든내과의원/, "소액 건의 병원(고혈압 정기 진료)");
    await c.shot("정만복 건너뛴 건");
  });

  s.step("정만복: 비급여 주사 진료(8/14)를 보내면, 서류를 읽은 뒤 '특약 미가입'으로 받을 돈이 0원이 된다", async (c) => {
    const p = c.page;
    await openList(c);
    const jc = card(c, "수성튼튼정형외과의원", "2026년 8월 14일");
    match(await c.text(jc), /낸 돈 91,500원/, "낸 돈");
    await jc.getByRole("link", { name: "청구서 준비하기" }).click();
    await p.getByRole("heading", { name: "어떤 진료를 청구할까요?" }).waitFor();
    await c.settle();
    eq(await p.getByRole("main").getByRole("checkbox", { checked: true }).count(), 1, "미리 표시된 진료 수");
    await p.getByRole("button", { name: "다음: 내용 확인하기" }).click();
    await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor();
    await checkAllConsents(c);
    await p.getByRole("button", { name: "다음: 보내기 화면으로" }).click();
    await p.waitForURL(/\/claim\/cl_/, { timeout: 60_000 });
    const claimId = p.url().match(/\/claim\/(cl_[a-z0-9]+)/)[1];
    await p.getByRole("heading", { name: "확인하고 보내 주세요" }).waitFor();
    await agreeAndSend(c);
    const read = p.getByRole("region", { name: "서류 읽기" });
    await read.getByText("서류 2장을 모두 읽었어요").waitFor({ timeout: 120_000 });
    match(await c.text(read), /서류를 읽은 뒤: 약 0원/, "서류를 읽은 뒤 금액");
    await c.go(`/claims/${claimId}`);
    const t = await c.text(p.getByRole("main"));
    match(t, /특약/, "특약 미가입 사유");
    match(t, /비급여 주사/, "어떤 특약인지");
    await c.shot("정만복 특약 미가입");
    const r = await c.api("GET", `/api/claims/${claimId}`);
    eq(r.json.claim.estAmount, 0, "확정 예상액");
    ok(r.json.claim.review.result.lines.some((l) => /특약 미가입 \(비급여 주사\)/.test(l.label) && l.amount === -90000), "검토 결과에 '특약 미가입 (비급여 주사) −90,000' 줄이 있어야 한다");
  });

  s.step("한옥분: 13건을 찾고, 4세대 안내(비급여 보험금과 갱신 보험료)가 보인다. 이미 청구한 2건·소액 4건은 빠진다", async (c) => {
    const p = c.page;
    await leave(c);
    await enter(c, "한옥분");
    await consentAndFind(c);
    match(await c.text(p.getByRole("status").first()), /받을 수 있는 진료 13건/, "찾기 결과");
    await p.getByRole("button", { name: "결과 보기" }).click();
    const policy = await policyText(c);
    match(policy, /4세대 실손 \(2021년 7월 이후 가입\)/, "가입 시기");
    match(policy, /자기부담 급여 20% · 비급여 30%/, "자기부담");
    match(policy, /비급여.*보험금이 100만원을 넘으면.*보험료가 오를 수 있어요/, "4세대 비급여 할증 안내");
    await c.go("/gaps");
    await p.getByRole("heading", { name: "청구 대상이 아닌 진료 6건" }).waitFor();
    const claimed = await skippedGroup(c, "이미 청구했어요 — 2건");
    match(claimed, /대구시민종합병원/, "이미 청구한 건(갑상선 첫 외래)");
    match(claimed, /대학로새봄약국/, "이미 청구한 건(그날 약국)");
    await skippedGroup(c, "내가 내는 몫보다 적어요 — 4건");
    await c.shot("한옥분 건너뛴 건");
  });

  s.step("박말순: 받을 수 있는 건은 3건뿐이고, 약국 24건은 '약값을 보장하지 않는 보험'이라 빠진다", async (c) => {
    const p = c.page;
    await leave(c);
    await enter(c, "박말순");
    await consentAndFind(c);
    match(await c.text(p.getByRole("status").first()), /받을 수 있는 진료 3건/, "찾기 결과");
    await p.getByRole("button", { name: "결과 보기" }).click();
    match(await policyText(c), /간편실손/, "가입한 보험");
    await c.go("/gaps");
    await p.getByRole("heading", { name: "청구 대상이 아닌 진료 49건" }).waitFor();
    const rx = await skippedGroup(c, "약값을 보장하지 않는 보험이에요 — 24건");
    match(rx, /내당약국/, "약국 건");
    await skippedGroup(c, "내가 내는 몫보다 적어요 — 25건");
    // 고액 입원(대퇴골 골절)은 받을 돈 목록에 있다
    await openList(c);
    const big = card(c, "달구벌대학교병원", "2026년 3월 22일");
    match(await c.text(big), /낸 돈 1,580,160원/, "입원 건의 낸 돈");
    await c.shot("박말순 건너뛴 건");
  });
});

// ───────────────────────── F. 병원에서 새 수납 · 병원 응답 없음 ─────────────────────────

const OS_CLINIC = "37300015"; // 수성튼튼정형외과의원 (의원, 실손24 연계일 2025-11-10)

/** 병원 화면의 '병원 전산 응답' 스위치 */
async function setHospitalOnline(c, on) {
  const p = c.page;
  await c.go(`/hospital/${OS_CLINIC}?tab=link`);
  const sw = p.getByRole("checkbox", { name: /실손24의 진료내역 조회와 서류 전송은 병원 전산에 그때그때 묻습니다/ });
  // 스위치의 input 은 눈에 보이지 않게 숨겨 두고 옆의 그림을 보여 준다 — 사람처럼 글(라벨)을 누른다
  if ((await sw.isChecked()) !== on) await p.locator("label").filter({ has: sw }).getByText(/지금 응답함|응답 안 함/).click();
  await p.locator("label").filter({ has: sw }).getByText(on ? "지금 응답함" : "운영시간 외 · 점검 중 (응답 안 함)").waitFor();
  await c.settle();
  eq(await sw.isChecked(), on, "병원 전산 응답 스위치");
}

scenario("F", "병원에서 새 수납 → 다시 찾기 → 병원 응답 없음에서 보내기 실패 → 다시 켜고 성공", (s) => {
  s.step("한옥분이 먼저 찾아 둔다 (지금 받을 수 있는 진료 건수를 적어 둔다)", async (c) => {
    await enterQuick(c, "한옥분");
    await ensureFound(c);
    const cases = await casesOf(c);
    c.state.before = cases.length;
    c.state.openBefore = cases.filter((x) => x.open).length;
    ok(!cases.some((x) => x.date === "2026-11-27"), "기준일 진료가 아직 없어야 한다");
  });

  s.step("병원 화면(가상)에서 한옥분의 오늘 진료를 카드 수납으로 등록한다", async (c) => {
    const p = c.page;
    await c.go("/hospital");
    await c.see("실제 병원·약국 전산과 연결되지 않습니다");
    await p.getByRole("link", { name: "수성튼튼정형외과의원" }).first().click();
    await p.getByRole("heading", { name: "수성튼튼정형외과의원 원무 창구" }).waitFor();
    await p.getByRole("navigation", { name: "창구 업무" }).getByRole("link", { name: "새 수납 등록" }).click();
    await p.getByRole("heading", { name: /1\. 환자와 진료/ }).waitFor();
    await c.settle();
    const patient = p.getByRole("combobox", { name: /^환자/ });
    await patient.selectOption({ label: await patient.locator("option", { hasText: "한옥분" }).innerText() });
    eq(await p.getByLabel("진료일").inputValue(), "2026-11-27", "진료일 기본값은 기준일");
    await p.getByRole("combobox", { name: "결제 수단" }).selectOption({ index: 0 });
    match(await p.getByRole("combobox", { name: "결제 수단" }).locator("option:checked").innerText(), /카드/, "결제 수단");
    await p.getByRole("button", { name: /^재진진찰료\(의원\) AA254/ }).click();
    await p.getByRole("button", { name: /^무릎 X선\(2매\) GA410/ }).click();
    await p.getByRole("button", { name: /^도수치료\(30분\) ZR121/ }).click();
    await p.getByRole("heading", { name: "고른 항목 3줄" }).waitFor();
    const submit = p.getByRole("button", { name: "수납 등록 · 서류 발급" });
    await submit.waitFor();
    await c.shot("새 수납 미리 계산");
    for (let i = 0; i < 40 && (await submit.isDisabled()); i++) await p.waitForTimeout(250);
    await submit.click();
    await p.waitForURL(/\/hospital\/37300015\/visit\/[\w-]+/, { timeout: 60_000 });
    await c.settle();
    const t = await c.text(p.getByRole("main"));
    match(t, /한옥분 2026-11-27 · 외래/, "등록된 수납");
    match(t, /카드 결제/, "결제 수단");
    c.state.paid = wonIn(t, "환자부담 총액");
    ok(c.state.paid > 70000, `환자부담 총액이 비급여 70,000원보다 커야 한다 — 실제 ${c.state.paid}`);
    await c.shot("새 수납 등록됨");
  });

  s.step("청구이음에서 다시 찾으면 방금 진료가 새 건으로 생기고, 병원이 바로 보내 줄 수 있다", async (c) => {
    const p = c.page;
    await c.go("/home");
    await p.getByRole("button", { name: "다시 찾기" }).click();
    const res = p.getByRole("status").filter({ hasText: /받을 수 있는 진료/ }).first();
    await res.waitFor({ timeout: 60_000 });
    match(await c.text(res), new RegExp(`받을 수 있는 진료 ${c.state.openBefore + 1}건`), "다시 찾은 뒤의 건수");
    match(await c.text(res), /이번에 새로 찾은 건은 1건이에요/, "새로 찾은 건수");
    await c.shot("다시 찾기 - 새 건");
    const cases = await casesOf(c);
    eq(cases.length, c.state.before + 1, "건수가 하나 늘어야 한다");
    const fresh = cases.find((x) => x.date === "2026-11-27");
    ok(fresh, "기준일 진료가 새 건으로 있어야 한다");
    eq(fresh.hospitalName, "수성튼튼정형외과의원", "새 건의 병원");
    eq(fresh.paid, c.state.paid, "새 건의 낸 돈 = 병원 수납액");
    eq(fresh.route, "s24", "새 건의 경로");
    eq(fresh.nextAction, "send", "새 건의 다음 할 일");
    c.state.fresh = fresh.id;
    await c.go("/gaps");
    await openList(c);
    const jc = card(c, "수성튼튼정형외과의원", "2026년 11월 27일");
    match(await c.text(jc), /바로 보낼 수 있어요/, "새 건 카드");
  });

  s.step("새 건으로 청구서를 준비해 보내기 화면까지 간다", async (c) => {
    const p = c.page;
    await card(c, "수성튼튼정형외과의원", "2026년 11월 27일").getByRole("link", { name: "청구서 준비하기" }).click();
    await p.getByRole("heading", { name: "어떤 진료를 청구할까요?" }).waitFor();
    await c.settle();
    await p.getByRole("button", { name: "다음: 내용 확인하기" }).click();
    await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor();
    await checkAllConsents(c);
    await p.getByRole("button", { name: "다음: 보내기 화면으로" }).click();
    await p.waitForURL(/\/claim\/cl_/, { timeout: 60_000 });
    await p.getByRole("heading", { name: "확인하고 보내 주세요" }).waitFor();
    c.state.claim = p.url().match(/\/claim\/(cl_[a-z0-9]+)/)[1];
  });

  s.step("병원을 '응답 없음'으로 바꾸고 보내면 실패를 알리고 청구서는 그대로 남는다", async (c) => {
    const p = c.page;
    await setHospitalOnline(c, false);
    await c.shot("병원 응답 없음");
    await c.go(`/claim/${c.state.claim}`);
    await checkAllConsents(c);
    await p.getByRole("button", { name: "보내기", exact: true }).click();
    await p.getByRole("heading", { name: "보내지 못했어요" }).waitFor({ timeout: 60_000 });
    const t = await c.text(p.getByRole("main"));
    match(t, /아무것도 접수되지 않았어요/, "실패 안내");
    match(t, /청구서는 그대로 남아 있어요/, "청구서 유지 안내");
    match(t, /수성튼튼정형외과의원/, "보내지 못한 진료");
    await p.getByRole("button", { name: /다시 보내 보기/ }).waitFor();
    await c.shot("보내기 실패");
    const r = await c.api("GET", `/api/claims/${c.state.claim}`);
    eq(r.json.claim.state, "draft", "청구서 상태(그대로 남아 있어야 한다)");
    eq(r.json.claim.receiptNo ?? null, null, "접수번호가 없어야 한다");
    // 병원이 쉬는 동안 다시 눌러도 같은 결과
    await p.getByRole("button", { name: /다시 보내 보기/ }).click();
    await c.see(/이번에도 보내지 못했어요/);
    // 청구 내역에는 '보내기를 기다리는 청구서'로 남아 있다
    await c.go("/claims");
    await p.getByRole("link", { name: "확인하고 보내기" }).first().waitFor();
  });

  s.step("병원을 다시 켜고 보내면 접수된다", async (c) => {
    const p = c.page;
    await setHospitalOnline(c, true);
    await c.go(`/claim/${c.state.claim}`);
    const sent = await agreeAndSend(c);
    ok(sent.transmissionNo, "실손24 전송번호가 있어야 한다");
    await c.shot("다시 켜고 접수");
    // 실손24 중계 화면에는 실패와 성공이 둘 다 남는다
    await c.go("/silson24#transmissions");
    const rows = p.getByRole("row").filter({ hasText: "한*분" });
    ok((await rows.count()) >= 2, "한옥분의 전송 기록(실패·성공)이 둘 이상 있어야 한다");
    await rows.filter({ hasText: sent.transmissionNo }).filter({ hasText: "전송 완료" }).first().waitFor();
    ok((await rows.filter({ hasText: /응답/ }).count()) >= 1, "병원 응답 없음으로 실패한 기록이 남아야 한다");
  });
});

// ───────────────────────── G. 접근 통제 ─────────────────────────

scenario("G", "접근 통제 — 로그인 없이 401, 남의 건·서류·청구서는 403/404", (s) => {
  s.step("준비: 김영자의 건·서류·청구서 번호를 얻는다", async (c) => {
    await enterQuick(c, "김영자");
    await ensureFound(c);
    const open = (await casesOf(c)).filter((x) => x.open);
    const paper = open.find((x) => x.hospitalName === "범어든든내과의원" && x.date === "2025-05-23");
    ok(paper, "김영자의 범어든든내과 2025-05-23 건이 열려 있어야 한다");
    const up = await c.api("POST", "/api/demo/photo", { caseId: paper.id, docType: "simple_receipt", level: 0 });
    eq(up.status, 200, "서류 올리기");
    ok(up.json?.doc?.id, "올린 서류 번호");
    // 아직 보내지 않은 청구서: 다른 시나리오가 남긴 것이 있으면 그것을, 없으면 방금 영수증을 올린 건으로 새로 만든다
    let draft = (await c.api("GET", "/api/claims")).json.claims.find((x) => x.state === "draft");
    if (!draft) {
      eq(up.json?.case?.nextAction, "send", "영수증을 올린 뒤의 다음 할 일");
      draft = (await c.api("POST", "/api/claims", { caseIds: [paper.id] })).json?.claim;
    }
    ok(draft?.id, "청구서 번호");
    Object.assign(c.state, { caseId: paper.id, docId: up.json.doc.id, claimId: draft.id });
    // 본인은 모두 볼 수 있다
    eq((await c.api("GET", `/api/cases/${c.state.caseId}`)).status, 200, "본인의 건 조회");
    eq((await c.api("GET", `/api/docs/${c.state.docId}`)).status, 200, "본인의 서류 조회");
    const img = await c.api("GET", `/api/docs/${c.state.docId}/image`);
    eq(img.status, 200, "본인의 서류 이미지");
    match(img.headers["cache-control"], /no-store/, "서류 이미지는 저장하지 않게");
    eq((await c.api("GET", `/api/claims/${c.state.claimId}`)).status, 200, "본인의 청구서 조회");
    eq((await c.api("DELETE", "/api/session")).status, 200, "나가기");
  });

  s.step("로그인 없이: 청구이음 API 는 401, 화면은 입구로 돌려보낸다", async (c) => {
    const { caseId, docId, claimId } = c.state;
    const calls = [
      ["GET", "/api/gaps"], ["POST", "/api/gaps", ALL_CONSENTS], ["GET", `/api/cases/${caseId}`],
      ["GET", `/api/docs/${docId}`], ["GET", `/api/docs/${docId}/image`], ["DELETE", `/api/docs/${docId}`],
      ["GET", "/api/claims"], ["POST", "/api/claims", { caseIds: [caseId] }], ["GET", `/api/claims/${claimId}`],
      ["POST", `/api/claims/${claimId}/send`], ["DELETE", `/api/claims/${claimId}`],
      ["POST", "/api/demo/photo", { caseId, docType: "receipt", level: 1 }], ["GET", "/api/demo/unlisted"],
      ["GET", "/api/delegations"], ["GET", "/api/notifications"], ["POST", "/api/assistant", { messages: [{ role: "user", content: "안녕하세요" }] }],
    ];
    for (const [method, path, data] of calls) {
      const r = await c.api(method, path, data);
      eq(r.status, 401, `로그인 없이 ${method} ${path}`);
    }
    for (const path of ["/home", "/gaps", `/gaps/${caseId}`, "/upload", "/claims", `/claim/${claimId}`, "/family", "/alerts"]) {
      await c.page.goto(c.base + path);
      eq(new URL(c.page.url()).pathname, "/", `로그인 없이 ${path} 를 열면 입구로`);
    }
  });

  s.step("다른 계약자(이순돌): 김영자의 건·서류·서류 이미지·청구서는 404", async (c) => {
    const { caseId, docId, claimId } = c.state;
    await enterQuick(c, "이순돌");
    const calls = [
      ["GET", `/api/cases/${caseId}`], ["GET", `/api/docs/${docId}`], ["GET", `/api/docs/${docId}/image`],
      ["GET", `/api/docs/${docId}/image?view=read`], ["PATCH", `/api/docs/${docId}`, { corrections: { patientName: "이순돌" } }],
      ["DELETE", `/api/docs/${docId}`], ["GET", `/api/claims/${claimId}`], ["POST", `/api/claims/${claimId}/send`],
      ["DELETE", `/api/claims/${claimId}`], ["POST", "/api/claims", { caseIds: [caseId] }],
      ["POST", "/api/demo/photo", { caseId, docType: "receipt", level: 1 }],
    ];
    for (const [method, path, data] of calls) {
      const r = await c.api(method, path, data);
      ok(r.status === 404 || r.status === 403, `이순돌이 ${method} ${path} → 403/404 여야 한다 — 실제 ${r.status}`);
    }
    // 화면으로 열어도 내용이 나오지 않는다
    await c.go(`/gaps/${caseId}`);
    const t = await c.text(c.page.getByRole("main"));
    ok(!/범어든든내과의원/.test(t), "남의 건 화면에 병원 이름이 보이면 안 된다");
    match(t, /찾지 못했어요|찾을 수 없어요|없어요/, "남의 건을 열었을 때의 안내");
    // 김영자의 것은 그대로다
    await enterQuick(c, "김영자");
    eq((await c.api("GET", `/api/docs/${docId}`)).status, 200, "김영자의 서류는 그대로");
    eq((await c.api("GET", `/api/claims/${claimId}`)).json?.claim?.state, "draft", "김영자의 청구서는 그대로");
  });

  s.step("연결되지 않은 가족(윤서연): 김영자 화면에 들어갈 수 없고(403), 쿠키를 꾸며도 김영자의 자료가 나오지 않는다", async (c) => {
    const { caseId, docId, claimId } = c.state;
    await enterQuick(c, "윤서연");
    const acting = await c.api("POST", "/api/acting", { seniorId: "u_kim" });
    eq(acting.status, 403, "연결되지 않은 어르신 화면으로 들어가기");
    // '누구 화면을 보는지' 쿠키를 손으로 넣어 본다 — 연결이 없는 쿠키는 조용히 내 화면으로 바꾸지 않고 403 으로 알리며
    // 쿠키를 지운다 (v3 검토 access-2). 김영자의 자료는 어느 쪽으로도 나오지 않는다
    await c.page.context().addCookies([{ name: "acting", value: "u_kim", url: c.base }]);
    const forged = await c.api("GET", "/api/gaps");
    eq(forged.status, 403, "꾸민 쿠키로 GET /api/gaps");
    eq(forged.json.actingEnded, true, "연결이 끊긴 어르신 화면이라는 표시");
    ok(!forged.json.cases, "꾸민 쿠키로 김영자의 건이 보이면 안 된다");
    const gaps = await c.api("GET", "/api/gaps");
    eq(gaps.status, 200, "쿠키가 지워진 뒤 GET /api/gaps");
    eq(gaps.json.cases.length, 0, "윤서연 본인의 건(없음)");
    await c.page.context().addCookies([{ name: "acting", value: "u_kim", url: c.base }]);
    for (const path of [`/api/cases/${caseId}`, `/api/docs/${docId}`, `/api/docs/${docId}/image`, `/api/claims/${claimId}`]) {
      const r = await c.api("GET", path);
      ok(r.status === 404 || r.status === 403, `윤서연이 GET ${path} → 403/404 여야 한다 — 실제 ${r.status}`);
    }
    // 연결된 어르신(박말순)의 화면에는 들어갈 수 있다 — 통제가 통째로 막는 것이 아님을 확인
    eq((await c.api("POST", "/api/acting", { seniorId: "u_parkms" })).status, 200, "연결된 어르신 화면으로 들어가기");
    const own = await c.api("GET", "/api/gaps");
    eq(own.json.summary.userId, "u_parkms", "박말순 님 화면");
  });

  s.step("없는 번호·이상한 번호로 물어도 500 이 아니라 404/400 으로 답한다", async (c) => {
    await enterQuick(c, "김영자");
    for (const path of ["/api/cases/gc_99999", "/api/docs/d_nope", "/api/docs/d_nope/image", "/api/claims/cl_nope", `/api/cases/${encodeURIComponent("x' OR 1=1 --")}`]) {
      const r = await c.api("GET", path);
      ok(r.status === 404 || r.status === 400, `GET ${path} → 404/400 이어야 한다 — 실제 ${r.status}`);
    }
    eq((await c.api("POST", "/api/session", { userId: "u_nobody" })).status, 404, "없는 사용자로 들어가기");
  });
});

// ───────────────────────── I. 좁은 화면·큰 글씨에서의 사용성 (v3 검토 ux·fidelity) ─────────────────────────

/** 위치가 화면(창) 안에 들어와 있는가 */
async function inView(loc) {
  return loc.evaluate((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < window.innerHeight; });
}

scenario("I", "폭 360px · 글씨 130% — 없는 주소, 메뉴, 청구서 고르기와 뒤로, 판독 진행, 읽은 값 확인, 알림, 나가기", (s) => {
  s.step("없는 주소는 한국어 안내와 돌아갈 길을 보여 준다 (ux-11)", async (c) => {
    const r = await c.page.goto(c.base + "/nope-없는-화면");
    eq(r.status(), 404, "없는 주소의 상태 코드");
    await c.page.getByRole("heading", { name: "찾는 화면이 없어요" }).waitFor();
    await c.page.getByRole("link", { name: "청구이음 첫 화면으로" }).waitFor();
    await c.page.getByRole("link", { name: "입구(사람 고르기)로" }).waitFor();
    await c.shot("없는 주소");
  });

  s.step("글씨를 가장 크게 해도 머리말이 넘치지 않고, 아래 메뉴 글은 한 줄, 병원 이름 링크는 44px 이상 (ux-12)", async (c) => {
    const p = c.page;
    await p.context().addInitScript(() => { try { localStorage.setItem("fontStep", "2"); } catch { /* 저장 못 해도 된다 */ } });
    await enterQuick(c, "김영자");
    await ensureFound(c);
    await c.go("/gaps");
    await p.getByRole("heading", { name: "받을 돈", level: 1 }).waitFor();
    // 단추는 '누르면 무엇이 되는지'를 말하고, 지금 크기는 이름(aria-label)으로 알린다
    // (6차 A03 · S10) 접근 이름은 보이는 글로 시작한다 — 음성 조작('글씨 보통으로 눌러')이 단추를 찾게
    await p.getByRole("button", { name: "글씨 보통으로 — 지금 아주 크게" }).waitFor();
    await c.see("글씨 보통으로");
    await openList(c);
    const m = await p.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      root: getComputedStyle(document.documentElement).fontSize,
      tabs: [...document.querySelectorAll(".tabs a, .tabs .tab-btn")].map((a) => {
        const label = [...a.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
        const r = document.createRange();
        const t = [...a.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
        if (!t) return { label, lines: 0 };
        r.selectNodeContents(t);
        return { label, lines: new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size };
      }),
      titles: [...document.querySelectorAll(".case-title a")].map((a) => Math.round(a.getBoundingClientRect().height)),
    }));
    eq(m.root, "20.8px", "글씨 130%");
    eq(m.overflow, 0, "가로로 넘친 폭");
    for (const t of m.tabs) eq(t.lines, 1, `아래 메뉴 '${t.label}' 의 줄 수`);
    ok(m.titles.length > 0 && m.titles.every((h) => h >= 44), `병원 이름 링크의 높이 ${m.titles.join(",")}`);
    await c.shot("큰 글씨 목록");
  });

  s.step("청구서 고르기: 다른 화면에 갔다가 '뒤로' 와도 표시와 합계가 맞고, 2단계에서 '뒤로'는 1단계로 (ux-1·ux-7)", async (c) => {
    const p = c.page;
    const ready = (await casesOf(c)).filter((x) => x.open && x.nextAction === "send");
    ok(ready.length >= 1, `바로 보낼 수 있는 건이 있어야 한다 — ${ready.length}건`);
    await c.go(`/claim?cases=${ready[0].id}`);
    await p.getByRole("heading", { name: "어떤 진료를 청구할까요?" }).waitFor();
    const boxes = p.getByRole("main").getByRole("checkbox");
    const n = await boxes.count();
    const pick = n - 1;
    if (n > 1) await p.getByRole("button", { name: "모두 빼기" }).click();
    await boxes.nth(pick).check();
    const bar = p.getByRole("region", { name: "고른 진료 합계" });
    match(await c.text(bar), /고른 진료 1건/, "고른 진료 수");
    const before = await c.text(bar);
    await c.go("/alerts");
    await p.goBack();
    await p.getByRole("heading", { name: "어떤 진료를 청구할까요?" }).waitFor();
    await c.settle();
    const states = await boxes.evaluateAll((bs) => bs.map((b) => b.checked));
    eq(JSON.stringify(states), JSON.stringify(states.map((_, i) => i === pick)), "뒤로 온 뒤의 표시");
    eq(await c.text(bar), before, "뒤로 온 뒤의 합계 띠");
    const name = clean(await boxes.nth(pick).evaluate((el) => el.closest("label")?.querySelector(".f-title")?.textContent ?? ""));
    await p.getByRole("button", { name: "다음: 내용 확인하기" }).click();
    await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor();
    const step2 = await p.getByRole("main").locator(".f-title").allInnerTexts();
    eq(JSON.stringify(step2.map(clean)), JSON.stringify([name]), "2단계의 진료 = 표시한 진료");
    await p.goBack();
    await p.getByRole("heading", { name: "어떤 진료를 청구할까요?" }).waitFor();
    eq(JSON.stringify(await boxes.evaluateAll((bs) => bs.map((b) => b.checked))), JSON.stringify(states), "2단계에서 뒤로 온 뒤에도 고른 것이 그대로");
    ok(/\/claim\?/.test(p.url()), `청구서 준비 화면에 머물러야 한다 — ${p.url()}`);
  });

  s.step("시연 단추로 사진을 올리면, 읽는 동안의 진행 표시가 화면 안에 보인다 (ux-2)", async (c) => {
    const p = c.page;
    const k1 = (await casesOf(c)).find((x) => x.open && x.nextAction === "need_docs" && x.kind === "inpatient")
      ?? (await casesOf(c)).find((x) => x.open && x.nextAction === "need_docs");
    ok(k1, "서류가 필요한 건이 있어야 한다");
    c.state.need = k1.id;
    await c.go(`/gaps/${k1.id}`);
    const btn = p.getByRole("button", { name: /^📷 종이 사진 흉내\(시연\)/ }).last();
    await btn.scrollIntoViewIfNeeded();
    await btn.click();
    const reading = p.locator(".reading");
    await reading.waitFor({ state: "visible", timeout: 10_000 });
    await p.waitForTimeout(400);
    ok(await inView(reading), "판독 진행 표시가 화면 안에 있어야 한다");
    await c.shot("판독 진행");
    await reading.waitFor({ state: "detached", timeout: 90_000 });
  });

  s.step("입원 건의 기한 안내는 퇴원일 기준이 모의 규칙이라고 밝힌다 (fidelity-3)", async (c) => {
    const inp = (await casesOf(c)).find((x) => x.kind === "inpatient" && (x.open || x.stage === "drafted"));
    ok(inp, "입원 건이 있어야 한다");
    await c.go(`/gaps/${inp.id}`);
    // (6차 A03) 기한의 근거는 '자세히 보기'에 접혀 있다
    await c.page.getByText(/^자세히 보기 — /).click();
    const t = await c.text(c.page.getByRole("region", { name: "청구할 수 있는 기한" }));
    match(t, /입원을 퇴원한 날부터 셌어요 — 모의 규칙이에요/, "입원 기한의 기준");
    match(t, /입원 첫날부터 따지면 기한이 더 이를 수 있으니/, "더 이를 수 있다는 안내");
  });

  s.step("'읽은 값 확인하러 가기'는 확인할 서류로 바로 간다 (ux-3)", async (c) => {
    const p = c.page;
    let target = null;
    for (const x of (await casesOf(c)).filter((v) => v.open && v.nextAction !== "send")) {
      for (const docType of ["receipt", "simple_receipt", "visit_cert", "prescription"]) {
        const r = await c.api("POST", "/api/demo/photo", { caseId: x.id, docType, level: 3 });
        if (r.json?.doc?.status === "review") { target = x.id; break; }
      }
      if (target) break;
    }
    ok(target, "어두운 사진으로 '확인 필요' 서류를 만들 수 있어야 한다");
    await c.go(`/gaps/${target}`);
    await p.getByRole("link", { name: "읽은 값 확인하러 가기" }).click();
    await p.waitForTimeout(600);
    const box = p.locator("#review");
    ok(await inView(box), "확인할 서류가 화면 안에 있어야 한다");
    ok(await inView(box.getByRole("article").first()), "확인할 서류 카드가 화면 안에 있어야 한다");
    eq(await p.evaluate(() => document.activeElement?.id), "review", "초점이 확인할 서류로 옮겨진다");
    await c.shot("읽은 값 확인으로 이동");
  });

  s.step("알림을 누르면 그 알림 하나만 읽음이 된다", async (c) => {
    const p = c.page;
    // 안 읽은 알림을 둘 이상 만든다: 연결되지 않은 가족(윤서연)이 요청을 보냈다가 취소하면 김영자에게 알림이 두 번 간다
    await enterQuick(c, "윤서연");
    const req = await c.api("POST", "/api/delegations", { phone: "010-0000-0001", relation: "손녀", scope: "view" });
    eq(req.status, 200, "윤서연의 요청");
    eq((await c.api("PATCH", `/api/delegations/${req.json.id}`, { action: "revoke" })).status, 200, "윤서연의 요청 취소");
    await enterQuick(c, "김영자");
    await c.go("/alerts");
    const unread = p.locator(".f-alert.unread");
    const n = await unread.count();
    ok(n >= 2, `안 읽은 알림이 둘 이상 있어야 한다 — ${n}건`);
    await unread.first().click();
    await p.waitForURL((u) => !u.pathname.startsWith("/alerts"));
    await c.go("/alerts");
    eq(await p.locator(".f-alert.unread").count(), n - 1, "안 읽은 알림 수");
  });

  s.step("아래 메뉴 '나가기'는 한 번 더 묻는다 (ux-9)", async (c) => {
    const p = c.page;
    const asked = p.waitForEvent("dialog");
    await p.getByRole("navigation", { name: "주 메뉴" }).getByRole("button", { name: "나가기" }).click();
    const d = await asked;
    match(d.message(), /청구이음에서 나갈까요/, "나가기 확인 문구");
    // 시험의 기본 처리기가 '확인'을 누른다 → 입구로
    await p.waitForURL((u) => u.pathname === "/");
  });
}, { width: 360 });

// ───────────────────────── J. 2차 검토: 금액이 다른 까닭 · 담당자 확인 · 보내는 중 ─────────────────────────

/**
 * 시험용 DB 를 직접 연다 (서버와 같은 파일). 화면으로는 흉내 낼 수 없는 '시간이 흐름'을 만들 때만 쓴다.
 * 서버가 쓰는 중이면 잠깐 기다린다(busy_timeout).
 */
async function openTestDb() {
  if (process.env.DATABASE_URL && process.env.E2E_PG_SCHEMA) return openTestPg();
  const file = process.env.E2E_DB_FILE;
  ok(file, "시험용 DB 파일을 알아야 한다 (run.mjs 가 E2E_DB_FILE 로 넘긴다 — E2E_BASE_URL 로 돌릴 때는 E2E_DB_PATH 도 주세요)");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 10000");
  return db;
}

/**
 * DATABASE_URL 일 때(운영 구성): 서버와 같은 PostgreSQL 스키마를 연다. 시나리오가 쓰는 꼴(prepare(sql).get/run, close)만 — 모두 비동기라 await 한다.
 * SQL 은 SQLite 방언 그대로 받아 ? → $n, 대소문자가 섞인 열 이름에 큰따옴표만 붙인다(여기서 쓰는 두 문장에 충분하다)
 */
async function openTestPg() {
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  await c.query(`SET search_path TO "${process.env.E2E_PG_SCHEMA}"`);
  const pgSql = (sql) => { let n = 0; return sql.replace(/\?/g, () => `$${++n}`).replace(/\b(?=\w*[a-z])(?=\w*[A-Z])[A-Za-z_]\w*\b/g, (w) => `"${w}"`); };
  return {
    prepare: (sql) => ({
      get: async (...p) => (await c.query(pgSql(sql), p)).rows[0],
      run: async (...p) => ({ changes: (await c.query(pgSql(sql), p)).rowCount }),
    }),
    close: () => c.end(),
  };
}

/** 우체국보험 접수 건의 시계를 sec 초 앞당긴다 — '접수하고 그만큼 지났다'와 같다 (가상 우체국보험의 심사 단계는 이 시계로 센다) */
async function ageInsurerClaim(receiptNo, sec) {
  const db = await openTestDb();
  try {
    // PostgreSQL(openTestPg)은 비동기라 await — SQLite 의 값에는 await 가 그대로 값을 준다
    const row = await db.prepare("SELECT clockAt FROM ins_claims WHERE receiptNo = ?").get(receiptNo);
    ok(row, `접수 건 ${receiptNo} 이 DB 에 있어야 한다`);
    const older = new Date(Date.parse(row.clockAt) - sec * 1000).toISOString();
    await db.prepare("UPDATE ins_claims SET clockAt = ? WHERE receiptNo = ?").run(older, receiptNo);
  } finally {
    await db.close();
  }
}

/**
 * 건의 모자란 서류를 시연 단추(깨끗한 종이 사진)로 채운다 — 청구서에 담을 수 있게. 다 채우지 못하면 실패로 남긴다.
 * 판독이 '확인 필요'로 두면 읽은 값 그대로 확정한다(시연 서류라 값은 병원 기록과 같다)
 */
async function fillMissing(c, caseId) {
  for (let i = 0; i < 5; i++) {
    const v = (await c.api("GET", `/api/cases/${caseId}`)).json.case;
    if (v.nextAction === "send") return v;
    const anyOf = v.missing[0]?.anyOf ?? [];
    ok(anyOf.length, `${v.hospitalName} ${v.date}: 모자란 서류를 알 수 없음 (다음 할 일 ${v.nextAction})`);
    // 여러 서류 가운데 하나면 되는 요건(처방전 또는 통원확인서)은 그 병원이 뗄 수 있는 것을 올린다
    let r = null;
    for (const need of anyOf) {
      r = await c.api("POST", "/api/demo/photo", { caseId, docType: need, level: 0 });
      if (r.status === 200) break;
    }
    eq(r.status, 200, `${anyOf.join("/")} 시연 사진 올리기`);
    if (r.json.doc.status === "review") eq((await c.api("PATCH", `/api/docs/${r.json.doc.id}`, { corrections: {} })).status, 200, `${r.json.doc.docType} 읽은 값 확정`);
  }
  const v = (await c.api("GET", `/api/cases/${caseId}`)).json.case;
  eq(v.nextAction, "send", `${v.hospitalName} ${v.date} 를 청구서에 담을 수 있어야 한다`);
  return v;
}

scenario("J", "2~5차 검토 — 금액이 다른 까닭 · 고친 금액은 담당자 확인 · 읽지 못한 서류는 담당자 확인 뒤 지급 · 같은 날 짝 건 · 짝 없이 0원인 청구서는 보낼 수 없음 · 보내는 중에는 지울 수 없음", (s) => {
  s.step("영수증 금액이 카드 결제와 다르면 까닭을 큰 단추로 고른다 — 사람이 고친 금액이면 골라도 통과하지 않고 '보험사 담당자가 확인 (모의)' (R2-3 · R3-1)", async (c) => {
    const p = c.page;
    // 준비: 사진이 흐려 '확인 필요'가 된 영수증을 하나 만든다 (어두운 곳에서 급히 찍은 사진 — 같은 사진은 늘 같게 읽힌다)
    let found = null;
    for (const who of ["한옥분", "정만복", "이순돌", "김영자"]) {
      await enterQuick(c, who);
      await ensureFound(c);
      for (const x of (await casesOf(c)).filter((v) => v.open && v.route === "paper" && v.kind !== "pharmacy" && v.foundBy.includes("card"))) {
        for (const docType of ["receipt", "simple_receipt"]) {
          const r = await c.api("POST", "/api/demo/photo", { caseId: x.id, docType, level: 3 });
          if (r.status !== 200) continue;
          if (r.json?.doc?.status === "review" && r.json.doc.caseId === x.id) { found = { who, caseId: x.id, docId: r.json.doc.id, paid: x.paid }; break; }
          if (r.json?.doc?.status !== "rejected") await c.api("DELETE", `/api/docs/${r.json.doc.id}`);
        }
        if (found) break;
      }
      if (found) break;
    }
    ok(found, "어두운 사진으로 '확인 필요' 영수증을 만들 수 있어야 한다");
    c.state.mm = found;
    // 본인이 영수증을 보고 금액을 고쳐 적은 것처럼: 카드 결제보다 1만원 많은 영수증 (검산식이 맞게 네 칸을 함께 적는다)
    const self = found.paid + 10_000;
    const fix = await c.api("PATCH", `/api/docs/${found.docId}`, {
      corrections: { coveredSelf: self, coveredInsurer: 20_000, fullSelf: 0, noncovered: 0, totalAmount: self + 20_000, patientTotal: self },
    });
    eq(fix.status, 200, "금액 고치기");
    eq(fix.json.doc.status, "review", "카드 결제와 다른 금액은 까닭 없이 통과하지 않는다");

    await c.go(`/gaps/${found.caseId}#review`);
    // 확인하라고 묻지 않던 금액을 고쳤으니 한 번 더 묻는다 → 고친 금액이 맞다고 확정하면, 그제야 카드 결제와 다른 금액이 드러나 까닭을 묻는다
    await c.see("확인할 곳이 아니던 금액을 읽은 값과 다르게 고쳤어요");
    await p.getByRole("button", { name: "확인했어요, 이 값으로 확정" }).first().click();
    const box = p.getByRole("group", { name: /왜 다른가요/ });
    await box.waitFor();
    const legend = await c.text(box);
    match(legend, new RegExp(`영수증 금액\\(${self.toLocaleString("ko-KR")}원\\)이 카드로 결제한 금액\\(${found.paid.toLocaleString("ko-KR")}원\\)과 달라요`), "두 금액을 말한다");
    for (const label of ["일부를 현금·다른 카드로 냈어요", "영수증 금액이 맞아요 (카드 결제가 다른 진료와 합쳐졌어요)", "잘 모르겠어요"]) {
      await box.getByRole("radio", { name: label }).waitFor();
    }
    // 단추는 손가락으로 누르기 쉬운 크기 (56px 이상)
    const h = await box.locator("label.reason").first().evaluate((el) => el.getBoundingClientRect().height);
    ok(h >= 56, `까닭 단추의 높이 ${Math.round(h)}px`);
    await c.shot("금액이 다른 까닭 묻기");
    await box.getByRole("radio", { name: "일부를 현금·다른 카드로 냈어요" }).check();
    await p.getByRole("button", { name: "확인했어요, 이 값으로 확정" }).first().click();
    // 3차 검토 R3-1: 판독한 그대로가 아니라 사람이 고친 금액이라, 까닭을 골라도 통과(ok)하지 않는다 — 담당자 확인으로 넘긴다.
    // (2차까지는 여기서 ok 가 됐다. 판독한 그대로의 금액에 까닭을 고르면 통과하는 경우는 tests/claims.r3.test.ts 가 본다 — 시연 서류는 늘 카드 금액대로 읽혀 화면으로는 만들 수 없다)
    await p.getByRole("article", { name: /— 보험사 담당자가 확인 \(모의\)$/ }).first().waitFor({ timeout: 30_000 });
    await c.see("보험사 담당자가 확인해요(모의)");
    await c.see("이대로 청구서에 담아 보낼 수 있어요");
    await c.notSee("금액이 다른 까닭: 일부를 현금·다른 카드로 냈어요");
    await p.getByText("금액을 다시 고치기 (서류에서 읽은 대로 되돌리기)").waitFor();
    const d = await c.api("GET", `/api/docs/${found.docId}`);
    eq(d.json.status, "review", "고친 금액은 통과하지 않는다");
    eq(d.json.held, true, "담당자 확인으로 넘김(held)");
    eq(d.json.paidReason, null, "통과 기록(paidReason)은 남기지 않는다");
    eq(d.json.amountHold?.reason, "split_payment", "고른 까닭은 담당자 확인 기록에 남는다");
    eq(d.json.amountHold?.receipt, self, "고친 영수증 금액");
    eq(d.json.amountHold?.found, found.paid, "카드 결제액");
    const v = (await c.api("GET", `/api/cases/${found.caseId}`)).json.case;
    ok(v.nextAction !== "review", `'읽은 값 확인'으로 막지 않는다 (다음 할 일 ${v.nextAction})`);
    await c.shot("고친 금액은 담당자 확인");
  });

  s.step("실손24 서류를 다 읽기 전에 오래 걸리면 '보험사 담당자 확인 중(모의)', 담당자 확인 완료 뒤 원본 기록 금액으로 지급된다 (R2-2)", async (c) => {
    const p = c.page;
    await enterQuick(c, "정만복");
    await ensureFound(c);
    const ready = (await casesOf(c)).filter((x) => x.open && x.route === "s24" && x.nextAction === "send");
    ok(ready.length >= 11, `정만복의 바로 보낼 수 있는 건이 11건 이상 있어야 한다(이 단계 6건 + 다음 단계 5건) — ${ready.length}건`);
    // 서류가 여러 장(12장)이라 다 읽는 데 시간이 걸린다 — 그 사이에 시계를 앞당기고 담당자 확인까지 마친다
    const made = await c.api("POST", "/api/claims", { caseIds: ready.slice(0, 6).map((x) => x.id) });
    eq(made.json?.ok, true, "청구서 준비");
    const sent = await c.api("POST", `/api/claims/${made.json.claim.id}/send`);
    eq(sent.status, 200, "보내기");
    const receiptNo = sent.json.receiptNo;
    ok(receiptNo, "접수번호");
    // 서류를 읽는 동안(몇 초)에 '접수하고 10분 넘게 지났다'로 만든다 — 가상 우체국보험은 그러면 담당자 확인으로 넘긴다(STAFF_AFTER_SEC)
    await ageInsurerClaim(receiptNo, 700);
    const v = await c.api("GET", `/api/claims/${made.json.claim.id}`);
    eq(v.json.claim.staffCheck, "needed", "담당자 확인 필요 (서류를 다 읽기 전에 시계를 앞당겨야 한다)");
    eq(v.json.claim.statusLabel, "보험사 담당자 확인 중", "청구 단계 이름");
    c.state.staff = { claimId: made.json.claim.id, receiptNo };

    await c.go(`/claims/${made.json.claim.id}`);
    await c.see("보험사 담당자 확인 중");
    const wait = p.getByRole("region", { name: /보험사 담당자가 원본 서류를 확인해요/ });
    await wait.waitFor();
    match(await c.text(wait), /보험사 담당자가 원본을 확인해요\(모의\).*보통 며칠 걸려요\(모의 안내\)/, "무엇을 기다리는지");
    await c.shot("담당자 확인 중");

    // 우체국보험(가상) 접수 화면의 '담당자 확인 완료(모의)'
    await c.go(`/insurer/${receiptNo}`);
    await c.see("담당자 확인 필요(모의)");
    await p.getByRole("button", { name: "담당자 확인 완료(모의)" }).click();
    await c.see("담당자가 원본으로 정한 금액", { timeout: 30_000 });
    const staffAmount = wonIn(await c.text(p.getByRole("main")), "담당자가 원본으로 정한 금액");
    ok(staffAmount !== null, "담당자가 정한 금액이 보여야 한다");

    await c.go(`/claims/${made.json.claim.id}`);
    await c.see("보험금이 들어왔어요");
    const main = await c.text(p.getByRole("main"));
    match(main, /보험사 담당자가 원본 서류로 확인해 지급했어요\(모의\)/, "담당자 확인 안내");
    eq(wonIn(main, "지급액"), staffAmount, "지급액 = 담당자가 원본 기록으로 정한 금액");
    ok(!/읽지 못한 서류 다시 읽기/.test(main), "지급을 마친 청구에는 다시 읽기 단추가 없다");
    await c.shot("담당자 확인 뒤 지급");
  });

  s.step("보내는 중인 청구서는 지울 수 없다(409) — 보내기는 끝까지 가서 접수 1건 = 청구 내역 1건 (R2-1)", async (c) => {
    const p = c.page;
    await enterQuick(c, "정만복");
    await ensureFound(c);
    const ready = (await casesOf(c)).filter((x) => x.open && x.route === "s24" && x.nextAction === "send");
    ok(ready.length >= 5, `정만복의 바로 보낼 수 있는 건이 여럿 있어야 한다(보내는 데 몇 초 걸리게) — ${ready.length}건`);
    const made = await c.api("POST", "/api/claims", { caseIds: ready.map((x) => x.id) });
    eq(made.json?.ok, true, "청구서 준비");
    const id = made.json.claim.id;
    const before = (await c.api("GET", "/api/claims")).json.claims.filter((x) => x.state === "sent").length;
    // 보내기를 누르고(기다리지 않음), 병원이 서류를 그리는 동안 지우기를 누른다
    const sending = c.api("POST", `/api/claims/${id}/send`);
    let mid = null;
    for (let i = 0; i < 40; i++) {
      await p.waitForTimeout(100);
      mid = (await c.api("GET", `/api/claims/${id}`)).json?.claim;
      if (mid?.sending || mid?.state === "sent") break;
    }
    ok(mid?.sending, "보내는 중이어야 한다 (보내기가 너무 빨리 끝났거나 시작하지 않았다)");
    const del = await c.api("DELETE", `/api/claims/${id}`);
    eq(del.status, 409, "보내는 중 지우기");
    match(del.json?.error, /보내고 있어요/, "지우기 거절 사유");
    const without = await c.api("POST", `/api/claims/${id}/without`, { exclude: [ready[0].id] });
    eq(without.status, 409, "보내는 중 진료 빼기");
    // 화면: 지우기·보내기 단추 대신 '보내고 있어요'
    await c.go(`/claim/${id}`);
    const now = (await c.api("GET", `/api/claims/${id}`)).json.claim;
    if (now.sending) {
      await c.see("이 청구서를 보내고 있어요");
      eq(await p.getByRole("button", { name: "청구서 지우기" }).count() + await p.getByRole("button", { name: "보내기", exact: true }).count(), 0,
        "보내는 중 화면의 지우기·보내기 단추 수");
      await c.shot("보내는 중");
    }
    const done = await sending;
    eq(done.status, 200, "보내기");
    ok(done.json.receiptNo, "접수번호");
    const after = (await c.api("GET", "/api/claims")).json.claims;
    eq(after.filter((x) => x.state === "sent").length, before + 1, "청구 내역의 보낸 청구 수 (+1)");
    const mine = after.find((x) => x.id === id);
    eq(mine?.state, "sent", "그 청구서는 보냄");
    eq(mine.receiptNo, done.json.receiptNo, "청구 내역의 접수번호 = 보내기의 접수번호");
    const cases = await casesOf(c);
    for (const x of ready) {
      const k = cases.find((v) => v.id === x.id);
      eq(k?.stage, "claimed", `${x.hospitalName} ${x.date} 의 단계`);
      eq(k?.claimId, id, `${x.hospitalName} ${x.date} 의 청구서`);
    }
  });
  s.step("그 영수증으로 청구서를 만들면 보내기 전에 담당자 확인을 알리고, 보낸 뒤 지급 시간이 지나도 저절로 지급되지 않는다 — 담당자는 병원 기록으로 지급 (R3-1)", async (c) => {
    const p = c.page;
    const found = c.state.mm;
    ok(found, "앞 단계의 영수증");
    // 앞 단계들이 다른 인물로 들어가 있을 수 있다 — 그 영수증의 주인으로 다시 들어간다
    await enterQuick(c, found.who);
    await fillMissing(c, found.caseId);
    const made = await c.api("POST", "/api/claims", { caseIds: [found.caseId] });
    eq(made.json?.ok, true, "청구서 준비");
    const claimId = made.json.claim.id;
    const draft = (await c.api("GET", `/api/claims/${claimId}`)).json.claim;
    eq(draft.insurerChecks.length, 1, "담당자가 확인할 진료 수");
    await c.go(`/claim/${claimId}`);
    await c.see("보내면 보험사 담당자가 확인한 뒤 지급해요 (모의)");
    await c.see("이 청구는 저절로 지급되지 않아요");
    await c.shot("보내기 전 담당자 확인 안내");
    const sent = await c.api("POST", `/api/claims/${claimId}/send`);
    eq(sent.status, 200, "보내기");
    const receiptNo = sent.json.receiptNo;
    ok(receiptNo, "접수번호");
    // 서류 검토 결과가 붙기를 기다린 뒤, '접수하고 1시간 지났다'로 만든다 — 전에는 그 사이에 부풀린 금액이 저절로 지급됐다
    for (let i = 0; i < 60; i++) {
      const r = (await c.api("GET", `/api/claims/${claimId}`)).json.claim;
      if (r.review.result) break;
      await p.waitForTimeout(500);
    }
    await ageInsurerClaim(receiptNo, 3600);
    const late = (await c.api("GET", `/api/claims/${claimId}`)).json.claim;
    ok(late.status !== "paid", `저절로 지급되지 않아야 한다 (지금 ${late.status}, 지급액 ${late.paidAmount})`);
    eq(late.paidAmount, null, "지급액");
    eq(late.staffCheck, "needed", "담당자 확인 필요");
    eq(late.waitingForReview?.what, "staff", "지급이 기다리는 것");
    match(late.waitingForReview?.text, /고친 금액이 카드 결제액과 달라/, "기다리는 까닭");
    await c.go(`/claims/${claimId}`);
    await c.see("보험사 담당자 확인 중");
    await c.see("담당자 확인(모의)");
    await c.notSee("보험금이 들어왔어요");
    await c.shot("자동 지급 없음");
    // 우체국보험(가상) 담당자 확인: 청구인이 고친 금액이 아니라 병원 진료비 기록으로 산정한다
    await c.go(`/insurer/${receiptNo}`);
    await c.see("담당자 확인 필요(모의)");
    await p.getByRole("button", { name: "담당자 확인 완료(모의)" }).click();
    await c.see("담당자가 원본으로 정한 금액", { timeout: 30_000 });
    const paid = (await c.api("GET", `/api/claims/${claimId}`)).json.claim;
    eq(paid.status, "paid", "담당자 확인 뒤 지급");
    ok(paid.paidAmount < draft.estHigh || draft.estHigh === 0, `지급액 ${paid.paidAmount} 은 부풀린 금액으로 본 예상(${draft.estLow}~${draft.estHigh})보다 적어야 한다`);
  });

  s.step("같은 날 공제를 나누는 짝 건은 청구서에 저절로 함께 넣고 알린다 — '빼고 따로 보내기'를 누르면 따로 보낼 때의 경고 (R3-3)", async (c) => {
    const p = c.page;
    // 한옥분 범어한마음약국 2026-05-26(종이) — 같은 날 수성튼튼정형외과의원(실손24, 바로 보낼 수 있음)과 공제를 나눈다
    await enterQuick(c, "한옥분");
    await ensureFound(c);
    const all = await casesOf(c);
    const rx = all.find((x) => x.open && x.route === "paper" && x.hospitalName === "범어한마음약국" && x.date === "2026-05-26");
    ok(rx, "한옥분 범어한마음약국 2026-05-26 건");
    const mate = all.find((x) => rx.groupMates.includes(x.id) && x.open && x.nextAction === "send");
    ok(mate, "같은 날 바로 보낼 수 있는 짝 건");
    const v = await fillMissing(c, rx.id);
    eq(v.estimate.roughReason, "group_partner", "약값 영수증을 읽어도 짝 건 때문에 어림");
    const made = await c.api("POST", "/api/claims", { caseIds: [rx.id] });
    eq(made.json?.ok, true, "청구서 준비");
    const claimId = made.json.claim.id;
    const view = (await c.api("GET", `/api/claims/${claimId}`)).json.claim;
    eq(view.cases.map((x) => x.id).sort().join(","), [rx.id, mate.id].sort().join(","), "짝 건이 함께 담김");
    await c.go(`/claim/${claimId}`);
    await c.see(`같은 날 ${mate.hospitalName} 건도 함께 넣었어요 — 공제를 한 번만 빼요.`);
    await c.see("청구할 진료 2건");
    await c.shot("짝 건을 함께 넣음");
    await p.getByRole("button", { name: `${mate.hospitalName} 건은 빼고 따로 보내기` }).click();
    await c.see(`${rx.hospitalName} 건 — 같은 날 다른 건과 따로 보내요`, { timeout: 30_000 });
    await c.see("따로 보내면 공제를 따로 빼서 덜 받을 수 있어요(모의 규칙 — 실제로는 보험사가 합쳐 볼 수 있어요, 약관 확인 필요)");
    await c.see("청구할 진료 1건");
    await c.shot("빼면 경고");
    // 뒷정리: 이 청구서는 보내지 않는다
    eq((await c.api("DELETE", `/api/claims/${claimId}`)).status, 200, "청구서 지우기");
  });

  s.step("짝을 빼서 '이 건만 보내면 0원'인 건만 남은 청구서는 보낼 수 없다 — 보내기 단추 대신 금액과 까닭, API 409, 지우고 다시 준비 (5차 K1)", async (c) => {
    const p = c.page;
    await enterQuick(c, "한옥분");
    const all = await casesOf(c);
    const rx = all.find((x) => x.open && x.hospitalName === "범어한마음약국" && x.date === "2026-05-26");
    ok(rx, "한옥분 범어한마음약국 2026-05-26 건 (앞 단계에서 서류를 갖췄다)");
    const mate = all.find((x) => rx.groupMates.includes(x.id) && x.open && x.nextAction === "send");
    ok(mate, "같은 날 바로 보낼 수 있는 짝 건");
    const made = await c.api("POST", "/api/claims", { caseIds: [rx.id] });
    eq(made.json?.ok, true, "청구서 준비");
    const both = made.json.claim;
    eq(both.cases.length, 2, "짝 건이 함께 담김");
    eq(both.sendBlock, null, "함께 담긴 청구서는 보낼 수 있다");
    const cut = await c.api("POST", `/api/claims/${both.id}/without`, { exclude: [mate.id] });
    eq(cut.status, 200, "짝 건 빼기");
    const alone = cut.json.claim;
    // 청구서의 예상액은 담긴 건만으로 다시 계산된다 (전에는 함께 보낼 때의 금액이 남아, 보내면 0원이 지급됐다)
    eq(alone.estHigh, 0, "약국 건만 남은 청구서의 예상액(큰 쪽)");
    ok(both.estHigh > 0, `함께 담았을 때의 예상액(${both.estHigh})은 0원보다 커야 한다`);
    match(alone.sendBlock, /이 건만 보내면 공제를 따로 빼서 0원이라 보낼 수 없어요\(모의 규칙 — 실제로는 보험사가 합쳐 볼 수 있어요, 약관 확인 필요\)/, "보낼 수 없는 까닭");
    await c.go(`/claim/${alone.id}`);
    await c.see("이 청구서는 지금 보낼 수 없어요");
    await c.see(`${mate.hospitalName} 건과 한 청구서에 함께 담아 주세요`);
    eq(await p.getByRole("button", { name: "보내기", exact: true }).count(), 0, "보내기 단추 수");
    eq(await p.getByRole("group", { name: /동의/ }).count(), 0, "동의 칸 수");
    await c.shot("보낼 수 없는 청구서");
    const sent = await c.api("POST", `/api/claims/${alone.id}/send`);
    eq(sent.status, 409, "보내기");
    match(sent.json?.error, /아무것도 접수하지 않았어요/, "보내기 거절 사유");
    eq((await c.api("GET", `/api/claims/${alone.id}`)).json.claim.state, "draft", "청구서는 그대로 작성 중");
    // 화면의 '지우고 다시 준비하기' → 고르기 화면으로, 두 건 모두 다시 고를 수 있다
    await p.getByRole("button", { name: "이 청구서 지우고 다시 준비하기" }).click();
    await p.waitForURL(/\/claim(\?|$)/, { timeout: 30_000 });
    await c.settle();
    eq((await c.api("GET", `/api/claims/${alone.id}`)).status, 404, "지운 청구서");
    const back = await casesOf(c);
    for (const x of [rx, mate]) eq(back.find((v) => v.id === x.id)?.nextAction, "send", `${x.hospitalName} 건은 다시 청구서에 담을 수 있다`);
  });
});

// ───────────────────────── K. 어르신 실사용 (6차 A03): 360×740 · 글씨 130% ─────────────────────────
// 어르신 검토 스크립트(senior/t2.js · probe-home.js · kbd2.js · a11y.js)를 옮긴 것. 화면마다 '다음 단추'가 스크롤 없이 보이는 칸
// (머리말 아래 ~ 아래 메뉴 위) 안에 있는지 누르기 전에 잰다 — 누르기 전에 보이면 브라우저가 스크롤하지 않고 누른다.

const AXE_PATH = createRequire(import.meta.url).resolve("axe-core/axe.min.js");

/** 요소가 머리말 아래·아래 메뉴 위의 보이는 칸 안에 온전히 있는가 */
async function inFirstView(loc) {
  return loc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.querySelector("header.top")?.getBoundingClientRect().bottom ?? 0;
    const tabs = document.querySelector("nav.tabs")?.getBoundingClientRect().top ?? window.innerHeight;
    return { ok: r.height > 0 && r.top >= top - 1 && r.bottom <= tabs + 1, top: Math.round(r.top), bottom: Math.round(r.bottom), header: Math.round(top), tabs: Math.round(tabs), scrollY: Math.round(window.scrollY) };
  });
}
async function mustSee(loc, what) {
  await loc.waitFor({ state: "visible" });
  const v = await inFirstView(loc);
  ok(v.ok, `${what}: 스크롤 없이 보이는 칸(머리말 ${v.header}px 아래 ~ 아래 메뉴 ${v.tabs}px 위) 안에 있어야 한다 — 실제 ${v.top}~${v.bottom}px (scrollY ${v.scrollY})`);
  return v;
}
/**
 * (6차 검증 P3) 지나는 글자 — 화면 본문(main)의 글자 수(빈칸 뺌). improve/ui1/chars.cjs 와 같은 셈이다.
 * 시연 상자(.demo-box — 카메라를 대신하는 시연 전용, DEMO_CONSOLES=off 면 숨음)와 보내기 전 확인 요약(FINAL 2절)은 따로 세어 뺄 수 있게 둔다
 */
async function passChars(c, label) {
  await c.settle();
  const n = await c.page.evaluate(() => {
    const len = (e) => (e ? e.innerText.replace(/\s/g, "").length : 0);
    return {
      all: len(document.querySelector("main")),
      demo: [...document.querySelectorAll(".demo-box")].reduce((sum, e) => sum + len(e), 0),
      confirm: len(document.querySelector('[aria-label="보낼 내용 요약"]')),
    };
  });
  (c.state.chars ??= []).push({ label, ...n });
}
/** 지나는 글자 예산 (시연 상자·확인 요약 뺀 값). 목표 2,000자에는 아직 못 닿았다 — 6차 검증 뒤 3,603자(탐색 서버)에서 다시 늘지 않게만 묶는다 */
const PASS_CHARS_BUDGET = 3800;

/** 읽어 주기 단추를 누르고 그때 읽은 글 (시나리오의 speech 옵션이 소리 대신 window.__spoken 에 쌓는다) */
async function spoken(c, name = /^(읽어 주기|소리로 듣기)$/) {
  await c.page.getByRole("button", { name }).first().click();
  await c.page.waitForTimeout(150);
  return clean(await c.page.evaluate(() => window.__spoken[window.__spoken.length - 1] ?? ""));
}

/** Tab 으로 화면을 한 바퀴 돌며, 초점이 간 요소를 머리말·아래 메뉴·아래에 붙은 띠가 덮는지 본다 (WCAG 2.2 2.4.11 — kbd2.js) */
async function focusHidden(page) {
  await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  let stops = 0;
  const hidden = [];
  const seen = new Set();
  for (let i = 0; i < 250; i++) {
    await page.keyboard.press("Tab");
    const s = await page.evaluate(() => {
      const e = document.activeElement;
      if (!e || e === document.body || e.tagName.toLowerCase() === "nextjs-portal") return null;
      const r = e.getBoundingClientRect();
      const key = `${e.outerHTML.slice(0, 160)}@${Math.round(r.top + window.scrollY)}`;
      const chrome = "header.top, nav.tabs, .f-bar, .selbar";
      if (e.closest(chrome)) return { key, hidden: false };
      // 초점이 간 요소 가운데(높은 요소는 윗부분)에 실제로 그려진 것이 붙박이 머리말·메뉴·띠라면 가려진 것이다
      const x = Math.min(Math.max(r.left + r.width / 2, 1), window.innerWidth - 1);
      const y = Math.min(Math.max(r.top + Math.min(r.height / 2, 20), 1), window.innerHeight - 1);
      const hit = document.elementFromPoint(x, y);
      const covered = !!hit?.closest(chrome);
      const out = r.bottom <= 0 || r.top >= window.innerHeight;
      return { key, hidden: covered || out, name: (e.innerText || e.getAttribute("aria-label") || e.tagName).trim().replace(/\s+/g, " ").slice(0, 40) };
    });
    if (!s || seen.has(s.key)) break;
    seen.add(s.key);
    stops++;
    if (s.hidden) hidden.push(s.name);
  }
  return { stops, hidden };
}

/** axe-core 로 한 화면을 검사한다 — serious·critical 위반만 돌려준다 (target-size · label-content-name-mismatch 를 켠다) */
async function axeSerious(page) {
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(300);
  await page.addScriptTag({ path: AXE_PATH });
  return page.evaluate(async () => {
    const r = await window.axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
      rules: { "target-size": { enabled: true }, "label-content-name-mismatch": { enabled: true } },
      resultTypes: ["violations"],
    });
    return r.violations.filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => `${v.id}(${v.impact}) ×${v.nodes.length}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`);
  });
}

scenario("K", "어르신 실사용(6차 A03) — 360×740·글씨 130%: K1 을 스크롤 없이 단추만 따라 보내기, 실손24 2건·가족 준비·동의 전·/upload 첫 화면, 겹침·초점 가림 0, 읽어 주기, axe 18화면", (s) => {
  s.step("준비: 시연 자료를 처음으로 되돌리고 김영자로 찾는다 (이 시나리오는 마지막에 돈다)", async (c) => {
    eq((await c.api("POST", "/api/demo/reset")).status, 200, "시연 자료 되돌리기");
    await enterQuick(c, "김영자");
    eq((await c.api("POST", "/api/gaps", ALL_CONSENTS)).status, 200, "동의하고 찾기");
    await c.go("/home");
    eq(await c.page.evaluate(() => getComputedStyle(document.documentElement).fontSize), "20.8px", "글씨 130%");
    // 큰 글씨에서도 머리말은 한 줄 — 내용 칸을 넓게 (S2)
    const h = await c.page.evaluate(() => Math.round(document.querySelector("header.top").getBoundingClientRect().height));
    ok(h <= 72, `머리말 높이 ${h}px (한 줄)`);
  });

  s.step("처음 화면: 첫 화면 안에 '다음 할 일'(무엇을 할지)과 단추 — 아래 메뉴와 겹치지 않고, 읽어 주기 끝에 '다음 할 일'", async (c) => {
    const p = c.page;
    const next = p.getByRole("region", { name: "다음 할 일" });
    match(await c.text(next), /수성튼튼정형외과의원 진료는 2027년 1월 12일까지 청구할 수 있어요\(46일 남음\)\. 병원에서 서류 3가지를 받아 사진으로 올리기/, "다음 할 일");
    const btn = next.getByRole("link", { name: "기한이 가까운 것부터 하기" });
    await mustSee(btn, "처음 화면의 '다음 할 일' 단추");
    // 금액 카드는 그 아래
    const order = await p.evaluate(() => {
      const a = document.querySelector('[aria-label="다음 할 일"]').getBoundingClientRect().top;
      const b = document.querySelector('[aria-label="받을 수 있는 돈"]').getBoundingClientRect().top;
      return a < b;
    });
    ok(order, "'다음 할 일'이 '받을 수 있는 돈' 카드보다 위에 있어야 한다");
    const say = await spoken(c);
    match(say, /받을 수 있는 돈은 약 93만 6,140원/, "읽어 주기의 금액(만 단위)");
    match(say, /46일 남았어요/, "읽어 주기의 남은 날");
    match(say, /다음 할 일: 수성튼튼정형외과의원 진료 — 병원에서 서류 3가지를 받아 사진으로 올리기\.$/, "읽어 주기 끝의 다음 할 일");
    await c.shot("처음 화면 첫 화면");
    await mustSee(btn, "처음 화면의 '다음 할 일' 단추(읽어 주기 뒤)");
    await passChars(c, "처음");
    await btn.click();
    await p.waitForURL(/\/gaps\/gc_/);
    await c.settle();
    c.state.k1 = p.url().match(/\/gaps\/(gc_\w+)/)[1];
  });

  s.step("건 화면(K1): 첫 화면 안에 제목·지금 할 일·단추 — 어떤 진료인가요·기한 근거·위험도는 '자세히 보기'에 접혀 있다", async (c) => {
    const p = c.page;
    await p.getByRole("heading", { name: "수성튼튼정형외과의원", level: 1 }).waitFor();
    const card = p.getByRole("region", { name: /서류가 더 필요해요/ });
    match(await c.text(card), /지금 할 일: 병원 창구에서 진료비 계산서·영수증, 처방전 \(없으면 통원확인서\), 진료비 세부내역서를 받아 사진으로 올리기/, "지금 할 일");
    const btn = card.getByRole("link", { name: "서류 올리러 가기" });
    await mustSee(btn, "건 화면의 '서류 올리러 가기'");
    eq(await p.getByRole("region", { name: "청구할 수 있는 기한" }).count(), 0, "접혀 있는 기한 설명(보이는 수)");
    await p.getByText(/^자세히 보기 — 어떤 진료인가요/).waitFor();
    const say = await spoken(c);
    match(say, /46일 남았어요/, "읽어 주기의 남은 날");
    ok(!/남음이에요/.test(say), `'46일 남음이에요' 같은 어색한 말이 없어야 한다 — ${say}`);
    match(say, /다음 할 일: 병원 창구에서 .*올리기\./, "읽어 주기의 다음 할 일");
    match(say, /필요한 서류: 진료비 계산서·영수증, 처방전 \(없으면 통원확인서\)\.$/, "읽어 주기의 필요한 서류");
    await c.shot("건 화면 첫 화면");
    await passChars(c, "건");
    await btn.click();
    await p.waitForTimeout(500);
    // '서류 올리기'로 옮겨 가면 사진 찍기 단추가 첫 화면 안에
    await mustSee(p.getByText("사진 찍기", { exact: false }).first(), "옮겨 간 뒤의 '사진 찍기'");
  });

  s.step("시연 사진(카메라 대신) 3장 — 판독 결과 상자 안의 다음 단추('다음 서류: …', '청구서 준비하기')가 첫 화면 안에서 이어 준다", async (c) => {
    const p = c.page;
    const docs = ["진료비 계산서·영수증", "진료비 세부내역서", "처방전"];
    for (let i = 0; i < docs.length; i++) {
      // 시연 단추는 '사진 찍기'(휴대전화 카메라)를 대신한다 — 단추가 아래쪽 시연 상자에 있어 브라우저가 스크롤해 누른다
      await demoPhoto(c, docs[i]).click();
      await waitRead(c);
      const res = p.locator(".result").first();
      await res.waitFor();
      match(await c.text(res), /읽기 성공/, `${docs[i]} 판독 결과`);
      const next = res.locator(".result-next").getByRole(i < docs.length - 1 ? "button" : "link").first();
      await mustSee(next, `${docs[i]} 판독 결과 상자 안의 다음 단추`);
      if (i < docs.length - 1) {
        match(await c.text(next), /^다음 서류: .+ 올리기$/, "다음 서류 단추");
        await next.click();
        await p.waitForTimeout(400);
        await mustSee(p.getByText("사진 찍기", { exact: false }).first(), "다음 서류 단추를 누른 뒤의 '사진 찍기'");
      } else {
        eq(await c.text(next), "청구서 준비하기", "마지막 판독 뒤의 다음 단추");
        await c.shot("판독 결과 상자 안의 다음 단추");
        await passChars(c, "서류 뒤");
        await next.click();
      }
    }
    await p.getByRole("heading", { name: "어떤 진료를 청구할까요?" }).waitFor();
    await c.settle();
  });

  s.step("청구서 1단계 → 2단계 → 보내기: 단추와 동의 칸이 모두 첫 화면 안, 보내기 화면은 단추 위에 병원·건수·예상 금액·받는 계좌", async (c) => {
    const p = c.page;
    eq(await p.getByRole("main").getByRole("checkbox", { checked: true }).count(), 1, "미리 표시된 진료 수");
    const step1 = p.getByRole("button", { name: "다음: 내용 확인하기" });
    await mustSee(step1, "1단계의 '다음: 내용 확인하기'");
    await passChars(c, "1단계");
    await step1.click();
    await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor();
    await passChars(c, "2단계");
    const sum2 = await c.text(p.getByRole("region", { name: "보낼 내용 요약" }));
    match(sum2, /수성튼튼정형외과의원 1건/, "2단계 요약의 병원·건수");
    const boxes = p.getByRole("group", { name: /동의/ }).getByRole("checkbox");
    for (let i = 0; i < (await boxes.count()); i++) {
      await mustSee(boxes.nth(i), `2단계의 동의 칸 ${i + 1}`);
      await boxes.nth(i).check();
    }
    const step2 = p.getByRole("button", { name: "다음: 보내기 화면으로" });
    await mustSee(step2, "2단계의 '다음: 보내기 화면으로'");
    await c.shot("2단계 첫 화면");
    await step2.click();
    await p.waitForURL(/\/claim\/cl_/, { timeout: 60_000 });
    await p.getByRole("heading", { name: "확인하고 보내 주세요" }).waitFor();
    await c.settle();
    const summary = p.getByRole("region", { name: "보낼 내용 요약" });
    await mustSee(summary, "보내기 화면의 확인 요약");
    const t = await c.text(summary);
    match(t, /수성튼튼정형외과의원/, "요약의 병원");
    match(t, /1건/, "요약의 건수");
    match(t, /약 87,200원/, "요약의 예상 금액");
    match(t, /우체국 7014\*\*-02-\*\*\*123/, "요약의 받는 계좌(끝자리)");
    const send = p.getByRole("button", { name: "보내기", exact: true });
    await mustSee(send, "보내기 단추");
    const above = await p.evaluate(() => document.querySelector('[aria-label="보낼 내용 요약"]').getBoundingClientRect().bottom
      <= document.querySelector(".f-send").getBoundingClientRect().top);
    ok(above, "확인 요약이 보내기 단추 위에 있어야 한다");
    await c.shot("보내기 화면 첫 화면");
    await passChars(c, "보내기");
    await send.click();
    await p.getByRole("heading", { name: "보냈어요" }).waitFor({ timeout: 120_000 });
    match(await c.text(p.getByRole("region", { name: "접수 내용" })), /EP-\d{8}-\d{5}/, "접수번호");
    await passChars(c, "보낸 뒤");
    // (6차 검증 P3) T2(K1 을 처음 화면에서 보낸 뒤까지 7화면)의 지나는 글자 — 시연 상자·확인 요약을 뺀 값이 예산을 넘지 않는다
    const ch = c.state.chars;
    eq(ch.map((x) => x.label).join(","), "처음,건,서류 뒤,1단계,2단계,보내기,보낸 뒤", "지나는 글자를 잰 화면");
    const all = ch.reduce((sum, x) => sum + x.all, 0);
    const demo = ch.reduce((sum, x) => sum + x.demo, 0);
    const net = all - demo - ch.reduce((sum, x) => sum + x.confirm, 0);
    ok(net <= PASS_CHARS_BUDGET, `지나는 글자 ${net}자(전체 ${all}, 시연 상자 ${demo} 뺀 값 ${all - demo}) — 예산 ${PASS_CHARS_BUDGET}자 [${ch.map((x) => `${x.label} ${x.all}`).join(" · ")}]`);
  });

  // (6차 검증 P2·KNOWN-A03) K1 은 1건이라 잡지 못했던 화면들 — 실손24 2건의 2단계·보내기, 가족이 준비한 청구서의 보내기, 동의 전 처음 화면.
  // 순서는 요약 → 동의 칸(짧은 이름표, 기본으로 비어 있음) → 단추 → 동의 전문(단추 바로 아래, 접지 않음)
  s.step("실손24 2건(달구벌 4/16 + 범어든든 7/30): 2단계 요약·빈 동의 칸 2개·다음, 보내기 화면 요약·동의 칸·보내기가 첫 화면 안 — 동의 전문은 단추 아래", async (c) => {
    const p = c.page;
    const all = await casesOf(c);
    const a = all.find((x) => x.hospitalName === "달구벌대학교병원" && x.date === "2026-04-16");
    const b = all.find((x) => x.hospitalName === "범어든든내과의원" && x.date === "2026-07-30");
    ok(a?.nextAction === "send" && b?.nextAction === "send", "실손24 로 바로 보낼 수 있는 두 건");
    await c.go(`/claim?cases=${a.id},${b.id}`);
    eq(await p.getByRole("main").getByRole("checkbox", { checked: true }).count(), 2, "미리 표시된 진료 수");
    await mustSee(p.getByRole("button", { name: "다음: 내용 확인하기" }), "1단계의 '다음: 내용 확인하기'");
    await p.getByRole("button", { name: "다음: 내용 확인하기" }).click();
    await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor();
    const sum2 = p.getByRole("region", { name: "보낼 내용 요약" });
    await mustSee(sum2, "2단계의 확인 요약");
    match(await c.text(sum2), /달구벌대학교병원 외 1곳 2건/, "2단계 요약의 병원·건수(한 줄)");
    const boxes = p.getByRole("group", { name: /동의/ }).getByRole("checkbox");
    eq(await boxes.count(), 2, "2단계 동의 칸 수");
    for (let i = 0; i < 2; i++) {
      eq(await boxes.nth(i).isChecked(), false, `2단계 동의 칸 ${i + 1}은 기본으로 비어 있다`);
      await mustSee(boxes.nth(i), `2단계의 동의 칸 ${i + 1}`);
    }
    const next = p.getByRole("button", { name: "다음: 보내기 화면으로" });
    await mustSee(next, "2단계의 '다음: 보내기 화면으로'");
    const full2 = p.getByRole("region", { name: "동의하는 내용" });
    ok(await full2.isVisible(), "2단계 동의 전문은 접지 않고 보인다");
    match(await c.text(full2), /병원이 내 진료 서류\(영수증·세부내역서·처방전\)를 실손24를 거쳐 우체국보험으로 보내는 데 동의해요\./, "2단계 동의 전문");
    ok(await p.evaluate(() => document.querySelector('[aria-label="동의하는 내용"]').getBoundingClientRect().top
      >= [...document.querySelectorAll("button")].find((x) => x.textContent.includes("다음: 보내기 화면으로")).getBoundingClientRect().bottom), "2단계 동의 전문은 다음 단추 아래");
    await c.shot("실손24 2건 2단계 첫 화면");
    for (let i = 0; i < 2; i++) await boxes.nth(i).check();
    await next.click();
    await p.waitForURL(/\/claim\/cl_/, { timeout: 60_000 });
    await p.getByRole("heading", { name: "확인하고 보내 주세요" }).waitFor();
    await c.settle();
    const claimId = p.url().match(/\/claim\/(cl_[a-z0-9]+)/)[1];
    await mustSee(p.getByRole("region", { name: "보낼 내용 요약" }), "보내기 화면의 확인 요약");
    const sb = p.getByRole("group", { name: /동의/ }).getByRole("checkbox");
    eq(await sb.count(), 2, "보내기 화면 동의 칸 수");
    for (let i = 0; i < 2; i++) await mustSee(sb.nth(i), `보내기 화면의 동의 칸 ${i + 1}(앞 화면에서 표시함)`);
    await mustSee(p.getByRole("button", { name: "보내기", exact: true }), "실손24 2건 보내기 단추");
    ok(await p.getByRole("region", { name: "동의하는 내용" }).isVisible(), "보내기 화면 동의 전문은 접지 않고 보인다");
    ok(await p.evaluate(() => document.querySelector('[aria-label="동의하는 내용"]').getBoundingClientRect().top
      >= document.querySelector(".f-send").getBoundingClientRect().bottom), "보내기 화면 동의 전문은 보내기 단추 아래");
    await c.shot("실손24 2건 보내기 첫 화면");
    // 보내지 않고 지운다 — 뒤 단계(axe)가 바로 보낼 수 있는 건을 쓴다
    eq((await c.api("DELETE", `/api/claims/${claimId}`)).status, 200, "시험용 청구서 지우기");
  });

  s.step("가족(최은서)이 준비한 이순돌 청구서: 본인 보내기 화면의 요약·빈 동의 칸 2개·보내기 단추가 첫 화면 안, 단계 표시 대신 누가 준비했는지", async (c) => {
    const p = c.page;
    await enterQuick(c, "이순돌");
    eq((await c.api("POST", "/api/gaps", ALL_CONSENTS)).status, 200, "이순돌 동의하고 찾기");
    await enterQuick(c, "최은서", "이순돌");
    const pick = (await casesOf(c)).filter((x) => x.open && x.nextAction === "send" && !x.waitMate && x.anomaly?.inTotal !== false).slice(0, 2);
    eq(pick.length, 2, "가족이 고를 바로 보낼 수 있는 두 건");
    const d = await c.api("POST", "/api/claims", { caseIds: pick.map((x) => x.id) });
    eq(d.status, 200, "가족이 청구서 준비");
    await enterQuick(c, "이순돌");
    await c.go(`/claim/${d.json.claim.id}`);
    await p.getByRole("heading", { name: "확인하고 보내 주세요" }).waitFor();
    await c.see("딸 최은서 님이 준비했어요");
    const sum = p.getByRole("region", { name: "보낼 내용 요약" });
    await mustSee(sum, "가족 준비 보내기 화면의 확인 요약");
    match(await c.text(sum), new RegExp(`${pick[0].hospitalName} 외 1곳 2건`), "요약의 병원·건수(한 줄)");
    const boxes = p.getByRole("group", { name: /동의/ }).getByRole("checkbox");
    eq(await boxes.count(), 2, "동의 칸 수");
    for (let i = 0; i < 2; i++) {
      eq(await boxes.nth(i).isChecked(), false, `동의 칸 ${i + 1}은 기본으로 비어 있다`);
      await mustSee(boxes.nth(i), `가족 준비 보내기 화면의 동의 칸 ${i + 1}`);
    }
    await mustSee(p.getByRole("button", { name: "보내기", exact: true }), "가족 준비 보내기 단추");
    const full = p.getByRole("region", { name: "동의하는 내용" });
    ok(await full.isVisible(), "동의 전문은 접지 않고 보인다");
    match(await c.text(full), /보험금 심사를 위해 내 진료 정보와 서류를 우체국보험에 내는 데 동의해요\./, "동의 전문");
    ok(await p.evaluate(() => document.querySelector('[aria-label="동의하는 내용"]').getBoundingClientRect().top
      >= document.querySelector(".f-send").getBoundingClientRect().bottom), "동의 전문은 보내기 단추 아래");
    await c.shot("가족 준비 보내기 첫 화면");
    eq((await c.api("DELETE", `/api/claims/${d.json.claim.id}`)).status, 200, "시험용 청구서 지우기");
    await enterQuick(c, "김영자");
  });

  s.step("동의 전 처음 화면(한옥분): 세 동의 칸과 '놓친 보험금 찾기' 단추가 첫 화면 안 — 무엇을 왜 보는지는 단추 아래", async (c) => {
    const p = c.page;
    await enterQuick(c, "한옥분");
    await c.go("/home");
    for (const re of [/^1\. 카드 결제내역/, /^2\. 보험금 청구·지급 이력/, /^3\. 실손24 진료내역 조회/]) {
      const box = p.getByRole("checkbox", { name: re });
      eq(await box.isChecked(), false, `${re} 칸은 기본으로 비어 있다`);
      await mustSee(box, `동의 칸 ${re}`);
    }
    const find = p.getByRole("button", { name: "놓친 보험금 찾기" });
    await mustSee(find, "'놓친 보험금 찾기' 단추");
    ok(await find.isDisabled(), "동의 전에는 찾기 단추가 꺼져 있어야 한다");
    const why = p.getByRole("heading", { name: "무엇을 왜 보나요?" });
    ok(await why.isVisible(), "자세한 설명은 접지 않고 보인다");
    ok(await p.evaluate(() => [...document.querySelectorAll("h3")].find((h) => h.textContent.includes("무엇을 왜 보나요")).getBoundingClientRect().top
      >= [...document.querySelectorAll("button")].find((x) => x.textContent.includes("놓친 보험금 찾기")).getBoundingClientRect().bottom), "설명은 찾기 단추 아래");
    await c.shot("동의 전 처음 화면 첫 화면");
    await enterQuick(c, "김영자");
  });

  s.step("목록에 없는 진료 올리기(/upload): '사진 찍기'·'찍어 둔 사진 고르기'가 첫 화면 안 — '왜 목록에 없을까요'는 단추 아래 '자세히' (반대 검토 ADV-10)", async (c) => {
    const p = c.page;
    await c.go("/upload");
    await p.getByRole("heading", { name: "목록에 없는 진료 올리기", level: 1 }).waitFor();
    await mustSee(p.locator("label.file-btn").filter({ hasText: "사진 찍기" }), "/upload 의 '사진 찍기'");
    await mustSee(p.locator("label.file-btn").filter({ hasText: "찍어 둔 사진 고르기" }), "/upload 의 '찍어 둔 사진 고르기'");
    const why = p.locator("details > summary").filter({ hasText: "왜 목록에 없을까요" });
    eq(await why.count(), 1, "'왜 목록에 없을까요'는 접힌 '자세히'");
    ok(await p.evaluate(() => [...document.querySelectorAll("summary")].find((x) => x.textContent.includes("왜 목록에 없을까요")).getBoundingClientRect().top
      >= document.querySelector("label.file-btn").getBoundingClientRect().bottom), "설명은 단추 아래");
    await c.shot("목록에 없는 진료 올리기 첫 화면");
  });

  s.step("Tab 으로 6화면을 돌아도 초점이 머리말·아래 메뉴·합계 띠에 가려지지 않는다 (WCAG 2.4.11)", async (c) => {
    const p = c.page;
    const ready = (await casesOf(c)).filter((x) => x.open && x.nextAction === "send" && !x.waitMate);
    ok(ready.length >= 1, "바로 보낼 수 있는 건");
    const out = [];
    for (const path of ["/home", "/gaps", `/gaps/${(await casesOf(c)).find((x) => x.open && x.nextAction === "need_docs").id}`, "/upload", `/claim?cases=${ready[0].id}`, "/assistant"]) {
      await c.go(path);
      const r = await focusHidden(p);
      ok(r.stops >= 5, `${path}: Tab 으로 닿는 곳이 5곳 이상이어야 한다 — ${r.stops}`);
      if (r.hidden.length) out.push(`${path}: ${r.hidden.join(", ")}`);
    }
    eq(out.join(" / "), "", "초점이 가려진 곳");
  });

  s.step("axe-core: 18화면(/me·/print 포함)에서 serious·critical 위반 0 (target-size · label-content-name-mismatch 를 켬)", async (c) => {
    const p = c.page;
    const bad = [];
    const check = async (label) => { for (const v of await axeSerious(p)) bad.push(`${label}: ${v}`); };
    await c.page.context().clearCookies();
    await c.go("/"); await check("입구");
    await enterQuick(c, "박말순");
    await c.go("/home"); await check("처음(동의 전)");
    await enterQuick(c, "김영자");
    await c.go("/home"); await check("처음(찾은 뒤)");
    await c.go("/gaps"); await check("받을 돈");
    const all = await casesOf(c);
    const paper = all.find((x) => x.open && x.route === "paper" && x.nextAction === "need_docs" && x.docs.length === 0);
    ok(paper, "서류가 없는 종이 경로 건");
    await c.go(`/gaps/${paper.id}`); await check("건(서류 전)");
    const r = await c.api("POST", "/api/demo/photo", { caseId: paper.id, docType: paper.kind === "pharmacy" ? "pharmacy_receipt" : "receipt", level: 3 });
    eq(r.status, 200, "어두운 사진 올리기");
    await c.go(`/gaps/${paper.id}`); await check("건(서류 뒤)");
    await c.go("/upload"); await check("목록에 없는 진료 올리기");
    const ready = (await casesOf(c)).filter((x) => x.open && x.nextAction === "send" && !x.waitMate);
    ok(ready.length >= 1, "바로 보낼 수 있는 건");
    await c.go(`/claim?cases=${ready[0].id}`); await check("청구서 1단계");
    await p.getByRole("button", { name: "다음: 내용 확인하기" }).click();
    await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor();
    await check("청구서 2단계");
    await checkAllConsents(c);
    await p.getByRole("button", { name: "다음: 보내기 화면으로" }).click();
    await p.waitForURL(/\/claim\/cl_/, { timeout: 60_000 });
    await p.getByRole("heading", { name: "확인하고 보내 주세요" }).waitFor();
    await check("보내기");
    const claimId = p.url().match(/\/claim\/(cl_[a-z0-9]+)/)[1];
    await p.getByRole("button", { name: "보내기", exact: true }).click();
    await p.getByRole("heading", { name: "보냈어요" }).waitFor({ timeout: 120_000 });
    await check("보냈어요");
    await c.go("/claims"); await check("청구 내역");
    await c.go(`/claims/${claimId}`); await check("청구 상세");
    await c.go("/alerts"); await check("알림");
    await c.go("/family"); await check("가족");
    await c.go("/assistant"); await check("도우미");
    // (6차 검증 O3) 6차에 생긴 화면 — 내 정보(동의 거두기)·한 장 요약(인쇄)
    await c.go("/me"); await check("내 정보");
    await c.go("/print"); await check("한 장 요약");
    eq(bad.join("\n      "), "", "axe serious·critical 위반");
  });
}, { width: 360, height: 740, fontStep: 2, speech: true });

// ───────────────────────── L. 도우미와 경계 방어 (6차 A01 · A13) ─────────────────────────

scenario("L", "도우미(AI 고지·정해 둔 안내·사기 경고·모르면 모른다)와 경계 방어(보안 머리·다른 사이트 POST 403·요청이 너무 잦으면 429)", (s) => {
  s.step("보안 머리 5종이 있고 X-Powered-By 는 없다 — CSP 는 빌드 서버(E2E_SERVER=start)면 전체 강제, 개발 서버면 강제 4개 + Report-Only", async (c) => {
    const r = await c.page.request.get(c.base + "/", { failOnStatusCode: false });
    const h = r.headers();
    for (const k of ["content-security-policy", "x-frame-options", "x-content-type-options", "referrer-policy", "permissions-policy"]) {
      ok(h[k], `보안 머리 ${k} 가 있어야 한다`);
    }
    // (6차 검증 P4) 빌드 서버에서 위반 0 을 확인하고 운영 빌드는 전체 정책을 강제로 옮겼다. 개발 서버는 React 의 eval·HMR 때문에 그대로
    if (process.env.E2E_SERVER === "start") {
      match(h["content-security-policy"], /default-src 'self'.*script-src 'self' 'unsafe-inline'.*frame-ancestors 'none'/, "CSP 전체 강제(빌드 서버)");
      ok(!/unsafe-eval/.test(h["content-security-policy"]), "빌드 서버 CSP 에 unsafe-eval 이 없어야 한다");
      eq(h["content-security-policy-report-only"], undefined, "빌드 서버 CSP Report-Only (없어야 한다)");
    } else {
      eq(h["content-security-policy"], "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'", "CSP 강제 4개(개발 서버)");
      match(h["content-security-policy-report-only"], /default-src 'self'.*'unsafe-eval'/, "CSP Report-Only(개발 서버)");
    }
    eq(h["x-frame-options"], "DENY", "X-Frame-Options");
    eq(h["x-content-type-options"], "nosniff", "X-Content-Type-Options");
    eq(h["x-powered-by"], undefined, "X-Powered-By (없어야 한다)");
  });

  s.step("다른 사이트에서 보낸 쓰기 요청(POST)은 403 — 한국어 안내", async (c) => {
    await enterQuick(c, "정만복");
    const r = await c.page.request.fetch(c.base + "/api/gaps", {
      method: "POST", data: ALL_CONSENTS, failOnStatusCode: false,
      headers: { connection: "close", origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    });
    eq(r.status(), 403, "다른 사이트의 POST");
    match((await r.json()).error, /청구이음 화면에서만 할 수 있는 요청이에요/, "거절 안내");
  });

  s.step("도우미 첫 화면: AI 고지('이음이는 인공지능이 답해요…')와 답마다 '정해 둔 안내' 꼬리표", async (c) => {
    const p = c.page;
    await enterQuick(c, "김영자");
    await ensureFound(c);
    await c.go("/assistant");
    await c.see("이음이는 인공지능이 답해요. 보험금은 보험사 담당자가 정해요(모의)");
    await p.getByRole("textbox", { name: "질문" }).fill("지급까지 얼마나 걸리나요?");
    await p.getByRole("button", { name: "묻기", exact: true }).click();
    await p.getByText("정해 둔 안내", { exact: true }).first().waitFor({ timeout: 30_000 });
    await c.shot("도우미 정해 둔 안내");
  });

  s.step("사기 질문('문자로 링크가 왔는데 눌러도 돼요?') → 경고 상자(role=alert)와 112", async (c) => {
    const p = c.page;
    await p.getByRole("textbox", { name: "질문" }).fill("문자로 링크가 왔는데 눌러도 돼요?");
    await p.getByRole("button", { name: "묻기", exact: true }).click();
    const alert = p.getByRole("alert").filter({ hasText: /112/ }).last();
    await alert.waitFor({ timeout: 30_000 });
    match(await c.text(alert), /누르지/, "누르지 말라는 경고");
    await c.shot("도우미 사기 경고");
  });

  s.step("범위 밖 질문('오늘 날씨 어때요?') → '잘 몰라요'와 물어볼 수 있는 단추", async (c) => {
    const p = c.page;
    await p.getByRole("textbox", { name: "질문" }).fill("오늘 날씨 어때요?");
    await p.getByRole("button", { name: "묻기", exact: true }).click();
    await p.getByText(/잘 몰라요/).last().waitFor({ timeout: 30_000 });
    const chips = p.locator('[aria-label="이렇게 물어볼 수 있어요"]').last();
    await chips.waitFor();
    ok((await chips.getByRole("button").count()) >= 2, "물어볼 수 있는 단추가 둘 이상 있어야 한다");
    await c.shot("도우미 모르면 모른다");
  });

  s.step("요청이 너무 잦으면 429 — 화면은 서버의 글을 그대로 보이고 올리기 단추를 잠시 막는다", async (c) => {
    const p = c.page;
    await enterQuick(c, "정만복");
    await ensureFound(c);
    const target = (await casesOf(c)).find((x) => x.open && x.route === "paper" && x.nextAction === "need_docs");
    ok(target, "정만복의 서류가 필요한 건");
    await c.go(`/gaps/${target.id}`);
    await p.getByRole("button", { name: /^📷 종이 사진 흉내\(시연\)/ }).first().waitFor();
    // 올리기 묶음(분당 30장, 모의 규칙)을 빈 요청으로 다 쓴다 — 본문이 틀린 요청도 로그인 뒤에는 센다
    const rs = await Promise.all(Array.from({ length: 40 }, () => c.api("POST", "/api/demo/photo", {})));
    const tooMany = rs.filter((r) => r.status === 429);
    ok(tooMany.length >= 1, `429 가 하나 이상 나와야 한다 — ${[...new Set(rs.map((r) => r.status))].join(",")}`);
    match(tooMany[0].json?.error, /너무 빨리 여러 번 했어요\. \d+(초|분)쯤 뒤에 다시 해 주세요\./, "429 안내");
    ok(Number(tooMany[0].headers["retry-after"]) > 0, "Retry-After 머리");
    await p.getByRole("button", { name: /^📷 종이 사진 흉내\(시연\)/ }).first().click();
    const err = p.getByRole("alert").filter({ hasText: /너무 빨리 여러 번 했어요/ }).first();
    await err.waitFor({ timeout: 20_000 });
    await c.see(/초 뒤에 다시 올릴 수 있어요/);
    ok(await p.getByRole("button", { name: /^📷 종이 사진 흉내\(시연\)/ }).first().isDisabled(), "429 뒤에는 시연 사진 단추가 잠시 꺼져 있어야 한다");
    await c.shot("요청이 너무 잦음");
  });
});

// ───────────────────────── M. 6차 UI-2 — 창구 카드·한 장 요약(A06) · 되돌리기(A12) · 안전·제도 안내(A18) · 점검표(A10) ─────────────────────────

/** 받을 돈 목록에서 병원·날짜로 건 하나 (API) */
async function caseBy(c, hospital, date) {
  const x = (await casesOf(c)).find((v) => v.hospitalName === hospital && v.date === date);
  ok(x, `${hospital} ${date} 건이 있어야 한다`);
  return x;
}
/** 화면 글 수집: main 의 접힌 칸(details)을 모두 열고 보이는 글을 모은다 */
async function mainText(c) {
  await c.page.evaluate(() => document.querySelectorAll("main details").forEach((d) => { d.open = true; }));
  return clean(await c.page.locator("main").innerText());
}

scenario("M", "6차 UI-2 — 창구 카드·한 장 요약(A06) · 이 진료 빼기·고친 청구서·보낸 뒤 뒤로·지급까지 상태 줄(A12) · 안전·제도 안내(A18) · 접수 점검표(A10)", (s) => {
  s.step("준비: 시연 자료를 처음으로 되돌리고 김영자로 찾는다", async (c) => {
    eq((await c.api("POST", "/api/demo/reset")).status, 200, "시연 자료 되돌리기");
    await enterQuick(c, "김영자");
    eq((await c.api("POST", "/api/gaps", ALL_CONSENTS)).status, 200, "동의하고 찾기");
  });

  s.step("A06 K1 건 화면: '창구에서 이렇게 말하세요' — 서류 세 가지를 한 문장으로, 누르면 전체 화면 큰 글씨·읽어 주기, Esc 로 닫으면 단추로 초점", async (c) => {
    const p = c.page;
    const k1 = await caseBy(c, "수성튼튼정형외과의원", "2024-01-12");
    await c.go(`/gaps/${k1.id}`);
    const card = p.getByRole("region", { name: "창구에서 이렇게 말하세요" });
    const t = await c.text(card);
    match(t, /“진료비 계산서·영수증, 처방전 \(없으면 통원확인서\), 진료비 세부내역서 주세요\. 실손보험 청구용이에요\.”/, "창구에서 할 말");
    match(t, /전산 청구가 시작되기 전의 진료예요 — 그래서 서류를 창구에서 직접 받아야 해요/, "왜 창구에서 받는지");
    const open = card.getByRole("button", { name: "창구에 크게 보여 주기" });
    await open.click();
    const full = p.getByRole("dialog", { name: /실손보험 청구용으로/ });
    await full.waitFor();
    const items = await full.getByRole("listitem").allInnerTexts();
    eq(items.map(clean).join(" / "), "진료비 계산서·영수증 / 처방전 (없으면 통원확인서) / 진료비 세부내역서", "전체 화면의 서류 목록");
    match(await c.text(full), /김영자 님 · 수성튼튼정형외과의원 2024년 1월 12일 진료분/, "누구의 어느 진료인지");
    const fs = await full.getByRole("listitem").first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    ok(fs >= 28, `전체 화면 글씨가 커야 한다 — ${fs}px`);
    await full.getByRole("button", { name: "읽어 주기" }).click();
    await p.waitForTimeout(150);
    match(clean(await p.evaluate(() => window.__spoken.at(-1) ?? "")), /수성튼튼정형외과의원.*진료비 세부내역서 주세요/, "전체 화면 읽어 주기");
    await c.shot("창구에 크게 보여 주기");
    await p.keyboard.press("Escape");
    await full.waitFor({ state: "detached" });
    match(await p.evaluate(() => document.activeElement?.textContent ?? ""), /창구에 크게 보여 주기/, "닫으면 연 단추로 초점");
    eq(await p.getByText("세부산정내역").count(), 0, "'세부산정내역' 표기");
  });

  s.step("A06 실손24 에 연결되지 않은 병원(이순돌 평리비뇨의학과의원): 확인된 연계율 한 줄 — 2026-11-18 기준 약 절반(54.2%)", async (c) => {
    await enterQuick(c, "이순돌");
    await ensureFound(c);
    const x = await caseBy(c, "평리비뇨의학과의원", "2026-06-30");
    eq(x.blocked, "NOT_LINKED", "연결되지 않은 병원");
    await c.go(`/gaps/${x.id}`);
    match(await c.text(c.page.getByRole("region", { name: "창구에서 이렇게 말하세요" })),
      /이 병원은 실손24에 연결되지 않아 서류를 창구에서 직접 받아야 해요\. 실손24에 연결된 병원·약국은 2026년 11월 18일 기준 약 절반\(54\.2%\)이에요/, "연계율 한 줄");
  });

  s.step("A06 한 장 요약(/print): 기한이 가까운 순서·받아 올 서류·'가상' 표시 — 폭 360px 과 A4 인쇄 미리 보기에서 가로 넘침 0", async (c) => {
    const p = c.page;
    await enterQuick(c, "김영자");
    await p.setViewportSize({ width: 360, height: 740 });
    await c.go("/gaps");
    await p.getByRole("link", { name: /받을 돈을 한 장으로 뽑기/ }).click();
    await p.waitForURL(/\/print$/);
    await c.settle();
    await c.see("김영자 님 받을 돈 한 장 요약");
    await c.see("가상 · 모의");
    const items = p.locator(".print-item");
    eq(await items.count(), 10, "한 장 요약의 건 수(김영자 청구 대상 10건)");
    match(await c.text(items.first()), /수성튼튼정형외과의원.*46일 남음.*받아 올 서류 — 받는 곳: 수성튼튼정형외과의원 원무과\(수납 창구\).*진료비 세부내역서/, "첫째(기한이 가장 가까운 K1)");
    const days = (await mainText(c)).match(/\((\d+)일 남음\)/g).map((m) => Number(m.replace(/\D/g, "")));
    eq(JSON.stringify(days), JSON.stringify([...days].sort((a, b) => a - b)), "기한 순서");
    match(await mainText(c), /가상 자료/, "아래의 가상 표시");
    const w360 = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    ok(w360[0] <= w360[1], `360px 가로 넘침 — ${w360}`);
    await c.shot("한 장 요약 360px");
    // A4 세로(210mm − 여백 24mm ≈ 703px)에서 인쇄 미리 보기
    await p.setViewportSize({ width: 703, height: 1000 });
    await p.emulateMedia({ media: "print" });
    const pr = await p.evaluate(() => ({
      w: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
      wide: [...document.querySelectorAll(".print-item")].filter((e) => e.scrollWidth > e.clientWidth + 1).length,
      chrome: ["header.top", "nav.tabs", ".no-print"].map((s) => [...document.querySelectorAll(s)].every((e) => getComputedStyle(e).display === "none")),
    }));
    ok(pr.w[0] <= pr.w[1] && pr.wide === 0, `A4 인쇄 미리 보기 가로 넘침 — ${JSON.stringify(pr)}`);
    ok(pr.chrome.every(Boolean), `인쇄에서는 머리말·아래 메뉴·인쇄 단추를 숨긴다 — ${pr.chrome}`);
    await c.shot("한 장 요약 A4 인쇄");
    await p.emulateMedia({ media: "screen" });
    await p.setViewportSize({ width: 420, height: 900 });
    eq((await axeSerious(p)).join(" | "), "", "한 장 요약 axe serious·critical");
  });

  s.step("A06·A18 화면 글 수집(김영자·이순돌·한옥분): '세부산정내역'·'세부내역' 단독 표기 0, 출처 미확인 수치 0, 실제 기관 전화 링크는 '실제 상담 창구' 이름표와 함께만", async (c) => {
    const bad = [];
    for (const who of ["김영자", "이순돌", "한옥분"]) {
      await enterQuick(c, who);
      await ensureFound(c);
      const open = (await casesOf(c)).filter((x) => x.open).slice(0, 8).map((x) => `/gaps/${x.id}`);
      for (const path of ["/home", "/gaps", "/claim", "/claims", "/print", "/alerts", "/assistant", "/family", "/upload", ...open]) {
        await c.go(path);
        const t = await mainText(c);
        if (/세부산정내역/.test(t)) bad.push(`${who} ${path}: 세부산정내역`);
        const m = /.{0,15}세부내역(?!서).{0,8}/.exec(t);
        if (m) bad.push(`${who} ${path}: '${m[0]}'`);
        if (/1,?955만|180만\s*건|보닥/.test(t)) bad.push(`${who} ${path}: 출처 미확인 수치`);
        const tel = await c.page.evaluate(() => [...document.querySelectorAll('main a[href^="tel:"]')].map((a) => a.getAttribute("aria-label") ?? ""));
        for (const l of tel) if (!/실제 상담 창구/.test(l)) bad.push(`${who} ${path}: 이름표 없는 전화 링크 ${l}`);
      }
    }
    eq(bad.join(" | "), "", "화면 글 수집");
  });

  s.step("A18 '청구이음은 이런 연락을 하지 않아요' 카드: 처음 화면·알림·도우미 세 화면 — 112·1332", async (c) => {
    await enterQuick(c, "김영자");
    for (const path of ["/home", "/alerts", "/assistant"]) {
      await c.go(path);
      const card = c.page.getByRole("region", { name: "청구이음은 이런 연락을 하지 않아요" });
      const t = await c.text(card);
      match(t, /링크를 보내 누르게 하거나/, `${path} 카드 — 링크`);
      match(t, /수수료나 세금을 먼저 내라고 하지 않아요/, `${path} 카드 — 수수료`);
      match(t, /계좌 비밀번호·인증번호·신분증 사진/, `${path} 카드 — 비밀번호`);
      match(t, /112\(경찰\)나 1332\(금융감독원\)/, `${path} 카드 — 112·1332`);
    }
    await c.go("/alerts");
    await c.see("청구이음 알림에는 링크·전화번호·계좌번호를 넣지 않아요");
  });

  s.step("A18 가족 화면(최은서): '어르신이 직접 보내기 어려워지면' — 지정대리청구인·무기명 대리청구인·성년후견·창구 위임 서류, 실손 적용은 '확인 필요'", async (c) => {
    await enterQuick(c, "최은서");
    await c.go("/family");
    const t = await c.text(c.page.getByRole("region", { name: "어르신이 직접 보내기 어려워지면" }));
    for (const w of ["지정대리청구인", "배우자 또는 3촌 이내 친족, 2명까지", "무기명 대리청구인", "배우자·직계존비속", "보험금을 받는 분(수익자) 계좌", /* (6차 검증 O2) 조사 기록 F19 의 말 — 전에는 '피보험자 본인 계좌' */
      "2026년 7월 1일 이후 새로 맺은 계약부터", "실손보험에도 적용되는지는 확인이 필요해요", "성년후견", "위임장, 인감증명서 또는 본인서명사실확인서, 대리인 신분증",
      "청구이음이 대신 처리하지는 않고"]) {
      ok(t.includes(w), `대리 청구 안내에 '${w}'`);
    }
    eq((await axeSerious(c.page)).join(" | "), "", "가족 화면 axe serious·critical");
    await c.shot("가족 화면 대리 청구 길");
  });

  s.step("A18 기한: 처음 화면의 법률 근거는 '자세히'를 눌러야 보이고, 입원 건은 '퇴원한 날로 셌어요 — 모의 규칙'", async (c) => {
    const p = c.page;
    await enterQuick(c, "김영자");
    await c.go("/home");
    const urgent = p.getByRole("region", { name: /기한이 얼마 남지 않았어요/ });
    ok(!(await c.text(urgent)).includes("상법"), "법률 근거는 '자세히'에 접혀 있어야 한다");
    await urgent.getByText("자세히 — 기한은 어떻게 셌나요?").click();
    await p.getByText(/상법 제662조/).first().waitFor();
    const k3 = await caseBy(c, "달구벌대학교병원", "2026-04-30");
    await c.go(`/gaps/${k3.id}`);
    await c.see("기한은 퇴원한 날로 셌어요 — 모의 규칙, 보험사 확인 필요");
  });

  s.step("A18 '이미 다른 곳에서 청구했어요': 받을 돈 합계에서 빠지고 '청구 대상이 아닌 진료'에 나오며, 되돌리면 합계가 돌아온다", async (c) => {
    const p = c.page;
    const x = await caseBy(c, "미소가득치과의원", "2026-08-31");
    const before = (await c.api("GET", "/api/gaps")).json.summary;
    await c.go(`/gaps/${x.id}`);
    await c.see("가상 신용정보원에 늦게 반영될 수 있어요(모의 규칙)");
    await p.getByRole("button", { name: "이미 다른 곳에서 청구했어요" }).click();
    await p.getByRole("heading", { name: "다른 곳에서 청구했다고 표시한 진료예요" }).waitFor();
    const mid = (await c.api("GET", "/api/gaps")).json.summary;
    eq(mid.open, before.open - 1, "청구 대상 건수");
    eq(mid.high, before.high - x.estimate.high, "받을 돈 합계(큰 쪽)");
    await c.go("/gaps");
    await c.see("이미 다른 곳에서 청구했어요 — 1건");
    await c.go(`/gaps/${x.id}`);
    await p.getByRole("button", { name: "되돌리기 — 아직 청구하지 않았어요" }).click();
    await p.getByRole("heading", { name: "이미 다른 곳에서 청구하셨나요?" }).waitFor();
    const after = (await c.api("GET", "/api/gaps")).json.summary;
    eq(JSON.stringify([after.open, after.low, after.high]), JSON.stringify([before.open, before.low, before.high]), "되돌린 뒤 합계");
  });

  s.step("A12 고칠 수 없는 겹침(작성 중 청구서 둘에 나뉨) → 409 글과 '그 청구서 열기' 단추", async (c) => {
    const p = c.page;
    const a = await caseBy(c, "달구벌대학교병원", "2026-04-16");
    const b = await caseBy(c, "범어든든내과의원", "2026-07-30");
    const da = await c.api("POST", "/api/claims", { caseIds: [a.id] });
    const db = await c.api("POST", "/api/claims", { caseIds: [b.id] });
    eq(da.status, 200, "첫 청구서");
    eq(db.status, 200, "둘째 청구서");
    await c.go(`/claim?cases=${a.id},${b.id}`);
    eq(await p.getByText("📄 준비해 둔 청구서에 있어요").count(), 2, "준비해 둔 청구서에 든 진료 표시");
    await p.getByRole("button", { name: "다음: 내용 확인하기" }).click();
    await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor();
    await checkAllConsents(c);
    await p.getByRole("button", { name: "다음: 보내기 화면으로" }).click();
    const alert = p.getByRole("alert").filter({ hasText: /작성 중인 청구서 여러 개에 나뉘어 있어요/ });
    await alert.waitFor();
    await alert.getByRole("link", { name: "그 청구서 열기" }).click();
    await p.waitForURL(/\/claim\/cl_/);
    ok([da.json.claim.id, db.json.claim.id].some((id) => p.url().includes(id)), "겹친 청구서로 간다");
    for (const id of [da.json.claim.id, db.json.claim.id]) eq((await c.api("DELETE", `/api/claims/${id}`)).status, 200, "청구서 지우기");
  });

  s.step("A12 보내기 화면에서 '이 진료 빼기': 3건 → 2건, 예상 금액을 남은 진료로 다시 계산", async (c) => {
    const p = c.page;
    c.state.posts = [];
    p.on("response", (r) => { if (r.request().method() === "POST" && /\/api\/claims(\/|$)/.test(new URL(r.url()).pathname)) c.state.posts.push(`${new URL(r.url()).pathname} ${r.status()}`); });
    await c.go("/claim");
    match(await c.text(p.getByRole("region", { name: "고른 진료 합계" })), /고른 진료 3건/, "바로 보낼 수 있는 3건");
    await p.getByRole("button", { name: "다음: 내용 확인하기" }).click();
    await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor();
    await checkAllConsents(c);
    await p.getByRole("button", { name: "다음: 보내기 화면으로" }).click();
    await p.waitForURL(/\/claim\/cl_[^?]+\?agreed=1/);
    await c.settle();
    const sum = p.getByRole("region", { name: "보낼 내용 요약" });
    match(await c.text(sum), /3건.*약 105,100원/, "빼기 전 요약");
    eq(await p.getByRole("button", { name: /^이 진료 빼기/ }).count(), 3, "진료마다 빼기 단추");
    await p.getByRole("button", { name: "이 진료 빼기 — 범어든든내과의원 2026년 5월 15일" }).click();
    await p.waitForFunction(() => document.querySelectorAll(".f-remove").length === 2, null, { timeout: 20_000 });
    match(await c.text(sum), /2건.*약 104,800원/, "뺀 뒤 요약(남은 진료로 다시 계산)");
    c.state.claimId = new URL(p.url()).pathname.split("/").pop();
    await c.shot("이 진료 빼기");
  });

  s.step("A12 뒤로 → 진료 다시 고르기 → 해제 → 다음: 409 없이 준비해 둔 청구서를 고친다", async (c) => {
    const p = c.page;
    await p.goBack();
    await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor();
    await c.see("준비해 둔 청구서를 고쳐요");
    await p.getByRole("button", { name: "← 진료 다시 고르기" }).click();
    await p.getByRole("heading", { name: "어떤 진료를 청구할까요?" }).waitFor();
    for (const [h, d] of [["범어든든내과의원", "2026년 7월 30일"], ["범어든든내과의원", "2026년 5월 15일"]]) {
      const box = p.locator("label.f-pick").filter({ hasText: h }).filter({ hasText: d }).getByRole("checkbox");
      if (await box.isChecked()) await box.uncheck();
    }
    match(await c.text(p.getByRole("region", { name: "고른 진료 합계" })), /고른 진료 1건/, "고른 진료");
    await p.getByRole("button", { name: "다음: 내용 확인하기" }).click();
    await p.getByRole("heading", { name: "보낼 내용을 확인해 주세요" }).waitFor();
    await checkAllConsents(c);
    await p.getByRole("button", { name: "다음: 보내기 화면으로" }).click();
    await p.waitForURL(/revised=1/);
    await c.settle();
    await c.see("준비해 둔 청구서를 고쳤어요");
    ok(p.url().includes(c.state.claimId), "같은 청구서 번호로 고친다");
    match(await c.text(p.getByRole("region", { name: "보낼 내용 요약" })), /달구벌대학교병원 1건.*약 63,300원/, "고친 청구서 요약");
    eq(c.state.posts.filter((x) => / 409$/.test(x)).join(","), "", "409 응답");
  });

  s.step("A12 보낸 화면에서 기다리면 상태 줄이 '심사 중' → '지급 완료'로 바뀐다 (80초 안)", async (c) => {
    const p = c.page;
    await p.getByRole("button", { name: "보내기", exact: true }).click();
    await p.getByRole("heading", { name: "보냈어요" }).waitFor({ timeout: 120_000 });
    const t0 = Date.now();
    c.state.receiptNo = (await c.text(p.getByRole("region", { name: "접수 내용" }))).match(/EP-\d{8}-\d{5}/)[0];
    const st = p.getByRole("region", { name: "지금 상태" });
    await st.getByText("지금 상태: 심사 중").waitFor({ timeout: 80_000 });
    await st.getByText("지금 상태: 지급 완료").waitFor({ timeout: Math.max(1000, 80_000 - (Date.now() - t0)) });
    ok(Date.now() - t0 <= 80_000, `지급 완료까지 ${Math.round((Date.now() - t0) / 1000)}초`);
    match(await c.text(st), /보험금 63,300원이 김영자 님 본인 이름의 계좌로 들어왔어요/, "지급액");
    await c.shot("보낸 화면 지급 완료");
  });

  s.step("A12 보낸 뒤 '뒤로': 낡은 '보낼 수 있어요' 대신 '이미 보냈어요 — 진행 보기'", async (c) => {
    const p = c.page;
    await p.goBack();
    await c.see("이미 보냈어요", { timeout: 20_000 });
    ok(await p.getByRole("link", { name: "진행 보기" }).first().getAttribute("href").then((h) => h === `/claims/${c.state.claimId}`), "진행 보기 링크");
    eq(await p.locator("label.f-pick").filter({ hasText: "달구벌대학교병원" }).filter({ hasText: "2026년 4월 16일" }).count(), 0, "보낸 진료를 다시 고르는 칸");
  });

  s.step("A10 보험사 접수 상세: 점검표 다섯 줄과 '가상' 띠 (지급까지 끝난 접수 건)", async (c) => {
    const p = c.page;
    await c.go(`/insurer/${c.state.receiptNo}`);
    const checks = p.getByRole("region", { name: "점검표 (모의)" });
    eq(await checks.getByRole("listitem").count(), 5, "점검표 줄 수");
    await c.see("가상");
  });
}, { speech: true });

// ───────────────────────── N. 6차 UI-3 — 읽은 값 확인 쉽게(A09) · 동의 거두기(A18) · 가족 가장 급한 일(A15) · 시연 정비(A19) ─────────────────────────

scenario("N", "6차 UI-3 — 혹시 ‘○○’인가요?·이름 한 번 누르기·사진 조각·판독 전 안내(A09) · 내 정보 동의 거두기(A18) · 가족 화면 가장 급한 일(A15) · 시연 준비·추천 묶음·다음 단계로(A19)", (s) => {
  s.step("준비: 시연 자료를 처음으로 되돌리고 김영자로 찾는다", async (c) => {
    eq((await c.api("POST", "/api/demo/reset")).status, 200, "시연 자료 되돌리기");
    await enterQuick(c, "김영자");
    eq((await c.api("POST", "/api/gaps", ALL_CONSENTS)).status, 200, "동의하고 찾기");
  });

  s.step("A09 T3b 재현(K1 어두운 사진): 판독 전 사진 안내 · 영수증은 등록 이름 질문(registeredName) · 처방전은 이름 하나(nameOnly)", async (c) => {
    const k1 = await caseBy(c, "수성튼튼정형외과의원", "2024-01-12");
    c.state.k1 = k1.id;
    const ticket = "e2e-n-receipt-0001";
    const r = await c.api("POST", "/api/demo/photo", { caseId: k1.id, docType: "receipt", level: 3, ticket });
    eq(r.status, 200, "어두운 영수증 올리기");
    eq(r.json.doc.status, "review", "영수증 판정");
    eq(r.json.doc.reviewFields.join(","), "hospitalName", "확인할 칸");
    eq(r.json.doc.registeredName, "수성튼튼정형외과의원", "번호로 정해진 등록 이름");
    const prog = await c.api("GET", `/api/docs/progress?ticket=${ticket}`);
    match((prog.json.progress?.advice ?? []).join(" "), /사진이 어두워요/, "판독 전 사진 안내(precheckPhoto)");
    const rx = await c.api("POST", "/api/demo/photo", { caseId: k1.id, docType: "prescription", level: 3 });
    eq(rx.json.doc.status, "review", "처방전 판정");
    eq(rx.json.doc.nameOnly, true, "이름 하나만 확인");
    c.state.docs = { receipt: r.json.doc.id, rx: rx.json.doc.id };
    // 사진 조각: 읽은 그림에서 병원 이름 자리만 (JPEG)
    const crop = await c.api("GET", `/api/docs/${r.json.doc.id}/image?crop=hospitalName`);
    eq(crop.status, 200, "사진 조각");
    match(crop.headers["content-type"] ?? "", /image\/jpeg/, "사진 조각 형식");
  });

  s.step("A09 건 화면: '혹시 ‘수성튼튼정형외과의원’인가요?'·'김영자 님 서류가 맞나요?' — 사진 조각이 보이고, 두 번 눌러 두 장 통과", async (c) => {
    const p = c.page;
    await c.go(`/gaps/${c.state.k1}#review`);
    const review = p.locator("#review");
    await review.getByText("혹시 ‘수성튼튼정형외과의원’인가요?").waitFor();
    await review.getByText("김영자 님 서류가 맞나요?").waitFor();
    eq(await review.getByRole("button", { name: "확인했어요, 이 값으로 확정" }).count(), 0, "한 칸뿐인 서류는 긴 확인 칸 대신 질문");
    const img = review.locator("img.fix-crop").first();
    await img.waitFor();
    await p.waitForFunction((el) => el.complete && el.naturalWidth > 0, await img.elementHandle(), { timeout: 20_000 });
    match(await img.getAttribute("src"), /image\?crop=hospitalName$/, "사진 조각 주소");
    await c.shot("혹시 인가요");
    await review.getByRole("button", { name: "네, 맞아요" }).click();
    await p.getByRole("article", { name: "진료비 계산서·영수증 — 통과" }).waitFor({ timeout: 30_000 });
    await p.locator("#review").getByRole("button", { name: "맞아요", exact: true }).click();
    await p.getByRole("article", { name: "처방전 — 통과" }).waitFor({ timeout: 30_000 });
    const d = await c.api("GET", `/api/docs/${c.state.docs.receipt}`);
    eq(d.json.parsed.fields.hospitalName.value, "수성튼튼정형외과의원", "확정된 병원 이름(등록 이름)");
    match(d.json.parsed.checks.find((x) => x.id === "confirm_by")?.detail ?? "", /김영자 님\(본인\)이 확인/, "누가 확인했는지");
    const rx = await c.api("GET", `/api/docs/${c.state.docs.rx}`);
    eq(rx.json.parsed.fields.patientName.value, "김영자", "처방전 환자 이름");
    await c.notSee("을(를)");
    await c.notSee("이(가)");
  });

  s.step("A18 내 정보: 동의한 날·범위·'가입 권유·광고에 쓰지 않아요' → 거두기 → 찾기 403·건 0 → 처음 화면에서 다시 동의하면 처음부터 찾는다", async (c) => {
    const p = c.page;
    await c.go("/home");
    await p.getByRole("link", { name: /내 정보 — 조회 동의 확인·거두기/ }).click();
    await p.getByRole("heading", { name: "내 정보", level: 1 }).waitFor();
    const info = await c.text(p.getByRole("region", { name: "내 조회 동의" }));
    match(info, /동의한 날 2026년 11월 27일/, "동의한 날");
    match(info, /마지막으로 찾은 날 2026년 11월 27일/, "마지막으로 찾은 날");
    match(info, /보험 가입 권유·광고에는 쓰지 않아요/, "쓰지 않는 곳");
    match(await c.text(p.getByRole("region", { name: "조회 동의 거두기" })), /이미 보낸 청구는 보험사 기록이라 그대로 두고, 지급까지 진행돼요/, "보낸 청구는 남는다");
    await c.shot("내 정보");
    await p.getByRole("button", { name: "조회 동의 거두기" }).click();
    await c.see("조회 동의를 거뒀어요", { timeout: 20_000 });
    eq((await c.api("POST", "/api/gaps", {})).status, 403, "거둔 뒤 다시 동의 없이 찾기");
    eq((await casesOf(c)).length, 0, "거둔 뒤 건 수");
    eq((await c.api("GET", `/api/docs/${c.state.docs.receipt}/image?w=240`)).status, 404, "올린 서류 사진");
    await c.go("/home");
    await c.see("조회 동의를 거두셨어요");
    await consentAndFind(c);
    ok((await casesOf(c)).filter((x) => x.open).length > 5, "다시 동의하면 처음부터 찾는다");
    eq((await c.api("GET", "/api/consent")).json.consent.given, true, "다시 동의한 상태");
  });

  s.step("A15 최은서 → 이순돌: 가족 화면 첫 화면 맨 위 '가장 급한 일'이 L1(서구중앙병원 16일), 단추 한 번에 그 건의 '사진 찍기'까지 (누름 2)", async (c) => {
    const p = c.page;
    await enterQuick(c, "이순돌");
    eq((await c.api("POST", "/api/gaps", ALL_CONSENTS)).status, 200, "이순돌 찾기");
    await enter(c, "최은서");
    const top = p.getByRole("region", { name: "가장 급한 일" });
    const t = await c.text(top);
    match(t, /이순돌 님 — 서구중앙병원 2023년 12월 13일 진료/, "가장 급한 건");
    match(t, /2026년 12월 13일까지 · 16일 남았어요 · 서류 3장이 더 필요해요/, "기한과 할 일");
    const go = top.getByRole("button", { name: "서류 올리러 가기" });
    await mustSee(go, "가장 급한 일의 단추");
    await c.shot("가족 가장 급한 일");
    await go.click();
    await p.waitForURL(/\/gaps\/gc_\w+#upload$/, { timeout: 30_000 });
    await p.getByRole("heading", { name: "서구중앙병원", level: 1 }).waitFor();
    const cam = p.locator("label.file-btn").filter({ hasText: "사진 찍기" });
    await mustSee(cam, "사진 찍기 (누름 2번째)");
    eq((await c.api("POST", "/api/acting", { seniorId: null })).status, 200, "내 화면으로");
  });

  s.step("A19 입구 '시연 준비': 되돌린 뒤 이순돌·한옥분은 찾은 뒤, 김영자는 찾기 전", async (c) => {
    const p = c.page;
    await c.go("/");
    await p.getByRole("button", { name: "▶ 시연 준비 — 되돌리고 이순돌·한옥분 미리 찾기" }).click();
    await c.see("✓ 시연을 준비했어요", { timeout: 60_000 });
    for (const [who, linked] of [["이순돌", true], ["한옥분", true], ["김영자", false]]) {
      await enterQuick(c, who);
      const g = await c.api("GET", "/api/gaps");
      eq(g.json.summary.linked, linked, `${who} 찾은 뒤인가`);
      if (linked) ok(g.json.summary.open > 0, `${who} 받을 돈 건`);
    }
  });

  s.step("A19 보험사 접수 '다음 단계로(시연)': 실제 시간이 아니라고 밝히고, 눌러서 '지급 완료'까지 (검토 결과를 기다리는 동안은 단추 없음)", async (c) => {
    const p = c.page;
    await enterQuick(c, "이순돌");
    const ready = (await casesOf(c)).find((x) => x.nextAction === "send" && !x.waitMate && x.route === "s24");
    ok(ready, "바로 보낼 수 있는 건");
    const made = await c.api("POST", "/api/claims", { caseIds: [ready.id] });
    eq(made.status, 200, "청구서 만들기");
    const sent = await c.api("POST", `/api/claims/${made.json.claim.id}/send`);
    eq(sent.json.sent, true, "보내기");
    await c.go(`/insurer/${sent.json.receiptNo}`);
    await c.see("실제 시간이 아니에요");
    let clicks = 0;
    const paid = p.getByRole("list", { name: "처리 단계" }).locator("li[aria-current=step]").filter({ hasText: "지급 완료" });
    for (let i = 0; i < 4 && !(await paid.count()); i++) {
      const btn = p.getByRole("button", { name: /^다음 단계로\(시연\)/ });
      await Promise.race([btn.waitFor({ timeout: 70_000 }), paid.waitFor({ timeout: 70_000 })]).catch(() => {});
      if (await paid.count()) break;
      await btn.click();
      clicks++;
      await p.waitForTimeout(1200);
    }
    ok(clicks >= 1, "다음 단계로(시연)를 한 번 이상 눌렀다");
    await paid.waitFor({ timeout: 30_000 });
    eq(await p.getByRole("button", { name: /^다음 단계로\(시연\)/ }).count(), 0, "지급 뒤에는 단추가 없다");
    await c.shot("다음 단계로 지급 완료");
  });

  s.step("A19 병원 새 수납 '시연 추천 묶음': 재진진찰료 + 무릎 X선 + 도수치료 30분을 한 번에 채운다", async (c) => {
    const p = c.page;
    await c.go("/hospital/37300015?tab=new");
    await c.see("시연 추천 묶음: 재진진찰료 + 무릎 X선 + 도수치료 30분, 카드 결제");
    await p.getByRole("button", { name: "시연 추천 묶음" }).click();
    await p.getByRole("heading", { name: /^고른 항목 3줄/ }).waitFor({ timeout: 10_000 });
    // 고른 칸은 눌린 상태(aria-pressed)로 바뀐다
    for (const name of [/^재진진찰료\(의원\)/, /^무릎 X선\(2매\)/, /^도수치료\(30분\)/]) {
      eq(await p.getByRole("button", { name, pressed: true }).count(), 1, `고른 항목 ${name}`);
    }
  });
}, { width: 360, height: 740, fontStep: 2 });

// ───────────────────────── S. 찾아보기 (운영 구성 STACK-SPEC §7 · C05) ─────────────────────────

/**
 * 기본 실행에서는 내장 검색(engine builtin), SEARCH_API_URL·SEARCH_API_TOKEN 을 준 운영 구성에서는 ops(Elasticsearch)가 답해야 한다.
 * 시험 쪽 환경변수는 run.mjs 가 서버에 그대로 넘기므로 같은 값을 본다. 대신한 검색(fallback)이 나오면 실패로 친다.
 */
const SEARCH_ENGINE = process.env.SEARCH_API_URL && process.env.SEARCH_API_TOKEN ? "elasticsearch" : "builtin";
const searchApi = (c, q, extra = "") => c.api("GET", `/api/search?q=${encodeURIComponent(q)}${extra}`);
/** 360px 에서 가로로 넘치지 않는가 (글씨 130%) */
async function noSideScroll(c, what) {
  const w = await c.page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
  ok(w.doc <= w.win, `${what}: 가로로 넘치면 안 된다 — 문서 폭 ${w.doc}px > 창 ${w.win}px`);
}
const searchBox = (c) => c.page.getByRole("searchbox", { name: "병원 이름, 병명, 날짜로 찾아보세요" });
async function searchFor(c, q) {
  await searchBox(c).fill(q);
  await c.page.getByRole("search", { name: "찾아보기" }).getByRole("button", { name: "찾기" }).click();
  await c.page.waitForURL((u) => new URL(u).pathname === "/search" && new URL(u).searchParams.get("q") === q, { timeout: 30_000 });
  await c.settle();
}

scenario("S", `찾아보기 — 입구(처음·받을 돈 화면, 넓은 화면은 머리말 🔍) · 병원 이름·날짜·접수번호로 찾기 · 결과에서 기존 화면으로 · 없음·한 글자 · 지운 서류는 안 나옴 · 남의 것 안 나옴 (검색 ${SEARCH_ENGINE})`, (s) => {
  s.step("준비: 시연 자료를 처음으로 되돌리고 김영자로 찾는다", async (c) => {
    eq((await c.api("POST", "/api/demo/reset")).status, 200, "시연 자료 되돌리기");
    await enterQuick(c, "김영자");
    eq((await c.api("POST", "/api/gaps", ALL_CONSENTS)).status, 200, "동의하고 찾기");
    c.state.kimCases = (await casesOf(c)).map((x) => x.id);
  });

  s.step("입구: 처음 화면·받을 돈 화면의 '찾아보기' 링크(360px 에서는 머리말 🔍 를 숨겨 머리말이 넘치지 않음, 420px 에서는 머리말에도) → 큰 입력칸 하나와 예시 단추", async (c) => {
    const p = c.page;
    const headerSearch = p.locator("header.top").getByRole("link", { name: "찾아보기" });
    await c.go("/home");
    eq(await headerSearch.count(), 0, "360px 머리말에는 찾아보기 🔍 가 없다(접근성 트리에서도)");
    await noSideScroll(c, "360px 처음 화면");
    await p.setViewportSize({ width: 420, height: 740 });
    await c.go("/home");
    ok(await headerSearch.isVisible(), "420px 머리말의 찾아보기 🔍");
    await noSideScroll(c, "420px 처음 화면");
    await p.setViewportSize({ width: 360, height: 740 });
    await c.go("/gaps");
    eq(await p.getByRole("main").getByRole("link", { name: /병원 이름·병명·날짜로 찾아보기/ }).count(), 1, "받을 돈 화면의 찾아보기 링크");
    await c.go("/home");
    await p.getByRole("main").getByRole("link", { name: /병원 이름·병명·날짜로 찾아보기/ }).click();
    await p.waitForURL(/\/search$/, { timeout: 30_000 });
    await c.settle();
    await p.getByRole("heading", { name: "찾아보기", level: 1 }).waitFor();
    await searchBox(c).waitFor();
    await c.see("이렇게 찾아보세요");
    ok((await p.getByRole("main").getByRole("link", { name: "약국" }).count()) + (await p.getByRole("main").getByRole("link", { name: /^\d+월$/ }).count()) > 0, "예시 단추(약국·○월)");
    await noSideScroll(c, "빈 찾아보기 화면");
    await c.shot("찾아보기 빈 화면");
  });

  s.step("'정형외과' → 받을 돈(진료)·병원·약국 묶음, 낱말 강조, 누르면 그 건 화면으로", async (c) => {
    const p = c.page;
    await searchFor(c, "정형외과");
    const lead = await c.text(p.getByRole("status").filter({ hasText: "정형외과" }).first());
    match(lead, /‘정형외과’ — \d+개 찾았어요/, "찾은 수");
    const cases = p.getByRole("region", { name: /받을 돈 \(진료\) \d+개/ });
    await cases.waitFor();
    await p.getByRole("region", { name: /병원·약국 \d+개/ }).getByText("수성튼튼정형외과의원").first().waitFor();
    ok(await p.locator("mark", { hasText: "정형외과" }).count() > 0, "찾은 낱말 강조");
    await openAllDetails(c);
    await noSideScroll(c, "결과 화면");
    await c.shot("정형외과 결과");
    const r = await searchApi(c, "정형외과");
    eq(r.status, 200, "GET /api/search");
    eq(r.json.engine, SEARCH_ENGINE, "검색 엔진");
    eq(r.json.fallback, null, "대신한 검색 없음");
    const k1 = r.json.hits.find((h) => h.type === "cases" && h.title === "수성튼튼정형외과의원" && h.fields.date === "2024-01-12");
    ok(k1, "K1(수성튼튼정형외과의원 2024-01-12)이 결과에 있어야 한다");
    eq(k1.href, `/gaps/${k1.id}`, "건 결과의 주소");
    await cases.getByRole("link").filter({ hasText: "수성튼튼정형외과의원" }).filter({ hasText: "2024년 1월 12일" }).first().click();
    await p.waitForURL(new RegExp(`/gaps/${k1.id}$`), { timeout: 30_000 });
    await p.getByRole("heading", { name: "수성튼튼정형외과의원", level: 1 }).waitFor();
    c.state.k1 = k1.id;
  });

  s.step("날짜로 찾기: '2026년 4월 16일' → 그날 진료(달구벌대학교병원)만, 병원·약국 묶음은 없음", async (c) => {
    const p = c.page;
    await c.go("/search");
    await searchFor(c, "2026년 4월 16일");
    await p.getByRole("region", { name: /받을 돈 \(진료\) \d+개/ }).getByRole("link").filter({ hasText: "달구벌대학교병원" }).first().waitFor();
    eq(await p.getByRole("region", { name: /병원·약국/ }).count(), 0, "날짜만으로는 병원·약국을 찾지 않는다");
    const r = await searchApi(c, "2026년 4월 16일");
    const cs = r.json.hits.filter((h) => h.type === "cases");
    ok(cs.length > 0 && cs.every((h) => h.fields.date === "2026-04-16" || h.fields.endDate === "2026-04-16"), `그날 진료만 — ${cs.map((h) => h.fields.date).join(",")}`);
  });

  s.step("찾은 것이 없을 때·한 글자·찾을 말이 없을 때: 다시 찾는 법과 받을 돈 목록으로 가는 길", async (c) => {
    const p = c.page;
    await c.go(`/search?q=${encodeURIComponent("없는병원이름이에요")}`);
    await c.see("‘없는병원이름이에요’로 찾은 것이 없어요");
    await p.getByRole("main").getByRole("link", { name: "받을 돈 목록 보기" }).waitFor();
    await noSideScroll(c, "찾은 것이 없을 때");
    await c.shot("찾은 것 없음");
    await c.go(`/search?q=${encodeURIComponent("의")}`);
    await c.see("한 글자로 찾으면 많이 나올 수 있어요");
    await c.go(`/search?q=${encodeURIComponent("!!!")}`);
    match(await c.text(p.getByRole("alert").filter({ hasText: "찾을 말" }).first()), /병원 이름, 병명, 날짜처럼 찾을 말을 넣어 주세요/, "찾을 말이 없을 때 안내");
    eq((await searchApi(c, "")).status, 400, "빈 질의 400");
  });

  s.step("청구서: 보낸 청구서를 접수번호로 찾고, 누르면 청구서 화면으로", async (c) => {
    const p = c.page;
    const ready = (await casesOf(c)).find((x) => x.open && x.nextAction === "send" && !x.waitMate && x.route === "s24");
    ok(ready, "바로 보낼 수 있는 건");
    const made = await c.api("POST", "/api/claims", { caseIds: [ready.id] });
    eq(made.status, 200, "청구서 만들기");
    const sent = await c.api("POST", `/api/claims/${made.json.claim.id}/send`, { caseIds: [ready.id] });
    eq(sent.json?.sent, true, "보내기");
    const receiptNo = sent.json.receiptNo;
    c.state.receiptNo = receiptNo;
    await c.go(`/search?q=${encodeURIComponent(receiptNo)}`);
    const claims = p.getByRole("region", { name: /청구서 \d+개/ });
    await claims.getByText(`접수번호 ${receiptNo}`).first().waitFor();
    await c.shot("접수번호로 찾기");
    await claims.getByRole("link").first().click();
    await p.waitForURL(new RegExp(`/claims/${made.json.claim.id}$`), { timeout: 30_000 });
  });

  s.step("서류: 올린 서류가 찾히고, 지우면 바로 결과에서 빠진다(색인이 늦어도 지운 것은 안 보임)", async (c) => {
    const up = await c.api("POST", "/api/demo/photo", { caseId: c.state.k1, docType: "receipt", level: 0 });
    eq(up.status, 200, "영수증 올리기(시연)");
    const docId = up.json.doc.id;
    let r = await searchApi(c, "수성튼튼", "&types=docs");
    eq(r.status, 200, "서류 찾기");
    eq(r.json.fallback, null, "대신한 검색 없음");
    ok(r.json.hits.some((h) => h.type === "docs" && h.id === docId && h.href === `/gaps/${c.state.k1}`), `올린 서류(${docId})가 결과에 있고 그 건 화면으로 이어져야 한다`);
    eq((await c.api("DELETE", `/api/docs/${docId}`)).status, 200, "서류 지우기");
    r = await searchApi(c, "수성튼튼", "&types=docs");
    ok(!r.json.hits.some((h) => h.id === docId), "지운 서류는 결과에 없어야 한다");
  });

  s.step("접근 통제: 로그인 없이 401 · 이순돌로는 김영자의 건·청구서가 어떤 말로도 나오지 않는다", async (c) => {
    eq((await c.api("DELETE", "/api/session")).status, 200, "나가기");
    eq((await searchApi(c, "정형외과")).status, 401, "로그인 없이");
    await enterQuick(c, "이순돌");
    eq((await c.api("POST", "/api/gaps", ALL_CONSENTS)).status, 200, "이순돌 찾기");
    const kim = new Set(c.state.kimCases);
    for (const q of ["의원", "정형외과", "2026년", "*", "' OR '1'='1", c.state.receiptNo, "김영자"]) {
      const r = await searchApi(c, q);
      if (r.status === 400) continue; // 찾을 낱말이 없는 질의
      eq(r.status, 200, `이순돌 '${q}'`);
      ok(!r.json.hits.some((h) => kim.has(h.id)), `이순돌의 '${q}' 결과에 김영자의 건이 있으면 안 된다`);
      eq(r.json.hits.filter((h) => h.type === "claims" && h.fields.receiptNo === c.state.receiptNo).length, 0, `이순돌의 '${q}' 결과에 김영자의 청구서`);
    }
  });

  s.step("/api/health 의 search 칸: 엔진과 ok", async (c) => {
    const h = await c.api("GET", "/api/health");
    eq(h.status, 200, "/api/health");
    eq(h.json.search?.engine, SEARCH_ENGINE, "search.engine");
    eq(h.json.search?.ok, true, "search.ok");
  });
}, { width: 360, height: 740, fontStep: 2 });

/** main 의 접힌 칸을 모두 연다 (갈무리에 나머지 결과까지 담기게) */
async function openAllDetails(c) {
  await c.page.evaluate(() => document.querySelectorAll("main details").forEach((d) => { d.open = true; }));
}
