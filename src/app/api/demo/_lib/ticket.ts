import { AppError } from "@/lib/core";

/**
 * 시연 단추가 함께 보내는 판독 대기표 (v3 3차 검토 R3-4). /api/docs 의 ticket 과 같은 규칙:
 * 없으면 undefined, 글자가 아니거나 64자를 넘으면 400. 모양(8~64자의 영문·숫자·-·_)이 틀리면 본체가 쓰지 않는다
 */
export function asTicket(v: unknown): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || v.length > 64) throw new AppError("진행 표가 올바르지 않아요.");
  return v;
}
