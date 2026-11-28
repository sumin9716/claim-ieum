/**
 * 실험실·평가가 쓰는 서류 표본 (서버 전용).
 *  - 서식 견본: docs/fixtures 의 고정 표본 27장 (병원 DB 와 무관, 언제나 같은 서류)
 *  - 가상 병원의 실제 수납 건: 병원 시스템의 공개 함수(buildDoc)로 뗀 서류
 * 사진은 docs.simulatePhoto 로 흉내 낸다. 같은 (서류, 단계, 시드)는 늘 같은 이미지다.
 */
import { renderDoc, simulatePhoto } from "@/lib/docs";
import { fixtureSet } from "@/lib/docs/fixtures";
import { buildDoc, listHospitals, visitsAt, docTypesOf } from "@/lib/hospital";
import { DOC_LABEL, type DocModel, type DocType, type HospitalType, type VisitKind } from "@/lib/types";
import { KIND_LABEL, type Level } from "./labels";

export { HOSPITAL_TYPE_LABEL, KIND_LABEL, LEVEL_LABEL, type Level } from "./labels";

let fixturesCache: DocModel[] | null = null;

/** 서식 견본 27장 (만드는 데 수십 ms 가 들어 한 번만 만든다) */
export function fixtures(): DocModel[] {
  return (fixturesCache ??= fixtureSet());
}

export interface FixtureInfo { index: number; docType: DocType; label: string }

/** 견본 고르기 목록: "3. 진료비 계산서·영수증 · 외래 · 옛 서식 · 명조 · 촘촘" */
export function fixtureList(): FixtureInfo[] {
  return fixtures().map((m, index) => {
    const bits = [DOC_LABEL[m.docType]];
    if (m.docType === "receipt" || m.docType === "detail" || m.docType === "card_slip") bits.push(KIND_LABEL[m.visit.kind]);
    if (m.formVersion) bits.push(m.formVersion === "2020" ? "옛 서식(2020)" : "새 서식(2024)");
    bits.push(m.style.font === "myeongjo" ? "명조" : "고딕");
    if (m.style.stamp) bits.push("직인");
    if (m.style.dense) bits.push("촘촘");
    if (m.docType === "detail") bits.push(`${m.items.length}줄`);
    return { index, docType: m.docType, label: `${index + 1}. ${bits.join(" · ")}` };
  });
}

export interface VisitInfo {
  id: string;
  date: string;
  endDate: string;
  kind: VisitKind;
  patientName: string;
  docTypes: DocType[];
}
export interface HospitalVisits { id: string; name: string; type: HospitalType; visits: VisitInfo[] }

/** 가상 병원의 수납 건 고르기 목록 (병원 → 환자 → 날짜 → 서류). 금액·진단은 싣지 않는다 */
export function hospitalVisits(): HospitalVisits[] {
  return listHospitals().map((h) => ({
    id: h.id, name: h.name, type: h.type,
    visits: visitsAt(h.id).map((v) => ({
      id: v.id, date: v.date, endDate: v.endDate, kind: v.kind, patientName: v.patientName, docTypes: docTypesOf(v.id),
    })),
  }));
}

/** 견본 번호(0부터) 또는 수납 건으로 서류 모델을 찾는다. 없으면 null */
export function modelOf(src: { fixture: number } | { visitId: string; docType: DocType }): DocModel | null {
  if ("fixture" in src) return fixtures()[src.fixture] ?? null;
  return buildDoc(src.visitId, src.docType);
}

/** 서류 이미지: 0단계는 렌더한 PNG 그대로, 1~3단계는 사진 흉내(JPEG) */
export async function shoot(model: DocModel, level: Level, seed: number): Promise<{ image: Buffer; mime: "image/png" | "image/jpeg" }> {
  const png = renderDoc(model);
  if (level === 0) return { image: png, mime: "image/png" };
  return { image: await simulatePhoto(png, level, seed), mime: "image/jpeg" };
}
