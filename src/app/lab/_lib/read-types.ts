/**
 * 실험실의 '읽기' 결과 모양 — /api/lab/read 가 돌려주고 화면이 그린다 (서버·클라이언트가 함께 쓰는 타입만 둔다).
 */
import type { BBox, DocType, FieldKey, FieldOrigin, OcrCheck, ParsedRow, VisitKind } from "@/lib/types";
import type { DrugsGrade, GradeKey, Outcome, RowsGrade } from "./grade";

export interface LabField {
  key: GradeKey;
  label: string;
  value: string | number | null;
  /** 값을 읽은 자리의 글자 그대로 */
  raw: string | null;
  confidence: number | null;
  origin: FieldOrigin | null;
  /** 전처리 뒤 이미지 좌표 */
  bbox: BBox | null;
  group: "money" | "id" | "extra";
  /** 정답 비교. 정답이 없거나(올린 이미지) 서식에 인쇄되지 않는 항목이면 null */
  truth: string | number | null;
  outcome: Outcome | null;
  /** 판정이 사람 확인으로 돌린 항목인가 */
  review: boolean;
}

export interface LabRow extends ParsedRow {
  /** 정답 줄과 견준 결과. 정답이 없으면 null. extra: 정답에 없는 줄 */
  money: "match" | "wrong" | "extra" | null;
  nameOk: boolean | null;
  dateOk: boolean | null;
}

export interface LabDrug {
  name: string;
  perDay: number | null;
  days: number | null;
  numbers: "match" | "wrong" | "extra" | null;
  nameOk: boolean | null;
}

export interface LabReadResult {
  source: { kind: "fixture" | "visit" | "upload"; label: string; level: number; seed: number };
  docType: DocType | "unknown";
  docLabel: string;
  typeConfidence: number;
  kind: VisitKind | null;
  pageConfidence: number;
  /** 전처리 뒤 이미지 크기 (bbox 의 기준) */
  width: number;
  height: number;
  angle: number;
  /** readDocument 가 잰 시간과, 이미지 만들기·전처리 그림까지 합친 시간 */
  ms: number;
  totalMs: number;
  original: { width: number; height: number; bytes: number; mime: string };
  /** 전처리가 잰 값. 전처리 그림을 만들지 못했으면 null */
  prep: { image: string; textHeight: number; scale: number; paperWidth: number } | null;
  fields: LabField[];
  rows: LabRow[];
  drugs: LabDrug[];
  checks: OcrCheck[];
  assessment: { status: "ok" | "review" | "rejected"; issues: string[]; reviewFields: FieldKey[] };
  /** 읽은 글줄 (칸 단위) */
  lines: { text: string; confidence: number; bbox: BBox }[];
  /** 정답과 견준 요약. 정답이 없으면 null */
  compare: {
    truthType: DocType;
    truthLabel: string;
    typeOk: boolean;
    money: [number, number];
    ids: [number, number];
    rows: RowsGrade | null;
    drugs: DrugsGrade | null;
    /** 정답에는 있는데 읽지 못한 줄 수 */
    missedRows: number;
    /** 통과(ok)했는데 틀린 값이 있다 — 있어서는 안 되는 경우 */
    wrongAccept: boolean;
    wrongKeys: string[];
  } | null;
}
