import { body, handler } from "@/lib/http";
import { answer, type ChatTurn } from "@/lib/assistant";
import { AppError } from "@/lib/core";

const MAX_TURNS = 40;
const MAX_CHARS = 600;

/**
 * 도우미에게 묻는다. 답의 재료는 지금 보고 있는 사람(ctx.subject)의 요약뿐이고, 도우미가 직접 청구서를 만들거나 보내지는 않는다.
 * 본문: { messages: { role: "user" | "assistant", content: string }[] } — 마지막은 사용자의 질문.
 */
export const POST = handler(async (ctx, req: Request) => {
  const b = await body<{ messages?: unknown }>(req);
  if (!Array.isArray(b?.messages) || b.messages.length === 0) throw new AppError("궁금한 것을 적어 주세요.");
  if (b.messages.length > MAX_TURNS) throw new AppError("대화가 너무 길어졌어요. ‘새로 묻기’를 눌러 다시 시작해 주세요.");
  const history: ChatTurn[] = b.messages.map((m) => {
    const t = m as Partial<ChatTurn> | null;
    if (!t || (t.role !== "user" && t.role !== "assistant") || typeof t.content !== "string") throw new AppError("요청 형식이 올바르지 않아요.");
    return { role: t.role, content: t.content.trim().slice(0, t.role === "user" ? MAX_CHARS : 4000) };
  });
  const last = history[history.length - 1];
  if (last.role !== "user" || !last.content) throw new AppError("궁금한 것을 적어 주세요.");
  return answer(ctx, history);
});
