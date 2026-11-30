/**
 * 도우미 '이음이' — v3 5차(최종) 검토 회귀 테스트 (규칙 기반 답변, API 키 없이).
 *   D5-10 '보낸 청구는 어떻게 됐나요?'에 청구서 보내는 방법이 아니라 진행 상황을 답한다
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { answer } from "@/lib/assistant";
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
const ask = async (ctx: Ctx, q: string) => (await answer(ctx, [{ role: "user", content: q }])).text;
const HOW = "청구서를 만든 다음 '보내기'를 누르시면 돼요";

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

describe("D5-10 — 보낸 청구의 안부를 물으면 진행 상황을 답한다", () => {
  it("청구서가 없으면 '아직 만들어 둔 청구서나 보낸 청구가 없어요' (전에는 보내는 방법을 답했다)", async () => {
    findGaps(self("u_kim"));
    for (const q of ["보낸 청구는 어떻게 됐나요?", "보낸 청구 취소할 수 있나요?", "지난번 청구 어떻게 되었어요?", "청구가 어떻게 돼 가요?", "어떻게 되고 있나요?"]) {
      const text = await ask(self("u_kim"), q);
      expect(text, q).toContain("아직 만들어 둔 청구서나 보낸 청구가 없어요");
      expect(text, q).not.toContain(HOW);
    }
  });

  it("청구서가 있으면 그 청구서의 상태를 말한다", async () => {
    const choi = family("u_lee", "u_choi");
    findGaps(choi);
    draftClaim(choi, [casesOf("u_lee").find((x) => x.nextAction === "send")!.id]);
    const text = await ask(self("u_lee"), "보낸 청구는 어떻게 됐나요?");
    expect(text).toContain("'보내기'를 기다리고");
    expect(text).not.toContain(HOW);
  });

  it("방법을 묻는 말은 그대로 방법을 답한다 ('어떻게' 한 낱말만으로 진행 규칙에 걸리지 않는다)", async () => {
    findGaps(self("u_kim"));
    for (const q of ["청구는 어떻게 하나요?", "어떻게 보내요?", "청구 방법 알려줘"]) expect(await ask(self("u_kim"), q), q).toContain(HOW);
  });
});
