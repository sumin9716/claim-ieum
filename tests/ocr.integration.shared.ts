/**
 * 서류 판독 통합 테스트의 공용 도구 — 채점·평가·표본. 6차 A11 에서 tests/ocr.integration*.test.ts 를 사진 단계별 파일로 나누며 옮겼다
 * (테스트 수는 그대로). 이 파일은 *.test.ts 가 아니라 vitest 가 따로 돌리지 않는다.
 *
 * 자체 기준(업계 공개 벤치마크가 없어 직접 정했다):
 *   깨끗한 이미지: 분류 100%, 금액 항목 완전일치 ≥ 95%, 식별 항목(영수증번호·기간·환자 성명) ≥ 90%
 *   사진 1단계: 금액 ≥ 90% / 2단계: ≥ 75%
 *   가장 중요한 기준: 틀린 금액이 status "ok" 로 통과하는 서류 0장 (모든 단계)
 * 정답과 템플릿 좌표는 채점에만 쓴다. 느린 테스트라 열화 단계는 표본을 줄여 돌린다.
 */
import { renderDoc, simulatePhoto } from "@/lib/docs";
import { fixtureSet } from "@/lib/docs/fixtures";
import { assessDoc, readDocument } from "@/lib/ocr";
import type { DocModel, FieldKey, ParsedDoc } from "@/lib/types";

export const MONEY: FieldKey[] = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"];
const IDS: FieldKey[] = ["receiptNo", "periodStart", "periodEnd", "patientName"];
/** 띄어쓰기는 OCR 이 흔들리므로 빼고 견준다 */
const norm = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, "") : v);

export interface Tally { n: number; cls: number; money: [number, number]; ids: [number, number]; wrongOk: string[]; status: Record<string, number>; ms: number }
const newTally = (): Tally => ({ n: 0, cls: 0, money: [0, 0], ids: [0, 0], wrongOk: [], status: {}, ms: 0 });
export const pct = ([a, b]: [number, number]) => (b ? (100 * a) / b : 100);

function grade(m: DocModel, p: ParsedDoc, t: Tally, tag: string): void {
  const truth = m.truth as unknown as Record<string, unknown>;
  let moneyWrong = false;
  for (const k of MONEY) {
    if (truth[k] === null) continue;
    t.money[1]++;
    if (p.fields[k]?.value === truth[k]) t.money[0]++;
    else moneyWrong = true;
  }
  for (const k of IDS) {
    if (truth[k] === null) continue;
    // 카드 전표에는 진료 시작일이 아니라 결제일(= 종료일)만 찍힌다
    if (m.docType === "card_slip" && k === "periodStart") continue;
    t.ids[1]++;
    if (norm(p.fields[k]?.value ?? null) === norm(truth[k])) t.ids[0]++;
  }
  const a = assessDoc(p);
  t.n++;
  if (p.docType === m.docType) t.cls++;
  t.status[a.status] = (t.status[a.status] ?? 0) + 1;
  t.ms += p.ms;
  if (a.status === "ok" && moneyWrong) t.wrongOk.push(tag);
}

/** 서류를 두 장씩 나란히 읽는다 (워커 2개) */
export async function evaluate(models: DocModel[], level: 0 | 1 | 2 | 3): Promise<{ total: Tally; byType: Record<string, Tally>; parsed: ParsedDoc[] }> {
  const total = newTally();
  const byType: Record<string, Tally> = {};
  const parsed: ParsedDoc[] = new Array(models.length);
  let next = 0;
  const run = async () => {
    while (next < models.length) {
      const i = next++;
      const m = models[i];
      const png = renderDoc(m);
      const p = await readDocument(level === 0 ? png : await simulatePhoto(png, level, i + 1));
      parsed[i] = p;
      const tag = `${m.docType}#${i}@L${level}`;
      grade(m, p, total, tag);
      grade(m, p, (byType[m.docType] ??= newTally()), tag);
    }
  };
  await Promise.all([run(), run()]);
  return { total, byType, parsed };
}

export function report(level: number, r: { total: Tally; byType: Record<string, Tally> }): void {
  const row = (name: string, t: Tally) =>
    `  ${name.padEnd(18)} n=${String(t.n).padStart(2)} 분류 ${t.cls}/${t.n}  금액 ${pct(t.money).toFixed(1)}% (${t.money[0]}/${t.money[1]})  식별 ${pct(t.ids).toFixed(1)}% (${t.ids[0]}/${t.ids[1]})  판정 ${JSON.stringify(t.status)}  ${(t.ms / t.n).toFixed(0)}ms/장`;
  const lines = [`[OCR 평가] 단계 ${level}`, ...Object.keys(r.byType).sort().map((k) => row(k, r.byType[k])), row("전체", r.total)];
  console.log(lines.join("\n"));
}

export const ALL = fixtureSet();
/** 열화 단계용 표본: 서류 종류·서식 판·글꼴이 고루 들어가게 고른 11장 */
export const SAMPLE = [0, 2, 5, 7, 9, 12, 14, 15, 19, 22, 24].map((i) => ALL[i]);
export const SMALL = [0, 2, 5, 9, 12, 14, 19, 24].map((i) => ALL[i]);
