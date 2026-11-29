import { confirmDoc, docDetail, removeDoc, type Corrections, type PaidMismatchReason } from "@/lib/claims";
import { AppError } from "@/lib/core";
import { body, handler } from "@/lib/http";

type P = { params: Promise<{ id: string }> };

/** 서류 한 장의 판독 결과 (항목마다 값·확신도·위치) */
export const GET = handler(async (ctx, _req: Request, { params }: P) => docDetail(ctx, (await params).id));

/**
 * '확인 필요'인 서류의 읽은 값을 사람이 확인·수정한다.
 * 본문 { corrections?: { 항목: 새 값, kind?: "outpatient" | "inpatient" | "pharmacy" }, paidReason?: PAID_MISMATCH_REASONS 의 id }
 * 넣지 않은 확인 대상 항목은 읽은 값이 맞다고 확인한 것으로 본다(본체 규칙).
 */
export const PATCH = handler(async (ctx, req: Request, { params }: P) => {
  const { corrections, paidReason } = await body<{ corrections?: unknown; paidReason?: unknown }>(req);
  if (corrections !== undefined && (corrections === null || typeof corrections !== "object" || Array.isArray(corrections))) {
    throw new AppError("고칠 값의 모양이 올바르지 않아요.");
  }
  const entries = Object.entries((corrections ?? {}) as Record<string, unknown>);
  if (entries.length > 20) throw new AppError("고칠 값이 너무 많아요.");
  for (const [, v] of entries) {
    if (v !== null && typeof v !== "string" && typeof v !== "number") throw new AppError("고칠 값은 글자나 숫자여야 해요.");
  }
  // 영수증 금액이 찾을 때의 낸 돈과 다른 까닭 (v3 2차 검토 R2-3). 값이 목록에 있는지는 본체가 본다(없는 까닭은 400)
  if (paidReason !== undefined && paidReason !== null && typeof paidReason !== "string") throw new AppError("금액이 다른 까닭이 올바르지 않아요.");
  return confirmDoc(ctx, (await params).id, Object.fromEntries(entries) as Corrections, paidReason ? { paidReason: paidReason as PaidMismatchReason } : {});
});

/** 올린 서류를 지운다 (쓰지 않음으로 돌린다) */
export const DELETE = handler(async (ctx, _req: Request, { params }: P) => removeDoc(ctx, (await params).id));
