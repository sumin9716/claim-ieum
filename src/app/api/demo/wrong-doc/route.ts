import { demoPhotoOfVisit, uploadDoc } from "@/lib/claims";
import { AppError, listUsers } from "@/lib/core";
import { renderDoc } from "@/lib/docs";
import { buildDoc, docTypesOf, visitsOfPatient } from "@/lib/hospital";
import { body, handler } from "@/lib/http";

/**
 * [시연 도우미 — 실제 서비스 기능이 아님] 쓸 수 없는 서류를 올렸을 때 어떻게 걸러 내는지 보여 준다.
 * 본문 { kind: "card_slip" | "other_person" }
 *   card_slip     본인이 카드로 낸 진료의 카드 매출전표 (영수증이 아니라 청구에 쓸 수 없다)
 *   other_person  다른 가상 인물의 진료비 영수증 (본인 서류가 아니다)
 * 둘 다 본체의 uploadDoc 을 그대로 지나가므로, 화면에 보이는 사유는 실제로 올렸을 때와 같다.
 */
export const POST = handler(async (ctx, req: Request) => {
  const { kind } = await body<{ kind?: unknown }>(req);
  if (kind === "card_slip") {
    const visit = visitsOfPatient(ctx.subject).find((v) => v.paidBy === "card" && docTypesOf(v.id).includes("card_slip"));
    if (!visit) throw new AppError("카드로 낸 진료 기록이 없어 전표를 만들 수 없어요.", 404);
    return demoPhotoOfVisit(ctx, visit.id, "card_slip", 1);
  }
  if (kind === "other_person") {
    // 가상 인물끼리의 시연이다: 다른 어르신의 가장 최근 외래 영수증을 깨끗한 이미지로 만든다
    for (const other of listUsers()) {
      if (other.role !== "senior" || other.id === ctx.subject.id || other.id === ctx.me.id) continue;
      for (const v of visitsOfPatient(other)) {
        if (v.kind !== "outpatient") continue;
        const model = buildDoc(v.id, "receipt") ?? buildDoc(v.id, "simple_receipt");
        if (model) return uploadDoc(ctx, renderDoc(model), "photo");
      }
    }
    throw new AppError("시연에 쓸 다른 사람의 영수증을 찾지 못했어요.", 404);
  }
  throw new AppError("어떤 서류를 흉내 낼지 골라 주세요.");
});
