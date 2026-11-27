import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { activeDelegation, getUser, type Ctx } from "./service";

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
    // 매 요청마다 위임이 아직 유효한지 다시 확인한다 (해제 즉시 접근 차단)
    const delegation = activeDelegation(actingId, me.id);
    const subject = getUser(actingId);
    if (delegation && subject) {
      return { me, subject, delegation, canClaim: delegation.scope === "claim" };
    }
  }
  return { me, subject: me, delegation: null, canClaim: true };
}

export async function requireCtx(): Promise<Ctx> {
  const ctx = await getCtx();
  if (!ctx) redirect("/");
  return ctx;
}
