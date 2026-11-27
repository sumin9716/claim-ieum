import { answer, type ChatTurn } from "@/lib/assistant";
import { body, handler } from "@/lib/http";
import { AppError } from "@/lib/service";

export const POST = handler(async (ctx, req: Request) => {
  const { messages } = await body<{ messages: ChatTurn[] }>(req);
  if (!Array.isArray(messages) || messages.length === 0) throw new AppError("질문을 적어 주세요.");
  const clean = messages
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content.slice(0, 1000) }));
  if (clean.at(-1)?.role !== "user") throw new AppError("질문을 적어 주세요.");
  return answer(ctx, clean);
});
