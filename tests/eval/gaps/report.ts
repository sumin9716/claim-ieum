/**
 * eval:gaps 결과 파일(docs/gaps-eval.json)의 모양과 사람이 읽는 보고서(docs/gaps-eval.md) 그리기. 순수 함수.
 */
import type { PersonMetrics, TotalMetrics } from "./metrics";

export type GapsSet = "tune" | "holdA" | "holdB";
export const SET_NAME: Record<GapsSet, string> = { tune: "조정 (시연 인물 다섯)", holdA: "보류 A (평가용 무작위 인물)", holdB: "보류 B (평가용 무작위 인물, 기준일 다름)" };

export interface SetResult {
  set: GapsSet;
  today: string;
  /** 잰 때 (ISO) 와 저장소 상태 */
  at: string;
  commit: string;
  /** 보류 묶음의 봉인 대조 (조정 묶음은 null) */
  seal: { sha256: string; sealed: boolean; persons: number; encounters: number; visits: number } | null;
  persons: PersonMetrics[];
  total: TotalMetrics;
  /** 보류 묶음과 조정 묶음의 건 겹침 */
  overlap: { evalRows: number; strict: number; strictRate: number; loose: number; looseRate: number; liveRows: number; liveStrict: number; liveStrictRate: number } | null;
  /** 조정 묶음만: 정답 0원인데 받을 돈으로 센 건, 놓친 건 (보류 묶음은 건별 목록을 남기지 않는다) */
  fpList?: string[];
  missList?: string[];
}

export interface GapsEvalFile {
  about: string;
  runs: { label: string; sets: Partial<Record<GapsSet, SetResult>> }[];
}

export const EMPTY_FILE: GapsEvalFile = {
  about: "npm run eval:gaps 가 쓴다. 정의는 tests/eval/gaps/README.md. 모두 가상 데이터·모의 산식 위의 값이다.",
  runs: [],
};

const MISS_LABEL: Record<string, string> = { unfindable: "현금 + 실손24 조회 불가(설계상)", not_found: "찾을 수 있었는데 못 찾음" };
const pct = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? "–" : `${(x * 100).toFixed(d)}%`);
const num = (x: number | null | undefined, d = 3) => (x === null || x === undefined ? "–" : x.toFixed(d));
const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;

function headline(r: SetResult): string[] {
  const t = r.total;
  return [
    pct(t.precision), pct(t.recall), `${t.tp}/${t.tp + t.fp}`, `${t.inRange}/${t.appOpen} (${pct(t.rangeRate)})`,
    `${t.personsSumInRange}/${t.persons}${t.personsLayeredInRange !== null ? ` · 두 겹 ${t.personsLayeredInRange}/${t.persons}` : ""}`,
    pct(t.meanAbsSumError), num(t.ndcg5), String(t.top3Zero), `${t.zeroDocs} (수수료 ${t.zeroFeeDocs})`,
    t.flagZero === null ? "필드 없음" : `${t.flagZero} / 잘못 ${t.flagGap}`,
  ];
}

export function renderMarkdown(f: GapsEvalFile): string {
  const out: string[] = [];
  out.push("# 미청구 탐지 평가 (eval:gaps)", "");
  out.push("> `npm run eval:gaps` 가 쓰는 파일입니다(손으로 고치지 않습니다). 모두 가상 인물·가상 병원 기록과 모의 산식 위의 값입니다. 측정 방법과 지표의 정의는 [tests/eval/gaps/README.md](../tests/eval/gaps/README.md)에 있습니다.", "");
  out.push("**정답**은 가상 병원 기록 전부(세부 항목까지)로 '서류를 다 읽었다면' 받을 금액을 앱의 산식으로 계산한 것이고, **앱**은 찾기 단계(낸 돈만 아는 때)에 '받을 돈'으로 센 건과 그 어림 범위·목록 순서입니다.", "");
  out.push("- **조정** 묶음은 시연 인물 다섯(김영자·이순돌·정만복·한옥분·박말순, 기준일 2026-11-27)입니다. 규칙은 이 묶음으로만 맞춥니다.");
  out.push("- **보류** 묶음 A·B 는 평가용 무작위 인물 생성기(`tests/eval/gaps/holdout/`)가 시드를 고정해 만든 다른 인물·계약 세대·진료과·보상 제외 항목·금액입니다. 6차 규칙을 고치기 전에 만들어 봉인했습니다(`SEAL.json`). **규칙을 고치는 담당은 보류 결과를 보며 고치지 않습니다** — 판마다 마지막에 한 번만 잽니다.", "");

  out.push("## 판별 비교", "");
  out.push("| 판 | 묶음 | 정밀도 | 재현율 | 맞음/받을 돈으로 셈 | 건별 범위 포함 | 인물 합계 포함 | 합계 오차(평균) | NDCG@5 | 위 3건 안 0원 | 0원 건에 요구한 서류 | '받지 못할 수도' 신호 (0원 건 / 잘못) |");
  out.push("|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const run of f.runs) {
    for (const s of ["tune", "holdA", "holdB"] as GapsSet[]) {
      const r = run.sets[s];
      if (!r) continue;
      const warn = r.seal && !r.seal.sealed ? " ⚠ 봉인과 다름" : "";
      out.push(`| ${run.label} | ${SET_NAME[s].split(" (")[0]}${warn} | ${headline(r).join(" | ")} |`);
    }
  }
  out.push("");

  for (const run of f.runs) {
    out.push(`## ${run.label}`, "");
    for (const s of ["tune", "holdA", "holdB"] as GapsSet[]) {
      const r = run.sets[s];
      if (!r) continue;
      out.push(`### ${SET_NAME[s]}`, "");
      out.push(`- 기준일 ${r.today} · 잰 때 ${r.at.slice(0, 16).replace("T", " ")} · 저장소 ${r.commit}`);
      if (r.seal) {
        out.push(`- 봉인: ${r.seal.sealed ? "SEAL.json 과 같음" : "**SEAL.json 과 다름 — 보류 값으로 쓰지 않는다**"} (spec sha256 \`${r.seal.sha256.slice(0, 16)}…\`, 인물 ${r.seal.persons} · 진료 ${r.seal.encounters}회 → 기록 ${r.seal.visits}건)`);
      }
      if (r.overlap) {
        out.push(`- 조정 묶음과의 건 겹침(같은 병원·항목·낸 돈): 평가 대상 ${r.overlap.evalRows}건 가운데 ${r.overlap.strict}건 (**${pct(r.overlap.strictRate)}**) · 같은 병원·같은 낸 돈만 보면 ${r.overlap.loose}건 (${pct(r.overlap.looseRate)}) · 미청구·기한 안 진료 전부로는 ${r.overlap.liveStrict}/${r.overlap.liveRows} (${pct(r.overlap.liveStrictRate)})`);
      }
      const t = r.total;
      out.push(`- 맞음(TP) ${t.tp} · 0원인데 받을 돈으로 셈(FP) ${t.fp} · 건너뜀(FN) ${t.fn} · 못 찾음 ${t.notFound} · 정답과 맞추지 못한 앱 건 ${t.orphans}`);
      out.push(`- 합계: 정답 ${won(t.sumTrue)} · 앱 어림 ${won(t.sumLow)} ~ ${won(t.sumHigh)} · 위 3건의 정답 금액 ${won(t.top3Money)} (가장 좋은 순서라면 ${won(t.ideal3Money)})`);
      if (Object.keys(t.missReasons ?? {}).length) out.push(`- 놓친 건의 까닭: ${Object.entries(t.missReasons ?? {}).map(([k, v]) => `${MISS_LABEL[k] ?? k} ${v}`).join(" · ")} — 설계상 찾을 수 없는 건(현금 + 실손24 조회 불가)을 빼면 재현율 ${pct(t.recallFindable)}`);
      if (Object.keys(t.fpReasons).length) out.push(`- 0원인데 받을 돈으로 센 건의 정답 쪽 사유: ${Object.entries(t.fpReasons).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
      out.push(`- NDCG@5: 목록 순서 ${num(t.ndcg5)} · 위험도 점수 순으로 다시 세우면 ${num(t.ndcg5ByRisk)} (받을 돈 건이 있는 ${t.ndcgPersons}명 평균)`);
      if (t.ndcg5Prio !== undefined) {
        out.push(`- 6차 A08 청구공백 점수 v2(\`src/lib/ai/priority.ts\` priorityOf — 모의 규칙)로 다시 세우면: NDCG@5 **${num(t.ndcg5Prio)}** · 위 3건 안 0원 ${t.top3ZeroPrio} (한 사람 최대 ${t.maxTop3ZeroPrio}) — 본체의 '받지 못할 수도' 신호 그대로(없으면 없음으로)`);
        out.push(`  · A02 신호 대용(본체에 없으면 진료과 건강검진·피부과)을 넣으면: NDCG@5 **${num(t.ndcg5PrioA02)}** · 위 3건 안 0원 ${t.top3ZeroPrioA02} (한 사람 최대 ${t.maxTop3ZeroPrioA02}) — 목록 연결(view.order)은 LOGIC-b 가 한다`);
      }
      out.push("");
      out.push("| 인물 | 계약 | 받을 돈으로 셈 | TP | FP | 놓침 | 정밀도 | 재현율 | 건별 범위 포함 | 합계: 정답 vs 앱 어림 | 합계 오차 | NDCG@5 | 위 3건 0원 | 0원 건 서류 (수수료) | 점수 v2 NDCG@5 · 위 3건 0원 (A02 대용) |");
      out.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
      for (const p of r.persons) {
        const sum = `${won(p.sumTrue)} vs ${p.sumLow === p.sumHigh ? `약 ${won(p.sumLow)}` : `${won(p.sumLow)}~${won(p.sumHigh)}`}${p.sumInRange ? " (안)" : " (밖)"}${p.layered ? ` · 두 겹 ${won(p.layered.sure)}+${won(p.layered.maybe)} ${p.layered.inRange ? "(안)" : "(밖)"}` : ""}`;
        out.push(`| ${p.name} | ${p.plan} | ${p.appOpen} | ${p.tp} | ${p.fp} | ${p.fn + p.notFound} | ${pct(p.precision)} | ${pct(p.recall)} | ${p.inRange}/${p.appOpen} | ${sum} | ${p.sumError === null ? "–" : `${p.sumError > 0 ? "+" : ""}${pct(p.sumError)}`} | ${num(p.ndcg5)} | ${p.top3Zero} | ${p.zeroDocs} (${p.zeroFeeDocs}) | ${p.ndcg5Prio === undefined ? "–" : `${num(p.ndcg5Prio)} · ${p.top3ZeroPrio} (${num(p.ndcg5PrioA02)} · ${p.top3ZeroPrioA02})`} |`);
      }
      out.push("");
      if (r.fpList?.length) {
        out.push("<details><summary>정답 0원인데 받을 돈으로 센 건 · 놓친 건 (조정 묶음)</summary>", "");
        for (const x of r.fpList) out.push(`- FP ${x}`);
        for (const x of r.missList ?? []) out.push(`- 놓침 ${x}`);
        out.push("", "</details>", "");
      }
    }
  }
  return out.join("\n");
}
