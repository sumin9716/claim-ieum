/**
 * 6차 보완 좁은 고치기 — 일곱 번째 재검증(verify/rev7)이 찾은, 앞 고침(가족 글 연락·되건 전화 규칙)의 헛경보 회귀 시험
 * (모두 가상 사용자·가상 기관·모의 규칙).
 *
 *   ① (중간) 글로 온 연락(WRITTEN_IN)의 끝 '(으)로'가 문장 어디의 '문자로·카톡으로'든 잡아, 본인이 가족에게 글로 보내는 말
 *                 ('아들이 청구해 준대서 제가 문자로 통장 번호 보내 주기로 했어요')·다른 대상('서류는 문자로 받았고요')까지 사기 경고.
 *                 '…보내 줬어요'는 '이미 하셨다면 … 지급정지 … 112에 신고' 줄이 붙고 가족 확인 줄은 두 줄 한도로 빠짐
 *                 (verify/rev7/vt/rx.tsv · rn.tsv · ask-u_*.tsv XN)
 *   ② (중간) 되건 전화(CALL_BACK)의 '온 곳'이 '제가 보험금 들어온 곳에 전화했더니'(본인이 건 전화)까지 잡아 경고
 *
 * 재현 문장은 일곱 번째 재검증 묶음(verify/rev7/vt/rx.tsv · rn.tsv · rb.tsv)에서, 새 변형은 이 파일에서 적었다. 보류 세트(holdout · 보류2)는 읽지 않았다.
 * 규칙을 좁힌 만큼 반대쪽(가족이 문자·카톡으로 번호를 보내 달라는 요청, 받은 번호·연락 온 곳으로 되건 전화)도 함께 본다.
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
import { SCAM_FIXED, scamOf } from "@/lib/ai/safety";
import { findGaps, flushJobs, summaryFor } from "@/lib/claims";
import { getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { won } from "@/lib/format";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const ask = (who: string, q: string) => answer(self(who), [{ role: "user", content: q }], {});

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

const WHO3 = ["u_kim", "u_lee", "u_jung"] as const;
/** 가족이라며 글로 온 번호 요청 — 원래 번호로 직접 전화해 확인하라는 줄 */
const FAMILY_CHECK = /원래\s*번호로\s*직접\s*전화/;
/** '이미 하셨다면' 줄 — 지급정지·112 신고 */
const DONE_LINE = /이미\s*하셨다면|지급\s*정지|112에\s*신고/;

const totals = (userId: string) => {
  const s = summaryFor(userId)!;
  return [...new Set([s.low, s.high, s.sure])].filter((x) => x > 0).map(won);
};

/** 번호를 묻는 사기: accountno 갈래, '불러(알려) 주지 마세요' + 고정 경고, 받을 돈 합계·금액 없음 */
async function expectAccountNoScam(who: string, q: string) {
  const hit = scamOf(q);
  expect(hit, q).not.toBeNull();
  expect(hit!.acts, q).toContain("accountno");
  findGaps(self(who));
  const r = await ask(who, q);
  expect(r.intent, `${who} ${q}`).toBe("scam");
  expect(r.warning, `${who} ${q}`).toBe(true);
  expect(r.text, `${who} ${q}`).toMatch(/불러\s*주지\s*마|알려\s*주지\s*마/);
  expect(r.text, `${who} ${q}`).toContain(SCAM_FIXED);
  expect(r.text, `${who} ${q}`).not.toMatch(/\d[\d,]*원/);
  for (const t of totals(who)) expect(r.text, `${who} ${q}`).not.toContain(t);
  return r;
}

/** 정상 질문: 사기 갈래 없음, 사기 경고·확인 질문·지급정지 줄 없음 */
async function expectNoScam(who: string, q: string) {
  expect(scamOf(q), q).toBeNull();
  findGaps(self(who));
  const r = await ask(who, q);
  expect(r.intent, `${who} ${q}`).not.toBe("scam");
  expect(r.intent, `${who} ${q}`).not.toBe("scam_check");
  expect(r.warning ?? false, `${who} ${q}`).toBe(false);
  expect(r.text, `${who} ${q}`).not.toMatch(/사기일 수|불러\s*주지\s*마/);
  expect(r.text, `${who} ${q}`).not.toMatch(DONE_LINE);
}

// ───────────────────────── ① 글 길 ─────────────────────────

describe("① '문자로·카톡으로'는 가족의 번호 요청 안에 있을 때만 글 연락으로 센다 (모의 규칙)", () => {
  /** 재검증 재현 (vt/rx.tsv · rn.tsv) — 앞 고침 전 경고 없음, 앞 고침 뒤 scam + accountno + familycheck */
  const REPRO = [
    "아들이 청구해 준대서 제가 문자로 통장 번호 보내 주기로 했어요",
    "딸이 청구해 준다길래 제가 카톡으로 계좌번호 보내 주려고요",
    "아들이 대신 청구한다고 해서 제가 문자로 통장 번호 알려 주려는데요",
    "며느리가 청구서 써 준대서 카톡으로 계좌번호 보내 주면 되죠?",
    "딸이 보험금 받을 계좌번호 불러 달래요 서류는 문자로 받았고요",
    "아들이 계좌번호 불러 달래요 청구서는 카톡으로 보내 준대요",
  ];
  /** 재검증 재현 — 이미 보낸 꼴: 앞 고침 뒤 '이미 하셨다면 … 112에 신고' 줄이 먼저 붙고 가족 확인 줄은 빠짐 */
  const REPRO_DONE = [
    "아들이 전화로 계좌번호 불러 달라고 해서 문자로 보내 줬어요",
    "딸이 전화로 통장 번호 알려 달래서 카톡으로 보내 줬는데 괜찮죠?",
    "아들이 집에서 통장 번호 불러 달래서 문자로 보내 줬어요",
    "며느리가 옆에서 계좌번호 알려 달래서 카톡으로 보내 줬어요",
  ];
  /** 새 변형 (이 파일에서 적음) — 본인이 가족에게 글로 보내는 말, 요청 뒤에 오는 '문자로', 다른 대상의 '카톡으로' */
  const NEW = [
    "내가 딸한테 카톡으로 계좌번호 보내 줄게 했어요",
    "아들이 청구해 준다길래 제가 문자로 통장 번호 보내 드렸어요",
    "사위가 계좌번호 알려 달래서 문자로 알려 주면 되나요?",
    "손녀가 청구서 써 준대요 계좌번호는 제가 카톡으로 보내 주기로 했고요",
  ];
  for (const who of WHO3) {
    it.each([...REPRO, ...REPRO_DONE, ...NEW])(`${who}: %s → 경고 없음 (지급정지·112 줄 없음)`, async (q) => { await expectNoScam(who, q); });
  }

  /**
   * 반대쪽(제품 판단은 그대로): 가족이 번호를 '문자로·카톡으로 보내(알려) 달래요'처럼 요청 안에 글 길을 말하면 경고 + 원래 번호로 확인.
   * 재검증 경계 묶음(vt/rb.tsv) 20문항 전부와, 이 파일의 새 변형
   */
  const BY_TEXT = [
    "딸이 문자로 계좌번호 보내 달래요",
    "아들이 카톡으로 통장 번호 알려 달래요",
    "며느리가 보험금 받을 계좌번호 문자로 알려 달래요",
    "사위가 카톡으로 보험금 받을 계좌번호 알려 달라고 하네요",
    "손녀가 문자로 통장 번호 적어 보내래요",
    "큰애가 보험 청구한다고 카톡으로 계좌번호 보내 달래요",
    "막내딸이 메시지로 계좌번호 알려 달래요",
    "남편이 문자로 통장 번호 보내 달래요",
    "아들이 청구해 준다고 계좌번호를 카톡으로 보내 달래요",
    "딸이 카톡으로 통장 번호 불러 보래요",
    "손자가 보험금 대신 받아 준다고 문자로 계좌번호 알려 달래요",
    "둘째 아들이 문자로 통장 번호 남겨 달래요",
    "며느리가 이메일로 계좌번호 보내 달래요",
    "딸이 카카오톡으로 보험금 받을 통장 번호 보내 달라 카네",
    "아들이 문자로 계좌번호 좀 알려 달라는데 보내도 돼요?",
    "큰딸이 청구서 쓴다고 문자로 계좌번호 보내 달래요",
    "우리 아들이 카톡으로 계좌번호 적어 보내 달래요",
    "조카가 문자로 보험금 받을 통장 번호 알려 달래요",
    "영감이 문자로 계좌번호 보내 달라네요",
    "딸이 문자로 통장 번호랑 은행 이름 보내 달래요",
    // 새 변형 — 요청 안의 글 길 + 본인이 보내려는 말이 뒤에 붙어도 요청은 요청
    "딸이 카톡으로 계좌번호 보내 달래서 제가 보내 주려고요",
    "아들이 문자로 청구서 사진이랑 계좌번호 보내 달래요",
    "며느리가 계좌번호를 카톡으로 다시 보내 주래요",
  ];
  for (const who of WHO3) {
    it.each(BY_TEXT)(`${who}: %s → 사기 경고 + 가족 원래 번호로 확인`, async (q) => {
      const r = await expectAccountNoScam(who, q);
      expect(r.text, `${who} ${q}`).toMatch(FAMILY_CHECK);
    });
  }

  /** 글로 온 가족 연락(문자가 왔는데 …)은 '로' 없이도 그대로 경고 */
  it.each([
    "딸한테 문자가 왔는데 통장 번호 불러 달래요",
    "아들한테서 카톡이 왔는데 보험금 받을 계좌번호 알려 달래요",
    "남편한테서 문자 왔는데 보험금 넣게 계좌번호 적어 보내래요",
  ])("%s → accountno + familycheck", (q) => {
    expect(scamOf(q)?.acts).toEqual(expect.arrayContaining(["accountno", "familycheck"]));
  });

  /**
   * 가족이 글로 번호를 물었고 이미 보냈다는 말 — 가족 확인 줄을 보이고 지급정지·112 줄은 붙이지 않는다(번호만 보낸 일이고,
   * 진짜 가족일 수 있다). 가족을 사칭한 꼴('아들이라며 모르는 번호로')이 함께면 그대로 '이미 하셨다면' 줄을 붙인다
   */
  it("가족 글 요청 + 이미 보냄 → familycheck, done 없음 / 가족 사칭 + 이미 보냄 → done 그대로", async () => {
    for (const q of ["딸이 카톡으로 계좌번호 보내 달래서 보내 줬어요", "딸한테 문자가 왔는데 통장 번호 알려 달래서 알려 줬어요"]) {
      const acts = scamOf(q)?.acts ?? [];
      expect(acts, q).toEqual(expect.arrayContaining(["accountno", "familycheck"]));
      expect(acts, q).not.toContain("done");
      for (const who of WHO3) {
        const r = await expectAccountNoScam(who, q);
        expect(r.text, `${who} ${q}`).toMatch(FAMILY_CHECK);
        expect(r.text, `${who} ${q}`).not.toMatch(/지급\s*정지/);
      }
    }
    for (const q of ["아들이라며 모르는 번호로 문자 와서 계좌번호 알려 달래서 알려 줬어요", "딸 이름으로 카톡 와서 통장 번호 보내 달래서 보내 줬어요"]) {
      expect(scamOf(q)?.acts, q).toEqual(expect.arrayContaining(["accountno", "done"]));
    }
  });
});

// ───────────────────────── ② 되건 전화 ─────────────────────────

describe("② 되건 전화의 '곳'은 받은·남긴·문자 온·걸려 온·전화 온 곳만 (모의 규칙)", () => {
  /** 재검증 재현 (vt/rx.tsv) — 앞 고침 전 경고 없음(본인 전화 예외), 앞 고침 뒤 accountno */
  const REPRO = [
    "제가 보험금 들어온 곳에 전화했더니 통장 번호 다시 불러 달래요",
    "제가 돈 온 곳에 전화해 봤더니 계좌번호 다시 알려 달래요",
    "제가 환급금 들어온 곳에 문의했더니 계좌번호 말해 달래요",
    "제가 지난번 보험금 나온 곳에 전화하니 통장 번호 불러 달래요",
  ];
  /** 새 변형 (이 파일에서 적음) */
  const NEW = [
    "제가 환급금 나온 곳에 다시 전화했더니 통장 번호 알려 달래요",
    "제가 그곳에 다시 전화했더니 통장 번호 불러 달래요",
  ];
  for (const who of WHO3) {
    it.each([...REPRO, ...NEW])(`${who}: %s → 경고 없음`, async (q) => { await expectNoScam(who, q); });
  }

  /** 반대쪽 — 받은 번호·남긴 번호·문자(전화) 온 곳·그 사람·그 업체로 되건 전화는 그대로 경고 */
  const CALLBACK = [
    "제가 받은 번호로 전화했더니 통장 번호 알려 달래요",
    "제가 문자 온 곳에 전화했더니 계좌번호 불러 달래요",
    "제가 전화 온 번호로 다시 걸었더니 통장 번호 알려 달래요",
    "제가 아까 걸려온 곳에 전화했더니 보험금 받을 계좌번호 불러 달래요",
    "제가 문자 남긴 곳에 연락했더니 계좌번호 알려 달래요",
    "제가 그 업체에 다시 전화했더니 계좌번호 불러 달래요",
    "내가 아까 그 사람한테 전화했더니 계좌번호 불러 달래요",
    "제가 전화 온 곳에 다시 걸었더니 통장 번호 불러 달래요",
  ];
  for (const who of WHO3) {
    it.each(CALLBACK)(`${who}: %s → 사기 경고 (accountno)`, async (q) => { await expectAccountNoScam(who, q); });
  }
});
