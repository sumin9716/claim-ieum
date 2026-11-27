import { today } from "@/lib/db";
import { handler } from "@/lib/http";
import { fetchTreatments } from "@/lib/silson24";

/** 모의 실손24: 요양기관 진료비 내역 조회. 실제 연동 시 대체될 외부 API 의 모양을 보여 준다. */
export const GET = handler((ctx) => ({
  provider: "실손24(모의)",
  items: fetchTreatments(ctx.subject.id, today()),
}));
