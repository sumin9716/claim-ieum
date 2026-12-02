/**
 * 도우미 '이음이' — API 키가 없을 때의 규칙 기반 답변과, 답의 재료(facts)에 무엇이 들어가는지.
 * Claude 를 실제로 부르지 않는다(키를 지우고 돌린다).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST_CALL_CENTER, S24_CALL_CENTER, answer, facts, ruleAnswer } from "@/lib/assistant";
import { casesOf, draftClaim, findGaps } from "@/lib/claims";
import { activeDelegation, getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const family = (seniorId: string, delegateId: string): Ctx => {
  const d = activeDelegation(seniorId, delegateId)!;
  return { me: getUser(delegateId)!, subject: getUser(seniorId)!, delegation: d, canDraft: d.scope === "claim", canSend: false };
};
const ask = async (ctx: Ctx, q: string) => answer(ctx, [{ role: "user", content: q }]);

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

describe("facts — 답의 재료", () => {
  it("찾기 전에는 비어 있고, 찾은 뒤에는 건 요약이 들어간다 (서류 이미지·판독 원문은 없다)", () => {
    const before = facts(self("u_kim"));
    expect(before).toMatchObject({ 계약자: "김영자", 대화상대: "계약자 본인", 찾기를_해_봤는가: false, 받지_못한_보험금: [], 청구서: [] });
    expect(before.보험[0]).toMatchObject({ 가입일: "2012-03-05" });

    findGaps(self("u_kim"));
    const d = facts(self("u_kim"));
    const open = casesOf("u_kim").filter((c) => c.open);
    expect(d.찾기를_해_봤는가).toBe(true);
    expect(d.요약).toMatchObject({ 청구할_수_있는_건수: open.length, 기한_임박_건수: 1, 금액이_확정됐는가: false });
    expect(d.받지_못한_보험금).toHaveLength(open.length);
    // 목록 순서 그대로 — 6차 A08 로 목록이 청구공백 점수 v2(@/lib/ai/priority) 순이 되어, 기한이 임박한 K1 은 맨 앞(전: 위험도 순)이 아니라
    // 받을 돈이 큰 백내장 입원(K3) 다음의 위 3건 안에 든다 (LOGIC-b — 순서가 바뀐 까닭으로 기대를 고침)
    const k1 = d.받지_못한_보험금.findIndex((x) => x.병원 === "수성튼튼정형외과의원" && x.진료일 === "2024년 1월 12일");
    expect(k1).toBeGreaterThanOrEqual(0);
    expect(k1).toBeLessThan(3);
    expect(d.받지_못한_보험금[k1]).toMatchObject({
      병원: "수성튼튼정형외과의원", 진료일: "2024년 1월 12일", 종류: "통원", 낸_돈: "97,200원", 서류_받는_길: "병원에서 서류를 받아 사진으로 올리기",
      다음_할_일: "서류가 더 필요함",
    });
    expect(d.받지_못한_보험금[k1].예상_보험금).toContain("서류를 읽기 전의 범위");
    expect(d.받지_못한_보험금[k1].청구_기한).toContain("기한 임박");
    expect(d.청구_대상이_아닌_진료.some((x) => x.사유.includes("이미 청구") && x.건수 === 2)).toBe(true);
    const text = JSON.stringify(d);
    expect(text).not.toMatch(/image|parsed|bbox|sha256|doc_/);
    // 계좌번호·전화번호 같은 것도 넣지 않는다
    expect(text).not.toContain(getUser("u_kim")!.account);
    expect(text).not.toContain(getUser("u_kim")!.phone);
  });

  it("가족이 보고 있으면 누구와 이야기하는지, 청구서가 보내기를 기다리는지가 들어간다", () => {
    const choi = family("u_lee", "u_choi");
    findGaps(choi);
    const c = casesOf("u_lee").find((x) => x.nextAction === "send")!;
    draftClaim(choi, [c.id]);
    const d = facts(choi);
    expect(d.계약자).toBe("이순돌");
    expect(d.대화상대).toBe("최은서 (딸, 청구서 작성까지 허락받은 가족)");
    expect(d.요약!.본인의_보내기를_기다리는_청구서_수).toBe(1);
    expect(d.청구서).toEqual([expect.objectContaining({ 상태: "본인 보내기 대기", 작성한_사람: "최은서", 접수번호: null, 보낸_사람: null })]);
  });
});

describe("규칙 기반 답변 (API 키가 없을 때)", () => {
  it("키가 없으면 Claude 를 부르지 않고 규칙으로 답한다", async () => {
    const r = await ask(self("u_kim"), "안녕하세요");
    expect(r.source).toBe("rules");
    expect(r.text).toContain("찾기");
  });

  it("찾기 전: 먼저 찾기를 누르라고 안내한다", async () => {
    expect((await ask(self("u_kim"), "받을 돈이 있나요?")).text).toContain("'찾기'를 눌러");
    expect((await ask(self("u_kim"), "어떻게 청구해요?")).text).toContain("'찾기'를 눌러");
  });

  it("얼마나 있는지: 건수와 금액 범위, 임박 건수, 예상 금액이라는 말을 한다", async () => {
    findGaps(self("u_lee"));
    const d = facts(self("u_lee"));
    const { text } = await ask(self("u_lee"), "받을 돈이 얼마나 있어요?");
    expect(text).toContain(`${d.요약!.청구할_수_있는_건수}건`);
    expect(text).toContain(d.요약!.예상_금액);
    expect(text).toMatch(/[\d,]+원~[\d,]+원/);
    expect(text).toContain("2건은 기한이 얼마 남지 않았어요");
    expect(text).toContain("어림한 범위");
    expect(text).toContain("심사 결과에 따라 달라질 수 있어요");
  });

  it("기한: 가장 급한 진료와 3년 규칙을 말한다", async () => {
    findGaps(self("u_lee"));
    const { text } = await ask(self("u_lee"), "언제까지 청구해야 해요?");
    expect(text).toContain("서구중앙병원");
    expect(text).toContain("2026년 12월 13일");
    expect(text).toContain("3년 안에");
    expect((await ask(self("u_lee"), "제일 급한 게 뭐예요?")).text).toContain("서구중앙병원");
    // '지급'은 기한이 아니라 진행 상황을 묻는 말이다
    expect((await ask(self("u_lee"), "지급은 됐나요?")).text).toContain("아직 만들어 둔 청구서나 보낸 청구가 없어요");
  });

  it("가족: 작성까지는 가족이, 마지막 보내기는 본인이, 보험금은 본인 계좌로", async () => {
    findGaps(self("u_lee"));
    const mine = (await ask(self("u_lee"), "딸이 대신 해 줄 수 있나요?")).text;
    expect(mine).toContain("청구서 작성까지");
    expect(mine).toContain("'보내기'는 본인이");
    expect(mine).toContain("본인 계좌로만");
    const hers = (await ask(family("u_lee", "u_choi"), "제가 대신 청구해 드릴 수 있나요?")).text;
    expect(hers).toContain("만들어 드리는 데까지");
    expect(hers).toContain("계약자 본인이");
    // 가족이 방법을 물으면 보내기는 본인이 눌러야 한다고 덧붙인다
    expect((await ask(family("u_lee", "u_choi"), "어떻게 보내요?")).text).toContain("마지막 '보내기'는 본인이");
  });

  it("서류: 연결 안 된 병원은 사진으로, 카드 전표는 안 된다. 지금 모자란 서류도 알려 준다", async () => {
    findGaps(self("u_kim"));
    const { text } = await ask(self("u_kim"), "영수증은 어떻게 내요?");
    expect(text).toContain("사진으로 올려");
    expect(text).toContain("카드 전표로는 안 되고");
    expect(text).toContain("수성튼튼정형외과의원");
    // 조사는 받침에 맞게 고친다 — '이(가)' 같은 표기를 남기지 않는다 (TODO 조사)
    expect(text).toMatch(/[이가] 필요해요/);
    expect(text).not.toContain("이(가)");
  });

  it("실손24: 무료이고, 서류 전송이 곧 지급은 아니다", async () => {
    findGaps(self("u_kim"));
    const { text } = await ask(self("u_kim"), "실손24는 돈 드나요?");
    expect(text).toContain("무료");
    expect(text).toContain("곧 지급되는 것은 아니");
  });

  it("진행 상황: 보내기를 기다리는 청구서와 보낸 청구의 상태", async () => {
    findGaps(self("u_kim"));
    expect((await ask(self("u_kim"), "보험금 들어왔나요?")).text).toContain("아직 만들어 둔 청구서나 보낸 청구가 없어요");
    const choi = family("u_lee", "u_choi");
    findGaps(choi);
    draftClaim(choi, [casesOf("u_lee").find((x) => x.nextAction === "send")!.id]);
    const { text } = await ask(self("u_lee"), "진행 상황 알려줘");
    expect(text).toContain("최은서 님이 만든 청구서");
    expect(text).toContain("'보내기'를 기다리고");
  });

  it("고객센터 번호와 사기 경고", async () => {
    findGaps(self("u_kim"));
    const call = (await ask(self("u_kim"), "전화로 물어보고 싶어요")).text;
    expect(POST_CALL_CENTER).toBe("1599-0100");
    expect(S24_CALL_CENTER).toBe("1811-3000");
    expect(call).toContain("1599-0100");
    // (FIX-3 · SRC-HOURS) 운영시간은 출처를 확인하지 못해 말하지 않는다 — 번호만 (docs/SOURCES.md 11절)
    expect(call).not.toMatch(/9\s*시|18\s*시|오후\s*6\s*시/);
    expect(call).toContain("1811-3000");
    const scam = (await ask(self("u_kim"), "누가 인증번호를 알려 달래요")).text;
    expect(scam).toContain("사기일 수 있으니");
    // 찾기 전이어도 사기 경고가 먼저다
    resetDemo();
    expect((await ask(self("u_kim"), "비밀번호를 물어보던데요")).text).toContain("절대 묻지 않아요");
  });

  it("청구할 것이 없으면 없다고 말한다", () => {
    const text = ruleAnswer({
      ...facts(self("u_park")), 찾기를_해_봤는가: true,
    }, "뭐가 있나요");
    expect(text).toContain("받지 못한 보험금이 없어요");
  });
});

describe("v3 검토 — 도우미 답의 사실 관계", () => {
  it("fidelity-2: 기한 질문에는 위험도 첫 건이 아니라 기한이 가장 이른 건을 말한다 (한옥분)", async () => {
    findGaps(self("u_han"));
    const open = casesOf("u_han").filter((c) => c.open);
    const earliest = [...open].sort((a, b) => a.daysLeft - b.daysLeft)[0];
    expect(earliest.hospitalName).toBe("범어든든내과의원");
    expect(open[0].id).not.toBe(earliest.id); // 위험도 첫 건은 다른 건이다
    const { text } = await ask(self("u_han"), "기한이 급한 게 있나요?");
    expect(text).toContain("범어든든내과의원");
    expect(text).toContain("2028년 10월 28일");
    const d = facts(self("u_han"));
    expect(d.요약!.가장_이른_기한).toMatchObject({ 병원: "범어든든내과의원", 기한: "2028년 10월 28일" });
    expect(d.받지_못한_보험금.some((x) => x.병원 === "범어든든내과의원" && x.남은_날 === earliest.daysLeft)).toBe(true);
  });

  it("fidelity-3: 입원 건의 기한은 퇴원일 기준이라고 함께 말한다 (박말순)", async () => {
    findGaps(self("u_parkms"));
    const d = facts(self("u_parkms"));
    const g = [...d.받지_못한_보험금].sort((a, b) => a.남은_날 - b.남은_날)[0];
    const { text } = await ask(self("u_parkms"), "기한이 급한 게 있나요?");
    expect(text).toContain(g.병원);
    if (g.종류 === "입원") {
      expect(text).toContain("퇴원");
      expect(text).toContain("모의 규칙");
      expect(g.기한_기준).toContain("퇴원");
    }
    expect(text).not.toMatch(/진료받은 날부터 3년 안에.*입원/);
  });

  it("fidelity-9: 실손24는 병원이 알아서 보내는 것이 아니라 본인이 보낼 때 간다", async () => {
    findGaps(self("u_kim"));
    const a = (await ask(self("u_kim"), "실손24로 보내면 병원이 알아서 보내 주나요?")).text;
    expect(a).toContain("알아서 보내지는 않");
    expect(a).toContain("'보내기'를 누르면");
    const b = (await ask(self("u_kim"), "서류가 왜 필요한가요?")).text;
    expect(b).toContain("알아서 보내지는 않");
    expect(b).not.toContain("서류를 바로 보내 줘요");
  });

  it("fidelity-14: '지급까지 얼마나 걸리나요?'에는 지급 기간을, 이미 가족이 연결된 분께는 그 가족을 말한다", async () => {
    findGaps(self("u_kim"));
    const pay = (await ask(self("u_kim"), "지급까지 얼마나 걸리나요?")).text;
    expect(pay).toContain("3영업일");
    expect(pay).toContain("10영업일");
    expect(pay).toContain("모의");
    findGaps(self("u_parkms"));
    const fam = (await ask(self("u_parkms"), "휴대폰을 못 쓰는데 손녀가 보내 줄 수 있나요?")).text;
    expect(fam).toContain("윤서연 님(손녀)이 이미 연결돼");
    expect(fam).not.toContain("요청을 허락하시면");
    expect(fam).toContain("'보내기'는 본인이");
    expect(fam).toContain("우체국 창구");
    expect(facts(self("u_parkms")).연결된_가족).toEqual([{ 이름: "윤서연", 관계: "손녀", 허락: "청구서 작성까지" }]);
  });
});
