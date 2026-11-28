import { AppError } from "@/lib/core";

const ID = /^[A-Za-z0-9_-]{1,40}$/;

/** 주소·본문으로 받은 id 한 개의 모양을 확인한다 (없는 것과 남의 것은 본체가 404 로 답한다) */
export function cleanId(value: unknown, what = "청구서"): string {
  const id = typeof value === "string" ? value.trim() : "";
  if (!ID.test(id)) throw new AppError(`${what} 번호가 올바르지 않아요.`);
  return id;
}

/** 진료 건 id 목록: 1~40개(실손24 한 번 전송 한도), 겹치는 것은 하나로 */
export function cleanCaseIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw new AppError("청구할 진료를 골라 주세요.");
  if (value.length > 40) throw new AppError("한 번에 40건까지 청구할 수 있어요. 나누어 청구해 주세요.");
  const ids = [...new Set(value.map((v) => cleanId(v, "진료")))];
  if (!ids.length) throw new AppError("청구할 진료를 골라 주세요.");
  return ids;
}
