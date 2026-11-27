import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { activeDelegation, getUser, type Ctx } from "./core";

/**
 * 시연용 모의 본인확인: 쿠키에 사용자 ID 를 그대로 담는다.
 * 실제 서비스에서는 간편인증·서명된 세션으로 교체해야 한다.
 */
export const SID = "sid";
export const ACTING = "acting";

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
  }
  return { me, subject: me, delegation: null, canDraft: true, canSend: true };
}

export async function requireCtx(): Promise<Ctx> {
  const ctx = await getCtx();
  if (!ctx) redirect("/");
  return ctx;
}
