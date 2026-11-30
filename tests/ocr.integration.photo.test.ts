/**
 * 서류 판독 통합 테스트 — 휴대전화 사진 1·2·3단계
 * 실제 Tesseract 로 가상 서류를 읽어 정답(DocModel.truth)과 견준다. 기준과 공용 도구는 tests/ocr.integration.shared.ts.
 * (6차 A11: 한 파일이던 것을 사진 단계별로 나눴다 — 테스트 수는 그대로)
 */
import { afterAll, describe, expect, it } from "vitest";
import { terminateOcr } from "@/lib/ocr";
import { evaluate, pct, report, SAMPLE, SMALL } from "./ocr.integration.shared";

afterAll(() => terminateOcr());


describe("readDocument — 휴대전화 사진", () => {
  it("1단계(잘 찍은 사진): 금액 ≥ 90%, 오인식 수용 0장", async () => {
    const r = await evaluate(SAMPLE, 1);
    report(1, r);
    expect(r.total.cls, "분류").toBeGreaterThanOrEqual(SAMPLE.length - 1);
    expect(pct(r.total.money)).toBeGreaterThanOrEqual(90);
    expect(r.total.wrongOk).toEqual([]);
    // 기울기를 바로잡았다 (1단계는 1~3도)
    for (const p of r.parsed) expect(Math.abs(p.angle)).toBeGreaterThanOrEqual(0.8);
  }, 180_000);

  it("2단계(흔한 사진): 금액 ≥ 75%, 오인식 수용 0장", async () => {
    const r = await evaluate(SAMPLE, 2);
    report(2, r);
    expect(pct(r.total.money)).toBeGreaterThanOrEqual(75);
    expect(r.total.wrongOk).toEqual([]);
  }, 180_000);

  it("3단계(어두운 곳에서 급히 찍은 사진): 오인식 수용 0장", async () => {
    const r = await evaluate(SMALL, 3);
    report(3, r);
    expect(r.total.wrongOk).toEqual([]);
    // 기준은 두지 않지만 무너지지는 않아야 한다
    expect(pct(r.total.money)).toBeGreaterThanOrEqual(50);
  }, 180_000);
});
