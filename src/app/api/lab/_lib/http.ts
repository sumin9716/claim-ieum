/**
 * 실험실 API 의 공통 처리. 실험실은 가상 기관 화면처럼 로그인이 없다(가상 서류만 다룬다) — 청구이음의 handler() 를 쓰지 않는다.
 */
import { NextResponse } from "next/server";

export const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** 예상하지 못한 오류를 한국어 500 응답으로 바꾼다 (원인은 서버 로그에 남긴다) */
export function guarded<A extends unknown[]>(fn: (...args: A) => Promise<Response> | Response) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (e) {
      console.error(e);
      return fail("실험실에서 문제가 생겼어요. 잠시 뒤 다시 해 주세요.", 500);
    }
  };
}

/** 정수 값. 없으면 fallback, 범위를 벗어나거나 숫자가 아니면 null */
export function intOf(raw: unknown, min: number, max: number, fallback: number): number | null {
  if (raw === null || raw === undefined || raw === "") return fallback;
  const s = String(raw);
  if (!/^\d{1,10}$/.test(s)) return null;
  const n = Number(s);
  return n >= min && n <= max ? n : null;
}

/**
 * 한꺼번에 읽는 장수를 묶는다. OCR 엔진의 워커 풀이 인식은 줄을 세우지만, 전처리(화소 루프)와 서류 렌더링은
 * 요청마다 메인 스레드와 메모리를 쓴다. 인증 없는 화면이라 요청이 몰려도 서버가 버티도록 둘씩만 돌리고,
 * 기다리는 줄이 길면 바로 거절한다(429).
 */
const MAX_RUNNING = 2;
const MAX_WAITING = 6;

interface Gate { running: number; waiting: (() => void)[] }
const g = globalThis as unknown as { __claimIeumLabGate?: Gate };

export class Busy extends Error {}

export async function withGate<T>(fn: () => Promise<T>): Promise<T> {
  const gate = (g.__claimIeumLabGate ??= { running: 0, waiting: [] });
  if (gate.running >= MAX_RUNNING) {
    if (gate.waiting.length >= MAX_WAITING) throw new Busy();
    await new Promise<void>((resolve) => gate.waiting.push(resolve));
  } else gate.running++;
  try {
    return await fn();
  } finally {
    // 기다리던 요청이 있으면 자리를 그대로 넘긴다
    const next = gate.waiting.shift();
    if (next) next();
    else gate.running--;
  }
}
