/**
 * 서버 안 주기 (6차 A04): settleDueClaims 를 SETTLE_TICK_MS(기본 30초, 0 이면 끔)마다 부른다. src/instrumentation.ts 가 서버가 뜰 때 한 번 부른다.
 * 프로세스에 타이머는 하나 — 개발 서버가 모듈을 다시 읽어도(HMR) 두 번 돌지 않게 globalThis 에 둔다. vitest(VITEST)에서는 켜지 않는다.
 * 여러 프로세스가 함께 돌려도 같은 알림이 두 번 가지 않는다(settleDueClaims 의 조건부 기록).
 */
import { settleDueClaims } from "./due";

/** 주기 기본값 (실제 시각 ms — 모의 규칙: 시연에서 지급 60초 뒤 알림이 늦어도 30초 안에 가게) */
export const DUE_TICK_MS = 30_000;

const g = globalThis as unknown as { __claimIeumDueTicker?: ReturnType<typeof setInterval> };

export function startDueTicker(): boolean {
  if (process.env.VITEST) return false;
  if (g.__claimIeumDueTicker) return false;
  const raw = process.env.SETTLE_TICK_MS;
  const every = raw === undefined || raw === "" ? DUE_TICK_MS : Number(raw);
  if (!Number.isFinite(every) || every <= 0) return false;
  const run = () => {
    try {
      settleDueClaims();
    } catch (e) {
      // DB 가 잠깐 바쁘면 다음 주기에 다시 한다
      console.error("때가 된 일 처리 실패", e);
    }
  };
  g.__claimIeumDueTicker = setInterval(run, Math.max(1000, every));
  (g.__claimIeumDueTicker as { unref?: () => void }).unref?.();
  return true;
}

/** 시험용: 주기를 멈춘다 */
export function stopDueTicker(): void {
  if (g.__claimIeumDueTicker) clearInterval(g.__claimIeumDueTicker);
  g.__claimIeumDueTicker = undefined;
}
