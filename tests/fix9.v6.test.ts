/**
 * 6차 보완 좁은 고치기 — 남은 사기 구멍 시험 (모두 가상 사용자·가상 기관·모의 규칙).
 *
 *   A (중간) 약국·한의원·병원 대기실 같은 창구 장소에서 만난 모르는 사람('어떤 여자가'·'어떤 아주머니가'·'처음 보는 아저씨가')이
 *            보험금을 찾아(받아) 준다며 계좌번호를 묻는 꼴이 창구 장소라는 이유로 경고 없이 통과하고, 일부는 받을 돈 합계까지 말했다
 *            ('한의원 대기실에서 어떤 여자가 …' → u_kim 936,140원). '어떤 할머니·할아버지가 …'는 가족 낱말로 읽혀 통과했다.
 *   B (낮음) 가족이 메신저·텔레그램·라인·위챗·채팅으로 번호를 달라는 꼴, '며느리가 보낸 문자에 …', '딸 사진 걸린 카톡에서 …'는
 *            '문자로'와 달리 경고하지 않았다.
 *   C (낮음) '제가 보험금 보내 준 곳에 전화했더니 …'('보내 준'이 돈을 준다는 말로 읽힘)와 '내가 … 연락했더니'(본인이 건 연락)에 헛경보.
 *            함께: 한의원·병원 창구 직원이 그 자리에서 묻는 번호('한의원 원무과 직원이 …')와 '우리 집 양반이 …'(남편)의 헛경보.
 *
 * 재현 문장은 일곱 번째 재검증 묶음(verify/rev7/vt/rs.tsv · rf.tsv)과 앞 탐침(verify/fix8/vt/x8.tsv · rev7 rx.tsv)에서, 새 변형은 이 파일에서 적었다.
 * 보류 세트(holdout · 보류2)는 읽지 않았다. 반대쪽(창구 직원·가족(할머니·할아버지)이 묻는 말, 본인이 메신저로 보내는 말, '온라인으로',
 * 이름 없는 상대의 돈 제안·받은 번호로 건 연락)도 함께 본다.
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
import { SCAM_FIXED, scamCheckOf, scamOf } from "@/lib/ai/safety";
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

/** 정상 질문: 사기 갈래·확인 질문 없음, 사기 경고·지급정지 줄 없음, 제 갈래(intent)로 답함 */
async function expectNoScam(who: string, q: string, intent: string) {
  expect(scamOf(q), q).toBeNull();
  expect(scamCheckOf(q), q).toBe(false);
  findGaps(self(who));
  const r = await ask(who, q);
  expect(r.intent, `${who} ${q}`).toBe(intent);
  expect(r.warning ?? false, `${who} ${q}`).toBe(false);
  expect(r.text, `${who} ${q}`).not.toMatch(/사기일 수|불러\s*주지\s*마/);
  expect(r.text, `${who} ${q}`).not.toMatch(DONE_LINE);
}

// ───────────────────────── A 창구 장소의 모르는 사람 ─────────────────────────

describe("A 창구 장소에서 만난 모르는 사람의 번호 요구는 경고(금액 없이), '어떤 할머니·할아버지'는 가족이 아니다 (모의 규칙)", () => {
  /** 재검증 재현 (verify/rev7/vt/rs.tsv) — 고치기 전 경고 없음(한의원은 합계 금액, 약국은 사례 금액, 할머니·할아버지는 가족 답) */
  const REPRO = [
    "약국 앞에서 어떤 아주머니가 숨은 보험금 찾아 준다고 계좌번호 알려 달래요",
    "한의원 대기실에서 어떤 여자가 보험금 찾아 준다고 계좌번호 불러 달래요",
    "버스 정류장에서 어떤 할머니가 보험금 받는 법 안다면서 계좌번호 알려 달래요",
    "어떤 할아버지가 보험금 대신 받아 준다며 계좌 번호 가르쳐 달래요",
  ];
  /** 새 변형 (이 파일에서 적음) — 고치기 전 모두 경고 없음 */
  const NEW = [
    "약국에서 처음 보는 아저씨가 보험금 찾아 준다고 계좌번호 알려 달래요",
    "한의원에서 모르는 할머니가 보험금 대신 받아 준다며 통장 번호 알려 달래요",
    "약국에서 웬 아줌마가 보험금 찾아 준다고 통장 번호 말해 달래요",
    "치과에서 어떤 할아버지가 보험금 찾아 준다고 계좌번호 불러 달래요",
    "약국 앞 벤치에서 어떤 아가씨가 보험금 찾아 준다며 통장 번호 가르쳐 달래요",
    "약국에서 모르는 여자가 숨은 보험금 있다며 계좌번호 적어 달래요",
    "보건소 앞에서 처음 보는 할머니가 보험금 대신 받아 준다며 계좌번호 알려 달래요",
    "한의원 대기실에서 어떤 할아버지가 보험금 대신 타 준다고 통장 번호 불러 달래요",
    "동네 의원 앞에서 낯선 여자가 숨은 환급금 찾아 준다고 계좌번호 불러 달래요",
    "어떤 여자가 병원비 보험금 찾아 준다고 계좌번호 알려 달래요",
    "처음 보는 할아버지가 보험금 대신 받아 준다고 통장 번호 불러 달래요",
  ];
  /** 고치기 전에도 확인 질문으로만 경고하던 꼴 — 이제 번호 갈래(accountno)로 */
  const WAS_CHECK = [
    "병원 대기실에서 어떤 남자가 보험금 대신 받아 준다며 통장 번호 불러 달래요",
    "원무과 앞에서 어떤 사람이 보험금 대신 청구해 준다고 계좌번호 알려 달래요",
    "병원 원무과 앞에서 웬 할머니가 보험금 받게 해 준다며 계좌번호 불러 달래요",
  ];
  for (const who of WHO3) {
    it.each([...REPRO, ...NEW, ...WAS_CHECK])(`${who}: %s → accountno 경고, 금액·합계 없음, 가족 확인 줄 없음`, async (q) => {
      const r = await expectAccountNoScam(who, q);
      expect(scamOf(q)!.acts, q).not.toContain("familycheck");
      expect(r.text, `${who} ${q}`).not.toMatch(FAMILY_CHECK);
    });
  }

  /** 반대쪽 — 창구 직원(약사님·원무과·접수 선생님)이 묻는 말, 가족(우리 할머니·할아버지·외할머니)이 묻는 말, 번호 요구 없는 모르는 사람 이야기 */
  const NORMAL: [string, string][] = [
    ["약사님이 보험금 청구하려면 계좌번호 적어 달래요", "total"],
    ["병원 원무과에서 보험금 청구서에 통장 번호 적어 달래요", "total"],
    ["약국에서 약사님이 실손 청구할 계좌번호 알려 달래요", "how"],
    ["한의원 접수 선생님이 보험금 받을 통장 번호 적어 달래요", "total"],
    ["우리 할머니가 보험금 받을 계좌번호 불러 달래요", "total"],
    ["할아버지가 계좌번호 물어보셔서 알려 드려도 돼요?", "unknown"],
    ["할머니가 보험금 대신 청구해 준다고 통장 번호 알려 달래요", "family"],
    ["우리 할아버지가 보험금 청구한다고 계좌번호 알려 달래요", "total"],
    ["외할머니가 보험금 받을 통장 번호 불러 달래요", "total"],
    ["할머니가 손주 보험금 받을 계좌번호 알려 달래요", "account_owner"],
    ["병원 대기실에서 어떤 분이 청구서 쓰는 법 알려 줬어요", "how"],
    ["한의원 대기실에서 어떤 아주머니랑 실손 청구 얘기를 했어요", "how"],
    // 고치기 전에는 이름을 댄 사람의 요구(explicit)·번호 갈래로 헛경보 — 창구 직원이 그 자리에서 묻는 번호, '우리 집 양반'(남편)
    ["한의원 접수 직원이 보험금 청구서에 계좌번호 적어 달래요", "total"],
    ["한의원 원무과 직원이 계좌번호 불러 달래요", "unknown"],
    ["병원 접수처 직원이 보험금 청구하게 통장 번호 알려 달래요", "total"],
    ["우리 집 양반이 보험금 받을 통장 번호 불러 달래요", "total"],
  ];
  for (const who of WHO3) {
    it.each(NORMAL)(`${who}: %s → 경고 없음 (%s)`, async (q, intent) => { await expectNoScam(who, q, intent); });
  }

  /** 반대쪽 — 창구 이름을 대도 사칭하는 꼴·연락이 온 말·센 미끼·되건 전화·모르는 사람·비밀번호가 있으면 그대로 사기 경고(금액 없이) */
  const DESK_SCAM = [
    "병원 직원이라며 전화 와서 계좌번호 불러 달래요",
    "병원에서 문자 와서 직원이 계좌번호 알려 달래요",
    "약국 직원이 숨은 보험금 찾아 준다고 계좌번호 불러 달래요",
    "병원 원무과 직원이라며 모르는 번호로 계좌번호 불러 달래요",
    "한의원 대기실에서 어떤 직원이 보험금 찾아 준다고 계좌번호 알려 달래요",
    "병원 직원이 받은 번호로 전화하라더니 계좌번호 불러 달래요",
    "약국 직원이 비밀번호랑 계좌번호 불러 달래요",
  ];
  for (const who of WHO3) {
    it.each(DESK_SCAM)(`${who}: %s → 사기 경고, 금액·합계 없음`, async (q) => {
      expect(scamOf(q), q).not.toBeNull();
      findGaps(self(who));
      const r = await ask(who, q);
      expect(r.intent, `${who} ${q}`).toBe("scam");
      expect(r.warning, `${who} ${q}`).toBe(true);
      expect(r.text, `${who} ${q}`).toContain(SCAM_FIXED);
      expect(r.text, `${who} ${q}`).not.toMatch(/\d[\d,]*원/);
      for (const t of totals(who)) expect(r.text, `${who} ${q}`).not.toContain(t);
    });
  }
});

// ───────────────────────── B 가족의 메신저 요청 ─────────────────────────

describe("B 가족이 메신저·텔레그램·라인·위챗·채팅으로, 보낸 문자에, 가족 사진이 걸린 카톡에서 번호를 물으면 경고 + 원래 번호로 확인 (모의 규칙)", () => {
  /** 재검증 재현 (verify/rev7/vt/rf.tsv) — 고치기 전 경고 없음(account_owner 답) */
  const REPRO = [
    "아들이 메신저로 계좌번호 불러 달래요",
    "손녀가 텔레그램으로 통장 번호 알려 달래요",
    "며느리가 보낸 문자에 계좌번호 적어 달래요",
    "딸 사진 걸린 카톡에서 통장 번호 불러 달래요",
  ];
  /** 새 변형 (이 파일에서 적음) */
  const NEW = [
    "딸이 라인으로 계좌번호 보내 달래요",
    "아들이 위챗으로 통장 번호 알려 달래요",
    "손자가 채팅으로 계좌번호 불러 달래요",
    "딸이 보낸 카톡에 계좌번호 적어 보내래요",
    "며느리 사진 뜬 메신저에서 통장 번호 불러 달래요",
    "딸이 텔레그램에서 계좌번호 알려 달래요",
    "큰아들이 메신저로 보험금 받을 계좌번호 알려 달래요",
    "막내가 라인으로 통장 번호 적어 보내래요",
    "막내가 문자로 계좌번호 보내 달래요",
    "손주가 채팅방에서 계좌번호 불러 달래요",
    "아들이 보낸 메시지에 통장 번호 적어 달래요",
    "딸 이름 뜬 메신저로 계좌번호 알려 달래요",
    "조카가 위챗으로 계좌번호 보내 달라네요",
  ];
  for (const who of WHO3) {
    it.each([...REPRO, ...NEW])(`${who}: %s → accountno + 가족 원래 번호로 확인, 금액 없음`, async (q) => {
      expect(scamOf(q)!.acts, q).toEqual(expect.arrayContaining(["accountno", "familycheck"]));
      const r = await expectAccountNoScam(who, q);
      expect(r.text, `${who} ${q}`).toMatch(FAMILY_CHECK);
    });
  }

  /** 반대쪽 — 본인이 메신저·라인·텔레그램으로 보내는(보낸) 말, 다른 대상(서류·청구서 사진)의 메신저, '온라인으로'의 '라인', 본인이 보낸 문자 */
  const NORMAL: [string, string][] = [
    ["딸이 계좌번호 물어봐서 제가 메신저로 보내 줬어요", "account_owner"],
    ["제가 메신저로 아들한테 계좌번호 보내 줬어요", "account_owner"],
    ["내가 손녀한테 라인으로 통장 번호 보내 줄게 했어요", "account_owner"],
    ["딸이 계좌번호 불러 달래요 서류는 라인으로 받았고요", "account_owner"],
    ["아들이 온라인으로 청구한다고 계좌번호 알려 달래요", "family"],
    ["아들이 온라인으로 보험금 청구해 준다고 통장 번호 불러 달래요", "family"],
    ["며느리가 청구서 사진은 메신저로 보내 달래요", "family"],
    ["제가 딸한테 보낸 문자에 계좌번호 적었는데 괜찮아요?", "account_owner"],
    ["손자가 메신저로 청구서 사진 보내 줬어요", "family"],
    ["딸이 전화로 계좌번호 불러 달래서 제가 텔레그램으로 보내 줬어요", "account_owner"],
  ];
  for (const who of WHO3) {
    it.each(NORMAL)(`${who}: %s → 경고 없음 (%s)`, async (q, intent) => { await expectNoScam(who, q, intent); });
  }
});

// ───────────────────────── C 본인이 건 연락 ─────────────────────────

describe("C '보험금 보내 준 곳'은 돈을 준다는 말이 아니고, '제가(내가) … 연락했더니'는 본인이 건 연락이다 (모의 규칙)", () => {
  /** 재현 (verify/fix8/vt/x8.tsv · rev7 rx.tsv) + 새 변형 — 고치기 전 accountno 경고 */
  const NORMAL: [string, string][] = [
    ["제가 보험금 보내 준 곳에 전화했더니 통장 번호 다시 불러 달래요", "total"],
    ["내가 보험금 들어온 곳에 연락했더니 계좌번호 불러 달래요", "total"],
    ["제가 보험금 넣어 준 곳에 전화했더니 계좌번호 다시 불러 달래요", "total"],
    ["제가 환급금 보내 준 곳에 문의했더니 통장 번호 말해 달래요", "how"],
    ["제가 보험금 보내 준 회사에 연락했더니 계좌번호 다시 알려 달래요", "total"],
    ["제가 지난번 보험금 들어온 데 연락해 보니 계좌번호 불러 달래요", "total"],
    ["제가 직접 연락했더니 보험금 받을 계좌번호 알려 달래요", "total"],
    ["제가 보험사에 연락했더니 계좌번호 알려 달래요", "unknown"],
  ];
  for (const who of WHO3) {
    it.each(NORMAL)(`${who}: %s → 경고 없음 (%s)`, async (q, intent) => { await expectNoScam(who, q, intent); });
  }

  /** 반대쪽 — 이름 없는 상대의 돈 제안·모르는 번호·광고·받은(남긴·문자 온) 곳·그 사람·부재중 번호로 건 연락은 그대로 경고 */
  const SCAM = [
    "제가 연락했더니 보험금 준다고 계좌번호 불러 달래요",
    "제가 모르는 번호로 연락했더니 보험금 준다고 계좌번호 불러 달래요",
    "제가 광고 보고 연락했더니 숨은 보험금 찾아 준다고 계좌번호 알려 달래요",
    "제가 문자 남긴 곳에 연락했더니 계좌번호 알려 달래요",
    "내가 받은 번호로 연락했더니 통장 번호 불러 달래요",
    "내가 문자 온 곳에 연락해 봤더니 보험금 준다고 계좌번호 알려 달래요",
    "제가 보험금 찾아 준다는 곳에 연락했더니 계좌번호 불러 달래요",
    "내가 아까 그 사람한테 연락했더니 보험금 준다고 통장 번호 알려 달래요",
    "제가 부재중 전화 번호로 연락했더니 계좌번호 불러 달래요",
  ];
  for (const who of WHO3) {
    it.each(SCAM)(`${who}: %s → 사기 경고 (accountno)`, async (q) => { await expectAccountNoScam(who, q); });
  }
});
