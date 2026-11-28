/**
 * 평가 결과 파일(docs/ocr-eval.json)의 모양. 평가 도구가 쓰고, 보고서(docs/ocr-eval.md)와 실험실 화면이 읽는다.
 * 비율은 저장하지 않고 [맞은 수, 전체] 쌍으로 둔다 — 표를 다시 그려도 숫자가 어긋나지 않게.
 */
import type { DocType } from "@/lib/types";
import type { GradeKey } from "./grade";

/** [분자, 분모] */
export type Ratio = [number, number];

export const pct = (r: Ratio, digits = 1): string => (r[1] ? `${((100 * r[0]) / r[1]).toFixed(digits)}%` : "–");
export const frac = (r: Ratio): string => `${pct(r)} (${r[0]}/${r[1]})`;

/**
 * 0건이 관찰됐을 때 "참값이 이보다 클 가능성은 5% 미만"인 상한 (Clopper–Pearson 한쪽 95%).
 * k=0 이면 1-0.05^(1/n) ≈ 3/n ('3의 법칙'). k>0 이면 이분법으로 푼다.
 */
export function upper95([k, n]: Ratio): number | null {
  if (!n) return null;
  if (k >= n) return 1;
  // P(X ≤ k | p) = 0.05 가 되는 p
  const cdf = (p: number) => {
    let term = Math.pow(1 - p, n), sum = term;
    for (let i = 0; i < k; i++) { term *= ((n - i) / (i + 1)) * (p / (1 - p)); sum += term; }
    return sum;
  };
  let lo = k / n, hi = 1;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (cdf(mid) > 0.05) lo = mid; else hi = mid; }
  return hi;
}

export interface FieldTally { match: number; wrong: number; missing: number }

/** 한 묶음(예: 사진 2단계 전체)의 요약. 카드 전표는 넣지 않는다 */
export interface Summary {
  /** 서류 장수 (= 읽은 이미지 수) */
  docs: number;
  /** 서류 종류를 맞힌 장수 */
  classified: Ratio;
  /** 금액 여섯 항목: 항목 단위 일치 / 여섯 항목이 모두 맞은 장 */
  moneyFields: Ratio;
  moneyDocs: Ratio;
  /** 식별 항목 일치 (항목 단위) */
  idFields: Ratio;
  /** 보조 항목(환자등록번호·진료과목·병명) 일치 */
  extraFields: Ratio;
  perField: Partial<Record<GradeKey, FieldTally>>;
  /** 세부내역: 정답 줄 가운데 금액 다섯 칸이 모두 맞은 줄 · 일자 · 명칭 · 줄 수까지 맞은 장 */
  rowMoney: Ratio;
  rowDate: Ratio;
  rowName: Ratio;
  rowDocs: Ratio;
  /** 처방 의약품: 1일 투여횟수·총 투약일수가 모두 맞은 줄 · 명칭 · 줄 수까지 맞은 장 */
  drugNumbers: Ratio;
  drugName: Ratio;
  drugDocs: Ratio;
  status: { ok: number; review: number; rejected: number };
  /**
   * 오인식 수용 — 판정이 ok 인데 값이 틀린 장. 분모는 ok 로 통과한 장수.
   * money: 금액 여섯 항목 가운데 하나라도 다름 (분모는 ok 인 금액 서류)
   * id:    식별 항목 가운데 하나라도 틀리게 읽음 (못 읽은 것은 세지 않는다)
   * any:   금액 또는 식별 또는 서류 종류가 틀림
   * lines: 세부내역 줄·의약품 줄이 틀림 (분모는 ok 인 세부내역서·처방전)
   */
  wrongAccept: { money: Ratio; id: Ratio; any: Ratio; lines: Ratio };
  /** ok 로 통과한 장에서 틀리게 읽힌 식별 항목별 건수 */
  wrongAcceptByField: Partial<Record<GradeKey, number>>;
  /** ok 로 통과한 장에서 읽지 못한 채 넘어간 식별 항목별 건수 (필수 항목이 아닌 것) */
  missingAcceptByField: Partial<Record<GradeKey, number>>;
  /** ok 로 통과한 장에서 틀리게 읽힌 보조 항목 건수 */
  extraWrongInOk: number;
  /** 청구이음의 검사(본인 대조·요양기관 찾기)까지 지난 뒤: ok 장수와 그 가운데 값이 틀린 장 */
  afterClaim: { ok: number; wrongAny: number };
  /** 장당 처리 시간(ms) */
  ms: { median: number; p90: number; mean: number };
  /** 검산이 고친 값(origin repaired)과 계산해 채운 값(origin derived): [옳은 수, 전체] */
  repaired: Ratio;
  derived: Ratio;
}

export interface WrongAcceptCase {
  id: string;
  set: string;
  docType: DocType;
  level: number;
  seed: number;
  /** 무엇이 틀렸나 */
  fields: { key: GradeKey; label: string; truth: string | number; value: string | number | null; confidence: number | null; origin: string | null }[];
  note: string;
  /** 청구이음의 검사까지 지난 뒤의 판정 */
  afterClaim: string;
}

export interface MustReferRow {
  category: string;
  label: string;
  /** 이 경우에 기대하는 것 */
  expect: string;
  n: number;
  rejected: number;
  review: number;
  /** ok 로 통과했지만 읽은 값은 모두 맞음 (틀린 청구로 이어지지는 않는다) */
  okCorrect: number;
  /** ok 로 통과했고 값도 틀림 — 있어서는 안 되는 경우 */
  okWrong: number;
  cases: { id: string; status: string; readType: string; note: string }[];
}

export interface KnownIssueRow {
  id: string;
  title: string;
  /** 통합 담당이 적어 둔 증상 */
  reported: string;
  /** 이번 평가에서 본 것 */
  observed: string;
  /** 증상이 그대로 나타났는가 */
  reproduced: boolean;
}

export interface EvalReport {
  version: 1;
  mode: "full" | "quick";
  generatedAt: string;
  /** 가상 이력의 기준일 (DEMO_TODAY) */
  today: string;
  durationSec: number;
  images: number;
  env: { node: string; cpus: number; ocrWorkers: number; concurrency: number; platform: string };
  thresholds: { minPageConfidence: number; minTextHeight: number; minFieldConfidence: number };
  sample: {
    fixtures: number;
    hospital: number;
    /** 병원 이력에서 뽑을 수 있는 서류 수(카드 전표 제외)와 수납 건수 */
    hospitalPopulation: number;
    hospitalVisits: number;
    seeds: number[];
    seedRule: string;
    hospitalRule: string;
    strata: { docType: DocType; group: string; picked: number; population: number }[];
    kcdCovered: string[];
  };
  /** 서식 견본 + 병원 이력 (카드 전표 제외), 촬영 단계별 */
  levels: Summary[];
  /** 모든 단계를 합친 것 */
  overall: Summary;
  bySet: { fixture: Summary[]; hospital: Summary[] };
  byType: Partial<Record<DocType, Summary[]>>;
  /** 촬영 시드별 (사진 1~3단계를 합친 것) */
  bySeed: { seed: number; summary: Summary }[];
  /** 혼동표: confusion[단계][정답 종류][읽은 종류] = 장수 (카드 전표 포함) */
  confusion: Record<string, Record<string, number>>[];
  /** 카드 전표(청구에 쓸 수 없는 서류)가 걸러졌는가: 단계별 [거절된 장, 전체] */
  cardSlips: Ratio[];
  mustRefer: MustReferRow[];
  known: KnownIssueRow[];
  wrongAccepts: WrongAcceptCase[];
  /** 사전 실험(spike)의 수치 — 조건이 다르다 */
  spike: { note: string; rows: { label: string; values: string[] }[]; columns: string[] };
  limits: string[];
}

export const emptyTally = (): FieldTally => ({ match: 0, wrong: 0, missing: 0 });
