import { Chat } from "@/components/Chat";
import { requireCtx } from "@/lib/session";

export default async function Assistant() {
  const ctx = await requireCtx();
  const who = ctx.delegation ? `${ctx.subject.name} 님의 보험금` : "보험금";
  return <Chat greeting={`안녕하세요, 이음이예요. ${who}에 대해 궁금한 것을 편하게 물어보세요. 말로 물으셔도 돼요.`} />;
}
