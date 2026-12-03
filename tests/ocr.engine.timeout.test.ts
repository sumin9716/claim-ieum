/**
 * 판독 엔진의 시간 제한 — 가짜 인식 워커로 시간을 정해 놓고 본다 (실제 Tesseract 는 tests/ocr.integration.timeout.test.ts).
 *
 * 막는 것:
 *  - 한 번의 인식 시간 제한(OCR_JOB_TIMEOUT_MS)이 워커 시작(wasm·언어 데이터 읽기)까지 덮어, 제한이 시작 시간보다 짧으면
 *    새 워커가 뜨는 중에 죽고 다시 만든 워커도 같은 식으로 죽는 반복. 이제 제한은 워커가 준비된 뒤부터 센다.
 *  - 워커 시작이 따로 정한 시작 제한을 넘으면 그 작업만 실패하고, 같은 작업 안에서 워커를 또 만들지 않는다.
 *  - 끈 워커에 일을 보내 tesseract.js 가 처리 안 된 거부('reading postMessage')를 남기는 것.
 *
 * 가짜 워커는 tesseract.js 7 의 실제 동작을 흉내 낸다: 끈(terminate) 뒤에도 이미 보낸 일의 답은 늦게 올 수 있고,
 * 끈 뒤에 새로 보낸 일은 답이 오지 않으며 처리 안 된 거부를 하나 남긴다(send 가 async 라 postMessage(null) 오류가 버려진다).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface Plan {
  /** 만들 때마다 하나씩 꺼내 쓰는 시작 시간(ms). null 은 끝내 뜨지 않음. 비면 마지막 값 */
  start: (number | null)[];
  /** 시작 때 한 번 하는 설정의 시간 */
  initSet: number;
  /** 작업마다 하는 분할 방식(psm) 설정의 시간 */
  psmSet: number;
  /** 인식 한 번의 시간 */
  rec: number;
}

interface Fake {
  terminated: boolean;
  /** 끈 뒤에 새로 보낸 일 (실제 라이브러리에서는 처리 안 된 거부가 된다) */
  lateCalls: number;
  recognized: number;
  terminate: ReturnType<typeof vi.fn>;
}

const h = vi.hoisted(() => ({
  plan: { start: [10], initSet: 5, psmSet: 5, rec: 20 } as Plan,
  made: [] as Fake[],
}));

vi.mock("tesseract.js", () => ({
  createWorker: vi.fn(() => {
    const i = h.made.length;
    const startMs = h.plan.start[Math.min(i, h.plan.start.length - 1)];
    const fake: Fake = {
      terminated: false, lateCalls: 0, recognized: 0,
      terminate: vi.fn(async () => { fake.terminated = true; }),
    };
    h.made.push(fake);
    const call = <T>(ms: number, value: T): Promise<T> => {
      if (fake.terminated) {
        fake.lateCalls++;
        void Promise.reject(new TypeError("Cannot read properties of null (reading 'postMessage')"));
        return new Promise<T>(() => {});
      }
      return new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
    };
    const worker = {
      setParameters: (p: Record<string, unknown>) => call("tessedit_pageseg_mode" in p ? h.plan.psmSet : h.plan.initSet, {}),
      recognize: () => {
        fake.recognized++;
        return call(h.plan.rec, { data: { blocks: [], confidence: 91, text: "가상 서류" } });
      },
      terminate: fake.terminate,
    };
    if (startMs === null) return new Promise(() => {});
    return new Promise((resolve) => setTimeout(() => resolve(worker), startMs));
  }),
}));

import { createWorker } from "tesseract.js";
import { recognize, terminateOcr, workerCount, WORKER_START_TIMEOUT_MS } from "@/lib/ocr/engine";

const png = Buffer.from("가상 그림");
let unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => { unhandled.push(e); };

beforeEach(async () => {
  await terminateOcr();
  h.made.length = 0;
  h.plan = { start: [10], initSet: 5, psmSet: 5, rec: 20 };
  vi.mocked(createWorker).mockClear();
  unhandled = [];
  process.on("unhandledRejection", onUnhandled);
});

afterEach(async () => {
  vi.useRealTimers();
  delete process.env.OCR_JOB_TIMEOUT_MS;
  process.off("unhandledRejection", onUnhandled);
  await terminateOcr();
});

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("작업 시간 제한은 워커가 준비된 뒤부터 센다", () => {
  it("워커 시작(400ms)이 작업 제한(200ms)보다 길어도 새 워커로 한 번에 읽는다", async () => {
    h.plan = { start: [400], initSet: 5, psmSet: 5, rec: 30 };
    process.env.OCR_JOB_TIMEOUT_MS = "200";
    const r = await recognize(png, { psm: "6" });
    expect(r.text).toBe("가상 서류");
    expect(r.confidence).toBe(91);
    expect(createWorker).toHaveBeenCalledTimes(1);
    expect(workerCount()).toBe(1);
    await settle(600);
    expect(h.made.map((f) => f.lateCalls)).toEqual([0]);
    expect(unhandled).toEqual([]);
  });

  it("준비된 워커에서 작업 제한을 넘는 인식은 전처럼 실패로 보고 새 워커에서 한 번 더 한다", async () => {
    h.plan = { start: [10, 10], initSet: 5, psmSet: 5, rec: 400 };
    process.env.OCR_JOB_TIMEOUT_MS = "200";
    await expect(recognize(png, { psm: "6" })).rejects.toThrow(/인식 워커가 응답하지 않습니다/);
    // 한 작업에 워커는 처음 것 + 다시 한 번 = 2개까지
    expect(createWorker).toHaveBeenCalledTimes(2);
    expect(h.made.every((f) => f.terminate.mock.calls.length === 1)).toBe(true);
    // 다음 작업은 빨라지면 다시 성공한다
    h.plan.rec = 20;
    await expect(recognize(png, { psm: "6" })).resolves.toMatchObject({ text: "가상 서류" });
    await settle(600);
    expect(unhandled).toEqual([]);
  });
});

describe("워커 시작 제한", () => {
  it("시작 제한은 실측 시작 시간(0.2~0.5초)보다 훨씬 넉넉하다 (모의 규칙)", () => {
    expect(WORKER_START_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
  });

  it("시작이 시작 제한을 넘으면 그 작업만 실패하고, 같은 작업 안에서 워커를 또 만들지 않는다", async () => {
    vi.useFakeTimers();
    // 첫 워커는 시작 제한의 두 배 뒤에야 뜨고, 그다음부터는 바로 뜬다
    h.plan = { start: [WORKER_START_TIMEOUT_MS * 2, 10], initSet: 5, psmSet: 5, rec: 20 };
    const first = recognize(png, { psm: "6" }).then(() => null, (e: Error) => e);
    await vi.advanceTimersByTimeAsync(WORKER_START_TIMEOUT_MS - 1000);
    expect(createWorker).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    const err = await first;
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toMatch(/준비되지 않/);
    expect(createWorker).toHaveBeenCalledTimes(1);
    expect(workerCount()).toBe(0);
    // 늦게라도 뜬 워커는 끈다 (작업 스레드가 남지 않게). 그 워커에 일은 보내지 않는다
    await vi.advanceTimersByTimeAsync(WORKER_START_TIMEOUT_MS * 2);
    expect(h.made[0].terminate).toHaveBeenCalledTimes(1);
    expect(h.made[0].recognized).toBe(0);
    expect(h.made[0].lateCalls).toBe(0);
    expect(createWorker).toHaveBeenCalledTimes(1);
    // 다음 작업은 새 워커 하나로 읽는다
    const next = recognize(png, { psm: "6" });
    await vi.advanceTimersByTimeAsync(100);
    await expect(next).resolves.toMatchObject({ text: "가상 서류" });
    expect(createWorker).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
    await settle(50);
    expect(unhandled).toEqual([]);
  });

  it("시작이 막힌 워커 뒤에 줄 선 다른 작업은 함께 실패하지 않고 다른 워커로 옮겨 읽는다", async () => {
    vi.useFakeTimers();
    h.plan = { start: [null, 10], initSet: 5, psmSet: 5, rec: 20 };
    // 워커 수 상한 2: a 는 첫 워커(끝내 뜨지 않음), b 는 둘째 워커, c 는 덜 밀린 첫 워커 뒤에 줄 선다
    const a = recognize(png, { psm: "6" }).then(() => "ok", (e: Error) => e.message);
    const b = recognize(png, { psm: "6" }).then(() => "ok", (e: Error) => e.message);
    const c = recognize(png, { psm: "6" }).then(() => "ok", (e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(WORKER_START_TIMEOUT_MS + 1000);
    const [ra, rb, rc] = await Promise.all([a, b, c]);
    expect(ra).toMatch(/준비되지 않/);
    expect(rb).toBe("ok");
    expect(rc).toBe("ok");
    // 끝내 뜨지 않는 워커 하나 + 바로 뜬 워커 하나. 반복해서 만들지 않는다
    expect(createWorker).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(WORKER_START_TIMEOUT_MS * 3);
    expect(createWorker).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
    await settle(50);
    expect(unhandled).toEqual([]);
  });
});

describe("끈 워커에 일을 보내지 않는다 (처리 안 된 거부 0)", () => {
  it("분할 방식 설정 중에 작업 제한을 넘으면, 늦게 온 답 뒤에 끈 워커로 인식을 보내지 않는다", async () => {
    h.plan = { start: [10], initSet: 5, psmSet: 300, rec: 20 };
    process.env.OCR_JOB_TIMEOUT_MS = "200";
    await expect(recognize(png, { psm: "7" })).rejects.toThrow(/글자 인식에 실패했습니다/);
    expect(createWorker).toHaveBeenCalledTimes(2);
    await settle(600);
    expect(h.made.map((f) => f.lateCalls)).toEqual([0, 0]);
    expect(h.made.map((f) => f.recognized)).toEqual([0, 0]);
    expect(unhandled).toEqual([]);
  });

  it("짧은 작업 제한(100ms)에 여러 장이 한꺼번에 와도 끈 워커에 일을 보내지 않고, 워커 수 상한을 지킨다", async () => {
    h.plan = { start: [300], initSet: 5, psmSet: 5, rec: 20 };
    process.env.OCR_JOB_TIMEOUT_MS = "100";
    const rs = await Promise.all(Array.from({ length: 8 }, () => recognize(png, { psm: "6" })));
    expect(rs.every((r) => r.text === "가상 서류")).toBe(true);
    // 기본 워커 수 상한 2 — 시작 시간이 제한보다 길어도 워커를 거듭 만들지 않는다
    expect(createWorker).toHaveBeenCalledTimes(2);
    await settle(800);
    expect(h.made.every((f) => f.lateCalls === 0)).toBe(true);
    expect(unhandled).toEqual([]);
  });

  it("작업 중에 모두 끄면 그 작업을 기다린 뒤 끈다", async () => {
    h.plan = { start: [10], initSet: 5, psmSet: 5, rec: 100 };
    const job = recognize(png, { psm: "6" });
    await settle(30);
    await terminateOcr();
    await expect(job).resolves.toMatchObject({ text: "가상 서류" });
    expect(h.made[0].terminate).toHaveBeenCalledTimes(1);
    await settle(300);
    expect(h.made[0].lateCalls).toBe(0);
    expect(unhandled).toEqual([]);
  });
});

describe("시작할 때 설정 검사 — OCR_JOB_TIMEOUT_MS", () => {
  it("기본·넉넉한 값은 조용하고, 짧은 값은 받아 쓰되 '워커 준비 뒤의 인식 한 번' 제한이라고 경고한다", async () => {
    const { startupCheck, OCR_JOB_TIMEOUT_WARN_BELOW } = await import("@/lib/obs/startup");
    expect(OCR_JOB_TIMEOUT_WARN_BELOW).toBeGreaterThanOrEqual(1000);
    for (const ok of ["30000", "5000", "600000"]) expect(startupCheck({ OCR_JOB_TIMEOUT_MS: ok }).warnings, ok).toEqual([]);
    for (const short of ["100", "200", "800", "4999"]) {
      const r = startupCheck({ OCR_JOB_TIMEOUT_MS: short });
      expect(r.ok, short).toBe(true);
      expect(r.warnings.join(), short).toMatch(/OCR_JOB_TIMEOUT_MS=\d+ 은 짧아요/);
      expect(r.warnings.join(), short).toContain("워커 시작 시간은 이 값에 들지 않아요");
    }
    for (const bad of ["abc", "50", "-1"]) {
      const w = startupCheck({ OCR_JOB_TIMEOUT_MS: bad }).warnings.join();
      expect(w, bad).toContain("워커가 준비된 뒤부터");
      expect(w, bad).not.toContain("판독 한 줄의 최대 시간");
    }
  });
});
