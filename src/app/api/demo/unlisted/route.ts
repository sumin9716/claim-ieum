import { demoUnlistedPhotos } from "@/lib/claims";
import { handler } from "@/lib/http";

/**
 * [시연 도우미] 찾기로는 나오지 않는 진료 — 현금으로 냈고 실손24 로도 조회되지 않는 것.
 * 시연에서 "서랍 속 영수증"을 고르는 목록으로 쓴다.
 */
export const GET = handler((ctx) => ({ visits: demoUnlistedPhotos(ctx) }));
