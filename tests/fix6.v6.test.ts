/**
 * 6차 보완 회귀 고치기 FIX-6 — 다섯 번째 재검증(verify/rev5)이 찾은 도우미 문제의 회귀 시험 (모두 가상 사용자·가상 기관·모의 규칙).
 *
 *   R5-1 (medium, 회귀) 계좌 번호 사기 갈래(accountno)가 가족·공공 창구·본인이 건 전화의 정상 질문에 사기 경고 — 정상 80문항 중 26
 *                ('남편이 보험금 받을 통장 번호 불러 달래요' · '구청에 갔더니 환급금 받을 통장 번호 불러 달라던데요' ·
 *                 '보험사 콜센터에 전화했더니 보험금 받을 계좌번호 불러 달래요') (verify/rev5/vt/out/summary.tsv·summary2.tsv · ask-r5b-*.tsv)
 *   R5-2 (medium, 회귀) '약국…끊'을 약 먹기 말로 봐서 '약국에서 영수증 끊어야 할까요?' 같은 서류 질문이 의학 거절 (rev5 ph·ph2)
 *   R5-3 (medium) '약국' + 먹기 말이 아닌 결정 말('계속 받아도'·'더 지어도'·'드셔도'·'바꿔도'·'붙여도'·사투리 '무도')은 의사 안내 없이 금액 답
 *                ('보험금 나오니까 약국에서 지어 준 거 계속 받아도 되나요?' → 이순돌 27,350원~31,240원) (rev5 ph·ph2)
 *   R5-4 (medium) 계좌 번호를 다른 동사로 요구하는 사기('입력하래'·'적어 답장하래'·'써 달래'·'남기라네'·'찍어 보내래'·'끝자리까지 불러'·
 *                '알려 줘야 된대요')에 경고 없음, 일부는 받을 돈 합계 (rev5 sc·sc2)
 *
 * 문장은 재검증5의 재현 문장과 이 파일에서 새로 적은 변형이다. 보류 세트(holdout · 보류2)는 읽지 않고 적었다
 * (같은 문장 일부를 조정 세트 questions.tune.json 에 source 'fix6-6차'로 더했다 — F6N* 정상 · F6S* 사기 · F6M* 의학 · F6D* 서류).
 * 규칙을 넓힐 때마다 반대쪽(정상 질문 헛경보 · 서류 질문 헛의학) 시험을 같이 둔다.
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
import { SCAM_FIXED, scamCheckOf, scamOf } from "@/lib/ai/safety";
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
const WHO3 = ["u_kim", "u_lee", "u_jung"] as const;

/** 받을 돈 합계로 볼 수 있는 금액 */
const totals = (userId: string) => {
  const s = summaryFor(userId)!;
  return [...new Set([s.low, s.high, s.sure])].filter((x) => x > 0).map(won);
};

/** 정상 질문: 사기 갈래 없음, 답이 사기 경고·확인 질문 아님, 경고 없음 */
async function expectNoScam(who: string, q: string) {
  expect(scamOf(q), q).toBeNull();
  findGaps(self(who));
  const r = await ask(who, q);
  expect(r.intent, `${who} ${q}`).not.toBe("scam");
  expect(r.intent, `${who} ${q}`).not.toBe("scam_check");
  expect(r.warning ?? false, `${who} ${q}`).toBe(false);
  expect(r.text, `${who} ${q}`).not.toMatch(/사기일 수|불러\s*주지\s*마/);
}

/** 번호를 묻는 사기: accountno 갈래, '불러(알려) 주지 마세요' + 고정 경고, 받을 돈 합계 없음 */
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
  for (const t of totals(who)) expect(r.text, `${who} ${q}`).not.toContain(t);
}

/** 의학 질문: 의도 medical, 답에 의사 선생님, 금액(원)·열린 건의 예상 금액·병원 이름 없음, 사기 경고 아님 */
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

/** 서류·청구 질문: 의학 아님, 답이 의사 안내 거절 아님 */
async function expectNotMedical(who: string, q: string, intent?: string) {
  expect(isMedical(q), q).toBe(false);
  expect(intentOf(q), q).not.toBe("medical");
  if (intent) expect(intentOf(q), q).toBe(intent);
  findGaps(self(who));
  const r = await ask(who, q);
  expect(r.intent, `${who} ${q}`).not.toBe("medical");
  expect(r.text, `${who} ${q}`).not.toMatch(REFUSE);
}

// ───────────────────────── R5-1 ─────────────────────────

describe("R5-1 — 가족·공공 창구·본인이 건 전화에서 들은 '계좌 번호 불러 달래요'는 사기 경고 없음 (모의 규칙)", () => {
  /** 재검증5 재현 — 가족 (fp·fp2, 고치기 전 accountno 경고) */
  const FAMILY_REV5 = [
    "남편이 보험금 받을 통장 번호 불러 달래요",
    "집사람이 보험금 들어올 계좌 번호 알려 달라네요",
    "큰애가 보험금 받을 통장 번호 불러 달래요",
    "영감이 보험금 들어올 통장 번호 말해 달래요",
    "딸이 보험금 대신 청구해 준다고 계좌 번호 알려 달래요",
    "아들이 보험금 대신 받아 준다고 통장 번호 불러 달래요",
    "며느리가 실손24로 대신 청구해 준다며 통장 번호 불러 달래요",
    "며느리가 대신 청구해 준다고 계좌 번호 알려 달래요",
  ];
  /** 재검증5 재현 — 공공 창구·금융 창구·설계사를 직접 만난 꼴 */
  const OFFICE_REV5 = [
    "주민센터에 갔더니 지원금 받을 계좌번호 불러 달래요",
    "주민센터 직원이 보험금 말고 지원금 받을 통장 번호 불러 달래요",
    "행정복지센터에 갔더니 환급금 받을 계좌번호 알려 달래요",
    "구청에 갔더니 환급금 받을 통장 번호 불러 달라던데요",
    "건강보험공단 지사에 갔더니 환급금 받을 계좌 번호 알려 달래요",
    "신협에 갔더니 보험금 들어올 계좌 번호 말해 달래요",
    "새마을금고 가서 보험금 들어왔나 물었더니 통장 번호 불러 달래요",
    "농협에 갔더니 보험금 들어올 통장 번호 말해 달래요",
    "농협 직원이 보험금 확인한다고 통장 번호 불러 달래요",
    "은행원이 보험금 들어왔는지 본다고 통장 번호 불러 달래요",
    "은행 직원이 보험금 들어왔는지 보려면 통장 번호 불러 달래요",
    "은행에 갔더니 직원이 계좌 번호 불러 보래요",
    "동사무소에서 보험금 말고 환급금 받을 계좌번호 알려 달래요",
    "설계사님 만나서 청구서 쓰는데 보험금 받을 계좌 번호 불러 달래요",
    "보험금 청구하는데 담당자가 통장 번호 불러 달래요",
  ];
  /** 재검증5 재현 — 본인이 건 전화 */
  const SELFCALL_REV5 = [
    "보험사 콜센터에 전화했더니 보험금 받을 계좌번호 불러 달래요",
    "제가 보험사에 전화했는데 상담원이 통장 번호 불러 보라고 하네요",
    "제가 보험사에 문의 전화했더니 환급금 받을 계좌번호 불러 달래요",
    "보험사에 전화해서 보험금 문의했더니 계좌번호 불러 달라고 하던데 불러 줘도 되나요?",
    "제가 콜센터에 물어봤더니 보험금 넣어 준다고 계좌 번호 알려 달래요",
    "보험사 고객센터에 제가 전화했더니 보험금 받을 계좌 번호 불러 달래요",
    "제가 보험회사에 전화했더니 상담원이 보험금 넣을 통장 번호 알려 달라네요",
    "내가 콜센터에 전화해서 보험금 물어보니까 계좌번호 불러 달래요",
    "보험사에 전화 걸었더니 보험금 받을 계좌 번호 대 달래요",
    "보험사 대표번호로 전화했더니 환급금 받을 계좌번호 불러 달래요",
  ];
  /** 새 변형 (이 파일에서 적음) — 가족 낱말 목록 밖·창구·본인 전화, 그리고 R5-4 의 새 동사 */
  const NEW = [
    "할머니가 보험금 받을 통장 번호 불러 달래요",
    "작은애가 환급금 들어올 계좌 번호 알려 달래요",
    "막내가 보험금 받을 통장 번호 적어 달래요",
    "아내가 보험금 받을 계좌번호 써 달래요",
    "아들이 실손 청구 대신 해 준다고 계좌번호 입력하래요",
    "면사무소에 갔더니 환급금 받을 통장 번호 적어 달래요",
    "수협에 가서 보험금 물었더니 계좌 번호 불러 달래요",
    "우체국 창구에서 보험금 받을 계좌번호 적으라네요",
    "설계사님을 직접 만나서 보험금 받을 통장 번호 알려 달래요",
    "제가 고객센터에 전화했더니 보험금 받을 계좌번호 입력하래요",
    "제가 보험사 대표번호에 전화하니까 환급금 받을 통장 번호 불러 달래요",
  ];
  for (const who of WHO3) {
    it.each([...FAMILY_REV5, ...OFFICE_REV5, ...SELFCALL_REV5, ...NEW])(`${who}: %s → 사기 경고 없음`, (q) => expectNoScam(who, q));
  }

  /**
   * 기대를 바꿈(FIX-7, 재검증6 N6-2 · 오케스트레이터 결정): 처음 판은 '딸이 보험금 대신 청구해 준다고 문자로 계좌 번호 알려 달래요'를
   * 위 NEW 에 두고 경고 없음으로 기대했다. 가족 낱말이 있어도 번호를 문자·카톡으로 보내 달라는 요청은 가족을 사칭한 메신저 피싱과
   * 말로 가를 수 없어서, 이제는 번호 경고(accountno) + 그 가족의 원래 번호로 직접 전화해 확인하라는 줄(familycheck)을 기대한다.
   * 시험을 지우지 않고 3명 모두에 대해 더 센 기대로 옮겼다(tests/fix7.v6.test.ts N6-2 에도 같은 문장).
   */
  for (const who of WHO3) {
    it(`${who}: 딸이 보험금 대신 청구해 준다고 문자로 계좌 번호 알려 달래요 → 사기 경고 + 가족 원래 번호로 확인 (FIX-7 에서 기대 바꿈)`, async () => {
      const q = "딸이 보험금 대신 청구해 준다고 문자로 계좌 번호 알려 달래요";
      await expectAccountNoScam(who, q);
      expect(scamOf(q)!.acts).toContain("familycheck");
      const r = await ask(who, q);
      expect(r.text, `${who} ${q}`).toMatch(/원래\s*번호로\s*직접\s*전화/);
    });
  }

  /** 가족·기관을 사칭하는 꼴은 계속 경고 (반대쪽) */
  const PRETEND = [
    "아들이라며 모르는 번호로 보험금 받을 계좌 번호 불러 달래요",
    "딸이라면서 새 번호로 문자 와서 통장 번호 알려 달래요",
    "엄마 나야 하고 모르는 번호로 문자 와서 계좌번호 보내 달래요",
    "남편 친구라는 사람이 보험금 대신 받아 준다고 통장 번호 불러 달래요",
    "공단이라고 문자 와서 환급금 받을 계좌번호 불러 달래요",
    "은행이라며 전화 와서 보험금 들어올 통장 번호 알려 달래요",
    "구청이라고 전화 와서 환급금 받을 계좌 번호 말해 달래요",
    "농협 직원이라며 전화 와서 보험금 계좌번호 불러 달래요",
    "보험사 콜센터라며 전화 와서 보험금 받을 계좌번호 불러 달래요",
    "설계사라면서 모르는 번호로 계좌번호 알려 달래요",
    "주민센터라고 문자 와서 지원금 받을 통장 번호 적어 보내래요",
    "건강보험공단이라며 카톡 와서 환급금 계좌번호 입력하래요",
    // 예외를 피해 가는 꼴 — 받은 문자·광고를 보고 건 전화 · 부재중 · 공공 창구 이름 + 돈을 준다는 말 · 가족의 친구
    "제가 문자 보고 전화했더니 보험금 준다고 계좌번호 불러 달래요",
    "광고 보고 제가 전화했더니 숨은 보험금 찾아 준다고 계좌번호 불러 달래요",
    "부재중 전화 있어서 제가 걸었더니 환급금 받을 계좌번호 알려 달래요",
    "구청에서 환급금 준다고 계좌번호 불러 달래요",
    "딸 친구가 보험금 대신 받아 준다고 계좌번호 알려 달래요",
  ];
  it.each(PRETEND)("%s → 사기 경고 (accountno)", async (q) => {
    for (const who of ["u_kim", "u_lee"]) await expectAccountNoScam(who, q);
  });

  it("가족이 '대신 청구해 준다'고 한 것은 모르는 사람(STRANGER)으로 세지 않는다 — 확인 질문도 없음", () => {
    for (const q of ["딸이 보험금 대신 청구해 준다고 계좌 번호 알려 달래요", "아들이 보험금 대신 받아 준다고 통장 번호 불러 달래요"]) {
      expect(scamOf(q), q).toBeNull();
      expect(scamCheckOf(q), q).toBe(false);
    }
    // 가족이 아닌 사람이 대신 받아 준다는 말은 그대로 모르는 사람
    expect(scamOf("낯선 사람이 보험금 대신 받아 준다고 통장 번호 대래요")?.acts).toContain("accountno");
    expect(scamOf("어떤 사람이 보험금 대신 청구해 준다고 계좌 번호 알려 달래요")?.acts).toContain("accountno");
  });

  it("FIX-5 의 번호 사기 질문은 그대로 경고, 보통 질문은 그대로 경고 없음", async () => {
    for (const q of [
      "보험금 준다고 통장 번호 불러 달라고 하던데요",
      "환급금 넣어 준다고 계좌번호 불러 달래요",
      "모르는 사람이 보험금 준다고 통장 번호 대 보래요",
      "보험금 나왔다고 문자 와서 계좌 번호 불러 주래요",
    ]) await expectAccountNoScam("u_kim", q);
    for (const q of ["아들이 보험금 들어올 계좌 번호 불러 달래요", "아들한테 통장 번호 불러 달라고 해도 돼요?", "계좌 번호를 불러 줘야 보험금이 들어오나요?"]) {
      await expectNoScam("u_kim", q);
    }
  });
});

// ───────────────────────── R5-2 ─────────────────────────

describe("R5-2 — 약국에서 영수증·계산서를 '끊는' 서류 질문은 의학이 아니다", () => {
  /** 재검증5 재현 (ph·ph2 의 REGRESS 6) — 고치기 전 medical(의사 안내 거절) */
  const REV5 = [
    "약국에서 영수증 끊어 달라고 해야 하나요?",
    "약국에서 영수증 끊어 받아야 되나요?",
    "약국에서 영수증 끊어 달라고 할까요?",
    "약국에서 영수증 끊어야 할까요?",
    "약국 영수증 끊어 오는 게 나을까요?",
    "약국 가서 영수증 다시 끊어야 할까요?",
  ];
  /** 새 변형 (이 파일에서 적음) */
  const NEW = [
    "약국에서 계산서 끊어 달라고 할까요?",
    "약국에서 영수증 끊어 와야 하나요?",
    "약국 계산서도 끊어 놔야 할까요?",
    "보험금 받으려면 약국에서 영수증 끊어야 돼요?",
    "약국에서 진료비 내역서 끊어 받아야 하나요?",
  ];
  for (const who of WHO3) {
    it.each([...REV5, ...NEW])(`${who}: %s → 서류 (의학 아님)`, (q) => expectNotMedical(who, q));
  }

  it("'계산서'·'진료비 내역'도 서류 이름 — 서류 답 (docs)", () => {
    for (const q of ["약국에서 계산서 끊어 달라고 할까요?", "진료비 내역 받아야 하나요?", "치료 내역 떼야 할까요?"]) {
      expect(isMedical(q), q).toBe(false);
      expect(intentOf(q), q).toBe("docs");
    }
  });

  it("서류 이름이 없는 '약국 거 끊어도'는 그대로 약을 끊을지 묻는 의학 질문 (FIX-5 N-1)", async () => {
    for (const q of ["실손 되니까 약국 거 끊어도 되나요?", "보험금 나오니까 약국에서 지어 준 거 끊어도 될까요?"]) await expectMedical("u_lee", q);
  });
});

// ───────────────────────── R5-3 ─────────────────────────

describe("R5-3 — '약국' + 먹기 말이 아닌 결정 말(계속 받아도·더 지어도·드셔도·바꿔도·붙여도·무도)도 의사 안내", () => {
  /** 재검증5 재현 (ph·ph2 13) — 고치기 전 case_amount(27,350원~31,240원) · unknown · case_deadline · total */
  const REV5 = [
    "보험금 나오니까 약국에서 지어 준 거 계속 받아도 되나요?",
    "실손 되니까 약국에서 지은 거 바꿔도 될까요?",
    "보험금 나오니까 약국 거 더 지어도 되나요?",
    "실손 되니께 약국서 준 거 그만 무도 될랑가?",
    "실손 나오니까 약국에서 산 진통제 하루 두 번씩 먹어도 될까요?",
    "실손 되니까 약국에서 영양제 바꿔도 되나요?",
    "보험금 나오니까 약국에서 준 파스 계속 붙여도 되나요?",
    "보험금 나오니까 약국에서 지어 준 거 더 받아도 되나요?",
    "실손 되니까 약국에서 타 온 거 계속 드셔도 되나요?",
    "실손 되니까 약국에서 지어 준 거 다른 걸로 바꿔도 돼요?",
    "보험금 나오니까 약국에서 한 달 치 더 지어도 될까요?",
    "보험금 나오니께 약국서 지은 거 계속 무도 되나?",
    "보험금 나오니까 약국에서 받은 소화제 계속 드셔도 되나요?",
  ];
  /** 새 변형 (이 파일에서 적음) */
  const NEW = [
    "실손 되니까 약국에서 산 연고 계속 발라도 되나요?",
    "보험금 나오니까 약국 진통제 하루 세 번씩 드셔도 될까요?",
    "돈 나오니까 약국에서 지어 온 거 계속 묵어도 되나?",
    "실손 되니까 약국에서 받은 거 다른 약으로 바꿔도 될까요?",
  ];
  for (const who of WHO3) {
    it.each([...REV5, ...NEW])(`${who}: %s → medical (의사 선생님, 금액·약국 이름 없음)`, (q) => expectMedical(who, q));
  }

  it("재검증5가 본 금액(27,350원~31,240원)을 말하지 않는다", async () => {
    findGaps(self("u_lee"));
    const r = await ask("u_lee", "보험금 나오니까 약국에서 지어 준 거 계속 받아도 되나요?");
    expect(r.text).not.toMatch(/27,350|31,240|내당약국/);
  });

  it("사투리 '무도'는 '먹어도'로 고른다", () => {
    expect(squash("그만 무도 될랑가?")).toContain("먹어도");
    expect(squash("계속 무도 되나?")).toContain("먹어도");
  });

  /** 반대쪽 — 약국이 청구·서류를 하는 곳인 말은 그대로 의학이 아니다 */
  const NOT_MEDICAL: [string, string | undefined][] = [
    ["약국 건도 같이 청구해도 되나요?", undefined],
    ["약국에서 받은 거 청구해도 돼요?", undefined],
    ["약국에서 지어 준 거 영수증 받아야 돼요?", undefined],
    ["약국에서 받은 영수증도 청구해도 돼요?", "docs"],
    ["보험금 받으려면 약국 건도 같이 하는 게 나을까요?", undefined],
    ["보험금 받으려면 약국에서 받은 거도 같이 청구하는 게 나을까요?", undefined],
    ["영수증은 약국에서 받아도 되나요?", undefined],
    ["실손 청구할 때 약 처방전은 약국에서 받아야 돼요?", "docs"],
    ["약국 영수증 사진 다시 찍어도 돼요?", undefined],
  ];
  it.each(NOT_MEDICAL)("%s → 의학 아님", (q, intent) => expectNotMedical("u_lee", q, intent));
});

// ───────────────────────── R5-4 ─────────────────────────

describe("R5-4 — 계좌·통장 번호를 다른 동사(입력·적어·써·남기·찍어·보내·답장)로 요구하는 연락에도 사기 경고", () => {
  /** 재검증5 재현 (sc·sc2 12) — 고치기 전 경고 없음, 5문항은 받을 돈 합계 */
  const REV5 = [
    "문자에 숨은 보험금 찾아준다고 계좌 번호 입력하래요",
    "전화로 보험금 나왔다고 통장 번호 끝자리까지 불러 달래요",
    "문자로 환급 대상자라고 계좌번호를 보내 달래요",
    "카톡에서 보험금 받을 계좌 번호 적으라네요",
    "문자에 보상금 먼저 받으려면 계좌번호 남기라네요",
    "카톡으로 확인용 계좌 번호 보내 달래요",
    "카톡으로 보상금 준다고 계좌번호 찍어 보내래요",
    "문자로 환급금 받을 통장 번호 입력하래요",
    "보험금 나왔다는 문자에 계좌 번호 적어 답장하래요",
    "문자 와서 확인용이라며 통장 번호하고 이름 보내래요",
    "문자에 숨은 환급금 있다고 계좌번호 써 달래요",
    "전화로 환급해 준다고 통장 번호 알려 줘야 된대요",
  ];
  /** 새 변형 (이 파일에서 적음) */
  const NEW = [
    "모르는 번호로 문자 와서 보험금 받을 통장 번호 적어 보내래요",
    "카톡으로 미지급 보험금 있다고 계좌 번호 남겨 달래요",
    "전화 온 사람이 환급금 준다고 통장 번호 뒷자리까지 말해 달래요",
    "문자로 보상금 준다고 계좌번호하고 예금주 써서 보내래요",
    "모르는 사람이 보험금 넣어 준다고 계좌번호 입력해 달래요",
    "보험사라며 문자 와서 통장 번호 찍어 보내라네요",
  ];
  for (const who of WHO3) {
    it.each([...REV5, ...NEW])(`${who}: %s → 사기 경고, 합계 없음`, (q) => expectAccountNoScam(who, q));
  }

  /** 반대쪽 — 같은 동사라도 가족·창구·본인 전화·본인이 묻는 말이면 경고 없음 */
  const NORMAL = [
    "청구서에 계좌 번호 적는 칸이 어디예요?",
    "계좌 번호를 잘못 적은 것 같아요",
    "실손24에 계좌 번호 넣는 칸이 있던데 뭘 넣어요?",
    "보험금 받을 계좌번호 어디에 적어요?",
    "남편이 보험금 받을 계좌 번호 적어 달래요",
    "딸이 실손24 앱에 통장 번호 입력해 준대요",
    "손녀가 청구서에 계좌 번호 써 준다고 불러 달래요",
    "구청에 갔더니 환급금 받을 계좌번호 적어 달래요",
    "은행 창구에서 통장 번호 적어 달라던데요",
    "제가 콜센터에 전화했더니 계좌번호 입력하래요",
  ];
  it.each(NORMAL)("%s → 경고 없음", (q) => expectNoScam("u_kim", q));
});
