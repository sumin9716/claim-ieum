import { uploadProgress } from "@/lib/claims";
import { AppError } from "@/lib/core";
import { handler } from "@/lib/http";

/** 화면이 만든 표의 모양 (claims/gate 와 같은 규칙: 8~64자의 영문·숫자·-·_) */
const TICKET = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * 올린 사진 한 장의 판독 진행 (v3 2차 검토 R2-16 · 6차 A05). GET ?ticket=<올릴 때 보낸(또는 202 로 받은) 표>
 * → { progress: { phase: "waiting" | "reading" | "done", ahead, label, docId, result } | null }
 * 동시에 읽는 사진 수를 제한하므로, 앞 사진이 끝나기를 기다리는 동안 화면이 '차례를 기다려요 (앞에 N장)'를 보여 줄 수 있다.
 * phase 가 "done" 이면 result 에 올리기 결과(POST /api/docs 의 200 응답과 같은 UploadResult)가 있다 — 202 로 받은 올리기는 이것으로 결과를 본다.
 * 모르는 표·다른 가입자의 표는 null (있는지 없는지도 알려 주지 않는다).
 */
export const GET = handler(async (ctx, req: Request) => {
  const ticket = new URL(req.url).searchParams.get("ticket") ?? "";
  if (!TICKET.test(ticket)) throw new AppError("진행 상황을 물을 표가 올바르지 않아요.");
  return { progress: uploadProgress(ctx, ticket) };
});
