import { AppError } from "@/lib/core";
import { DOC_LABEL, type DocType } from "@/lib/types";

/** 시연 도우미 API 들이 함께 쓰는 입력 확인 */

export function asDocType(v: unknown): DocType {
  if (typeof v !== "string" || !Object.hasOwn(DOC_LABEL, v)) throw new AppError("서류 종류가 올바르지 않아요.");
  return v as DocType;
}

/** 사진 열화 단계 0(깨끗함)~3(어두운 곳에서 급히 찍음). 없으면 1 */
export function asLevel(v: unknown): 0 | 1 | 2 | 3 {
  if (v === undefined || v === null) return 1;
  if (v !== 0 && v !== 1 && v !== 2 && v !== 3) throw new AppError("사진 상태는 0~3 가운데 하나여야 해요.");
  return v;
}

export function asId(v: unknown, what: string): string {
  if (typeof v !== "string" || !/^[\w-]{1,60}$/.test(v)) throw new AppError(`${what} 번호가 올바르지 않아요.`);
  return v;
}
