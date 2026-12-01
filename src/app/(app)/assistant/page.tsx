import { Chat } from "@/components/Chat";
import { CallCenters, NeedSenior } from "@/components/flow/Parts";
import { NoScamCard } from "@/components/Safety";
import { POST_CALL_CENTER, S24_CALL_CENTER } from "@/lib/assistant";
import { summaryFor, summaryText } from "@/lib/claims";
import { requireCtx } from "@/lib/session";
import "../../flow.css";

export default async function AssistantPage() {
  const ctx = await requireCtx();
  if (ctx.subject.role !== "senior") return <NeedSenior title="도우미 이음이" />;
  const summary = summaryFor(ctx.subject.id);
  const about = !summary?.linked
    ? "아직 받을 돈을 찾아보지 않았어요. 처음 화면에서 ‘찾기’를 누르면 찾아 드려요."
    : summaryText(summary, ctx.delegation ? ctx.subject : undefined);
  const greeting = ctx.delegation
    ? `안녕하세요, ${ctx.me.name} 님. 이음이예요. ${ctx.subject.name} 님의 보험금에 대해 물어보세요. ${about}`
    : `안녕하세요, ${ctx.subject.name} 님. 이음이예요. ${about} 궁금한 것을 물어보세요.`;
  // 키가 없으면 도우미가 규칙 기반으로 답한다 — 처음부터 화면에 작게 밝혀 둔다
  const aiOn = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
  return (
    <>
      <Chat greeting={greeting} aiOn={aiOn} />
      {/* (6차 A18) 사칭 연락 경고 — 도우미에게 '문자로 링크가 왔어요'를 묻기 전에도 볼 수 있게 */}
      <NoScamCard />
      <details>
        <summary>사람에게 물어보고 싶어요</summary>
        <CallCenters post={POST_CALL_CENTER} s24={S24_CALL_CENTER} />
      </details>
    </>
  );
}
