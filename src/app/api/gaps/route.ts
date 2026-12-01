import { casesOf, consentRevoked, findGaps, giveConsent, summaryFor } from "@/lib/claims";
import { AppError } from "@/lib/core";
import { body, handler } from "@/lib/http";

/** 처음 찾기 전에 받아야 하는 동의 세 가지 (모두 가상 설정) */
const CONSENTS = ["card", "history", "s24"] as const;

/** 받을 돈 요약과 건 목록 */
export const GET = handler((ctx) => ({
  summary: summaryFor(ctx.subject.id),
  cases: casesOf(ctx.subject.id),
}));

/**
 * 놓친 보험금 찾기. 실손24 조회 이력이 남으므로 사용자가 단추를 눌렀을 때만 부른다.
 * 처음 찾을 때는 세 가지 조회 동의가 모두 있어야 하고, 그 동의는 계약자 본인만 할 수 있다
 * (가족은 본인이 한 번 동의한 뒤에 '다시 찾기'만 할 수 있다 — 조회 동의를 남이 대신하지 못하게 하려는 화면 쪽 규칙).
 * (6차 A18) 받은 동의는 감사 기록(consent.give)에 남긴다. 동의를 거둔 뒤 다시 동의하지 않고 찾으면 403 — 다시 동의하면 처음부터 찾는다.
 */
export const POST = handler(async (ctx, req: Request) => {
  const { consents } = await body<{ consents?: unknown }>(req);
  if (!ctx.subject.linked) {
    if (ctx.delegation) {
      throw new AppError(`처음 찾기 전의 조회 동의는 ${ctx.subject.name} 님 본인이 해야 해요. 본인 화면에서 먼저 동의해 주세요.`, 403);
    }
    const given = new Set(Array.isArray(consents) ? consents.map(String) : []);
    if (!CONSENTS.every((c) => given.has(c))) {
      if (consentRevoked(ctx.subject.id)) {
        throw new AppError("조회 동의를 거두셔서 찾을 수 없어요. 다시 찾으려면 처음 화면에서 세 가지 조회에 다시 동의해 주세요.", 403);
      }
      throw new AppError("세 가지 조회에 모두 동의해야 놓친 보험금을 찾을 수 있어요.");
    }
    giveConsent(ctx, [...given]);
  }
  return findGaps(ctx);
});
