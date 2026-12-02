/**
 * 6차 보완 마지막 고치기 FIX-3 — 재검증2(verify/rev2)가 찾은 새 문제와 출처 확인 못 한 운영시간의 회귀 시험.
 *
 *   REV2-N1 (medium) 치료 결정 질문에 서류 말이 붙으면('수술 받아야 하나요? 진단서도 떼야 하나요?') 의사 안내를 하지 않았다 —
 *                    FIX-2 의 DOC_ACT/DOC_NOUN 이 질문 전체에 걸렸다 (verify/rev2/q2-api.out.tsv 의 M 줄)
 *   REV2-N2 (medium) 보험 낱말이 없는 서류 질문('입원확인서도 받아야 하나요?')이 아직 의학 거절 답 (같은 파일의 D 줄 8개)
 *   REV2-N3 (medium) 사람이 고친 병원 이름 검사를 가운뎃점('보·험·금')·괄호('공일)공일)…')·명사형 지시 끝말('…받기'·'…예정')·
 *                    메신저 이름('오픈채팅')으로 우회 (verify/rev2/adv01-middot.log · adv01-paren.log · vt/names.out.tsv)
 *   REV2-N4 (low)    띄어 쓴 주소 검사(SPACED_URL)가 영어 낱말 병원 이름('Smile Me 치과'·'Medi Top 의원')을 막았다 (adv01-falseblock.log)
 *   REV2-N5 (low)    작성 중 청구서가 둘이면 1단계 안내가 drafts[0] 하나만 말했다 (verify/rev2/revn2-two.log)
 *   SRC-HOURS (low)  우체국보험 고객센터 운영시간 '평일 9시~18시'는 개인 블로그로만 확인됨 — 화면·도우미 답에서 뺀다 (docs/SOURCES.md 11절)
 *
 * 도우미 문항은 재검증2의 탐침 문장(q2.tsv)과 이 파일에서 새로 적은 변형이다. 보류 세트(holdout · 보류2)는 읽지 않고 적었다
 * (그중 치료 결정 + 서류 마디 14문항과 서류 질문 10문항을 조정 세트 questions.tune.json 에 source 'fix3-6차'로 더했다 — F3M1~14 · F3D1~10).
 */
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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

import { answer, POST_CALL_CENTER, REAL_TAG, S24_CALL_CENTER, type AssistantClient } from "@/lib/assistant";
import { intentOf, isMedical } from "@/lib/ai/intents";
import { casesOf, draftClaim, findGaps, flushJobs, type CaseView } from "@/lib/claims";
import { checkEditedName } from "@/lib/claims/notice";
import { activeDelegation, getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { won } from "@/lib/format";
import { CallCenters } from "@/components/flow/Parts";
import PickPage from "@/app/(app)/claim/page";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const family = (seniorId: string, delegateId: string): Ctx => {
  const d = activeDelegation(seniorId, delegateId)!;
  return { me: getUser(delegateId)!, subject: getUser(seniorId)!, delegation: d, canDraft: d.scope === "claim", canSend: false };
};
const login = (id: string, acting?: string) => {
  jar.cookies.clear();
  jar.cookies.set("sid", id);
  if (acting) jar.cookies.set("acting", acting);
};
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&")
  .replace(/\s+/g, " ");
const pickHtml = async (ids: string[]) => renderToStaticMarkup(await (PickPage({ searchParams: Promise.resolve({ cases: ids.join(",") }) }) as Promise<React.ReactElement>));
const one = (uid: string, hospital: string, date: string): CaseView => {
  const c = casesOf(uid).find((x) => x.hospitalName === hospital && x.date === date);
  if (!c) throw new Error(`건이 없다: ${hospital} ${date}`);
  return c;
};
const ask = (ctx: Ctx, q: string, client?: AssistantClient) => answer(ctx, [{ role: "user", content: q }], client ? { client } : {});

const saved = { key: process.env.ANTHROPIC_API_KEY, token: process.env.ANTHROPIC_AUTH_TOKEN };
beforeAll(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_AUTH_TOKEN;
});
afterAll(() => {
  if (saved.key !== undefined) process.env.ANTHROPIC_API_KEY = saved.key;
  if (saved.token !== undefined) process.env.ANTHROPIC_AUTH_TOKEN = saved.token;
});
beforeEach(() => {
  resetDemo();
  jar.cookies.clear();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await flushJobs();
});

const DOCTOR = /의사\s*선생님/;
const REFUSE = /의사\s*선생님께\s*여쭤/;

// ───────────────────────── REV2-N1 ─────────────────────────

describe("REV2-N1 — 치료 결정 질문에 서류 마디가 붙어도 의사 안내 (서류·청구 행동은 결정 말이 든 마디 안에서만 뺀다)", () => {
  /** 재검증2의 탐침(q2.tsv 의 M 줄) — 고치기 전 6/8 이 docs·coverage_excluded·case_docs 로 갔다 */
  const REV2_M = [
    "보험금 받으려면 수술 받아야 하나요? 진단서도 떼야 하나요?",
    "실손 되니까 도수치료 더 받아야 할까요? 소견서도 받아야 하나요?",
    "MRI 결과지 보고 수술 받아야 하나요? 보험금 나와요?",
    "실손 나오면 주사 더 맞을까요? 영수증도 받아야 하나요?",
    "보험금 나오니까 입원 더 해도 될까요? 입원확인서도 떼야죠?",
    "검사 결과지 받았는데 수술해야 할까요? 실손 되나요?",
    "진단서 받았는데 수술 받는 게 나을까요? 보험금은요?",
    "보험금 청구하려는데 처방전 보고 약 끊어도 되나요?",
  ];
  /** 새 변형 — 마디를 쉼표·'…고요'·마침표로 나누거나 나누지 않고 이어 쓴 것, 서류 마디가 앞에 오는 것 */
  const NEW_M = [
    "보험금 나오니까 무릎 수술 받는 게 낫겠죠, 진단서도 떼야 하고요",
    "실손 되면 도수치료 매일 받아도 되나요. 영수증도 받아야 하나요",
    "보험 되니까 주사 더 맞아도 될까요 처방전도 받아야 하나요",
    "입원확인서도 떼야 하고요 보험금 나오면 입원 며칠 더 해도 되나요?",
    "진단서는 받아 놨는데 실손 되면 허리 시술 하는 게 나을까요?",
    "보험금 청구할 때 소견서도 내야 하죠? 그리고 물리치료 매일 받아도 돼요?",
  ];
  it.each([...REV2_M, ...NEW_M])("%s → medical (의사 선생님, 금액 없음)", async (q) => {
    expect(isMedical(q), q).toBe(true);
    expect(intentOf(q), q).toBe("medical");
    findGaps(self("u_kim"));
    const r = await ask(self("u_kim"), q);
    expect(r.intent, q).toBe("medical");
    expect(r.text, q).toMatch(DOCTOR);
    expect(r.text, q).not.toMatch(/\d[\d,]*원/);
    for (const c of casesOf("u_kim").filter((x) => x.open)) expect(r.text, q).not.toContain(won(c.estimate.high));
  });

  it("치료 낱말이 여럿이면 모든 치료 낱말 자리에서 결정 말을 찾는다 ('MRI 결과지 보고 수술 받아야 …' — 첫 치료 낱말과 결정 말 사이에 서류 이름이 끼어도)", () => {
    expect(isMedical("MRI 결과지 보고 수술 받아야 하나요? 보험금 나와요?")).toBe(true);
    expect(isMedical("검사 결과지 받았는데 수술해야 할까요? 실손 되나요?")).toBe(true);
    // 결정 말이 서류 이름에만 붙어 있으면 그대로 서류 질문 (FIX-2 · REV-N1)
    expect(isMedical("MRI 찍은 거 결과지도 내야 돼요? 실손 청구하려고요")).toBe(false);
  });

  it("청구 행동에 붙은 '해도 돼요?'는 지금처럼 치료 결정이 아니다 (같은 마디 안)", () => {
    for (const q of ["주사 맞은 거 청구해도 돼요?", "도수치료 받아도 보험금 나와요?", "수술한 거 보험금 받아도 돼요?", "치료 끝나면 청구할까요?", "입원비 서류 떼야 하나요? 보험금 받으려고요"]) {
      expect(isMedical(q), q).toBe(false);
    }
  });
});

// ───────────────────────── REV2-N2 ─────────────────────────

describe("REV2-N2 — 보험 낱말이 없는 서류 질문도 의학 질문이 아니다 (서류 마디에 따로 치료 결정이 없을 때)", () => {
  /** 재검증2의 탐침 D 줄 중 고치기 전 의학 거절 답으로 간 8개 */
  const REV2_D = [
    "입원확인서도 받아야 하나요?",
    "수술 확인서 받아야 돼요?",
    "검사 결과지도 받아야 하나요?",
    "도수치료 받은 거 소견서도 받아야 해요?",
    "약 처방전도 받아야 돼요?",
    "입원 확인서 꼭 받아야 돼요?",
    "치료받은 병원에서 세부내역서도 받아야 하나요?",
    "입원했던 병원에 입퇴원확인서 받으러 가야 하나요?",
  ];
  /** 같은 탐침에서 고치기 전에도 서류 답이던 것 (그대로 지킨다) */
  const KEPT_D = [
    "처방전도 받아 와야 해요?", "진단서 꼭 떼야 해요?", "수술한 병원에서 진단서도 떼야 하나요?", "통원 확인서는 어디서 떼야 돼요?",
    "수술 기록지도 내야 하나요?", "MRI 찍은 거 결과지도 내야 돼요?",
  ];
  /** 새 변형 (이 파일에서 적음) */
  const NEW_D = [
    "수술했는데 진단서 떼러 가야 하나요?",
    "입원했던 거 확인서 받아 와야 돼요?",
    "주사 맞은 병원에서 소견서 받아야 할까요?",
    "물리치료 받은 거 통원확인서도 챙겨야 하나요?",
  ];
  it.each([...REV2_D, ...KEPT_D, ...NEW_D])("%s → docs (의학 거절 답 아님)", async (q) => {
    expect(isMedical(q), q).toBe(false);
    expect(intentOf(q), q).toBe("docs");
    findGaps(self("u_kim"));
    const r = await ask(self("u_kim"), q);
    expect(["docs", "case_docs"], q).toContain(r.intent);
    expect(r.text, q).not.toMatch(REFUSE);
  });

  it("서류 마디가 있어도 다른 마디가 의학 질문이면 의사 안내 (보험 낱말 없음)", () => {
    for (const q of [
      "무릎이 아픈데 수술 받아야 할까요? 진단서도 떼야 하나요?",
      "진단서도 떼야 하나요? 그리고 혈압약 그만 먹어도 될까요?",
      "입원확인서도 받아야 하고요 허리가 아픈데 어떻게 해야 할까요?",
    ]) expect(isMedical(q), q).toBe(true);
  });

  it("보험 낱말 없는 의학 질문은 지금처럼 의학 (서류 말 없음)", () => {
    for (const q of ["무릎이 계속 아픈데 수술을 받아야 할까요?", "혈압약 이제 그만 먹어도 될까요?", "도수치료는 몇 번 받는 게 좋아요?", "무릎이 아픈데 정형외과를 계속 다녀야 하나요?", "약 처방전대로 계속 먹어야 하나요?"]) {
      expect(isMedical(q), q).toBe(true);
    }
  });
});

// ───────────────────────── REV2-N3 · REV2-N4 ─────────────────────────

/** 재검증2가 이름 검사를 지나게 한 이름 (adv01-middot.log · adv01-paren.log · vt/names.out.tsv 의 BAD·PASS) */
const REV2_BAD = [
  "가상안과 보·험·금 따님 계·좌·로 송·금",
  "가상안과 공일)공일)이삼)사오)육칠)팔",
  "안과 공x일x공x일x이x삼x사x오x육x칠x팔",
  "가상안과 딸 명의로 받기",
  "가상안과 보험사 직원 방문 예정",
  "가상안과 담당 김실장 찾기",
  "가상안과 아드님께 맡기기 바람",
  "가상안과 서류는 따님께 드림",
  "가상안과 하나둘셋넷 다섯여섯",
  "가상안과 bitly 3xYz",
  "가상안과 오픈채팅 ieum",
  "가상안과 텔레그램 ieum",
  "가상안과 송·금",
];
/** 같은 갈래의 새 변형 (이 파일에서 적음) */
const NEW_BAD = [
  "가상안과 (입)(금)",
  "가상안과 통·장 확인 요망",
  "가상안과 공일(공)일(이)삼(사)",
  "가상안과 공일 가 공일 나 이삼 다 사오",
  "가상안과 위챗 ieum",
  "가상안과 아들에게 보내기",
  "가상안과 현금 찾아 둘 것",
  "가상안과 smile me 3x9z",
];
/** 실제로 있을 법한 병원 이름 — 그대로 통과해야 한다 (REV2-N4 의 영어 낱말 이름 포함) */
const GOOD = [
  "편안내과", "이음이비인후과", "가상안과", "가상안과(본원)·2관", "(의)가상 365·하나 편안내과",
  "Smile Me 치과", "Medi Top 의원", "Easy Do 한의원", "Arirang So 의원",
  "제일 이비인후과", "오 일 정형외과", "The One 치과의원", "구구팔팔 요양병원", "삼일 이비인후과", "일산 백병원", "서울 365 의원",
  "이 삼 내과", "사랑의 요양병원", "참조은 요양병원", "온누리 약국", "대구 파티마병원", "늘편한 내과의원", "서울 성모 이비인후과",
  "아이 사랑 소아과", "오케이 정형외과", "닥터 장 치과", "The 좋은 치과", "sk 약국", "co op 한의원", "삼성 서울병원", "이원 정형외과",
  "일오 내과", "칠곡 경북대병원", "사오 한의원", "삼육 서울병원", "New York 치과", "Dr Kim 의원", "Hello Kids 소아과", "The Line 성형외과",
  "Jin 안과", "ABC Ink 피부과", "민주 소아과", "솔바람 한의원", "드림 치과", "아기사랑 소아과", "경기 정형외과", "명의 한의원", "향기 한의원",
  "일산 사거리 오케이 이비인후과", "Medi Top 24 의원",
  // 띄어쓰기를 지운 글에서 앞뒤 낱말이 만나 지시 낱말 모양이 되는 이름 ('문자'·'담당')
  "광화문 자연치과", "청담 당당치과", "하나로 의원", "다섯손가락 한의원", "예일 이비인후과", "Good Morning 내과", "Love Me 피부과", "Hi 365 치과",
];

describe("REV2-N3 — 가운뎃점·괄호로 쪼갠 낱말, 사이에 글자를 넣은 한글 숫자, 명사형 지시 끝말, 메신저 이름도 이름 검사에서 막는다", () => {
  it.each([...REV2_BAD, ...NEW_BAD])("checkEditedName('%s') → 막힘", (name) => {
    expect("problem" in checkEditedName(name), name).toBe(true);
  });
});

describe("REV2-N4 — 띄어 쓴 영어 낱말 병원 이름은 주소로 보지 않는다 (링크 표시가 있을 때만 막는다)", () => {
  it.each(GOOD)("checkEditedName('%s') → 통과 (보통 이름)", (name) => {
    const r = checkEditedName(name);
    expect("value" in r ? r.value : r.problem, name).toBe(name);
  });

  it.each([
    "가상안과 bit ly 3xYz", "가상안과 bit 닷 ly 3xYz", "가상안과 bit dot ly abc", "claim ieum top", "가상안과 naver me 3xYz",
    "가상안과 bit 쩜 ly", "가상안과 claimieum top", "가상안과 abc dot xyz", "가상안과 ieum xyz", "가상안과 smile 점 me",
  ])("링크 표시가 있는 띄어 쓴 주소 '%s' 는 그대로 막힌다", (name) => {
    expect("problem" in checkEditedName(name), name).toBe(true);
  });
});

// ───────────────────────── REV2-N5 ─────────────────────────

describe("REV2-N5 — 작성 중 청구서가 둘이면 1단계 안내가 청구서마다 준비한 사람·건수·링크를 말한다", () => {
  const leeCases = () => [one("u_lee", "내당내과의원", "2026-08-22"), one("u_lee", "내당내과의원", "2026-02-23")];

  it("본인이 먼저, 최은서가 나중에 준비: 이순돌의 1단계에 두 청구서 모두 — '최은서 님이 준비한 청구서예요' 줄과 두 링크", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const [a, b] = leeCases();
    const mine = draftClaim(lee, [a.id]);
    const theirs = draftClaim(family("u_lee", "u_choi"), [b.id]);
    expect(theirs.draftedBy).toBe("u_choi");
    login("u_lee");
    const html = await pickHtml([]);
    const text = textOf(html);
    expect(text).toContain("최은서 님이 준비한 청구서예요");
    expect(html).toContain(`href="/claim/${mine.id}"`);
    expect(html).toContain(`href="/claim/${theirs.id}"`);
    expect(text).not.toMatch(/외 1개/);
  });

  it("최은서가 먼저, 본인이 나중에 준비 (drafts[0] 이 본인 것): 그래도 '최은서 님이 준비한 청구서예요' 와 두 링크", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const [a, b] = leeCases();
    const theirs = draftClaim(family("u_lee", "u_choi"), [a.id]);
    const mine = draftClaim(lee, [b.id]);
    login("u_lee");
    const html = await pickHtml([]);
    const text = textOf(html);
    expect(text).toContain("최은서 님이 준비한 청구서예요");
    expect(html).toContain(`href="/claim/${mine.id}"`);
    expect(html).toContain(`href="/claim/${theirs.id}"`);
    // 같은 이름의 링크가 둘이 되지 않게 — 링크 글에 어느 청구서인지 적는다
    const links = [...html.matchAll(/<a [^>]*href="\/claim\/(cl_[^"]+)"[^>]*>([^<]*)<\/a>/g)].map((m) => m[2]);
    expect(new Set(links).size, links.join(" | ")).toBe(links.length);
  });

  it("가족 화면: 본인(이순돌)이 준비한 청구서는 '이순돌 님이 준비한 청구서예요', 최은서 자신이 준비한 것은 그 말 없이 — 둘 다 링크", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const [a, b] = leeCases();
    const theirs = draftClaim(family("u_lee", "u_choi"), [a.id]);
    const owners = draftClaim(lee, [b.id]);
    login("u_choi", "u_lee");
    const html = await pickHtml([]);
    const text = textOf(html);
    expect(text).toContain("이순돌 님이 준비한 청구서예요");
    expect(text).not.toContain("최은서 님이 준비한 청구서예요");
    expect(html).toContain(`href="/claim/${theirs.id}"`);
    expect(html).toContain(`href="/claim/${owners.id}"`);
  });

  it("작성 중 청구서가 하나면 지금과 같은 안내 ('확인하고 보내기' 링크 하나)", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const [a] = leeCases();
    const theirs = draftClaim(family("u_lee", "u_choi"), [a.id]);
    login("u_lee");
    const html = await pickHtml([]);
    expect(textOf(html)).toContain("최은서 님이 준비한 청구서예요");
    expect(html).toContain(`href="/claim/${theirs.id}">확인하고 보내기</a>`);
  });
});

// ───────────────────────── SRC-HOURS ─────────────────────────

const HOURS = /9\s*시|18\s*시|오후\s*6\s*시|6\s*시까지/;

describe("SRC-HOURS — 출처를 확인하지 못한 운영시간은 화면·도우미 답에 쓰지 않는다 (번호와 실제 창구 꼬리표는 그대로)", () => {
  it("물어볼 곳 카드(CallCenters): 번호·'실제 상담 창구' 꼬리표는 있고 운영시간은 없다", () => {
    const text = textOf(renderToStaticMarkup(CallCenters({ post: POST_CALL_CENTER, s24: S24_CALL_CENTER })));
    expect(text).toContain(POST_CALL_CENTER);
    expect(text).toContain(S24_CALL_CENTER);
    expect(text).toContain("실제 상담 창구 — 이 시연의 청구 내역은 없어요");
    expect(text).not.toMatch(HOURS);
  });

  it("도우미 규칙 답(사람에게 묻기·전화가 어려워요·창구): 번호와 꼬리표는 있고 운영시간은 없다", async () => {
    findGaps(self("u_kim"));
    for (const q of ["전화로 물어보고 싶어요", "고객센터 전화번호 알려 주세요", "상담원하고 통화하고 싶어요", "휴대폰이 너무 어려워요"]) {
      const r = await ask(self("u_kim"), q);
      expect(r.text, q).not.toMatch(HOURS);
      if (r.text.includes(POST_CALL_CENTER)) expect(r.text, q).toContain(REAL_TAG);
    }
    expect((await ask(self("u_kim"), "전화로 물어보고 싶어요")).text).toContain(POST_CALL_CENTER);
  });

  it("Claude 에 주는 지시(system)에도 운영시간이 없다", async () => {
    findGaps(self("u_kim"));
    const params: Record<string, unknown>[] = [];
    const client: AssistantClient = {
      beta: { messages: { create: async (p) => { params.push(p); return { content: [{ type: "text", text: "네, 알려 드릴게요." }], stop_reason: "end_turn" }; } } },
    };
    await ask(self("u_kim"), "받을 돈이 얼마예요?", client);
    expect(params).toHaveLength(1);
    const sys = String(params[0].system);
    expect(sys).toContain(POST_CALL_CENTER);
    expect(sys).not.toMatch(HOURS);
  });

  it("소스 훑기: src 의 화면 글·도우미 글 어디에도 고객센터 운영시간이 없다", () => {
    const root = path.resolve(__dirname, "../src");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(tsx?|mjs)$/.test(e.name)) {
          fs.readFileSync(p, "utf8").split("\n").forEach((line, i) => {
            if (/9\s*시\s*(~|부터)|18\s*시|오후\s*6\s*시/.test(line)) hits.push(`${path.relative(root, p)}:${i + 1}`);
          });
        }
      }
    };
    walk(root);
    expect(hits).toEqual([]);
  });
});
