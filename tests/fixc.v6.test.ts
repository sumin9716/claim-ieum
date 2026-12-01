/**
 * 6차 검증 뒤 고치기 FIX-C (화면·플랫폼) 회귀 시험. 화면(서버 컴포넌트)을 그대로 그려 '순서'를 본다 — 첫 화면 안에 드는지(px)는
 * e2e K(360×740·글씨 130%)가 잰다. 여기서는 그 바탕이 되는 배치 순서와 글을 지킨다.
 *   P2·KNOWN-A03  보내기 화면: 요약 카드 → 동의 칸(짧은 이름표, 기본으로 비어 있음) → 보내기 단추 → 동의 전문(단추 바로 아래, 접지 않음).
 *                 청구서 2단계도 같은 순서. 가족이 준비한 청구서는 단계 표시 대신 '누가 준비했는지' 한 줄.
 *                 동의 전 처음 화면: 세 동의 칸 → '놓친 보험금 찾기' → 자세한 설명(무엇을 왜 보나요) → 서비스 소개
 *   ADV-10        /upload: 사진 찍기·고르기 단추가 제목 바로 아래, '왜 목록에 없을까요'는 단추 아래 '자세히'
 *   O2            가족 화면 대리청구 안내: 무기명 대리청구인의 보험금은 '보험금을 받는 분(수익자)' 계좌로 (조사 기록 F19)
 *   O3            scripts/check-csp.mjs 경로에 /me·/print·청구 상세·보험사 접수 상세
 *   P5            scripts/rehearse-demo.mjs (대본 리허설 — BASE=… node scripts/rehearse-demo.mjs)
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>(), search: new URLSearchParams() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`NEXT_REDIRECT ${to}`); },
  notFound: () => { throw new Error("NOT_FOUND"); },
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {} }),
  usePathname: () => "/",
  useSearchParams: () => jar.search,
}));

import SendPage from "@/app/(app)/claim/[id]/page";
import PickPage from "@/app/(app)/claim/page";
import FamilyPage from "@/app/(app)/family/page";
import Home from "@/app/(app)/home/page";
import UploadPage from "@/app/(app)/upload/page";
import { CONSENT_TEXT } from "@/components/flow/text";
import { casesOf, draftClaim, findGaps } from "@/lib/claims";
import { activeDelegation, getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";

const ROOT = path.resolve(import.meta.dirname, "..");
const login = (id: string, acting?: string) => {
  jar.cookies.clear();
  jar.cookies.set("sid", id);
  if (acting) jar.cookies.set("acting", acting);
};
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const asFamily = (me: string, senior: string): Ctx => {
  const d = activeDelegation(senior, me)!;
  return { me: getUser(me)!, subject: getUser(senior)!, delegation: d, canDraft: d.scope === "claim", canSend: false };
};
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/​/g, "").replace(/\s+/g, " ");
async function page(el: Promise<React.ReactElement> | React.ReactElement): Promise<{ html: string; text: string }> {
  const html = renderToStaticMarkup(await el);
  return { html, text: textOf(html) };
}
const sendPage = (id: string, sp: Record<string, string> = {}) => page(SendPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(sp) }) as Promise<React.ReactElement>);
const pickPage = (cases: string) => page(PickPage({ searchParams: Promise.resolve({ cases }) }) as Promise<React.ReactElement>);
const one = (uid: string, hospital: string, date: string) => casesOf(uid).find((c) => c.hospitalName === hospital && c.date === date)!;
/** 글 조각들이 HTML 안에 이 순서로 나오는가 — 처음 나온 자리끼리 견준다 */
function inOrder(html: string, marks: string[]) {
  const at = marks.map((m) => html.indexOf(m));
  marks.forEach((m, i) => expect(at[i], `'${m}' 가 화면에 있어야 한다`).toBeGreaterThanOrEqual(0));
  for (let i = 1; i < marks.length; i++) expect(at[i], `'${marks[i - 1]}' 다음에 '${marks[i]}'`).toBeGreaterThan(at[i - 1]);
}
const checkboxes = (html: string) => [...html.matchAll(/<input[^>]*type="checkbox"[^>]*>/g)].map((m) => m[0]);

beforeEach(() => {
  resetDemo();
  jar.search = new URLSearchParams();
  login("u_kim");
});

describe("P2 보내기 화면: 요약 → 동의 칸 → 보내기 → 동의 전문", () => {
  it("가족(최은서)이 준비한 이순돌 청구서를 본인이 열면: 단계 표시 대신 '누가 준비했는지', 동의 칸은 비어 있고 짧은 이름표, 전문은 단추 아래(접지 않음)", async () => {
    findGaps(self("u_lee"));
    const pick = casesOf("u_lee").filter((c) => c.open && c.nextAction === "send" && !c.waitMate && c.anomaly?.inTotal !== false).slice(0, 2);
    expect(pick.length).toBe(2);
    const claim = draftClaim(asFamily("u_choi", "u_lee"), pick.map((c) => c.id));
    login("u_lee");
    const { html, text } = await sendPage(claim.id);
    inOrder(html, ['aria-label="보낼 내용 요약"', "f-consent", "f-send", 'aria-label="동의하는 내용"']);
    // 동의 칸 두 개(실손24 전송 · 우체국보험 제출) — 기본으로 비어 있다
    const fieldset = html.slice(html.indexOf("f-consent"), html.indexOf("f-send"));
    const boxes = checkboxes(fieldset);
    expect(boxes.length).toBe(2);
    for (const b of boxes) expect(b).not.toMatch(/checked/);
    // 짧은 이름표에도 무엇을·어디에 보내는지 (전문은 단추 아래)
    expect(textOf(fieldset)).toContain(CONSENT_TEXT.s24.short);
    expect(textOf(fieldset)).toContain(CONSENT_TEXT.info.short);
    expect(CONSENT_TEXT.s24.short).toMatch(/실손24.*서류.*동의/);
    expect(CONSENT_TEXT.info.short).toMatch(/우체국보험.*서류.*동의/);
    // 칸은 전문을 가리킨다 (화면 읽기가 칸에서 전문을 함께 읽는다)
    expect(boxes[0]).toContain('aria-describedby="consent-s24-full"');
    expect(boxes[1]).toContain('aria-describedby="consent-info-full"');
    // 전문: 단추 아래에 접지 않고 (details 안이 아님)
    const full = html.slice(html.indexOf('aria-label="동의하는 내용"'));
    expect(textOf(full)).toContain("병원이 내 진료 서류(영수증·세부내역서·처방전)를 실손24를 거쳐 우체국보험으로 보내는 데 동의해요.");
    expect(textOf(full)).toContain("보험금 심사를 위해 내 진료 정보와 서류를 우체국보험에 내는 데 동의해요.");
    expect(html.slice(0, html.indexOf('aria-label="동의하는 내용"'))).not.toMatch(/<details[^>]*>(?:(?!<\/details>).)*$/s);
    // 가족이 준비했다 — 단계 표시(진료 고르기 ✓ 내용 확인 ✓) 대신 누가 준비했는지를 맨 위 한 줄로
    expect(html).not.toContain('class="steps"');
    expect(text).toContain("딸 최은서 님이 준비했어요");
    // 요약의 병원 칸은 한 줄 — 'A 외 1곳 2건'
    const sum = textOf(html.slice(html.indexOf('aria-label="보낼 내용 요약"'), html.indexOf("f-consent")));
    expect(sum).toMatch(new RegExp(`${pick[0].hospitalName} 외 1곳 2건`));
    expect(sum).toMatch(/받는 계좌/);
  });

  it("본인이 2단계에서 동의하고 넘어오면(agreed=1) 칸은 표시된 채 같은 순서 — 단계 표시는 그대로", async () => {
    findGaps(self("u_kim"));
    const a = one("u_kim", "달구벌대학교병원", "2026-04-16");
    const b = one("u_kim", "범어든든내과의원", "2026-07-30");
    const claim = draftClaim(self("u_kim"), [a.id, b.id]);
    const { html } = await sendPage(claim.id, { agreed: "1" });
    inOrder(html, ['class="steps"', 'aria-label="보낼 내용 요약"', "f-consent", "f-send", 'aria-label="동의하는 내용"']);
    const boxes = checkboxes(html.slice(html.indexOf("f-consent"), html.indexOf("f-send")));
    expect(boxes.length).toBe(2);
    for (const b of boxes) expect(b).toMatch(/checked/);
    expect(textOf(html.slice(html.indexOf('aria-label="보낼 내용 요약"'), html.indexOf("f-consent")))).toMatch(/달구벌대학교병원 외 1곳 2건/);
  });

  it("실손24 1건(동의하고 넘어오지 않음): 동의 칸 두 개는 비어 있고, 요약은 '병원 1건'", async () => {
    findGaps(self("u_kim"));
    const s24 = one("u_kim", "범어든든내과의원", "2026-05-15");
    const claim = draftClaim(self("u_kim"), [s24.id]);
    const { html } = await sendPage(claim.id);
    const boxes = checkboxes(html.slice(html.indexOf("f-consent"), html.indexOf("f-send")));
    expect(boxes.length).toBe(2);
    for (const x of boxes) expect(x).not.toMatch(/checked/);
    expect(textOf(html.slice(html.indexOf('aria-label="보낼 내용 요약"'), html.indexOf("f-consent")))).toMatch(/범어든든내과의원 1건/);
  });
});

describe("P2 청구서 2단계: 요약 → 동의 칸(비어 있음) → 다음 단추 → 동의 전문", () => {
  it("실손24 2건(김영자 달구벌 4/16 + 범어든든 7/30)", async () => {
    findGaps(self("u_kim"));
    const a = one("u_kim", "달구벌대학교병원", "2026-04-16");
    const b = one("u_kim", "범어든든내과의원", "2026-07-30");
    jar.search = new URLSearchParams({ step: "2", cases: `${a.id},${b.id}` });
    const { html } = await pickPage(`${a.id},${b.id}`);
    expect(textOf(html)).toContain("보낼 내용을 확인해 주세요");
    inOrder(html, ['aria-label="보낼 내용 요약"', "f-consent", "다음: 보내기 화면으로", 'aria-label="동의하는 내용"']);
    const boxes = checkboxes(html.slice(html.indexOf("f-consent"), html.indexOf("다음: 보내기 화면으로")));
    expect(boxes.length).toBe(2);
    for (const x of boxes) expect(x).not.toMatch(/checked/);
    const full = textOf(html.slice(html.indexOf('aria-label="동의하는 내용"')));
    expect(full).toContain("병원이 내 진료 서류(영수증·세부내역서·처방전)를 실손24를 거쳐 우체국보험으로 보내는 데 동의해요.");
    expect(full).toContain("보험금 심사를 위해 내 진료 정보와 서류를 우체국보험에 내는 데 동의해요.");
  });
});

describe("P2 동의 전 처음 화면: 세 동의 칸 → 찾기 단추 → 자세한 설명", () => {
  it("한옥분(동의 전): 칸 이름은 '1. 카드 결제내역'처럼 시작하고 가상 기관을 밝힌다. 설명(무엇을·왜)과 서비스 소개는 단추 아래", async () => {
    login("u_han");
    const { html, text } = await page(Home() as Promise<React.ReactElement>);
    inOrder(html, ["1. 카드 결제내역", "2. 보험금 청구·지급 이력", "3. 실손24 진료내역 조회", "세 가지 모두 동의해요", "놓친 보험금 찾기", "무엇을 왜 보나요", 'class="intro"']);
    for (const from of ["가상 마이데이터", "가상 신용정보원", "가상 실손24"]) expect(text).toContain(from);
    // 설명은 그대로 남는다 (접지 않음) — 무엇을 보고 왜 보는지
    expect(text).toContain("최근 3년 동안 병원·약국에서 카드로 낸 돈을 봐요.");
    expect(text).toContain("받은 것을 또 청구하지 않도록 빼기 위해서예요.");
    expect(text).toContain("우체국보험 앱(모의) 안의 청구이음이에요.");
    for (const b of checkboxes(html)) expect(b).not.toMatch(/checked/);
  });
});

describe("ADV-10 목록에 없는 진료 올리기", () => {
  it("사진 찍기·고르기 단추가 제목 바로 아래, '왜 목록에 없을까요'는 단추 아래 '자세히'(접힘)", async () => {
    findGaps(self("u_kim"));
    const { html } = await page(UploadPage() as Promise<React.ReactElement>);
    inOrder(html, ["목록에 없는 진료 올리기", "사진 찍기", "찍어 둔 사진 고르기", "왜 목록에 없을까요"]);
    expect(html).toMatch(/<details[^>]*>\s*<summary[^>]*>[^<]*왜 목록에 없을까요/);
    // 단추 위에는 짧은 안내 한 줄만 — 설명 카드·올리는 순서는 단추 아래
    const above = textOf(html.slice(html.indexOf("목록에 없는 진료 올리기"), html.indexOf("사진 찍기")));
    expect(above.length).toBeLessThan(120);
  });
});

describe("O2 대리청구 안내(가족 화면)", () => {
  it("무기명 대리청구인: 배우자·직계존비속, 보험금은 '보험금을 받는 분(수익자)' 계좌, 2026-07-01 이후 신규 계약, 실손은 확인 필요", async () => {
    login("u_choi");
    const { text } = await page(FamilyPage({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
    expect(text).toContain("보험금은 보험금을 받는 분(수익자) 계좌로 들어가요");
    expect(text).not.toContain("피보험자 본인 계좌");
    expect(text).toContain("실손보험에도 적용되는지는 확인이 필요해요");
  });
});

describe("O3·P5 저장소 스크립트", () => {
  it("check-csp.mjs 는 /me·/print·청구 상세(/claims/[id])·보험사 접수 상세(/insurer/[접수번호])도 연다", () => {
    const src = fs.readFileSync(path.join(ROOT, "scripts/check-csp.mjs"), "utf8");
    for (const p of ['"/me"', '"/print"', "`/claims/${", "`/insurer/${"]) expect(src, p).toContain(p);
  });

  it("rehearse-demo.mjs: 문법이 맞고, BASE 로 떠 있는 서버에 붙으며 429·5xx 를 센다", () => {
    const file = path.join(ROOT, "scripts/rehearse-demo.mjs");
    expect(fs.existsSync(file)).toBe(true);
    execFileSync(process.execPath, ["--check", file]);
    const src = fs.readFileSync(file, "utf8");
    expect(src).toContain("process.env.BASE");
    expect(src).toMatch(/429/);
    expect(src).toMatch(/REAL/);
  });
});
