import { caseView, docDetail } from "@/lib/claims";
import { handler } from "@/lib/http";

/** 건 하나와 그 건에 붙은 서류의 판독 결과. 지금 보고 있는 사람(subject)의 건이 아니면 404 */
export const GET = handler(async (ctx, _req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const view = caseView(ctx, id);
  return { case: view, docs: view.docs.map((d) => docDetail(ctx, d.id)) };
});
