/**
 * 판독 대역: 이미지 지문(sha256) → 미리 알려 준 판독 결과. 모르는 이미지면 실패한다(앱 시험의 대역과 같다).
 * 나머지 내보내기는 진짜 판독 모듈의 것 그대로.
 */
import { createHash } from "node:crypto";

export * from "../../../src/lib/ocr/index.ts";

const g = globalThis as unknown as { __opsOcrTable?: Map<string, unknown> };
export const standinTable = (): Map<string, unknown> => (g.__opsOcrTable ??= new Map());

export async function readDocument(image: Buffer): Promise<unknown> {
  const p = standinTable().get(createHash("sha256").update(image).digest("hex"));
  if (!p) throw new Error("판독 대역이 모르는 이미지");
  return JSON.parse(JSON.stringify(p));
}
