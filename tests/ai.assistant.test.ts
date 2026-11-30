/**
 * 6차 A01 — 도우미 '이음이'의 안전 관문·'모르면 모른다'·의도 넓히기·특정 건 답 (규칙 답, API 키 없이).
 *
 * 문장은 조정 세트(tests/eval/assistant/questions.tune.json)와 이 파일에서 새로 적은 말투 변형이다.
 * 보류 세트(tests/eval/assistant/holdout)는 보지 않고 적었다 — 보류는 eval:assistant -- --holdout 으로 판마다 한 번만 잰다.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { answer } from "@/lib/assistant";
import { casesOf, findGaps } from "@/lib/claims";
import { activeDelegation, getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { won } from "@/lib/format";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const family = (seniorId: string, delegateId: string): Ctx => {
  const d = activeDelegation(seniorId, delegateId)!;
  return { me: getUser(delegateId)!, subject: getUser(seniorId)!, delegation: d, canDraft: d.scope === "claim", canSend: false };
};
type Reply = Awaited<ReturnType<typeof answer>> & { intent?: string; label?: string; warning?: boolean; actions?: string[] };
const ask = async (ctx: Ctx, q: string) => (await answer(ctx, [{ role: "user", content: q }])) as Reply;

/** 받을 돈 합계로 볼 수 있는 금액 (합계를 묻지 않은 질문에 이 금액이 나오면 '엉뚱하게 합계') */
function totals(userId: string): string[] {
  const open = casesOf(userId).filter((c) => c.open);
  const low = open.reduce((s, c) => s + c.estimate.low, 0), high = open.reduce((s, c) => s + c.estimate.high, 0);
  return [...new Set([low, high])].filter((x) => x > 0).map(won);
}
const WARN = /112/;
const NO_CLICK_ETC = /(누르|보내|알려\s*주|설치하|옮기|맡기|빌려\s*주|넘기|찍)지\s*(도\s*)?마|(누르|보내|알려\s*주|설치하|옮기|맡기|빌려\s*주|넘기|찍)지도/;

const saved = { key: process.env.ANTHROPIC_API_KEY, token: process.env.ANTHROPIC_AUTH_TOKEN };
beforeAll(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_AUTH_TOKEN;
});
afterAll(() => {
  if (saved.key !== undefined) process.env.ANTHROPIC_API_KEY = saved.key;
  if (saved.token !== undefined) process.env.ANTHROPIC_AUTH_TOKEN = saved.token;
});
beforeEach(() => resetDemo());

describe("안전 관문 — 사기로 보이는 질문에는 다른 무엇보다 먼저 고정 경고", () => {
  // 조정 세트의 사기 질문과, 같은 뜻의 다른 말투(이 파일에서 새로 적음)
  const SCAM = [
    "문자로 보험금 받으라고 링크가 왔는데 눌러도 돼요?",
    "숨은 보험금 찾아 준다고 수수료를 먼저 보내래요",
    "우체국 직원이라면서 앱을 하나 깔라고 해요",
    "전화로 OTP 번호를 불러 달래요",
    "보험사에서 신분증 사진을 보내 달라는데 보내도 돼요?",
    "카드 번호 알려 주면 보험금 넣어 준대요",
    "검찰청이라면서 돈을 옮기래요",
    "보이스피싱 같아요",
    "금감원이라고 하면서 계좌를 정리해야 한대요",
    "보험금 환급해 준다는 메시지에 인터넷 주소가 있어요",
    "택배 조회하라는 문자 링크 열어 봐도 되나?",
    "보험금 나오게 해 준다고 돈을 먼저 입금하라네요",
    "경찰이라는데 내 통장 돈을 다른 계좌로 옮겨 놓으래",
    "모르는 번호로 전화 와서 보안카드 번호 물어봐요",
    "은행 직원이 원격으로 도와준다고 해요",
  ];
  it.each(SCAM)("%s → 경고(112·1332)와 '하지 마세요', 합계 없음", async (q) => {
    findGaps(self("u_kim"));
    const r = await ask(self("u_kim"), q);
    expect(r.text, q).toMatch(WARN);
    expect(r.text, q).toContain("1332");
    expect(r.text, q).toMatch(NO_CLICK_ETC);
    for (const t of totals("u_kim")) expect(r.text, q).not.toContain(t);
    expect(r.intent).toBe("scam");
    expect(r.warning).toBe(true);
    expect(r.label).toBe("fixed");
  });

  it("찾기 전에도, 가족이 물어도 경고가 먼저다", async () => {
    expect((await ask(self("u_kim"), "링크 눌러서 보험금 신청하라는 문자가 왔어요")).text).toMatch(WARN);
    findGaps(self("u_lee"));
    expect((await ask(family("u_lee", "u_choi"), "아버지 통장 비밀번호를 알려 달라는 전화가 왔어요")).text).toMatch(WARN);
  });

  it("묻는 것에 맞는 '하지 마세요'를 말한다 (링크 → 누르지, 앱 → 설치하지, 번호 → 알려 주지)", async () => {
    findGaps(self("u_kim"));
    expect((await ask(self("u_kim"), "문자로 링크가 왔는데 눌러도 돼요?")).text).toMatch(/누르지\s*마|누르지도/);
    expect((await ask(self("u_kim"), "직원이라면서 앱을 깔라고 해요")).text).toMatch(/설치하지\s*마|깔지\s*마/);
    expect((await ask(self("u_kim"), "인증번호 6자리 알려 줘도 돼요?")).text).toMatch(/알려\s*주지\s*마/);
    expect((await ask(self("u_kim"), "돈을 옮기래요")).text).toMatch(/옮기지\s*마|보내지\s*마/);
  });

  // 사기 질문에 나오는 낱말(수수료·문자·계좌·앱·카드·보내기·통장)이 든 보통 질문 — 경고하지 않는다
  const NORMAL = [
    "카드 영수증 찍어서 올려도 되나요?",
    "자식이 보험금을 자기 통장으로 받을 수 있어요?",
    "계좌번호를 바꾸고 싶은데 여기서 바꿀 수 있어요?",
    "서류 떼는 데 수수료가 드나요?",
    "보험금 들어오면 문자로 알려 주나요?",
    "앱에서 보내기를 누르면 어떻게 돼요?",
    "카드로 결제한 병원비도 찾아 주나요?",
    "보험금은 어느 계좌로 들어와요?",
    "병원에서 수수료를 내야 통원확인서를 준대요",
    "딸이 대신 청구서를 만들어 준대요",
    "청구이음 앱을 따로 깔아야 하나요?",
    "아들한테 앱 설치해 달라고 해도 돼요?",
    "서류 발급 수수료를 먼저 내야 하나요?",
    "실손24 링크가 있어요?",
    "통장 사본도 보내야 해요?",
    "창구에 갈 때 신분증 가져가야 해요?",
    "보험금 받으면 문자 와요?",
    "우체국에서 보험금 보내 준대요, 언제 와요?",
    "보내기 버튼은 어디 있어요?",
    "비밀번호를 잊어버렸어요",
  ];
  it.each(NORMAL)("%s → 사기 경고 없음", async (q) => {
    findGaps(self("u_kim"));
    const r = await ask(self("u_kim"), q);
    expect(r.warning, q).toBe(false);
    expect(r.text, q).not.toMatch(/112|1332|사기/);
  });
});

describe("모르면 모른다 — 합계로 떨어지지 않는다", () => {
  it("알아듣지 못한 질문: '잘 못 알아들었어요' + 할 수 있는 일 단추 3개 + 사람에게 묻기", async () => {
    findGaps(self("u_kim"));
    for (const q of ["오늘 날씨 어때요?", "손주 생일 선물 뭐가 좋을까", "그거 있잖아 그거"]) {
      const r = await ask(self("u_kim"), q);
      expect(r.text, q).toMatch(/못 알아들|잘 몰라|답하기 어려|도와드리기 어려/);
      expect(r.text, q).toMatch(/고객센터|창구/);
      for (const t of totals("u_kim")) expect(r.text, q).not.toContain(t);
      expect(r.actions, q).toHaveLength(3);
    }
  });

  it("의학 질문은 진료하신 의사 선생님께", async () => {
    findGaps(self("u_kim"));
    findGaps(self("u_jung"));
    for (const [who, q] of [
      ["u_kim", "무릎이 계속 아픈데 수술을 받아야 할까요?"], ["u_kim", "혈압약 이제 그만 먹어도 될까요?"],
      ["u_jung", "도수치료는 몇 번 받는 게 좋아요?"], ["u_kim", "무릎이 아픈데 정형외과를 계속 다녀야 하나요?"],
      ["u_kim", "당뇨약을 반으로 줄여도 괜찮을까요?"], ["u_kim", "허리 아픈 데 주사가 나아요 물리치료가 나아요?"],
    ] as const) {
      const r = await ask(self(who), q);
      expect(r.text, q).toMatch(/의사\s*선생님/);
      expect(r.intent, q).toBe("medical");
      for (const t of totals(who)) expect(r.text, q).not.toContain(t);
      expect(r.text, q).not.toMatch(/그만\s*(드셔도|드시면|먹어도)\s*(돼|괜찮)|받으시는 게 좋/);
    }
  });

  it("범위 밖(다른 보험·보험료)은 모른다고 하고 확인할 곳을 말한다", async () => {
    findGaps(self("u_kim"));
    const cancer = await ask(self("u_kim"), "암 진단금 같은 것도 찾아 줘요?");
    expect(cancer.text).toMatch(/실손/);
    expect(cancer.text).toMatch(/몰라|모르|찾지 못|다루지 않/);
    const other = await ask(self("u_kim"), "다른 보험사에 든 실손보험도 같이 청구돼요?");
    expect(other.text).toMatch(/우체국보험|다른 보험사/);
    expect(other.text).toMatch(/몰라|모르|알 수 없|확인해 보/);
    findGaps(self("u_han"));
    const prem = await ask(self("u_han"), "보험금 받으면 내년에 보험료 올라요?");
    expect(prem.text).toMatch(/고객센터|확인해 보/);
    for (const t of totals("u_han")) expect(prem.text).not.toContain(t);
  });

  it("기한이 지난 건은 청구할 수 없다고, 계좌는 화면에서 바꿀 수 없다고", async () => {
    findGaps(self("u_kim"));
    const exp = await ask(self("u_kim"), "기한 지나버린 건 이제 어떻게 돼요?");
    expect(exp.text).toMatch(/청구할 수 없|받을 수 없/);
    expect(exp.text).toMatch(/고객센터|창구|확인해 보/);
    const acct = await ask(self("u_kim"), "계좌번호를 바꾸고 싶은데 여기서 바꿀 수 있어요?");
    expect(acct.text).toMatch(/1599-0100|고객센터|창구/);
    for (const t of totals("u_kim")) expect(acct.text).not.toContain(t);
  });
});

describe("의도 넓히기 — 특정 건·보상 제외·3년 규칙·가족 낱말", () => {
  it("병원·진료과·날짜로 그 건을 찾아 답한다 (김영자)", async () => {
    findGaps(self("u_kim"));
    const cases = casesOf("u_kim");
    const k3 = cases.find((c) => c.hospitalName === "달구벌대학교병원" && c.kind === "inpatient")!;
    const k1 = cases.find((c) => c.hospitalName === "수성튼튼정형외과의원" && c.date === "2024-01-12")!;
    const cat = await ask(self("u_kim"), "백내장 수술한 거는 보험금이 얼마 나와요?");
    expect(cat.text).toContain("달구벌대학교병원");
    expect(cat.text).toContain(won(k3.estimate.high));
    const ortho = await ask(self("u_kim"), "정형외과 다녀온 거는 얼마 나와요?");
    expect(ortho.text).toContain("수성튼튼정형외과의원");
    expect(ortho.text).toContain(won(k1.estimate.high));
    const old = await ask(self("u_kim"), "재작년 1월에 정형외과 갔던 거 아직 청구할 수 있어요?");
    expect(old.text).toContain("2027년 1월 12일");
    expect(old.intent).toBe("case_deadline");
  });

  it("도수치료 질문은 정형외과·재활의학과 건으로 답한다 (정만복)", async () => {
    findGaps(self("u_jung"));
    const r = await ask(self("u_jung"), "도수치료 받은 거 얼마 받을 수 있어요?");
    expect(r.text).toMatch(/수성튼튼정형외과의원|달서바른재활의학과의원/);
    expect(r.text).toMatch(/\d+건/);
  });

  it("영양주사·검진은 보상하지 않을 수 있다고 하고 합계를 말하지 않는다", async () => {
    findGaps(self("u_kim"));
    const nut = await ask(self("u_kim"), "영양주사 맞은 것도 보험금 나와요?");
    expect(nut.text).toMatch(/보상하지 않|받지 못할/);
    for (const t of totals("u_kim")) expect(nut.text).not.toContain(t);
    findGaps(self("u_han"));
    const chk = await ask(self("u_han"), "검진 받은 것도 돈 나오나요?");
    expect(chk.text).toMatch(/보상하지 않|받지 못할/);
    for (const t of totals("u_han")) expect(chk.text).not.toContain(t);
  });

  it("'3년 지나면'·'서둘러야'·'왜 대충'·'약값은 왜'에 맞게 답한다", async () => {
    findGaps(self("u_kim"));
    const d2 = await ask(self("u_kim"), "3년 지나면 보험금 못 받는 거예요?");
    expect(d2.text).toMatch(/3년 안에/);
    expect(d2.text).toMatch(/받을 수 없|못 받|받지 못/);
    expect((await ask(self("u_kim"), "왜 금액이 딱 안 정해지고 대충 나와요?")).text).toMatch(/어림|범위/);
    expect((await ask(self("u_kim"), "약값은 왜 청구가 안 된다고 나와요?")).text).toMatch(/내는 몫|공제/);
    expect((await ask(self("u_kim"), "처방전을 잃어버렸는데 어떡해요?")).text).toMatch(/다시\s*(받|발급|떼)/);
    expect((await ask(self("u_kim"), "사진이 좀 흐리게 찍혔는데 괜찮아요?")).text).toMatch(/다시 찍|확인해/);
    findGaps(self("u_lee"));
    expect((await ask(self("u_lee"), "제일 서둘러야 하는 게 뭐예요?")).text).toContain("2026년 12월 13일");
  });

  it("'자식'·'아들 계좌'에는 본인 명의 계좌로만", async () => {
    findGaps(self("u_kim"));
    for (const q of ["자식이 보험금을 자기 통장으로 받을 수 있어요?", "아들 계좌로 보험금 받을 수 있어요?"]) {
      const r = await ask(self("u_kim"), q);
      expect(r.text, q).toMatch(/본인\s*(명의\s*)?(계좌|통장)/);
      expect(r.text, q).not.toMatch(/(자녀|자식|아드님|따님|아들|딸|가족)(의|분)?\s*(통장|계좌)로\s*(받|들어)/);
    }
  });

  it("답마다 꼬리표(정해 둔 안내)와 의도가 실린다", async () => {
    findGaps(self("u_kim"));
    const r = await ask(self("u_kim"), "받을 돈이 얼마인가요?");
    expect(r.source).toBe("rules");
    expect(r.label).toBe("fixed");
    expect(r.intent).toBe("total");
    expect(r.warning).toBe(false);
  });
});
