import { body, handler } from "@/lib/http";
import { MissingDocsError, claimsOf, draftClaim } from "@/lib/claims";
import { cleanCaseIds } from "./_lib";

/** 지금 보고 있는 사람(ctx.subject)의 청구서 전부 — 보내기를 기다리는 것과 보낸 것, 최근 것부터 */
export const GET = handler((ctx) => ({ claims: claimsOf(ctx.subject.id) }));

/**
 * 청구서를 만든다. 본인이거나 '청구서 준비까지' 허락받은 가족만 된다(본체가 다시 확인한다).
 * 서류가 모자라면 오류 대신 { ok: false, error, missing } 을 돌려준다 — 화면이 어느 진료에 무엇이 모자란지 보여 주려고.
 */
export const POST = handler(async (ctx, req: Request) => {
  const b = await body<{ caseIds?: unknown }>(req);
  const caseIds = cleanCaseIds(b?.caseIds);
  try {
    return { ok: true, claim: draftClaim(ctx, caseIds) };
  } catch (e) {
    if (e instanceof MissingDocsError) return { ok: false, error: e.message, missing: e.missing };
    throw e;
  }
});
