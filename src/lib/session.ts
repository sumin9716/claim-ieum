import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { activeDelegation, getUser, type Ctx } from "./core";

/**
 * 시연용 모의 본인확인: 쿠키에 사용자 ID 를 그대로 담는다.
 * 실제 서비스에서는 간편인증·서명된 세션으로 교체해야 한다.
 */
export const SID = "sid";
export const ACTING = "acting";

/** 연결이 끊긴 뒤 남은 '어르신 화면' 쿠키를 지우고 가족 화면으로 보내는 주소 (화면용) */
export const ACTING_ENDED_PATH = "/api/acting?ended=1";

export async function getCtx(): Promise<Ctx | null> {
  const c = await cookies();
  const me = getUser(c.get(SID)?.value);
  if (!me) return null;
  const actingId = c.get(ACTING)?.value;
  if (actingId && actingId !== me.id) {
    // 매 요청마다 연결이 아직 유효한지 다시 확인한다 (끊는 즉시 접근 차단)
    const delegation = activeDelegation(actingId, me.id);
    const subject = getUser(actingId);
    if (delegation && subject) {
      // 가족은 '작성까지' 허락받아도 최종 전송은 못 한다 — 실손24 의 나의부모/제3자 청구와 같은 규칙
      return { me, subject, delegation, canDraft: delegation.scope === "claim", canSend: false };
    }
    // 연결이 끊겼거나 만료됐는데 쿠키가 남았다. 조용히 내 계정으로 바꾸면, 열어 둔 어르신 화면에서 한 일
    // (서류 올리기 등)이 내 계정에 들어간다 — 그래서 표시를 달아 handler·requireCtx 가 막게 한다 (v3 검토 access-2)
    return { me, subject: me, delegation: null, canDraft: true, canSend: true, actingExpired: true };
  }
  return { me, subject: me, delegation: null, canDraft: true, canSend: true };
}

export async function requireCtx(): Promise<Ctx> {
  const ctx = await getCtx();
  if (!ctx) redirect("/");
  // 화면 그리기 중에는 쿠키를 지울 수 없어(Next 는 Route Handler·Server Action 에서만 허용) 지우는 주소를 거쳐 가족 화면으로 간다
  if (ctx.actingExpired) redirect(ACTING_ENDED_PATH);
  return ctx;
}
