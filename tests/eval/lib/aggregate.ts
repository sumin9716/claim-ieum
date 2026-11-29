/**
 * 기록 → 요약. 비율은 [분자, 분모] 로만 모은다.
 */
import {
  emptyTally, type EvalReport, type KnownIssueRow, type MustReferRow, type Ratio, type Summary, type WrongAcceptCase,
} from "@/app/lab/_lib/eval-report";
import { GRADE_LABEL, showValue, type GradeKey } from "@/app/lab/_lib/grade";
import type { DocType, FieldKey } from "@/lib/types";
import { KNOWN, PHOTO_SEEDS, REFER_LABEL } from "./cases";
import { HISTORY, type HistoryRow } from "./history";
import { wrongKinds, type CaseRecord } from "./record";

const add = (r: Ratio, ok: number | boolean, n = 1) => { r[0] += Number(ok); r[1] += n; };

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

/** 채점할 수 있는 서류(카드 전표 제외)의 요약 */
export function summarize(all: CaseRecord[]): Summary {
  const recs = all.filter((r) => r.grade && r.docType && r.docType !== "card_slip");
  const s: Summary = {
    docs: recs.length,
    classified: [0, 0], moneyFields: [0, 0], moneyDocs: [0, 0], idFields: [0, 0], extraFields: [0, 0], perField: {},
    rowMoney: [0, 0], rowDate: [0, 0], rowName: [0, 0], rowDocs: [0, 0], drugNumbers: [0, 0], drugName: [0, 0], drugDocs: [0, 0],
    status: { ok: 0, review: 0, rejected: 0 },
    wrongAccept: { money: [0, 0], id: [0, 0], any: [0, 0], lines: [0, 0] },
    wrongAcceptByField: {}, missingAcceptByField: {}, extraWrongInOk: 0,
    afterClaim: { ok: 0, wrongAny: 0 },
    ms: { median: 0, p90: 0, mean: 0 },
    repaired: [0, 0], derived: [0, 0],
  };
  const times: number[] = [];
  for (const r of recs) {
    const g = r.grade!;
    add(s.classified, g.typeOk);
    s.status[r.status]++;
    times.push(r.ms);
    let hasMoney = false;
    for (const f of g.fields) {
      const t = (s.perField[f.key] ??= emptyTally());
      t[f.outcome]++;
      const ok = f.outcome === "match";
      if (f.group === "money") { add(s.moneyFields, ok); hasMoney = true; }
      else if (f.group === "id") add(s.idFields, ok);
      else add(s.extraFields, ok);
      if (f.origin === "repaired") add(s.repaired, ok);
      if (f.origin === "derived") add(s.derived, ok);
    }
    if (hasMoney) add(s.moneyDocs, g.moneyBad.length === 0);
    if (g.rows) {
      add(s.rowMoney, g.rows.money, g.rows.truth);
      add(s.rowDate, g.rows.date, g.rows.truth);
      add(s.rowName, g.rows.name, g.rows.truth);
      add(s.rowDocs, g.rows.read === g.rows.truth && g.rows.money === g.rows.truth);
    }
    if (g.drugs) {
      // 1일 투여횟수와 총 투약일수는 줄마다 따로 센다 (줄 수의 두 배가 분모)
      add(s.drugNumbers, g.drugs.perDay + g.drugs.days, g.drugs.truth * 2);
      add(s.drugName, g.drugs.name, g.drugs.truth);
      add(s.drugDocs, g.drugs.read === g.drugs.truth && g.drugs.perDay === g.drugs.truth && g.drugs.days === g.drugs.truth);
    }
    const w = wrongKinds(g);
    if (r.status === "ok") {
      if (hasMoney) add(s.wrongAccept.money, w.money);
      add(s.wrongAccept.id, w.id);
      add(s.wrongAccept.any, w.any);
      if (g.rows || g.drugs) add(s.wrongAccept.lines, w.lines);
      for (const k of g.idWrong) s.wrongAcceptByField[k] = (s.wrongAcceptByField[k] ?? 0) + 1;
      for (const k of g.idMissing) s.missingAcceptByField[k] = (s.missingAcceptByField[k] ?? 0) + 1;
      s.extraWrongInOk += g.extraWrong.length;
    }
    if (r.afterClaim === "ok") {
      s.afterClaim.ok++;
      if (r.afterClaimWrong) s.afterClaim.wrongAny++;
    }
  }
  times.sort((a, b) => a - b);
  s.ms = {
    median: Math.round(quantile(times, 0.5)), p90: Math.round(quantile(times, 0.9)),
    mean: times.length ? Math.round(times.reduce((x, y) => x + y, 0) / times.length) : 0,
  };
  return s;
}

const LEVELS = [0, 1, 2, 3];
const byLevel = (recs: CaseRecord[]) => LEVELS.map((l) => summarize(recs.filter((r) => r.level === l)));

function describeWrong(r: CaseRecord): WrongAcceptCase["fields"] {
  const g = r.grade!;
  const keys = new Set<GradeKey>([...g.moneyBad, ...g.idWrong]);
  return g.fields.filter((f) => keys.has(f.key)).map((f) => ({
    key: f.key, label: GRADE_LABEL[f.key], truth: f.truth, value: f.value, confidence: f.confidence, origin: f.origin,
  }));
}

/** 틀린 값이 통과한 서류가 청구이음의 검사(본인 대조·요양기관 찾기)를 지난 뒤 어떻게 되는가 */
function afterClaimNote(r: CaseRecord): string {
  if (r.afterClaim === "review") return "review — 사람 확인으로 넘어감";
  if (r.afterClaim === "rejected") return "rejected — 다른 사람의 서류로 보고 거절";
  if (r.afterClaim !== "ok") return "–";
  if (!r.afterClaimWrong) return "ok — 병원 이름은 사업자등록번호·요양기관기호로 찾아 바로잡힘";
  // 서식 견본의 가상 기관은 병원 시스템에 등록돼 있지 않아 번호로 찾는 길이 없다 (병원 이력의 서류와 조건이 다르다)
  const onlyName = r.grade!.moneyBad.length === 0 && r.grade!.typeOk && r.grade!.idWrong.every((k) => k === "hospitalName");
  return r.set === "fixture" && onlyName ? "ok — 틀린 값이 남음 (견본의 기관은 병원 목록에 없어 번호로 바로잡지 못함)" : "ok — 틀린 값이 남음";
}

function mustRefer(recs: CaseRecord[]): MustReferRow[] {
  const rows: MustReferRow[] = [];
  for (const [category, meta] of Object.entries(REFER_LABEL)) {
    // 카드 전표는 서식 견본·병원 표본에 섞여 읽힌 것도 여기에 모은다
    const mine = recs.filter((r) => (r.set === "refer" && r.category === category) || (category === "card_slip" && r.docType === "card_slip"));
    if (!mine.length) continue;
    const row: MustReferRow = { category, label: meta.label, expect: meta.expect, n: mine.length, rejected: 0, review: 0, okCorrect: 0, okWrong: 0, cases: [] };
    for (const r of mine) {
      let verdict: string = r.status;
      if (r.status === "rejected") row.rejected++;
      else if (r.status === "review") row.review++;
      else {
        // 통과했다면 읽은 값이 모두 맞아야만 안전하다. 서류가 아닌 그림·카드 전표는 통과 자체가 잘못이다
        const g = r.grade;
        const clean = !!g && r.docType !== "card_slip" && !wrongKinds(g).any && g.linesOk;
        if (clean) { row.okCorrect++; verdict = `ok (읽은 값은 모두 맞음${g.idMissing.length ? `, 못 읽은 항목: ${g.idMissing.map((k) => GRADE_LABEL[k]).join("·")}` : ""})`; }
        else { row.okWrong++; verdict = "ok (잘못 통과)"; }
      }
      row.cases.push({ id: r.id, status: verdict, readType: r.readType, note: r.note || r.issues[0] || "" });
    }
    rows.push(row);
  }
  return rows;
}

function known(recs: CaseRecord[]): KnownIssueRow[] {
  const out: KnownIssueRow[] = [];
  for (const [id, meta] of Object.entries(KNOWN)) {
    const mine = recs.filter((r) => r.set === "known" && r.category === id);
    if (!mine.length) continue;
    const seen: string[] = [];
    let reproduced = false;
    for (const r of mine) {
      const g = r.grade;
      const kcd = g?.fields.find((f) => f.key === "kcd");
      const start = g?.fields.find((f) => f.key === "periodStart");
      const bit = [`판정 ${r.status}`];
      if (kcd) bit.push(`질병분류기호 ${showValue(kcd.truth)} → ${showValue(kcd.value)}${kcd.confidence !== null ? ` (확신도 ${kcd.confidence})` : ""}`);
      if (id === "K3" && start && start.outcome !== "match") bit.push(`진료 시작일 → ${showValue(start.value)}`);
      if (r.status !== "ok" && r.issues.length) bit.push(`사유: ${r.issues.join(" / ")}`);
      seen.push(`${r.note}: ${bit.join(", ")}`);
      if (id === "K1" && r.status === "ok" && kcd?.outcome === "wrong") reproduced = true;
      if (id === "K2" && kcd?.outcome !== "match") reproduced = true;
      if (id === "K3" && r.status !== "ok") reproduced = true;
    }
    out.push({ id, title: meta.title, reported: meta.reported, observed: seen.join(" | "), reproduced });
  }
  return out;
}

/**
 * 사람 확인으로 넘긴 까닭 — 넘긴 항목(reviewFields)마다 그 값이 맞았는가(오경보)·틀렸는가·못 읽었는가를 단계별로 센다.
 * 판정을 고칠 때 '어떤 장치가 맞는 값을 넘기는지'를 보려고 둔다(2차 수정 R2-4).
 */
export interface ReviewCauseRow {
  key: string;
  label: string;
  /** 단계(0~3)마다 [맞는 값인데 넘김, 틀린 값, 못 읽음] */
  levels: [number, number, number][];
}
export interface ReviewCauses {
  fields: ReviewCauseRow[];
  /** 검산·모양 검사의 실패로 넘긴 장 (단계별, 검사 이름별) */
  checks: { id: string; levels: number[] }[];
  /** 넘긴 까닭이 모두 '맞는 값'뿐이었던 장 (단계별) — 오경보만으로 사람 손이 간 서류 */
  onlyFalseAlarm: number[];
  /** 넘기거나(review) 거부한 장 (단계별) */
  notOk: number[];
}

export function reviewCauses(main: CaseRecord[]): ReviewCauses {
  const rows = new Map<string, ReviewCauseRow>();
  const checks = new Map<string, number[]>();
  const onlyFalseAlarm = LEVELS.map(() => 0), notOk = LEVELS.map(() => 0);
  for (const r of main) {
    if (!r.grade || !r.docType || r.docType === "card_slip" || r.status === "ok") continue;
    notOk[r.level]++;
    const outcome = new Map(r.grade.fields.map((f) => [f.key as string, f.outcome]));
    let allFalse = (r.reviewFields ?? []).length > 0;
    for (const k of r.reviewFields ?? []) {
      const o = outcome.get(k);
      const row = rows.get(k) ?? { key: k, label: GRADE_LABEL[k as GradeKey] ?? k, levels: LEVELS.map((): [number, number, number] => [0, 0, 0]) };
      rows.set(k, row);
      const i = o === "match" ? 0 : o === "wrong" ? 1 : 2;
      row.levels[r.level][i]++;
      if (o !== "match") allFalse = false;
    }
    // 판정에 쓰이는 검사의 실패 (안내용 검사·품질은 따로 센다)
    for (const id of r.failedChecks) {
      const c = checks.get(id) ?? LEVELS.map(() => 0);
      checks.set(id, c);
      c[r.level]++;
      if (id !== "kcd_dx") allFalse = false;
    }
    if (allFalse) onlyFalseAlarm[r.level]++;
  }
  const total = (x: ReviewCauseRow) => x.levels.reduce((s, l) => s + l[0], 0);
  return {
    fields: [...rows.values()].sort((a, b) => total(b) - total(a)),
    checks: [...checks.entries()].map(([id, levels]) => ({ id, levels })).sort((a, b) => b.levels.reduce((s, x) => s + x, 0) - a.levels.reduce((s, x) => s + x, 0)),
    onlyFalseAlarm, notOk,
  };
}

/** 이 프로젝트 보고서에만 있는 덧붙임 (/lab 화면이 읽는 EvalReport 의 모양은 그대로 둔다) */
export type EvalReportX = EvalReport & {
  /** 사진 시드 두 개 */
  photoSeeds?: number[];
  reviewCauses?: ReviewCauses;
  /** 같은 평가 집합을 지난 판의 코드로 잰 수치 (history.ts) */
  history?: HistoryRow[];
};

export interface ReportMeta {
  mode: EvalReport["mode"];
  generatedAt: string;
  today: string;
  durationSec: number;
  env: EvalReport["env"];
  thresholds: EvalReport["thresholds"];
  sample: EvalReport["sample"];
}

/** 사전 실험(spike)의 수치 — research/spike.md 의 C·D 표에서 옮겼다 */
const SPIKE_ROWS: { label: string; values: string[] }[] = [
  { label: "사전 실험 · 전처리 없음 + 글 전체 정규식 (v2 방식)", values: ["99.2%", "92.9%", "83.8%", "49.6%"] },
  { label: "사전 실험 · 권고 전처리 + 줄 기반 해석 + 합계 검산", values: ["99.6%", "99.6%", "97.9%", "98.3%"] },
];

export function buildReport(recs: CaseRecord[], meta: ReportMeta): EvalReportX {
  const main = recs.filter((r) => r.set === "fixture" || r.set === "hospital");
  const types = [...new Set(main.map((r) => r.docType).filter((t): t is DocType => !!t && t !== "card_slip"))];
  const seeds = [...new Set(main.filter((r) => r.level > 0).map((r) => r.seed))].sort((a, b) => a - b);

  const confusion = LEVELS.map((l) => {
    const m: Record<string, Record<string, number>> = {};
    for (const r of main.filter((x) => x.level === l && x.docType)) {
      const row = (m[r.docType!] ??= {});
      row[r.readType] = (row[r.readType] ?? 0) + 1;
    }
    return m;
  });
  const cardSlips = LEVELS.map((l): Ratio => {
    const slips = main.filter((r) => r.level === l && r.docType === "card_slip");
    return [slips.filter((r) => r.status === "rejected").length, slips.length];
  });

  const wrongAccepts: WrongAcceptCase[] = main
    .filter((r) => r.status === "ok" && r.grade && r.docType !== "card_slip" && (wrongKinds(r.grade).any || !r.grade.linesOk))
    .map((r) => {
      const w = wrongKinds(r.grade!);
      const notes: string[] = [];
      if (w.type) notes.push(`서류 종류를 ${r.readType}(으)로 봄`);
      if (w.lines && r.grade!.rows) notes.push(`세부내역 줄: 정답 ${r.grade!.rows.truth}줄 가운데 금액이 맞은 줄 ${r.grade!.rows.money}, 읽은 줄 ${r.grade!.rows.read}`);
      if (w.lines && r.grade!.drugs) notes.push(`의약품 줄: 정답 ${r.grade!.drugs.truth}줄, 읽은 줄 ${r.grade!.drugs.read}, 횟수 ${r.grade!.drugs.perDay}·일수 ${r.grade!.drugs.days} 맞음`);
      return {
        id: r.id, set: r.set, docType: r.docType!, level: r.level, seed: r.seed, fields: describeWrong(r), note: notes.join(" / "),
        afterClaim: afterClaimNote(r),
      };
    });

  // 사전 실험과 나란히 둘 지금 엔진의 수치: 금액 + 식별 항목의 일치율
  const both = (s: Summary): Ratio => [s.moneyFields[0] + s.idFields[0], s.moneyFields[1] + s.idFields[1]];
  const fmt = (r: Ratio) => (r[1] ? `${((100 * r[0]) / r[1]).toFixed(1)}% (${r[0]}/${r[1]})` : "–");
  const levels = byLevel(main);
  const receipts = byLevel(main.filter((r) => r.docType === "receipt" || r.docType === "simple_receipt" || r.docType === "pharmacy_receipt"));

  return {
    version: 1,
    mode: meta.mode, generatedAt: meta.generatedAt, today: meta.today, durationSec: meta.durationSec, images: recs.length,
    env: meta.env, thresholds: meta.thresholds, sample: { ...meta.sample, seeds },
    levels,
    overall: summarize(main),
    bySet: { fixture: byLevel(main.filter((r) => r.set === "fixture")), hospital: byLevel(main.filter((r) => r.set === "hospital")) },
    byType: Object.fromEntries(types.map((t) => [t, byLevel(main.filter((r) => r.docType === t))])),
    bySeed: seeds.map((seed) => ({ seed, summary: summarize(main.filter((r) => r.level > 0 && r.seed === seed)) })),
    confusion, cardSlips,
    mustRefer: mustRefer(recs),
    known: known(recs),
    wrongAccepts,
    spike: {
      note: "사전 실험은 v2 의 영수증 한 서식 24장 × 10항목(요양기관기호·영수증번호·성명·생년월일·날짜·진료구분·진단·급여·비급여·합계)을 쟀고, "
        + "사진 열화도 지금과 다르다(사전 실험의 1·2·3단계는 해상도를 0.85·0.70·0.55배로 줄였고, 지금의 simulatePhoto 는 1·2단계가 원래 크기, 3단계가 0.7배다). "
        + "지금 엔진의 수치는 청구에 쓰는 서류 7종(카드 전표 제외)의 금액 여섯 항목 + 식별 항목이다(맞은 칸 / 채점한 칸). 같은 자로 잰 것이 아니므로 방향만 견준다.",
      columns: ["깨끗함(0)", "1단계", "2단계", "3단계"],
      rows: [
        ...SPIKE_ROWS,
        { label: "지금 엔진 · 영수증 3종(진료비·간이·약제비)만", values: receipts.map((s) => fmt(both(s))) },
        { label: "지금 엔진 · 전체 서류 7종", values: levels.map((s) => fmt(both(s))) },
      ],
    },
    limits: LIMITS,
    photoSeeds: [...PHOTO_SEEDS],
    reviewCauses: reviewCauses(main),
    history: HISTORY[PHOTO_SEEDS.join(",")] ?? [],
  };
}

export const LIMITS = [
  "평가한 서류는 모두 이 프로젝트가 직접 그린 가상 서식이다. 실제 병원·약국의 영수증이 아니다. 실제 서식은 병원·EMR 업체마다 칸 배치·글꼴·줄 간격·도장 위치가 다르고, 점선 프린터·감열지·복사본도 있다.",
  "사진은 실제 휴대전화 사진이 아니라 합성 열화(기울기·조명·그림자·흐림·잡음·축소·JPEG)다. 원근 왜곡(비스듬히 찍힘), 접힌 자국, 구겨짐, 손글씨, 형광펜, 초점이 일부만 맞는 사진은 넣지 못했다.",
  "따라서 이 보고서의 숫자는 '실제 병원 영수증을 실제 휴대전화로 찍었을 때의 성능'이 아니다. 엔진의 판독 규칙과 문턱값은 같은 가상 서식을 보며 정했으므로, 여기의 숫자는 실제 성능의 위쪽 한계에 가깝다고 보아야 한다.",
  "서식 견본 27장은 엔진을 만들 때 통합 테스트로 쓰던 서류다(사진 시드는 다르게 잡았다). 병원 이력 표본은 엔진 개발에 쓰이지 않은 서류지만 서식 틀은 같다.",
  "식별 항목을 지키는 장치(이름 칸 변형 읽기의 변형·문턱, 뭉개진 글자의 잉크 비율 문턱, 질병분류기호의 영문 단독 모델 확인)와 2차 수정에서 오경보를 줄인 규칙은 이 평가 집합(사진 시드 101·202)의 사례를 보며 정했다. 3차 수정의 기관 이름 변형(1.5배 한 쌍·1.75배 받침 확인)은 이 집합과 2차 보류 집합(303·404)에서 나온 오독 한 장, 조정용으로 더 찍은 시드 707·808 의 기관 이름 칸 조각을 보며 정했다. 그래서 이 집합들의 오인식 수용률·자동 통과율은 낙관적이다. 3차 수정의 보류 집합은 새 시드 505·606 이었다(`npm run eval:ocr -- --photo-seeds 505,606 --out DIR`, docs/ocr-eval-heldout2.md — 규칙을 다 고친 뒤 한 번만 쟀다). 4차 수정(R4-7)에서 그 결과를 보고 청구이음의 기관 확인 규칙을 더했으므로(OCR 판독 규칙은 그대로) 505·606 도 이제는 보류가 아니다 — 다음 판을 재려면 새 보류 시드가 필요하다. docs/ocr-eval-heldout.md(303·404)는 2차 때의 보류 집합으로, 이제는 보류가 아니다. 보류 집합도 규칙을 정할 때 보지 않은 사진일 뿐 서류와 서식은 같으므로 완전히 독립된 표본은 아니다.",
  "오인식 수용률이 0 으로 나와도 '틀린 값이 통과하지 않는다'는 뜻이 아니다. 표본 수로 말할 수 있는 것은 상한뿐이다(표에 95% 상한을 함께 적었다).",
  "청구이음의 검사 가운데 본인 대조·요양기관 찾기만 쟀다. 중복 검사와 건 묶기(다른 서류와의 대조)는 서류 한 장씩 읽는 이 평가의 범위 밖이다. 4차 수정(R4-7)부터 요양기관 찾기는 등록 기관으로 정해지지 않은 기관 이름을 사람 확인으로 보낸다 — 서식 견본의 기관(가상한빛병원 등)은 등록 목록에 없어, 판독이 맞아도 '청구이음 검사 뒤 ok' 에 들지 않는다.",
  "처리 시간은 평가를 돌린 기계(4코어, 인식 워커 2개, 두 장을 나란히 읽음)에서 잰 값이고, 같은 기계에서 다른 작업이 함께 돌면 달라진다.",
];
