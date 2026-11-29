/**
 * 2차 수정(R2-4) 회귀 시험 — 실제 Tesseract 로 이미지를 읽는다. 평가(npm run eval:ocr)의 사례와 같은 그림을 다시 만든다.
 *  - 오경보를 줄인 것: 깨끗한 확인서의 진료 시작일(K3, '통원일' 라벨 칸이 빈 칸으로 읽히던 것), 두 모델이 맞춘 질병분류기호(K3 의 S72.00),
 *    시연의 김영자 세부내역서 3단계 사진(gc_00011)의 기관 이름
 *  - 그러면서도 막아야 하는 것: 1차에서 막은 이름 오독(가상한빚병원·수성튼톤·이순놀·이순들·서미)이 다시 통과하지 않는다
 * 문턱·규칙은 평가 집합(사진 시드 101·202)에서 정했다. 아래 사례는 모두 그 집합에 있는 것이다.
 */
import { afterAll, describe, expect, it } from "vitest";
import { fixtures, shoot } from "@/app/lab/_lib/samples";
import { renderDoc, simulatePhoto } from "@/lib/docs";
import { buildDoc, findHospitalByName, visitsAt, visitsOfPatient } from "@/lib/hospital";
import { assessDoc, MIN_FIELD_CONFIDENCE, readDocument, terminateOcr } from "@/lib/ocr";
import { PERSONAS } from "@/lib/personas";
import { hashSeed } from "@/lib/prng";
import type { DocModel, DocType, FieldKey } from "@/lib/types";

afterAll(() => terminateOcr());

const norm = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, "") : v);

async function read(model: DocModel, level: 0 | 1 | 2 | 3, seed: number) {
  const { image } = await shoot(model, level, seed);
  const p = await readDocument(image);
  return { p, a: assessDoc(p) };
}

const visitDoc = (visitId: string, docType: DocType) => {
  const m = buildDoc(visitId, docType);
  if (!m) throw new Error(`서류가 없다: ${visitId} ${docType}`);
  return m;
};

describe("오경보를 줄였다 — 맞게 읽은 값은 통과한다", () => {
  it("K3: 깨끗한 통원확인서(서구중앙병원, 이순돌 2023-12-13)의 진료 시작일을 읽는다 — 줄 단위로 빈 칸이던 '통원일' 라벨을 3배·낱말 하나로 다시 읽는다", async () => {
    const h = findHospitalByName("서구중앙병원")!;
    const v = visitsAt(h.id).find((x) => x.patientName === "이순돌" && x.date === "2023-12-13")!;
    const model = visitDoc(v.id, "visit_cert");
    const { p, a } = await read(model, 0, 0);
    expect(p.fields.periodStart?.value).toBe(model.truth.periodStart);
    expect(a.status).toBe("ok");
  }, 60000);

  it("K3: 깨끗한 입·퇴원확인서(달구벌대학교병원, 박말순)의 S72.00 — 단어 확신도는 낮아도 두 모델(kor+eng·eng)이 같은 값을 내면 믿는다", async () => {
    const h = findHospitalByName("달구벌대학교병원")!;
    const v = visitsAt(h.id).find((x) => x.patientName === "박말순" && x.kind === "inpatient" && x.kcd === "S72.00")!;
    const model = visitDoc(v.id, "admission_cert");
    const { p, a } = await read(model, 0, 0);
    expect(p.fields.kcd?.value).toBe("S72.00");
    expect(p.fields.kcd!.confidence).toBeGreaterThanOrEqual(MIN_FIELD_CONFIDENCE);
    expect(a.status).toBe("ok");
  }, 60000);

  it("시연: 김영자 수성튼튼정형외과의원 2024-01-12 세부내역서 3단계 사진(gc_00011, 시연 도우미와 같은 시드)의 기관 이름을 맞게 읽고 통과한다", async () => {
    // 1차 뒤에는 세 번 같게(맞게) 읽고도 문턱 150 의 이진화 변형 하나가 '수성튼톤…'으로 읽어 사람 확인으로 넘어갔다(오경보)
    const kim = PERSONAS.find((x) => x.name === "김영자")!;
    const v = visitsOfPatient(kim).find((x) => x.date === "2024-01-12" && x.kcd === "M17.9" && x.kind === "outpatient")!;
    const model = visitDoc(v.id, "detail");
    const image = await simulatePhoto(renderDoc(model), 3, hashSeed(`${v.id}:detail`));
    const p = await readDocument(image);
    expect(norm(p.fields.hospitalName?.value)).toBe("수성튼튼정형외과의원");
    expect(assessDoc(p).status).toBe("ok");
  }, 60000);
});

describe("1차에서 막은 이름 오독은 다시 통과하지 않는다", () => {
  /** 그 항목을 틀리게 읽었으면 문턱 아래여야 하고, 서류가 ok 이면 값이 맞아야 한다 */
  async function guarded(model: DocModel, level: 0 | 1 | 2 | 3, seed: number, key: FieldKey) {
    const { p, a } = await read(model, level, seed);
    const f = p.fields[key];
    const truth = (model.truth as unknown as Record<string, unknown>)[key];
    if (f && f.value !== null && norm(f.value) !== norm(truth)) expect(f.confidence, `${key} ${String(f.value)}`).toBeLessThan(MIN_FIELD_CONFIDENCE);
    if (a.status === "ok") expect(norm(f?.value)).toBe(norm(truth));
    return { p, a, value: f?.value ?? null };
  }

  it("가상한빛병원 → 가상한빚병원 (견본 1번 영수증, 사진 1단계·시드 202) — 선명하게 한 변형이 '빛'으로 읽는다", async () => {
    const r = await guarded(fixtures()[0], 1, 202, "hospitalName");
    expect(r.value).toBe("가상한빚병원"); // 이 사진에서 실제로 틀리게 읽힌다(시험이 헛돌지 않는지)
  }, 60000);

  it("수성튼튼정형외과의원 → 수성튼톤… (알려진 문제 K1, 김영자 통원확인서 3단계, 시연 도우미와 같은 시드)", async () => {
    const kim = PERSONAS.find((x) => x.name === "김영자")!;
    const v = visitsOfPatient(kim).find((x) => x.date === "2024-01-12" && x.kcd === "M17.9" && x.kind === "outpatient")!;
    const r = await guarded(visitDoc(v.id, "visit_cert"), 3, hashSeed(`${v.id}:visit_cert`), "hospitalName");
    expect(r.a.status).not.toBe("ok");
  }, 60000);

  const names: [string, DocType, number, string][] = [
    ["v00238", "detail", 202, "이순놀"],
    ["v00115", "prescription", 101, "이순들"],
    ["v00176", "admission_cert", 202, "서미"],
  ];
  for (const [visitId, docType, seed, misread] of names) {
    it(`환자 성명 오독 ${visitId} ${docType} (사진 3단계·시드 ${seed}, 1차 전에 통과하던 값 ${misread})`, async () => {
      const r = await guarded(visitDoc(visitId, docType), 3, seed, "patientName");
      expect(r.a.status).not.toBe("ok");
    }, 60000);
  }
});
