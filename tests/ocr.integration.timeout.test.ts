/**
 * 서류 판독 통합 테스트 — 짧은 작업 시간 제한과 새 워커 (실제 Tesseract)
 *
 * 막는 것: 한 번의 인식 시간 제한(OCR_JOB_TIMEOUT_MS)이 워커 시작(wasm·언어 데이터 읽기, 한가한 4코어에서 0.2~0.5초)까지 덮어,
 * 제한이 그보다 짧으면 새 워커가 뜨는 중에 죽고 다시 만든 워커도 죽어 모든 판독이 실패하던 것과,
 * 그때 끈 워커로 가던 일이 남기던 처리 안 된 거부('Cannot read properties of null (reading postMessage)').
 * 가짜 워커로 시간을 정해 놓고 보는 시험은 tests/ocr.engine.timeout.test.ts.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("tesseract.js", async (orig) => {
  const m = await orig<typeof import("tesseract.js")>();
  return { ...m, createWorker: vi.fn(m.createWorker) };
});

import { createWorker } from "tesseract.js";
import { renderDoc } from "@/lib/docs";
import { fixtureDoc } from "@/lib/docs/fixtures";
import { readDocument, terminateOcr } from "@/lib/ocr";
import { recognize, workerCount } from "@/lib/ocr/engine";
import { cropPng, preprocess } from "@/lib/ocr/preprocess";

let unhandled: string[] = [];
const onUnhandled = (e: unknown) => { unhandled.push(String((e as Error)?.message ?? e)); };

beforeEach(() => {
  unhandled = [];
  process.on("unhandledRejection", onUnhandled);
});
afterEach(() => {
  delete process.env.OCR_JOB_TIMEOUT_MS;
  process.off("unhandledRejection", onUnhandled);
});
afterAll(() => terminateOcr());

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hangul = (s: string) => s.replace(/[^가-힣]/g, "");

describe("짧은 작업 시간 제한", () => {
  it("OCR_JOB_TIMEOUT_MS=200 이어도 새 워커로 한 줄을 읽는다 (워커 시작은 제한에 넣지 않는다)", async () => {
    const png = renderDoc(fixtureDoc("card_slip", { seed: 27, kind: "outpatient", font: "gothic" }));
    // 기본 제한으로 한 장을 읽어 한글이 든 줄 하나를 고른다
    const page = await readDocument(png);
    const line = page.lines.find((l) => hangul(l.text).length >= 3);
    expect(line).toBeTruthy();
    const prep = await preprocess(png);
    const crop = await cropPng(prep.clean, line!.bbox);
    expect(crop).not.toBeNull();

    // 워커를 모두 끈 뒤, 워커 시작보다 짧은 제한으로 새 워커에서 읽는다
    await terminateOcr();
    expect(workerCount()).toBe(0);
    vi.mocked(createWorker).mockClear();
    process.env.OCR_JOB_TIMEOUT_MS = "200";
    const t0 = Date.now();
    const r = await recognize(crop!.png, { psm: "7" });
    const ms = Date.now() - t0;
    expect(hangul(r.text).length).toBeGreaterThanOrEqual(2);
    expect(r.lines.length).toBeGreaterThanOrEqual(1);
    // 새 워커 하나(기계가 바빠 인식 한 번이 제한을 넘었을 때만 다시 한 번 = 2개까지). 시작·끄기를 되풀이하지 않는다
    expect(vi.mocked(createWorker).mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(vi.mocked(createWorker).mock.calls.length).toBeLessThanOrEqual(2);
    expect(workerCount()).toBeGreaterThanOrEqual(1);
    expect(ms).toBeGreaterThan(0);
    await settle(1000);
    expect(unhandled).toEqual([]);
  }, 120_000);

  it("OCR_JOB_TIMEOUT_MS=100 으로 새 워커를 띄워도 처리 안 된 거부를 남기지 않고, 워커를 거듭 만들지 않는다", async () => {
    const png = renderDoc(fixtureDoc("pharmacy_receipt", { seed: 12, font: "gothic", stamp: true, dense: false }));
    const prep = await preprocess(png);
    // 머리 쪽의 작은 조각 (어떤 글이든 상관없다 — 시간 제한과 워커 수만 본다)
    const crop = await cropPng(prep.clean, { x0: 0, y0: 0, x1: Math.min(prep.width, 600), y1: Math.min(prep.height, 120) });
    expect(crop).not.toBeNull();
    await terminateOcr();
    vi.mocked(createWorker).mockClear();
    process.env.OCR_JOB_TIMEOUT_MS = "100";
    await Promise.allSettled([recognize(crop!.png, { psm: "6" }), recognize(crop!.png, { psm: "6" }), recognize(crop!.png, { psm: "6" })]);
    // 작업 셋 × (처음 + 다시 한 번) 을 넘지 않는다. 예전에는 끄고 띄우기를 되풀이했다
    expect(vi.mocked(createWorker).mock.calls.length).toBeLessThanOrEqual(6);
    await settle(1500);
    expect(unhandled).toEqual([]);
  }, 120_000);
});
