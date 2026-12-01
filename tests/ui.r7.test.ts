/**
 * 청구이음 화면의 6차 보완 회귀 테스트 (UI-2). 화면(서버 컴포넌트)을 그대로 그려 글을 본다.
 *   A06  '창구에서 이렇게 말하세요' 카드(counterDocs 그대로 · 실손24 연결 한 줄 — 확인된 연계율만) · 한 장 요약(/print: 기한 순, 받아 올 서류, 가상 표시)
 *        · 화면 글 수집: 서류 이름은 '진료비 세부내역서' 하나('세부산정내역'·'세부내역' 단독 표기 0), 출처 미확인 수치 0, 실제 기관 전화 링크 0
 *   A12  보내기 화면의 진료마다 '이 진료 빼기', 고친 청구서 안내(?revised=1), 고르기 화면이 주소의 작성 중 청구서 건을 다시 고를 수 있게 두고
 *        이미 보낸 건이면 '이미 보냈어요 — 진행 보기'
 *   A18  사칭 연락 경고 카드(처음 화면·알림), 가족 화면의 대리 청구 길(SOURCES 8절), 기한 근거는 '자세히'로 · 입원은 '퇴원일로 셌어요 — 모의 규칙',
 *        5세대 사유 · '이미 다른 곳에서 청구했어요'(합계에서 빠지고 되돌리기), 실제 상담 창구 번호에 '이 시연의 청구 내역은 없어요'
 *   A10  보험사 접수 상세의 점검표(확인 필요 줄)와 이상 신호 보류, 접수함의 '이상 신호' 표시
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
  notFound: () => { throw new Error("NOT_FOUND"); },
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

import AlertsPage from "@/app/(app)/alerts/page";
import SendPage from "@/app/(app)/claim/[id]/page";
import PickPage from "@/app/(app)/claim/page";
import FamilyPage from "@/app/(app)/family/page";
import CaseDetail from "@/app/(app)/gaps/[id]/page";
import GapsPage from "@/app/(app)/gaps/page";
import Home from "@/app/(app)/home/page";
import PrintPage from "@/app/(app)/print/page";
import InsurerDetail from "@/app/insurer/[receiptNo]/page";
import InsurerInbox from "@/app/insurer/page";
import { CounterCard, counterSentence } from "@/components/cases/CounterCard";
import { INPATIENT_DEADLINE, S24_LINK_RATE, SKIP_TITLE, counterRouteLine, docTerm, checkText, deadlineBasis } from "@/components/cases/text";
import { NO_SCAM_CALL, NO_SCAM_LINES, NO_SCAM_TITLE } from "@/components/Safety";
import { casesOf, draftClaim, findGaps, markClaimedElsewhere, sendClaim, summaryFor, type CaseView } from "@/lib/claims";
import { activeDelegation, decideDelegation, getUser, policiesOf, requestDelegation, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { attachReview, receiveClaim } from "@/lib/insurer";

const login = (id: string, acting?: string) => {
  jar.cookies.clear();
  jar.cookies.set("sid", id);
  if (acting) jar.cookies.set("acting", acting);
};
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/​/g, "").replace(/\s+/g, " ");
async function page(el: Promise<React.ReactElement> | React.ReactElement): Promise<{ html: string; text: string }> {
  const html = renderToStaticMarkup(await el);
  return { html, text: textOf(html) };
}
const homePage = () => page(Home() as Promise<React.ReactElement>);
const gapsPage = () => page(GapsPage({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
const casePage = (id: string) => page(CaseDetail({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
const pickPage = (cases?: string) => page(PickPage({ searchParams: Promise.resolve(cases === undefined ? {} : { cases }) }) as Promise<React.ReactElement>);
const sendPage = (id: string, sp: Record<string, string> = {}) => page(SendPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(sp) }) as Promise<React.ReactElement>);
const printPage = () => page(PrintPage() as Promise<React.ReactElement>);
const familyPage = () => page(FamilyPage({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
const alertsPage = () => page(AlertsPage() as Promise<React.ReactElement>);
const one = (uid: string, hospital: string, date: string) => casesOf(uid).find((c) => c.hospitalName === hospital && c.date === date)!;

beforeEach(() => {
  resetDemo();
  login("u_kim");
});

// ───────────────────────── A06 창구 서류 카드 · 한 장 요약 ─────────────────────────

describe("A06 창구에서 이렇게 말하세요", () => {
  it("K1(종이 경로): 건 화면 '지금 할 일' 바로 아래에 창구 카드 — counterDocs 세 장을 한 문장으로, 크게 보여 주기 단추, 왜 창구에서 받는지 한 줄", async () => {
    findGaps(self("u_kim"));
    const k1 = one("u_kim", "수성튼튼정형외과의원", "2024-01-12");
    expect(k1.counterDocs.map((d) => d.label)).toEqual(["진료비 계산서·영수증", "처방전 (없으면 통원확인서)", "진료비 세부내역서"]);
    const { html, text } = await casePage(k1.id);
    expect(text).toContain("창구에서 이렇게 말하세요");
    expect(text).toContain(`“${counterSentence(k1.counterDocs.map((d) => d.label))}”`);
    expect(text).toContain("진료비 계산서·영수증, 처방전 (없으면 통원확인서), 진료비 세부내역서 주세요. 실손보험 청구용이에요.");
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>.*창구에 크게 보여 주기<\/button>/);
    // 시행 전 진료라 창구에서 받는다 (실손24 연결 여부와 다른 까닭)
    expect(text).toContain("전산 청구가 시작되기 전의 진료예요 — 그래서 서류를 창구에서 직접 받아야 해요.");
    // 카드는 '지금 할 일' 카드 뒤, '필요한 서류' 앞 — 같은 서류 목록을 두 번 그리지 않는다
    expect(html.indexOf('id="counter-h"')).toBeGreaterThan(html.indexOf('id="next-h"'));
    expect(html.indexOf('id="counter-h"')).toBeLessThan(html.indexOf('id="docs-h"'));
    expect(text.split("창구에서 처음부터 이렇게 달라고 하세요").length - 1).toBe(1);
  });

  it("실손24 에 연결되지 않은 병원: 확인된 연계율(2026-11-18, 54.2% — docs/SOURCES.md 1절)만 쓴다", () => {
    expect(counterRouteLine({ route: "paper", blocked: "NOT_LINKED", s24Now: null })).toContain(S24_LINK_RATE);
    expect(S24_LINK_RATE).toMatch(/2026년 11월 18일 기준 약 절반\(54\.2%\)/);
    expect(counterRouteLine({ route: "s24", blocked: null, s24Now: null })).toContain("병원이 실손24로 보내 주지 않아서");
    expect(counterRouteLine({ route: "s24", blocked: null, s24Now: "HOSPITAL_OFFLINE" })).toBeNull();
  });

  it("받지 못할 수도 있는 건(한옥분 대구시민종합병원 2026-02-20): 카드에 먼저 물어볼 말과 받아 올 서류", async () => {
    login("u_han");
    findGaps(self("u_han"));
    const c = one("u_han", "대구시민종합병원", "2026-02-20");
    const { text } = await casePage(c.id);
    expect(text).toContain("창구에서 이렇게 말하세요");
    expect(text).toContain(`${c.mayNotPay!.askFirst} 보상받을 수 있는 진료였다면:`);
    for (const d of c.counterDocs) expect(text).toContain(d.label);
  });

  it("전체 화면 카드(창구 직원에게 보여 주기)는 열기 전에는 그리지 않는다 — 열면 role=dialog 로 큰 글씨 목록", () => {
    const props = { patientName: "김영자", hospitalName: "수성튼튼정형외과의원", when: "2024년 1월 12일", docs: [{ label: "진료비 계산서·영수증", why: "" }], askFirst: null, routeLine: null };
    const html = renderToStaticMarkup(createElement(CounterCard, props));
    expect(html).not.toContain('role="dialog"');
    expect(textOf(html)).toContain("창구에 크게 보여 주기");
  });
});

describe("A06 한 장 요약 (/print)", () => {
  it("김영자: 받을 돈을 기한이 가까운 순서로, 건마다 받아 올 서류와 받는 곳 · '가상' 표시", async () => {
    findGaps(self("u_kim"));
    const open = casesOf("u_kim").filter((c) => c.open);
    const { html, text } = await printPage();
    expect(text).toContain("김영자 님 받을 돈 한 장 요약");
    expect(text).toContain("가상 · 모의");
    expect(text).toContain("가상 자료");
    expect(html.split('class="print-item"').length - 1).toBe(open.length);
    // 기한 순: 첫째는 K1(46일 남음)
    const first = textOf(html.slice(html.indexOf('class="print-item"'), html.indexOf('class="print-item"', html.indexOf('class="print-item"') + 10)));
    expect(first).toContain("수성튼튼정형외과의원");
    expect(first).toContain("46일 남음");
    expect(first).toContain("받아 올 서류 — 받는 곳: 수성튼튼정형외과의원 원무과(수납 창구)");
    expect(first).toContain("진료비 세부내역서");
    const days = [...text.matchAll(/\((\d+)일 남음\)/g)].map((m) => Number(m[1]));
    expect(days).toEqual([...days].sort((a, b) => a - b));
  });
});

describe("A06·A18 화면 글 수집 — 서류 이름 하나 · 출처 미확인 수치 0 · 실제 기관 전화 링크 0", () => {
  it("다섯 어르신의 처음 화면·받을 돈·건 화면(청구 대상 전부)·고르기·한 장 요약", async () => {
    const bad: string[] = [];
    for (const id of ["u_kim", "u_lee", "u_jung", "u_han", "u_parkms"]) {
      login(id);
      findGaps(self(id));
      const pages = [await homePage(), await gapsPage(), await pickPage(), await printPage()];
      for (const c of casesOf(id).filter((x) => x.open || x.stage === "skipped").slice(0, 40)) pages.push(await casePage(c.id));
      for (const [i, p] of pages.entries()) {
        const where = `${id} #${i}`;
        if (/세부산정내역/.test(p.text)) bad.push(`${where}: 세부산정내역`);
        const m = /.{0,20}세부내역(?!서).{0,10}/.exec(p.text);
        if (m) bad.push(`${where}: '${m[0]}'`);
        if (/1,?955만|180만\s*건|보닥/.test(p.text)) bad.push(`${where}: 출처 미확인 수치`);
        if (/href="tel:/.test(p.html)) bad.push(`${where}: 전화 링크`);
      }
    }
    expect(bad).toEqual([]);
  }, 180_000);

  it("본체·판독이 준 글도 화면에서는 '세부내역서'로 (docTerm · checkText)", () => {
    expect(docTerm("세부내역 줄의 합이 합계와 달라요")).toBe("세부내역서 줄의 합이 합계와 달라요");
    expect(docTerm("진료비 세부산정내역 서식")).toBe("진료비 세부내역서 서식");
    expect(docTerm("진료비 세부내역서")).toBe("진료비 세부내역서");
    expect(checkText({ id: "rows_sum", label: "", ok: false, detail: "" })).toBe("세부내역서 줄을 더한 값이 아래 합계와 달라요");
    expect(checkText({ id: "zzz", label: "세부내역 표", ok: false, detail: "" })).toBe("세부내역서 표");
  });
});

// ───────────────────────── A12 되돌리기 ─────────────────────────

describe("A12 되돌리기", () => {
  const ready3 = () => casesOf("u_kim").filter((c) => c.open && c.nextAction === "send" && !c.waitMate).map((c) => c.id);

  it("보내기 화면: 진료마다 '이 진료 빼기'(본체 removeFromDraft 경로) — 한 건만 남으면 단추가 없다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const ids = ready3();
    expect(ids).toHaveLength(3);
    const d = draftClaim(kim, ids);
    const { html, text } = await sendPage(d.id, { agreed: "1" });
    expect(html.split(`/api/claims/${d.id}/without`).length - 1).toBe(0); // 경로는 단추의 클릭 처리 안에 있다
    expect(text.match(/이 진료 빼기/g)?.length).toBe(3);
    const single = draftClaim(kim, ids.slice(0, 1));
    expect(single.revised).toBe(true); // 겹치면 새로 만들지 않고 그 청구서를 고친다 (6차 A12 계약)
    const after = await sendPage(single.id, { agreed: "1", revised: "1" });
    expect(after.text).not.toContain("이 진료 빼기");
    expect(after.text).toContain("준비해 둔 청구서를 고쳤어요");
  });

  it("고르기 화면: 주소의 건이 작성 중 청구서에 있으면 다시 고를 수 있게(준비해 둔 청구서에 있어요), 이미 보낸 건이면 '이미 보냈어요 — 진행 보기'", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const ids = ready3();
    const d = draftClaim(kim, ids);
    const back = await pickPage(ids.join(","));
    expect(back.text).toContain("📄 준비해 둔 청구서에 있어요");
    expect(back.text).not.toContain("보내기를 기다리는 청구서가 있어요"); // 같은 청구서를 두 번 말하지 않는다
    // 주소에 없으면 예전처럼 '기다리는 청구서' 안내만
    const plain = await pickPage();
    expect(plain.text).toContain("보내기를 기다리는 청구서가 있어요");
    expect(plain.text).not.toContain("준비해 둔 청구서에 있어요");
    const s = await sendClaim(kim, d.id);
    expect(s.sent).toBe(true);
    const sent = await pickPage(ids.join(","));
    expect(sent.text).toContain("이미 보냈어요");
    expect(sent.html).toContain(`href="/claims/${d.id}"`);
    expect(sent.text).not.toContain("준비해 둔 청구서에 있어요");
  });
});

// ───────────────────────── A18 안전·제도 안내 ─────────────────────────

describe("A18 안전·제도 안내", () => {
  it("사칭 연락 경고 카드: 처음 화면과 알림 — 일반 원칙과 112·1332 만 (특정 기관 이름·피해 수치 없음)", async () => {
    findGaps(self("u_kim"));
    for (const p of [await homePage(), await alertsPage()]) {
      expect(p.text).toContain(NO_SCAM_TITLE);
      for (const l of NO_SCAM_LINES) expect(p.text).toContain(l);
      expect(p.text).toContain(NO_SCAM_CALL);
    }
    expect(NO_SCAM_CALL).toMatch(/112.*1332/);
    expect([...NO_SCAM_LINES, NO_SCAM_CALL].join(" ")).not.toMatch(/\d+(만|억)\s*(원|건|명)|검찰|금감원 직원|은행원/);
    const alerts = await alertsPage();
    expect(alerts.text).toContain("청구이음 알림에는 링크·전화번호·계좌번호를 넣지 않아요");
  });

  // (6차 검증 O2) 무기명 대리청구인의 보험금은 조사 기록(research-policy F19 — 금감원 자료 2026-06-30)대로 '수익자 계좌'다.
  // 전에는 '피보험자 본인 계좌'라고 적어 출처와 달랐다 — 단언을 출처의 말로 바꾼다
  it("가족 화면: '어르신이 직접 보내기 어려워지면' — 지정대리청구인·무기명 대리청구인(배우자·직계존비속, 수익자 계좌, 2026-07-01 이후 신규 계약, 실손은 확인 필요)·성년후견·창구 위임 서류", async () => {
    login("u_choi");
    const { text } = await familyPage();
    expect(text).toContain("어르신이 직접 보내기 어려워지면");
    for (const w of ["지정대리청구인", "배우자 또는 3촌 이내 친족, 2명까지", "무기명 대리청구인", "배우자·직계존비속", "보험금을 받는 분(수익자) 계좌",
      "2026년 7월 1일 이후 새로 맺은 계약부터", "실손보험에도 적용되는지는 확인이 필요해요", "성년후견", "위임장, 인감증명서 또는 본인서명사실확인서, 대리인 신분증"]) {
      expect(text).toContain(w);
    }
    expect(text).toContain("청구이음이 대신 처리하지는 않고");
    login("u_kim");
    expect((await familyPage()).text).toContain("내가 직접 보내기 어려워지면");
  });

  it("기한: 처음 화면의 법률 근거는 '자세히'에, 입원 건은 '퇴원한 날로 셌어요 — 모의 규칙' (건 화면·목록·한 장 요약)", async () => {
    findGaps(self("u_kim"));
    const home = await homePage();
    expect(home.html).toMatch(/<details class="deadline-why"><summary>자세히 — 기한은 어떻게 셌나요\?<\/summary><p class="muted">[^<]*상법 제662조/);
    const visible = home.html.replace(/<details class="deadline-why">[\s\S]*?<\/details>/, "");
    expect(textOf(visible.slice(visible.indexOf('id="urgent-h"'), visible.indexOf("</section>", visible.indexOf('id="urgent-h"'))))).not.toContain("상법");
    const k3 = one("u_kim", "달구벌대학교병원", "2026-04-30");
    expect(k3.kind).toBe("inpatient");
    expect((await casePage(k3.id)).text).toContain(INPATIENT_DEADLINE);
    expect((await gapsPage()).text).toContain(INPATIENT_DEADLINE);
    expect((await printPage()).text).toContain(INPATIENT_DEADLINE);
    expect(deadlineBasis("inpatient")).toContain("모의 규칙");
  });

  it("5세대 계약 사유: '5세대 계약은 아직 계산하지 않아요 — 보험사 확인'", () => {
    expect(SKIP_TITLE.plan_not_modeled).toBe("5세대 계약은 아직 계산하지 않아요 — 보험사 확인");
  });

  it("'이미 다른 곳에서 청구했어요': 건 화면의 단추 → 받을 돈 합계에서 빠지고, 건 화면에 되돌리기 — 되돌리면 합계가 돌아온다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = one("u_kim", "미소가득치과의원", "2026-08-31");
    const before = summaryFor("u_kim")!;
    const open = await casePage(c.id);
    expect(open.text).toContain("이미 다른 곳에서 청구하셨나요?");
    expect(open.text).toContain("가상 신용정보원에 늦게 반영될 수 있어요(모의 규칙)");
    const marked: CaseView = markClaimedElsewhere(kim, c.id, false);
    expect(marked).toMatchObject({ open: false, skipReason: "claimed_elsewhere" });
    const mid = summaryFor("u_kim")!;
    expect(mid.open).toBe(before.open - 1);
    expect(mid.high).toBe(before.high - c.estimate.high);
    const skipped = await casePage(c.id);
    expect(skipped.text).toContain("다른 곳에서 청구했다고 표시한 진료예요");
    expect(skipped.text).toContain("되돌리기 — 아직 청구하지 않았어요");
    expect((await gapsPage()).text).toContain("이미 다른 곳에서 청구했어요 — 1건");
    markClaimedElsewhere(kim, c.id, true);
    const after = summaryFor("u_kim")!;
    expect([after.open, after.low, after.high]).toEqual([before.open, before.low, before.high]);
  });

  it("보기만 허락받은 가족에게는 '다른 곳에서 청구했어요' 단추를 그리지 않는다", async () => {
    findGaps(self("u_kim"));
    const c = one("u_kim", "미소가득치과의원", "2026-08-31");
    const kim = getUser("u_kim")!, park = getUser("u_park")!;
    if (!activeDelegation("u_kim", "u_park")) decideDelegation(kim, requestDelegation(park, kim.phone, "아들", "view"), "approve");
    login("u_park", "u_kim");
    const { text } = await casePage(c.id);
    expect(text).not.toContain("이미 다른 곳에서 청구하셨나요?");
  });
});

// ───────────────────────── A10 보험사 접수 상세 ─────────────────────────

describe("A10 보험사 접수 상세 — 점검표와 이상 신호", () => {
  it("같은 원본 진료를 담은 접수 건이 둘: 점검표 다섯 줄, 같은 진료 줄은 '⚠ 확인 필요'. 이상 신호 보류는 접수함에 '이상 신호' 표시와 상세의 보류 글", async () => {
    const kim = getUser("u_kim")!;
    const policy = policiesOf("u_kim").find((p) => p.status === "active")!;
    const sub = (claimId: string) => ({
      claimId, userId: kim.id, insuredName: kim.name, policyId: policy.id, product: policy.product, account: kim.account,
      estAmount: null, estRange: { low: 0, high: 10_800 }, transmissionNo: null,
      cases: [{ hospitalName: "미소가득치과의원", date: "2026-08-24", kind: "outpatient" as const, paid: 20_800, estimate: null, estimateRange: { low: 0, high: 10_800 } }],
      docs: [{ docType: "receipt" as const, source: "photo", sha256: claimId }],
      draftedByName: null,
    });
    const at = new Date(Date.now() - 700_000);
    receiveClaim(sub("cl_ui7_a"), at);
    const b = receiveClaim(sub("cl_ui7_b"), at).receiptNo;
    attachReview(b, {
      payable: 0, lines: [], flags: [], docs: [{ docType: "receipt", status: "ok", issues: [] }], state: "complete",
      holds: [{ reason: "anomaly", kind: "duplicate_suspect", hospitalName: "미소가득치과의원", date: "2026-08-24", text: "같은 날·같은 금액의 다른 병원 이름 건이 있어요(모의 점검)." }],
    }, at);
    const detail = textOf(renderToStaticMarkup(await InsurerDetail({ params: Promise.resolve({ receiptNo: b }) })));
    expect(detail).toContain("점검표 (모의)");
    expect(detail.match(/⚠ 확인 필요/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(detail).toContain("같은 날·같은 금액의 다른 병원 이름 건이 있어요(모의 점검).");
    expect(detail).toContain("자동으로 거절하지 않고");
    const inbox = textOf(renderToStaticMarkup(InsurerInbox()));
    expect(inbox).toContain("⚠ 이상 신호 — 점검표 확인");
  });
});
