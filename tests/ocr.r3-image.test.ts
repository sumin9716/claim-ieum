/**
 * 3차 수정(R3-7) 회귀 시험 — 실제 Tesseract 로 이미지를 읽는다. 평가(npm run eval:ocr)의 사례와 같은 그림을 다시 만든다.
 *  - 막아야 하는 것: 2차 변형 규칙으로 다시 통과하던 기관 이름의 받침 하나 오독(가상한빛병원 → 가상한빚병원, 견본 1번 영수증 2단계·시드 303)
 *    조정용으로 더 찍은 시드 707 의 같은 오독(견본 7번 영수증 2단계)
 *  - 그러면서 2차에서 줄인 오경보가 되살아나지 않는 것: 깨끗한 견본의 가상한빛병원(1.5배 선명하게·이진화 하나가 '빚'으로 읽던 사진)은 그대로 통과
 */
import { afterAll, describe, expect, it } from "vitest";
import { fixtures, shoot } from "@/app/lab/_lib/samples";
import { assessDoc, MIN_FIELD_CONFIDENCE, readDocument, terminateOcr } from "@/lib/ocr";
import type { DocModel, FieldKey } from "@/lib/types";

afterAll(() => terminateOcr());

const norm = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, "") : v);

async function read(model: DocModel, level: 0 | 1 | 2 | 3, seed: number) {
  const { image } = await shoot(model, level, seed);
  const p = await readDocument(image);
  return { p, a: assessDoc(p) };
}

/** 그 항목을 틀리게 읽었으면 문턱 아래여야 하고, 서류가 ok 이면 값이 맞아야 한다 */
async function guarded(model: DocModel, level: 0 | 1 | 2 | 3, seed: number, key: FieldKey) {
  const { p, a } = await read(model, level, seed);
  const f = p.fields[key];
  const truth = (model.truth as unknown as Record<string, unknown>)[key];
  if (f && f.value !== null && norm(f.value) !== norm(truth)) expect(f.confidence, `${key} ${String(f.value)}`).toBeLessThan(MIN_FIELD_CONFIDENCE);
  if (a.status === "ok") expect(norm(f?.value)).toBe(norm(truth));
  return { p, a, value: f?.value ?? null };
}

describe("R3-7 기관 이름의 받침 하나 오독", () => {
  it("가상한빛병원 → 가상한빚병원 (견본 1번 영수증, 사진 2단계·시드 303 — 2차 보류 집합에서 확신도 99로 통과하던 것)", async () => {
    const model = fixtures()[0];
    expect(model.truth.hospitalName).toBe("가상한빛병원");
    const r = await guarded(model, 2, 303, "hospitalName");
    expect(r.value).toBe("가상한빚병원"); // 이 사진에서 실제로 틀리게 읽힌다(시험이 헛돌지 않는지)
    expect(r.a.status).not.toBe("ok");
    expect(r.a.reviewFields).toContain("hospitalName");
  }, 60000);

  it("가상한빛병원 → 가상한빚병원 (견본 7번 영수증, 사진 2단계·시드 707 — 2배·1.5배 변형이 모두 '빚', 1.75배만 '빛')", async () => {
    const model = fixtures()[6];
    expect(model.truth.hospitalName).toBe("가상한빛병원");
    const r = await guarded(model, 2, 707, "hospitalName");
    expect(r.value).toBe("가상한빚병원");
    expect(r.a.status).not.toBe("ok");
  }, 60000);
});

describe("R3-7 오경보를 되살리지 않는다", () => {
  // 1차 규칙(1.5배 선명하게 하나로 센다)에서는 이 깨끗한 견본들(입·퇴원확인서·통원확인서)의 맞는 '빛'이 넘어갔다.
  // (견본 1·7번 영수증 0단계는 2차 때부터 같은 칸을 다시 읽은 값이 '빚'으로 엇갈려 58 로 사람 확인이다 — 변형 읽기와 상관없는 기존 오경보라 여기서 다루지 않는다)
  for (const i of [22, 24]) {
    it(`깨끗한 견본 ${i + 1}번(가상한빛병원, 0단계)의 기관 이름은 그대로 통과한다`, async () => {
      const model = fixtures()[i];
      const { p, a } = await read(model, 0, 0);
      expect(norm(p.fields.hospitalName?.value)).toBe("가상한빛병원");
      expect(p.fields.hospitalName!.confidence).toBeGreaterThanOrEqual(MIN_FIELD_CONFIDENCE);
      expect(a.reviewFields).not.toContain("hospitalName");
    }, 60000);
  }
});
