/**
 * 로그에 적을 사람 번호 가리기 (6차 A16): "h:" + HMAC-SHA256(소금, 번호) 앞 12자리.
 * 소금은 LOG_SALT(여러 서버의 로그를 이어 볼 때 같은 값을 준다), 없으면 프로세스마다 새로 — 사용자 번호(u_kim 등)는 짐작하기 쉬워
 * 소금 없는 해시는 되돌릴 수 있기 때문이다. 서버 전용(node:crypto).
 */
import { createHmac, randomBytes } from "node:crypto";

const g = globalThis as unknown as { __claimIeumLogSalt?: string };

function salt(): string {
  const fixed = process.env.LOG_SALT?.trim();
  if (fixed) return fixed;
  return (g.__claimIeumLogSalt ??= randomBytes(16).toString("hex"));
}

export function hashId(id: string | null | undefined): string | null {
  if (!id) return null;
  return `h:${createHmac("sha256", salt()).update(id).digest("hex").slice(0, 12)}`;
}
