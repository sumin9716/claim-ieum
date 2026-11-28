import { handler } from "@/lib/http";
import { retryReview } from "@/lib/claims";
import { cleanId } from "../../_lib";

/** 읽지 못한 서류를 다시 읽는다 (서류 검토가 실패했거나 일부만 끝났을 때) */
export const POST = handler(async (ctx, _req: Request, { params }: { params: Promise<{ id: string }> }) => ({
  claim: retryReview(ctx, cleanId((await params).id)),
}));
