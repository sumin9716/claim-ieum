/**
 * 서류 판독 통합 테스트 — 인식 워커(동시에 여러 장·끈 뒤 다시·죽은 워커)
 * 실제 Tesseract 로 가상 서류를 읽어 정답(DocModel.truth)과 견준다. 기준과 공용 도구는 tests/ocr.integration.shared.ts.
 * (6차 A11: 한 파일이던 것을 사진 단계별로 나눴다 — 테스트 수는 그대로)
 */
import { afterAll, describe, expect, it } from "vitest";
import { renderDoc } from "@/lib/docs";
import { fixtureDoc } from "@/lib/docs/fixtures";
import { readDocument, terminateOcr } from "@/lib/ocr";
import { workerCount } from "@/lib/ocr/engine";
import type { ParsedDoc } from "@/lib/types";

afterAll(() => terminateOcr());


describe("인식 워커", () => {
  it("여러 장이 한꺼번에 들어와도 같은 결과를 내고, 끈 뒤에는 다시 만들어 읽는다", async () => {
    const png = renderDoc(fixtureDoc("pharmacy_receipt", { seed: 12, font: "gothic", stamp: true, dense: false }));
    const [a, b, c] = await Promise.all([readDocument(png), readDocument(png), readDocument(png)]);
    const values = (p: ParsedDoc) => JSON.stringify(Object.entries(p.fields).map(([k, f]) => [k, f?.value]).sort());
    expect(values(b)).toBe(values(a));
    expect(values(c)).toBe(values(a));
    expect(workerCount()).toBeGreaterThanOrEqual(1);
    expect(workerCount()).toBeLessThanOrEqual(4);

    await terminateOcr();
    expect(workerCount()).toBe(0);
    const again = await readDocument(png);
    expect(values(again)).toBe(values(a));
    expect(workerCount()).toBeGreaterThanOrEqual(1);
    expect(again.ms).toBeGreaterThan(0);
    expect(again.lines.length).toBeGreaterThan(10);
    expect(again.width).toBeGreaterThan(1000);
  }, 120_000);

  it("워커가 죽어 응답하지 않으면 새 워커에서 다시 읽는다", async () => {
    const png = renderDoc(fixtureDoc("card_slip", { seed: 27, kind: "outpatient", font: "gothic" }));
    const before = await readDocument(png);
    // 죽은 워커 흉내: 답도 오류도 주지 않고 멈춰 있다 (실제로 죽은 워커가 이렇게 굴었다)
    const state = (globalThis as unknown as { __claimIeumOcrV3: { slots: Record<string, { worker: Promise<unknown> }[]> } }).__claimIeumOcrV3;
    const slot = state.slots["kor+eng"][0];
    const real = (await slot.worker) as { terminate: () => Promise<unknown> };
    slot.worker = Promise.resolve({ recognize: () => new Promise(() => {}), setParameters: async () => {}, terminate: () => real.terminate() });
    process.env.OCR_JOB_TIMEOUT_MS = "800";
    try {
      const after = await readDocument(png);
      expect(after.fields.patientTotal?.value).toBe(before.fields.patientTotal?.value);
      expect(after.fields.hospitalName?.value).toBe(before.fields.hospitalName?.value);
      expect(after.docType).toBe("card_slip");
      // 죽은 워커는 버려지고 산 워커만 남는다
      expect(state.slots["kor+eng"].includes(slot)).toBe(false);
    } finally {
      delete process.env.OCR_JOB_TIMEOUT_MS;
    }
  }, 60_000);
});
