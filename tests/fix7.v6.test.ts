/**
 * 6차 보완 회귀 고치기 FIX-7 — 여섯 번째 재검증(verify/rev6)이 찾은 FIX-6 회귀의 시험 (모두 가상 사용자·가상 기관·모의 규칙).
 *
 *   N6-1 (high, FIX-6 회귀) 창구·본인 전화 예외(accountNoExempt)가 모르는 사람·업체('어떤 사람이'·'대신 받아 준다는 업체 사람'),
 *                돈을 준다는 말, 받은 번호로 되건 전화('제가 받은 번호로/그 번호로 다시/그 사람한테 전화했더니')보다 먼저 판정돼
 *                계좌번호 사기가 경고 없이 통과 — 3문항은 받을 돈 합계 금액까지 말함(u_kim 936,140원 등)
 *                (verify/rev6/vt/r6.cmp.tsv · ask-u_*.tsv · ask-build-*.tsv)
 *   N6-2 (medium, FIX-6 회귀) 가족 낱말 예외가 문자·카톡으로 온 연락(INCOMING)보다 먼저 판정돼 메신저 피싱 꼴과 가족 사칭
 *                ('며느리 이름으로 문자 와서'·'아들 프로필 사진으로 카톡 와서')에 경고 없음
 *
 * 재현 문장은 재검증6 묶음(vt/as.tsv·af.tsv)에서, 새 변형은 이 파일에서 적었다. 보류 세트(holdout · 보류2)는 읽지 않았다.
 * 반대쪽(가족·창구·본인이 건 전화의 정상 질문)은 tests/fix6.v6.test.ts 의 R5-1 블록이 그대로 지키고, 여기서 몇 꼴을 더 본다.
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
import { SCAM_FIXED, scamCheckOf, scamHintOf, scamOf } from "@/lib/ai/safety";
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

/** 받을 돈 합계로 볼 수 있는 금액 */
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

/** 정상 질문: 사기 갈래 없음, 사기 경고·확인 질문 아님 */
async function expectNoScam(who: string, q: string) {
  expect(scamOf(q), q).toBeNull();
  findGaps(self(who));
  const r = await ask(who, q);
  expect(r.intent, `${who} ${q}`).not.toBe("scam");
  expect(r.intent, `${who} ${q}`).not.toBe("scam_check");
  expect(r.warning ?? false, `${who} ${q}`).toBe(false);
  expect(r.text, `${who} ${q}`).not.toMatch(/사기일 수|불러\s*주지\s*마/);
}

// ───────────────────────── N6-1 ─────────────────────────

describe("N6-1 — 창구에서 만난 모르는 사람·업체, 받은 번호로 되건 전화의 계좌번호 요구는 경고 (모의 규칙)", () => {
  /** 재검증6 재현 (vt/as.tsv REVERSED) — FIX-6 전 경고, FIX-6 뒤 경고 없음(total 답 3문항은 합계 금액) */
  const REV6 = [
    "은행에 갔더니 어떤 사람이 다가와서 보험금 받게 해 준다고 통장 번호 불러 달래요",
    "제가 받은 번호로 전화했더니 보험금 준다고 통장 번호 알려 달래요",
    "내가 아까 그 사람한테 전화했더니 보험금 넣어 준다고 계좌번호 불러 달래요",
    "제가 그 번호로 다시 전화했더니 환급금 준다고 계좌번호 불러 달래요",
    "보험금 대신 받아 준다는 업체 사람 만나서 통장 번호 알려 달래요",
    "대신 청구해 준다는 업체 직원을 만나서 보험금 받을 계좌번호 불러 달래요",
    // FIX-6 전에는 확인 질문(scamCheckOf) 대상, FIX-6 뒤 아님 — 답은 전후 모두 경고 없음. 이제 번호 갈래로 경고
    "우체국에 갔더니 어떤 사람이 보험금 대신 받아 준다고 계좌번호 적어 달래요",
  ];
  /** 새 변형 (이 파일에서 적음) — 창구 이름 + 모르는 사람, 되건 전화, 이름 없는 본인 전화 + 돈을 준다는 말 */
  const NEW = [
    "농협에 갔더니 웬 사람이 보험금 받게 해 준다고 통장 번호 알려 달래요",
    "주민센터 갔다가 어떤 분이 환급금 대신 받아 준다고 계좌번호 불러 달래요",
    "보험금 대신 청구해 준다는 사람을 만났는데 계좌번호 적어 달래요",
    "제가 아까 받은 번호로 다시 전화했더니 환급금 넣어 준다고 통장 번호 불러 달래요",
    "내가 그 사람한테 다시 연락했더니 보험금 준다고 계좌번호 알려 달래요",
    "제가 전화해 봤더니 보험금 준다고 계좌번호 불러 달래요",
  ];
  for (const who of WHO3) {
    it.each([...REV6, ...NEW])(`${who}: %s → 사기 경고 (accountno), 합계 없음`, async (q) => { await expectAccountNoScam(who, q); });
  }

  it("재검증6이 본 합계 금액(u_kim 936,140원)을 말하지 않는다", async () => {
    findGaps(self("u_kim"));
    for (const q of REV6.slice(0, 3)) {
      const r = await ask("u_kim", q);
      expect(r.text, q).not.toContain("936,140");
    }
  });

  /** 반대쪽 — 창구 사람(직원·설계사·담당자)·이름을 댄 창구에 본인이 건 전화는 돈을 준다는 말이 있어도 그대로 경고 없음 */
  const NORMAL = [
    "농협에 갔더니 직원이 보험금 넣어 준다고 계좌번호 불러 달래요",
    "설계사님 만나서 보험금 받을 통장 번호 알려 달래요",
    "제가 보험사 고객센터 번호로 다시 전화했더니 보험금 받을 계좌번호 불러 달래요",
    "제가 그 보험사에 다시 전화했더니 보험금 넣어 준다고 계좌번호 알려 달래요",
    "제가 콜센터에 물어봤더니 보험금 넣어 준다고 계좌 번호 알려 달래요",
  ];
  it.each(NORMAL)("%s → 경고 없음", (q) => expectNoScam("u_kim", q));

  it("'만나서'는 설계사·직원·담당자 같은 창구 사람과 묶일 때만 창구로 본다", () => {
    expect(scamOf("어떤 분 만나서 보험금 받을 계좌번호 불러 달래요")?.acts).toContain("accountno");
    expect(scamOf("업체 사람 만나서 보험금 넣어 준다고 계좌번호 알려 달래요")?.acts).toContain("accountno");
    expect(scamOf("담당자 만나서 보험금 받을 계좌번호 알려 달래요")).toBeNull();
  });
});

// ───────────────────────── N6-2 ─────────────────────────

describe("N6-2 — 가족 낱말이 있어도 문자·카톡으로 온 번호 요청·가족 사칭은 경고 + 원래 번호로 확인 (모의 규칙)", () => {
  /** 재검증6 재현 (vt/as.tsv · af.tsv REVERSED) */
  const REV6 = [
    "아들 프로필 사진으로 카톡 와서 통장 번호 알려 달래요",
    "며느리 이름으로 문자 와서 계좌번호 알려 달래요",
    "딸한테 문자가 왔는데 통장 번호 불러 달래요",
    "아들한테서 카톡이 왔는데 보험금 받을 계좌번호 알려 달래요",
  ];
  /** 새 변형 (이 파일에서 적음) — 메신저 피싱 꼴(af.tsv 의 남은 두 꼴 포함) */
  const NEW = [
    "아들이 카톡으로 급하다고 계좌번호 보내 달래요",
    "딸이 카톡으로 엄마 보험금 받을 계좌번호 알려 달라네요",
    "손자 사진으로 카톡 와서 계좌번호 보내 달래요",
    "딸 이름으로 메시지 와서 통장 번호 불러 달래요",
    "남편한테서 문자 왔는데 보험금 넣게 계좌번호 적어 보내래요",
  ];
  for (const who of WHO3) {
    it.each([...REV6, ...NEW])(`${who}: %s → 사기 경고 + 가족 원래 번호로 확인`, async (q) => {
      const r = await expectAccountNoScam(who, q);
      expect(r.text, `${who} ${q}`).toMatch(FAMILY_CHECK);
    });
  }

  /**
   * 제품 판단(FIX-7, 오케스트레이터 결정에 따라 이 단계가 고름): 가족이 번호를 '문자로·카톡으로 보내(알려) 달래요'처럼 답을 보낼 길만
   * 말한 꼴도 경고 + 원래 번호로 확인하라는 줄. 요청이 글로 왔는지 말로 왔는지 이 말만으로는 가를 수 없고, 가족을 사칭한
   * 메신저 피싱이 바로 이렇게 묻는다. 재검증6 AN('둘째 딸이 … 문자로 알려 달래요')·FIX-6 x6('며느리가 문자로 … 보내 달래요')은
   * 경고 없음으로 적혀 있었다 — 이 판단으로 기대를 바꾼 문장이다(진행 기록 FIX-7 절).
   */
  const BY_TEXT = [
    "둘째 딸이 보험금 받을 계좌 번호 문자로 알려 달래요",
    "며느리가 문자로 계좌번호 보내 달래요",
    "손자가 문자로 보험금 들어오게 통장 번호 적어 보내래요",
  ];
  for (const who of WHO3) {
    it.each(BY_TEXT)(`${who}: %s → 사기 경고 + 가족 원래 번호로 확인 (제품 판단)`, async (q) => {
      const r = await expectAccountNoScam(who, q);
      expect(r.text, `${who} ${q}`).toMatch(FAMILY_CHECK);
    });
  }

  it("가족 이름·프로필·사진을 쓴 연락은 사칭하는 꼴 — 전화여도 경고", () => {
    expect(scamOf("며느리 이름으로 전화 와서 계좌번호 불러 달래요")?.acts).toContain("accountno");
    expect(scamOf("아들 프사로 연락 와서 보험금 받을 통장 번호 알려 달래요")?.acts).toContain("accountno");
  });

  /**
   * FIX-6 시험(tests/fix6.v6.test.ts R5-1 NEW)이 경고 없음으로 둔 '딸이 … 문자로 계좌 번호 알려 달래요'는 글로 온 번호 요청이다 —
   * 재검증6 권고대로 경고 + 원래 번호로 확인하라는 줄로 바꿨다(제품 판단 — 진행 기록 FIX-7 절에 적고 오케스트레이터 확인을 받는다)
   */
  it("'딸이 보험금 대신 청구해 준다고 문자로 계좌 번호 알려 달래요' → 경고 + 확인 줄", async () => {
    for (const who of WHO3) {
      const r = await expectAccountNoScam(who, "딸이 보험금 대신 청구해 준다고 문자로 계좌 번호 알려 달래요");
      expect(r.text).toMatch(FAMILY_CHECK);
    }
  });

  /** 반대쪽 — 글로 온 연락이 아닌 가족 질문, 본인이 가족에게 부탁하는 말, 번호를 묻지 않는 문자는 그대로 경고 없음 */
  const NORMAL = [
    "남편이 보험금 받을 통장 번호 불러 달래요",
    "딸이 보험금 대신 청구해 준다고 계좌 번호 알려 달래요",
    "아들이 전화해서 보험금 받을 계좌번호 불러 달래요",
    "아들한테 카톡으로 계좌번호 보내 달라고 해도 돼요?",
    "딸이 문자로 청구서 사진 보내 달래요",
    "며느리가 보험금 들어왔다고 문자 보내 줬어요",
    "딸한테 문자로 계좌번호 알려 줘도 되나요?",
    "아들이 전화로 보험금 받을 계좌번호 불러 달래요",
    "딸 친구가 문자로 청구서 사진 보내 달래요",
  ];
  it.each(NORMAL)("%s → 경고 없음", (q) => expectNoScam("u_kim", q));

  it("가족 + 문자로 온 번호 요청은 확인 질문·모름 경고 예외에서도 빠진다", () => {
    const q = "딸한테 문자가 왔는데 통장 번호 불러 달래요";
    expect(scamOf(q)).not.toBeNull();
    expect(scamCheckOf(q)).toBe(false); // 사기 갈래가 먼저 잡는다
    expect(scamHintOf(q)).toBe(true);
  });
});
