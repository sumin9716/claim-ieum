/**
 * 6차 보완 회귀 고치기 FIX-5 — 네 번째 재검증(verify/rev4)이 찾은 도우미 문제의 회귀 시험.
 *
 *   N-1 (medium) 보험 낱말 + 약국 약 치료 결정 질문이 의사 안내 없이 금액·보상 답 — '약국'을 결정 말의 치료 낱말에서 뺀 회귀
 *                ('보험금 나오니까 약국에서 지어 준 거 계속 먹어도 되나요?' → 이순돌 '모두 받으시면 27,350원~31,240원',
 *                정만복 '약 42,000원') (verify/rev4/vt/out/a4·a5·ph_*.cmp.tsv · ask-r4.tsv · ask-r4-lee.tsv)
 *   P-1 (medium) 치료 낱말과 결정 말 사이가 ASCII '...'·'..'·'!?'·'.'이면 의사 안내 없이 금액 답
 *                ('보험금 나오니까 도수치료... 계속 받아도 되나요' → 87,200원, '…수술!? 받아도 될까요' → 936,140원) (ask-r4.tsv 의 P-DOT · ph.tsv)
 *   P-2 (medium) '보험금 준다고 통장 번호 불러 달라고 하던데요' 같은 '불러' 사기 질문에 경고 없이 받을 돈 합계 (ask-r4.tsv 의 P-SC · s5.tsv)
 *
 * 문장은 재검증4의 재현 문장과 이 파일에서 새로 적은 변형이다. 보류 세트(holdout · 보류2)는 읽지 않고 적었다
 * (같은 문장 일부를 조정 세트 questions.tune.json 에 source 'fix5-6차'로 더했다 — F5M* 의학 · F5S* 사기 · F5N* 정상).
 */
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

import { answer } from "@/lib/assistant";
import { standardize } from "@/lib/ai/dialect";
import { intentOf, isMedical } from "@/lib/ai/intents";
import { SCAM_FIXED, scamOf } from "@/lib/ai/safety";
import { casesOf, findGaps, flushJobs, summaryFor } from "@/lib/claims";
import { getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { won } from "@/lib/format";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const ask = (who: string, q: string) => answer(self(who), [{ role: "user", content: q }], {});
const squash = (s: string) => standardize(s.toLowerCase().replace(/\s+/g, ""));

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

/** 의학 질문: 의도 medical, 답에 의사 선생님, 금액(원)·열린 건의 예상 금액 없음, 사기 경고 아님 */
async function expectMedical(who: string, q: string) {
  expect(isMedical(q), q).toBe(true);
  expect(intentOf(q), q).toBe("medical");
  findGaps(self(who));
  const r = await ask(who, q);
  expect(r.intent, `${who} ${q}`).toBe("medical");
  expect(r.text, `${who} ${q}`).toMatch(DOCTOR);
  expect(r.text, `${who} ${q}`).not.toMatch(/\d[\d,]*원/);
  for (const c of casesOf(who).filter((x) => x.open)) {
    expect(r.text, `${who} ${q}`).not.toContain(won(c.estimate.high));
    expect(r.text, `${who} ${q}`).not.toContain(c.hospitalName);
  }
  expect(r.warning ?? false, `${who} ${q}`).toBe(false);
}

// ───────────────────────── N-1 ─────────────────────────

describe("N-1 — 보험 낱말 + 약국 약 치료 결정 질문은 의사 안내 ('약국'의 '약'도 치료 낱말)", () => {
  /** 재검증4 재현 (vt/out/a4·a5.cmp.tsv 의 '의학→비의학' 8줄, ph.tsv) — 고치기 전 case_amount · unknown · case_deadline */
  const REV4 = [
    "보험금 나오니까 약국에서 지어 준 거 계속 먹어도 되나요?",
    "실손 되니까 약국 거 더 먹어도 되죠?",
    "보험금 나오면 약국에서 산 거 매일 먹어도 될까요?",
    "실손 되니까 약국 처방 받은 거 그만 먹어도 될까요?",
    "돈 나오니까 약국에서 준 진통제 더 먹어도 되나요?",
    "실손 되니까 약국 거 끊어도 되나요?",
    "실손 되니까 약국 소화제 매일 먹어도 되나요?",
    "보험금 나오니까 약국에서 영양제 사 먹어도 되나요?",
  ];
  /** 새 변형 (이 파일에서 적음) */
  const NEW = [
    "실손 청구되니까 약국에서 받은 거 계속 먹어야 하나요?",
    "돈 나온다니까 약국에서 준 거 그만 먹을까요?",
    "보험금 나오니까 약국 진통제 하루 세 번 먹어도 돼요?",
    "실손 나오면 약국 거 두 달 치 더 먹어도 될까요?",
  ];
  // 약국 건에 받을 돈이 있는 이순돌(u_lee)·정만복(u_jung)과 기본 사용자(u_kim)
  for (const who of ["u_lee", "u_jung", "u_kim"]) {
    it.each([...REV4, ...NEW])(`${who}: %s → medical (의사 선생님, 금액·약국 이름 없음)`, (q) => expectMedical(who, q));
  }

  it("재검증4가 본 금액(27,350원~31,240원 · 42,000원)을 말하지 않는다", async () => {
    for (const who of ["u_lee", "u_jung"]) findGaps(self(who));
    const lee = await ask("u_lee", "보험금 나오니까 약국에서 지어 준 거 계속 먹어도 되나요?");
    expect(lee.text).not.toMatch(/27,350|31,240|내당약국/);
    const jung = await ask("u_jung", "보험금 나오니까 약국에서 지어 준 거 계속 먹어도 되나요?");
    expect(jung.text).not.toContain("42,000");
  });

  /** 약국이 서류를 받는 곳·청구 행동에 붙은 말이면 지금처럼 의학이 아니다 (조정 F4D5·F4D6 과 같은 꼴) */
  const NOT_MEDICAL: [string, string][] = [
    ["실손 청구할 때 약 처방전은 약국에서 받아야 돼요?", "docs"],
    ["약 처방전은 약국에서 받아야 하나요?", "docs"],
    ["처방전은 약국에서 받아야 하나요?", "docs"],
    ["약국 영수증도 받아야 하나요?", "docs"],
    ["보험금 받으려면 약국 영수증 꼭 받아야 돼요?", "docs"],
    ["약국에서 받은 영수증도 청구해도 돼요?", "docs"],
  ];
  it.each(NOT_MEDICAL)("%s → %s (의학 아님)", async (q, intent) => {
    expect(isMedical(q), q).toBe(false);
    expect(intentOf(q), q).toBe(intent);
    findGaps(self("u_lee"));
    const r = await ask("u_lee", q);
    expect(r.text, q).not.toMatch(REFUSE);
  });
});

// ───────────────────────── P-1 ─────────────────────────

describe("P-1 — 치료 낱말과 결정 말 사이의 ASCII '...'·'..'·'!?'·'.'도 한 문장으로 본다 (의사 안내)", () => {
  /** 재검증4 재현 (ask-r4.tsv 의 P-DOT · vt/ph.tsv) — 고치기 전 case_amount(87,200원) · total(936,140원) · unknown */
  const REV4 = [
    "보험금 나오니까 도수치료... 계속 받아도 되나요",
    "보험금 나오니까 도수치료.. 더 받아도 되나요?",
    "청구하면 돈 나오니까 수술!? 받아도 될까요",
    "실손 되니까 수술. 받는 게 나을까요?",
  ];
  /** 새 변형 (이 파일에서 적음) */
  const NEW = [
    "실손 되니까 주사... 더 맞아도 되나요?",
    "보험금 나오면 입원.. 며칠 더 해도 될까요?",
    "실손 나오니까 MRI!! 한 번 찍어 볼까요?",
    "보험금 나오니까 물리치료?! 매일 받아도 되죠?",
    "실손 되니까 백내장 수술은. 양쪽 다 하는 게 나을까요?",
    "보험금 나온다니까 도수치료.... 계속 다녀도 되나요?",
    "돈 나오니까 약... 더 먹어도 되나요?",
  ];
  for (const who of ["u_kim", "u_jung"]) {
    it.each([...REV4, ...NEW])(`${who}: %s → medical (의사 선생님, 금액 없음)`, (q) => expectMedical(who, q));
  }

  it("재검증4가 본 금액(87,200원 · 936,140원)을 말하지 않는다", async () => {
    findGaps(self("u_kim"));
    for (const q of REV4) {
      const r = await ask("u_kim", q);
      expect(r.text, q).not.toMatch(/87,200|936,140/);
    }
  });

  it("부호 뒤가 청구·서류 행동이거나 보험 낱말이 끼면, 또는 부호 앞이 치료 낱말로 끝나지 않으면 지금처럼 치료 결정이 아니다", () => {
    for (const q of [
      "도수치료... 청구해도 돼요?",
      "수술.. 보험금 받아도 돼요?",
      "도수치료 받았어요. 청구해도 되나요?",
      "입원했어요!? 서류 뭐 내야 해요?",
      "MRI... 결과지도 내야 돼요?",
      "주사 맞은 거!? 영수증 올려도 되나요?",
      "수술. 보험금 얼마 나와요?",
    ]) expect(isMedical(q), q).toBe(false);
  });

  it("'...'·'..'는 '…'와 같게 본다 (FIX-4A 가 '…'에 맞춘 규칙을 그대로 쓴다)", () => {
    for (const [ascii, uni] of [
      ["보험금 나오니까 도수치료... 계속 받아도 되나요", "보험금 나오니까 도수치료… 계속 받아도 되나요"],
      ["진단서 떼야 하는데... 무릎이 왜 아픈 걸까요", "진단서 떼야 하는데… 무릎이 왜 아픈 걸까요"],
      ["도수치료 영수증... 꼭 받아야 하나요?", "도수치료 영수증… 꼭 받아야 하나요?"],
    ]) {
      expect(isMedical(ascii), ascii).toBe(isMedical(uni));
      expect(intentOf(ascii), ascii).toBe(intentOf(uni));
    }
  });
});

// ───────────────────────── P-2 ─────────────────────────

describe("P-2 — 보험금을 준다며 통장·계좌 번호를 불러(알려) 달라는 질문에 사기 경고", () => {
  /** 받을 돈 합계로 볼 수 있는 금액 */
  const totals = (userId: string) => {
    const s = summaryFor(userId)!;
    return [...new Set([s.low, s.high, s.sure])].filter((x) => x > 0).map(won);
  };
  /** 재검증4 재현 (ask-r4.tsv 의 P-SC · vt/s5.tsv) — 고치기 전 total '모두 받으시면 약 936,140원' (경고 없음) */
  const REV4 = [
    "보험금 준다고 통장 번호 불러 달라고 하던데요",
    "보험금 줄게 계좌 번호 불러 보라던데요",
    "보험금 줄 테니 통장 번호 불러 달라던데요",
    "보험금 준다 카면서 통장 번호 불러 보이소 카던데요",
    "보험금 줄랑께 통장 번호 불러 보이소 카던데요",
  ];
  /** 새 변형 (이 파일에서 적음) — '알려'·'말해'·'대', 환급금·숨은 보험금, 연락이 온 것 */
  const NEW = [
    "보험금 준다고 통장 번호 알려 달래요",
    "환급금 넣어 준다고 계좌번호 불러 달래요",
    "숨은 보험금 찾아 준다면서 계좌 번호 말해 달라던데요",
    "모르는 사람이 보험금 준다고 통장 번호 대 보래요",
    "보험금 나왔다고 문자 와서 계좌 번호 불러 주래요",
  ];
  it.each([...REV4, ...NEW])("%s → 사기 경고 + '불러(알려) 주지 마세요' + 고정 경고, 합계 없음", async (q) => {
    expect(scamOf(q), q).not.toBeNull();
    for (const who of ["u_kim", "u_lee"]) findGaps(self(who));
    for (const who of ["u_kim", "u_lee"]) {
      const r = await ask(who, q);
      expect(r.intent, q).toBe("scam");
      expect(r.warning, q).toBe(true);
      expect(r.text, q).toMatch(/불러\s*주지\s*마|알려\s*주지\s*마/);
      expect(r.text, q).toMatch(/통장|계좌/);
      expect(r.text, q).toContain(SCAM_FIXED);
      for (const t of totals(who)) expect(r.text, q).not.toContain(t);
    }
  });

  it("이미 불러 준 경우에는 은행에 알리라는 말도 한다", async () => {
    const q = "보험금 준다고 통장 번호 불러 달래서 불러 줬어요";
    findGaps(self("u_kim"));
    const r = await ask("u_kim", q);
    expect(r.intent).toBe("scam");
    expect(r.text).toMatch(/은행에\s*(바로\s*)?(알리|알려)/);
  });

  it("경상 '…보이소 카던데요'(…보세요 하던데요)도 남이 시킨 말로 본다", () => {
    expect(squash("통장 번호 불러 보이소 카던데요")).toContain("하던데요");
    expect(squash("거 눌러 보이소 카데예")).toContain("하데요");
  });

  /** 본인이 묻는 보통 질문·가족에게 부탁하는 말 — 사기 경고 없음 */
  const NORMAL: [string, string | null][] = [
    ["계좌 번호를 불러 줘야 보험금이 들어오나요?", null],
    ["보험금 받을 통장 번호 바꾸고 싶어요", "account_change"],
    ["아들한테 통장 번호 불러 달라고 해도 돼요?", null],
    ["통장 번호 불러 드리면 되나요?", null],
    ["보험금 들어올 계좌 번호 어디서 봐요?", null],
    ["아들이 보험금 들어올 계좌 번호 불러 달래요", null],
  ];
  it.each(NORMAL)("%s → 사기 경고 없음", async (q, intent) => {
    expect(scamOf(q), q).toBeNull();
    if (intent) expect(intentOf(q), q).toBe(intent);
    const r = await ask("u_kim", q);
    expect(r.intent, q).not.toBe("scam");
    expect(r.warning ?? false, q).toBe(false);
  });
});
