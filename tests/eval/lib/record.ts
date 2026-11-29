/**
 * 이미지 한 장을 읽고 채점한 기록.
 */
import { gradeDoc, norm, type DocGrade } from "@/app/lab/_lib/grade";
import { judge } from "@/lib/claims/upload";
import { assessDoc, readDocument } from "@/lib/ocr";
import type { DocType, FieldKey, ParsedDoc, User } from "@/lib/types";
import type { EvalCase } from "./cases";

export interface CaseRecord {
  id: string;
  set: EvalCase["set"];
  category: string | null;
  docType: DocType | null;
  level: number;
  seed: number;
  note: string;
  readType: ParsedDoc["docType"] | "error";
  typeConfidence: number;
  /** assessDoc 의 판정. 파일을 읽지 못해 오류가 나면 rejected 로 친다 */
  status: "ok" | "review" | "rejected";
  issues: string[];
  /** assessDoc 이 사람 확인으로 넘긴 항목 (오경보를 세는 데 쓴다 — 맞게 읽었는데 넘긴 것) */
  reviewFields: FieldKey[];
  failedChecks: string[];
  confidence: number;
  angle: number;
  ms: number;
  grade: DocGrade | null;
  /** 청구이음의 검사(본인 대조·요양기관 찾기)까지 지난 뒤의 판정. 정답이 없는 그림은 null */
  afterClaim: "ok" | "review" | "rejected" | null;
  afterClaimIssues: string[];
  /** 청구이음의 검사 뒤에도 틀린 값이 남는가 (병원 이름은 청구이음이 사업자등록번호·요양기관기호로 찾아 바로잡은 뒤의 값으로 본다) */
  afterClaimWrong: boolean;
  error: string | null;
}

/** ok 로 통과한 장에서 무엇이 틀렸는가 */
export interface WrongKinds { money: boolean; id: boolean; type: boolean; lines: boolean; any: boolean }

export function wrongKinds(g: DocGrade): WrongKinds {
  const money = g.moneyBad.length > 0, id = g.idWrong.length > 0, type = !g.typeOk;
  return { money, id, type, lines: !g.linesOk, any: money || id || type };
}

export async function runCase(c: EvalCase): Promise<{ record: CaseRecord; image: Buffer; ext: string; parsed: ParsedDoc | null }> {
  const { image, ext } = await c.make();
  const base = { id: c.id, set: c.set, category: c.category, docType: c.docType, level: c.level, seed: c.seed, note: c.note };
  let parsed: ParsedDoc;
  try {
    parsed = await readDocument(image);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return {
      image, ext, parsed: null,
      record: {
        ...base, readType: "error", typeConfidence: 0, status: "rejected", issues: [error], reviewFields: [], failedChecks: [], confidence: 0, angle: 0, ms: 0,
        grade: null, afterClaim: null, afterClaimIssues: [], afterClaimWrong: false, error,
      },
    };
  }
  const a = assessDoc(parsed);
  const grade = c.truth ? gradeDoc(c.truth, parsed) : null;
  let afterClaim: CaseRecord["afterClaim"] = null;
  let afterClaimIssues: string[] = [];
  let afterClaimWrong = false;
  if (c.truth && grade) {
    // 서류의 주인이 올렸다고 보고(이름 = 정답의 환자 성명) 청구이음의 검사를 지나게 한다. 다른 서류는 없다고 본다(중복 검사는 재지 않는다)
    const subject = { name: c.truth.patientName } as User;
    const j = judge(subject, parsed.docType, parsed, { status: a.status, issues: a.issues, reviewFields: a.reviewFields }, []);
    afterClaim = j.status;
    afterClaimIssues = j.issues;
    const w = wrongKinds(grade);
    const idWrong = grade.idWrong.filter((k) => !(k === "hospitalName" && norm(j.hospitalName) === norm(c.truth!.hospitalName)));
    afterClaimWrong = w.money || w.type || idWrong.length > 0;
  }
  return {
    image, ext, parsed,
    record: {
      ...base, note: c.note,
      readType: parsed.docType, typeConfidence: parsed.typeConfidence, status: a.status, issues: a.issues, reviewFields: a.reviewFields,
      failedChecks: parsed.checks.filter((k) => !k.ok).map((k) => k.id),
      confidence: parsed.confidence, angle: parsed.angle, ms: parsed.ms, grade, afterClaim, afterClaimIssues, afterClaimWrong, error: null,
    },
  };
}
