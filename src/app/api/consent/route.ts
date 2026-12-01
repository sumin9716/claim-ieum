import { consentOf, revokeConsent } from "@/lib/claims";
import { handler } from "@/lib/http";

/**
 * (6차 A18) 조회 동의 — GET: 동의한 날·범위·마지막으로 찾은 날·거둔 날(ConsentInfo).
 * DELETE: 동의 거두기(본인만 — 가족 403, 보내는 중·읽는 중 409). 보낸 청구는 남겨 지급까지 진행하고, 찾은 진료·작성 중 청구서·올린 서류는 지운다(모의 규칙).
 */
export const GET = handler((ctx) => ({ consent: consentOf(ctx.subject.id) }));

export const DELETE = handler((ctx) => revokeConsent(ctx));
