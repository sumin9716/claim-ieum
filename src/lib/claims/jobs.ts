/**
 * 백그라운드 일의 바탕: 프로세스 표, 리스, 리스 갱신(heartbeat).
 *
 * 같은 DB 를 여러 프로세스(배포가 겹치는 구간의 옛·새 서버, 재시작 직후)가 함께 쓸 수 있다. 그래서 '누가 이 일을 하는가'는
 * 메모리가 아니라 DB 의 리스로 정한다 (두 서버가 같은 청구의 서류를 함께 읽어 done 이 total 을 넘고 실패했다).
 *
 *   리스 = (leaseOwner: 프로세스 표, leaseUntil: 끝나는 실제 시각 epoch ms). 조건부 UPDATE 하나로 잡는다:
 *     비어 있거나 끝난 리스만 잡을 수 있고, 잡은 프로세스만 결과를 쓴다(쓸 때도 '아직 내 리스인가'를 같은 문장·트랜잭션에서 본다).
 *   이 프로세스가 리스를 쥐고 있는 동안 RENEW_MS 마다 리스를 늘린다. 프로세스가 죽거나 멈추면 LEASE_MS 뒤 다른 프로세스가 이어받는다.
 *
 * 수치(모의 규칙 — 시연 서버 한 대에 맞춘 값): 리스 60초, 갱신 20초, 판독 엔진의 인식 한 번 최대 30초(ocr/engine OCR_JOB_TIMEOUT_MS, 워커가 준비된 뒤부터 셈 — 워커 시작은 따로 최대 60초).
 *   한 장의 판독은 인식 여러 번이지만 그동안에도 갱신이 돈다(인식은 워커 스레드에서 돌아 이벤트 루프를 막지 않는다).
 *   갱신이 세 번 연달아 빠져야(60초) 다른 프로세스가 이어받는다. 이어받은 뒤 옛 프로세스가 뒤늦게 낸 결과는 쓰지 않는다 —
 *   그 한 장만 두 번 읽힐 수 있다(멈춘 프로세스가 읽던 장).
 * 실제 운영이라면 작업 표(FOR UPDATE SKIP LOCKED)나 따로 둔 판독 작업자로 옮긴다(STACK-SPEC B_stack).
 */
import { renewLeases } from "./store";

/** 리스의 길이와 갱신 간격 (실제 시각, ms — 모의 규칙) */
export const LEASE_MS = 60_000;
export const RENEW_MS = 20_000;

const g = globalThis as unknown as {
  /** 이 프로세스의 표 (claim.ts 의 보내는 중 표시도 같은 표를 쓴다) */
  __claimIeumProcess?: string;
  /** 표마다 리스 갱신 타이머와 쥐고 있는 일의 수 */
  __claimIeumBeats?: Map<string, { n: number; timer: ReturnType<typeof setInterval> }>;
};

/** 이 프로세스의 표 — 프로세스가 다시 뜨면 바뀐다 */
export const processToken = (): string => (g.__claimIeumProcess ??= `p${process.pid}-${crypto.randomUUID().slice(0, 8)}`);

/** 지금부터의 리스 끝 시각 */
export const leaseEnd = (now: number = Date.now()): number => now + LEASE_MS;

/**
 * owner 의 리스를 RENEW_MS 마다 늘린다. 돌려준 함수를 부르면 그만둔다(쥔 일이 모두 끝나면 타이머를 멈춘다).
 * 한 표에 타이머는 하나 — 그 표가 쥔 청구 검토·서류 리스를 한 번에 늘린다.
 */
export function heartbeat(owner: string): () => void {
  const beats = (g.__claimIeumBeats ??= new Map());
  let beat = beats.get(owner);
  if (!beat) {
    const timer = setInterval(() => {
      try {
        renewLeases(owner, leaseEnd());
      } catch (e) {
        // DB 가 잠깐 바쁘면 다음 갱신에서 다시 한다 (세 번 연달아 빠져야 리스가 끝난다)
        console.error("리스 갱신 실패", owner, e);
      }
    }, RENEW_MS);
    // 이 타이머 때문에 프로세스가 끝나지 못하는 일은 없게 한다
    (timer as { unref?: () => void }).unref?.();
    beat = { n: 0, timer };
    beats.set(owner, beat);
  }
  beat.n++;
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    const b = beats.get(owner);
    if (!b) return;
    if (--b.n <= 0) {
      clearInterval(b.timer);
      beats.delete(owner);
    }
  };
}
