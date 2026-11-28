/**
 * 요청이 가리키는 서류(견본 번호 또는 가상 병원의 수납 건)를 찾는다.
 */
import { KIND_LABEL, modelOf, type Level } from "@/app/lab/_lib/samples";
import { DOC_LABEL, type DocModel, type DocType } from "@/lib/types";
import { intOf } from "./http";

export interface Picked { model: DocModel; kind: "fixture" | "visit"; label: string; level: Level; seed: number }

type Get = (name: string) => unknown;

/** 견본·수납 건·촬영 조건을 읽는다. 잘못된 값이면 { error } */
export function pickSource(get: Get): Picked | { error: string; status: number } {
  const level = intOf(get("level"), 0, 3, 0);
  if (level === null) return { error: "촬영 조건(level)은 0~3 가운데 하나여야 해요.", status: 400 };
  const seed = intOf(get("seed"), 0, 0xffffffff, 1);
  if (seed === null) return { error: "시드(seed)는 0 이상의 정수여야 해요.", status: 400 };
  const src = String(get("src") ?? "fixture");

  if (src === "fixture") {
    const index = intOf(get("index"), 0, 999, 0);
    const model = index === null ? null : modelOf({ fixture: index });
    if (!model || index === null) return { error: "없는 견본 번호예요.", status: 404 };
    return { model, kind: "fixture", label: `서식 견본 ${index + 1} · ${DOC_LABEL[model.docType]}`, level: level as Level, seed };
  }
  if (src === "visit") {
    const visitId = String(get("visitId") ?? "");
    const docType = String(get("docType") ?? "");
    if (!visitId || !Object.hasOwn(DOC_LABEL, docType)) return { error: "수납 건과 서류 종류를 골라 주세요.", status: 400 };
    const model = modelOf({ visitId, docType: docType as DocType });
    if (!model) return { error: "이 수납 건에서는 뗄 수 없는 서류예요.", status: 404 };
    return {
      model, kind: "visit", level: level as Level, seed,
      label: `${model.hospital.name} · ${model.visit.patientName} · ${model.visit.date} ${KIND_LABEL[model.visit.kind]} · ${DOC_LABEL[model.docType]}`,
    };
  }
  return { error: "서류를 고르는 방법(src)은 fixture · visit 가운데 하나여야 해요.", status: 400 };
}
