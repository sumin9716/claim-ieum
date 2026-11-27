import { body, handler } from "@/lib/http";
import { confirmReceipt } from "@/lib/ingest";

export const POST = handler(async (ctx, req: Request) => {
  const { docId } = await body<{ docId: string }>(req);
  confirmReceipt(ctx, docId);
});
