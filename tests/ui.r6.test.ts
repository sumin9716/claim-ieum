/**
 * 청구이음 화면의 6차 보완 회귀 테스트 (UI-1). 화면(서버 컴포넌트)을 그대로 그려 글을 본다.
 *   A02 화면  합계 두 겹(받을 것이 분명한 돈 / 받지 못할 수도 있는 돈), '받지 못할 수도 있어요' 건의 서류 목록에 없는 서류 ✓ 0
 *   5차 한계  혼자 0원이고 짝 건을 함께 담을 수 없는 건(waitMate)은 '바로 보낼 수 있어요'·고르기 화면의 미리 고르기에서 빠진다
 *   A03       처음 화면의 '다음 할 일'은 금액 카드보다 위, 건 화면의 '지금 할 일' 단추는 #upload, '자세히 보기'로 접힌 설명
 *   A03 소리  읽어 줄 글의 금액·남은 날을 말로 (spokenText · daysLeftSay)
 *   A03 찾기  '다시 찾기'에서 새 진료를 찾았지만 받을 보험금이 없으면 그렇게 말한다 (findAgainText — 공제 미만 새 수납)
 * 판독(readDocument)은 쓰지 않는다 — 서류를 올리지 않는 화면만 본다.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`NEXT_REDIRECT ${to}`); },
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

import PickPage from "@/app/(app)/claim/page";
import CaseDetail from "@/app/(app)/gaps/[id]/page";
import GapsPage from "@/app/(app)/gaps/page";
import Home from "@/app/(app)/home/page";
import { GapList } from "@/components/cases/GapList";
import { canSendNow, daysLeftSay, findAgainText, nextStepOf, toCard } from "@/components/cases/text";
import { manWords, spokenText } from "@/components/speech";
import { casesOf, findGaps, summaryFor } from "@/lib/claims";
import { getUser, type Ctx } from "@/lib/core";
import { resetDemo, today } from "@/lib/db";
import { catalogFor, createVisit, findHospitalByName } from "@/lib/hospital";

const login = (id: string) => {
  jar.cookies.clear();
  jar.cookies.set("sid", id);
};
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&")
  .replace(/​/g, "").replace(/\s+/g, " ");
async function page(el: Promise<React.ReactElement> | React.ReactElement): Promise<{ html: string; text: string }> {
  const html = renderToStaticMarkup(await el);
  return { html, text: textOf(html) };
}
const homePage = () => page(Home() as Promise<React.ReactElement>);
const gapsPage = () => page(GapsPage({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
const casePage = (id: string) => page(CaseDetail({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
const pickPage = () => page(PickPage({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
const one = (uid: string, hospital: string, date: string) => casesOf(uid).find((c) => c.hospitalName === hospital && c.date === date)!;

beforeEach(() => {
  resetDemo();
  login("u_kim");
});

// ───────────────────────── 소리 · 찾기 문구 (순수 함수) ─────────────────────────

describe("A03 소리: 읽어 줄 글을 말로 다듬는다", () => {
  it("금액은 만 단위로, 범위의 물결표는 '에서', D-46 과 '남음이에요'는 '남았어요', 그림 글자는 뺀다", () => {
    expect(manWords(936_140)).toBe("93만 6,140");
    expect(manWords(10_000)).toBe("1만");
    expect(manWords(1_580_160)).toBe("158만 160");
    expect(manWords(300)).toBe("300");
    expect(spokenText("받을 수 있는 돈은 약 936,140원, 모두 10건이에요.")).toBe("받을 수 있는 돈은 약 93만 6,140원, 모두 10건이에요.");
    expect(spokenText("약 458,580~​764,090원이에요")).toBe("약 45만 8,580에서 76만 4,090원이에요");
    expect(spokenText("⏰ D-46 · 기한이 46일 남음이에요.")).toBe("46일 남음 · 기한이 46일 남았어요.");
    // 날짜·번호는 건드리지 않는다
    expect(spokenText("2027년 1월 12일까지, 접수번호 EP-20261127-00012")).toBe("2027년 1월 12일까지, 접수번호 EP-20261127-00012");
  });

  it("남은 날을 말로: '46일 남았어요' · '약 2년 5달 남았어요' · '오늘까지예요'", () => {
    expect(daysLeftSay(46)).toBe("46일 남았어요");
    expect(daysLeftSay(0)).toBe("오늘까지예요");
    expect(daysLeftSay(886)).toMatch(/^약 2년 \d+달 남았어요$/);
    expect(daysLeftSay(-1)).toBe("청구할 수 있는 기한이 지났어요");
  });
});

describe("A03 다시 찾기 결과 문구 (Finder 회귀 — DEMO-2)", () => {
  it("새 건이 없으면 '달라진 것은 없어요', 청구할 수 있는 새 건이면 그 수, 받을 보험금이 없는 새 진료면 그렇게 말한다", () => {
    expect(findAgainText({ found: 0, created: 0, upgraded: 0 })).toBe("지난번과 달라진 것은 없어요.");
    expect(findAgainText({ found: 1, created: 1, upgraded: 0 })).toBe("이번에 새로 찾은 건은 1건이에요.");
    const none = findAgainText({ found: 0, created: 1, upgraded: 0 });
    expect(none).toContain("새 진료 1건을 찾았지만 받을 보험금이 없어요");
    expect(none).not.toContain("달라진 것은 없어요");
    expect(findAgainText({ found: 1, created: 3, upgraded: 2 })).toBe(
      "이번에 새로 찾은 건은 1건이에요. 그 밖에 새 진료 2건을 찾았지만 받을 보험금이 없어요 — 내가 내는 몫보다 적거나 이미 청구한 진료예요. "
      + "받을 돈 목록 아래 ‘청구 대상이 아닌 진료’에서 볼 수 있어요. 2건은 이제 병원이 서류를 바로 보내 줄 수 있어요.",
    );
  });

  it("병원에서 공제보다 적은 새 수납을 등록하고 다시 찾으면: created 1 · found 0 → '받을 보험금이 없어요' (전에는 '달라진 것은 없어요')", () => {
    const han = self("u_han");
    findGaps(han);
    const h = findHospitalByName("수성튼튼정형외과의원")!;
    // 재진진찰료(의원) 한 줄 — 낸 돈이 4세대 통원 공제(1만원)보다 적다
    const pick = catalogFor(h.id, "outpatient").find((c) => c.code === "AA254")!;
    expect(pick.unitPrice).toBeLessThan(30_000);
    const v = createVisit({ hospitalId: h.id, patientName: "한옥분", patientBirth: "1957-01-25", date: today(), kind: "outpatient", paidBy: "card", picks: [{ code: pick.code }] });
    if ("error" in v) throw new Error(String(v.error));
    const r = findGaps(han);
    expect(r.created).toBeGreaterThanOrEqual(1);
    expect(r.found).toBe(0);
    expect(findAgainText(r)).toContain("받을 보험금이 없어요");
  });
});

// ───────────────────────── 5차 남은 한계 · A02 화면 ─────────────────────────

describe("waitMate: 혼자 0원이고 짝 건을 함께 담을 수 없는 건 (5차 남은 한계)", () => {
  it("이순돌: Summary.sendable 4 · waitMate 1 — 처음 화면 '4건 바로 보낼 수 있어요'와 '같은 날 다른 건과 함께 1건', 목록 거르기·모두 고르기 4건, 고르기 화면 미리 고름 4건", async () => {
    login("u_lee");
    findGaps(self("u_lee"));
    const sum = summaryFor("u_lee")!;
    expect(sum).toMatchObject({ sendable: 4, waitMate: 1 });
    const rx = one("u_lee", "내당약국", "2026-06-30");
    expect(rx.nextAction).toBe("send");
    expect(rx.waitMate).toBeTruthy();
    expect(canSendNow(rx)).toBe(false);

    const home = await homePage();
    expect(home.text).toMatch(/4 건 ⚡ 바로 보낼 수 있어요 같은 날 다른 건과 함께 1건은 따로 셌어요/);

    const open = casesOf("u_lee").filter((c) => c.open);
    const list = renderToStaticMarkup(createElement(GapList, { cases: open.map(toCard), initial: "send", canDraft: true, lockedWhy: null, sendNote: null }));
    const lt = textOf(list);
    expect(lt).toContain("바로 보낼 수 있는 4건 모두 고르기");
    expect(lt).toContain("바로 보낼 수 있는 건 4건");
    expect(list).not.toContain(`href="/claim?cases=${rx.id}"`);

    const pick = await pickPage();
    expect(pick.text).toContain("지금 바로 보낼 수 있는 진료가 4건 있어요");
    expect((pick.html.match(/<input type="checkbox"[^>]*checked=""/g) ?? []).length).toBe(4);
  });

  it("건 화면: waitMate 건은 '같은 날 다른 건과 함께 보내야 해요'와 본체가 준 까닭, 짝 건으로 가는 단추 — 청구서 준비 링크 없음", async () => {
    login("u_lee");
    findGaps(self("u_lee"));
    const rx = one("u_lee", "내당약국", "2026-06-30");
    const mate = one("u_lee", "평리비뇨의학과의원", "2026-06-30");
    const { html, text } = await casePage(rx.id);
    expect(text).toContain("같은 날 다른 건과 함께 보내야 해요");
    expect(text).toContain(rx.waitMate!);
    expect(text).toContain("평리비뇨의학과의원 건 서류 챙기러 가기");
    expect(html).toContain(`href="/gaps/${mate.id}"`);
    expect(html).not.toContain(`href="/claim?cases=${rx.id}`);
  });
});

describe("A02 화면: 합계 두 겹과 '받지 못할 수도 있어요'", () => {
  it("이순돌 처음 화면: 받을 것이 분명한 돈 약 458,580원 · 받지 못할 수도 있는 돈 1건, 많게는 240,000원 — 합계 범위는 그대로", async () => {
    login("u_lee");
    findGaps(self("u_lee"));
    const { text } = await homePage();
    expect(text).toContain("약 458,580~764,090원");
    expect(text).toContain("받을 것이 분명한 돈 약 458,580원");
    expect(text).toContain("받지 못할 수도 있는 돈 1건, 많게는 240,000원");
    expect(text).toContain("받지 못할 수도 있는 건은 서류를 떼기 전에 먼저 병원에 물어보세요");
    const gaps = await gapsPage();
    expect(gaps.text).toContain("받을 것이 분명한 돈 약 458,580원");
  });

  it("김영자(받지 못할 수도 있는 건 없음)는 두 겹을 그리지 않는다", async () => {
    findGaps(self("u_kim"));
    const { text } = await homePage();
    expect(text).not.toContain("받을 것이 분명한 돈");
  });

  it("한옥분 대구시민종합병원 2026-02-20(건강검진 진료과): 제목 '받지 못할 수도 있어요', 먼저 물어볼 말, 창구 서류 — 아직 없는 서류에 ✓(있어요)를 그리지 않는다", async () => {
    login("u_han");
    findGaps(self("u_han"));
    const c = one("u_han", "대구시민종합병원", "2026-02-20");
    expect(c.mayNotPay?.source).toBe("dept");
    expect(c.missing).toEqual([]);
    expect(c.docs).toEqual([]);
    const { html, text } = await casePage(c.id);
    expect(text).toContain("받지 못할 수도 있어요");
    expect(text).toContain("서류를 떼기 전에 먼저 병원에 물어보세요");
    expect(text).toContain(c.mayNotPay!.askFirst!);
    expect(html).toContain('href="#ask"');
    for (const d of c.counterDocs) expect(text).toContain(d.label);
    // 필요한 서류 목록: 본체가 missing 을 비워도 없는 서류를 '있어요'로 그리지 않는다
    const checklist = html.slice(html.indexOf('class="checklist"'), html.indexOf("</ul>", html.indexOf('class="checklist"')));
    expect(checklist).not.toContain('class="have"');
    expect(textOf(checklist)).not.toContain("✓");
    expect(textOf(checklist)).toContain("아직 없어요 — 병원에 먼저 물어본 뒤 받아요");
  });
});

// ───────────────────────── A03 '지금 할 일 하나' ─────────────────────────

describe("A03 지금 할 일 하나", () => {
  it("처음 화면: '다음 할 일'이 '받을 수 있는 돈' 카드보다 먼저 나오고, 할 일(병원에서 서류를 받아 올리기)을 말한다", async () => {
    findGaps(self("u_kim"));
    const { html, text } = await homePage();
    const next = html.indexOf('aria-label="다음 할 일"');
    const hero = html.indexOf('aria-label="받을 수 있는 돈"');
    expect(next).toBeGreaterThan(-1);
    expect(next).toBeLessThan(hero);
    expect(text).toMatch(/다음 할 일 — 수성튼튼정형외과의원 진료는 2027년 1월 12일까지 청구할 수 있어요\(46일 남음\)\. 병원에서 서류 3가지를 받아 사진으로 올리기\./);
  });

  it("건 화면(K1): 제목 아래 '지금 할 일'에 창구에서 받을 서류를 다 말하고, 단추는 서류 올리기(#upload)로 — 어떤 진료인가요·기한 근거·위험도는 '자세히 보기'에 접는다", async () => {
    findGaps(self("u_kim"));
    const k1 = one("u_kim", "수성튼튼정형외과의원", "2024-01-12");
    const step = nextStepOf({ ...k1, counterDocs: k1.counterDocs }, true);
    expect(step.doing).toBe("병원 창구에서 진료비 계산서·영수증, 처방전 (없으면 통원확인서), 진료비 세부내역서를 받아 사진으로 올리기");
    const { html, text } = await casePage(k1.id);
    expect(text).toContain(`지금 할 일: ${step.doing}`);
    expect(html).toMatch(/<a class="btn primary" href="#upload">서류 올리러 가기<\/a>/);
    expect(html).toContain('id="upload"');
    const more = html.indexOf('<details class="card more"');
    expect(more).toBeGreaterThan(html.indexOf('href="#upload"'));
    for (const id of ['id="what-h"', 'id="dead-h"', 'id="risk-h"']) expect(html.indexOf(id)).toBeGreaterThan(more);
    // 창구에서 처음부터 달라고 할 서류 (6차 A06 계약) — 세부내역서를 처음부터
    expect(text).toContain("수성튼튼정형외과의원 창구에서 처음부터 이렇게 달라고 하세요");
    expect(text).toContain("진료비 세부내역서");
    expect(text).not.toContain("세부산정내역");
  });

  it("받을 돈 목록(김영자 10건): 맨 위 '지금 할 일 3건', 나머지는 '나머지 N건 보기'로 접고, 소액 묶음은 한 줄('작은 금액 N건')", async () => {
    findGaps(self("u_kim"));
    const open = casesOf("u_kim").filter((c) => c.open);
    const html = renderToStaticMarkup(createElement(GapList, { cases: open.map(toCard), initial: "all", canDraft: true, lockedWhy: null, sendNote: null }));
    const t = textOf(html);
    expect(t).toContain("지금 할 일 3건");
    expect(t).toMatch(/나머지 7건 보기/);
    // 범어든든내과의원 작은 금액 3건(소액 묶음 — 6차 A08 batchKey)
    expect(t).toMatch(/범어든든내과의원 작은 금액 3건 — 모두 약 900원/);
    // 맨 위는 우선순위 1위(달구벌대학교병원 2026-04-30 입원), K1 은 위 3건 안
    const top = html.slice(0, html.indexOf('<details class="rest"'));
    expect(textOf(top)).toMatch(/달구벌대학교병원[\s\S]*수성튼튼정형외과의원/);
    // 목록 카드에 우선순위의 까닭 한 줄
    expect(t).toContain("청구 기한이 46일 남았어요.");
  });
});
