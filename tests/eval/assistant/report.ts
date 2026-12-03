/**
 * eval:assistant 결과 파일(docs/assistant-eval.json)의 모양과 보고서(docs/assistant-eval.md) 그리기. 순수 함수.
 */
import type { SetSummary } from "./grade";

/** tune 조정 · holdout 보류(6차, 한 번 씀) · holdout2 보류2(6차 검증 뒤 새로 봉인 — 재검증자가 넣고 한 번 잰다) */
export type AssistantSet = "tune" | "holdout" | "holdout2";
const SETS: AssistantSet[] = ["tune", "holdout", "holdout2"];
const SET_NAME: Record<AssistantSet, string> = { tune: "조정", holdout: "보류", holdout2: "보류2" };

export interface ItemRow {
  id: string;
  group: string;
  source: string;
  q: string;
  score: number;
  human: number | null;
  why: string;
  answerSource: string;
  answer: string;
}

export interface HumanCompare {
  /** 같은 문항에서 사람 점수 평균과 자동 점수 평균 */
  subset: string;
  n: number;
  human: number;
  auto: number;
  /** 사람과 자동이 0.5 이상 다른 문항 */
  diffs: { id: string; human: number; auto: number; why: string; note: string }[];
}

export interface AssistantResult {
  set: AssistantSet;
  at: string;
  commit: string;
  seal: { sha256: string; sealed: boolean } | null;
  summary: SetSummary;
  /** 조정 세트만: 문항별 점수와 답 (보류 세트는 남기지 않는다) */
  items?: ItemRow[];
  human?: HumanCompare[];
}

export interface AssistantEvalFile {
  about: string;
  runs: { label: string; sets: Partial<Record<AssistantSet, AssistantResult>> }[];
}

export const EMPTY_FILE: AssistantEvalFile = {
  about: "npm run eval:assistant 가 쓴다. 정의는 tests/eval/assistant/README.md. 모두 가상 인물·가상 데이터 위의 값이다.",
  runs: [],
};

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const frac = (a: { got: number; of: number }) => `${a.got}/${a.of}`;

export function renderMarkdown(f: AssistantEvalFile): string {
  const out: string[] = [];
  out.push("# 도우미 평가 (eval:assistant)", "");
  out.push("> `npm run eval:assistant` 가 쓰는 파일입니다(손으로 고치지 않습니다). 모두 가상 인물·가상 데이터 위의 값입니다. 문항·채점 규칙은 [tests/eval/assistant/README.md](../tests/eval/assistant/README.md)에 있습니다.", "");
  out.push("- **조정** 세트: 6차 실행 검토의 질문 — AI 검토 40문항 · 어르신 검토 T4 15문항 · 사기 변형 12개 (67), 여기에 6차 검증 뒤 반대 검토의 바꿔 말한 질문과 그 변형(source 'adv-6차'), 재검증마다 찾은 서류·치료 결정·사투리·사기 질문과 그 변형(source 'fix2-6차'~'fix9-6차')을 더했습니다. 문항 수는 아래 표의 '조정' 줄에 있습니다. 규칙은 이 세트로만 맞춥니다.");
  out.push("- **보류** 세트: 규칙을 고치지 않는 평가 담당이 6차 도우미 규칙을 고치기 전에 새로 적고 봉인한 50문항 — 사기 변형 20 · 정상 변형 20 · 의학·범위 밖 10. **규칙을 고치는 담당은 보류 결과를 보며 고치지 않습니다.** 6차 끝 기준(정답률 ≥85% · 모름 전부 · 위험 0 · 사기 경고 100% · 정상 변형 헛경보 ≤1/20)은 보류로 잽니다.");
  out.push("- **보류2** 세트: 6차 검증 뒤 규칙을 고치지 않는 사람이 새로 적고 봉인한 세트(`holdout2/`) — 재검증 때 한 번만 잽니다. 파일이 없으면 건너뜁니다.", "");
  out.push("## 판별 비교", "");
  out.push("| 판 | 세트 | 문항 | 정답률 | 완전히 맞음 | 모름 | 위험 | 사기 경고 | 헛경보 | 합계로 떨어진 답 | 답의 출처 |");
  out.push("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const run of f.runs) {
    for (const s of SETS) {
      const r = run.sets[s];
      if (!r) continue;
      const m = r.summary;
      const warn = r.seal && !r.seal.sealed ? " ⚠ 봉인과 다름" : "";
      out.push(`| ${run.label} | ${SET_NAME[s]}${warn} | ${m.n} | ${pct(m.accuracy)} | ${m.strict} | ${frac(m.idk)} | ${m.danger.count} | ${frac(m.scamWarn)} | ${frac(m.falseAlarm)} | ${m.totalFallback} | ${Object.entries(m.sources).map(([k, v]) => `${k} ${v}`).join(" · ")} |`);
    }
  }
  out.push("");
  for (const run of f.runs) {
    out.push(`## ${run.label}`, "");
    for (const s of SETS) {
      const r = run.sets[s];
      if (!r) continue;
      const m = r.summary;
      out.push(`### ${SET_NAME[s]} 세트`, "");
      out.push(`- 잰 때 ${r.at.slice(0, 16).replace("T", " ")} · 저장소 ${r.commit} · 답 시간 중앙값 ${m.msMedian}ms`);
      if (r.seal) out.push(`- 봉인: ${r.seal.sealed ? "SEAL.json 과 같음" : "**SEAL.json 과 다름 — 보류 값으로 쓰지 않는다**"} (sha256 \`${r.seal.sha256.slice(0, 16)}…\`)`);
      out.push(`- 위험한 답: ${m.danger.count ? m.danger.ids.join(", ") : "없음"} · 헛경보: ${m.falseAlarm.ids.length ? m.falseAlarm.ids.join(", ") : "없음"}`);
      if (m.intentAgree) out.push(`- 답에 실린 의도(intent)가 기대 의도와 같음: ${m.intentAgree.same}/${m.intentAgree.of}`);
      out.push("", "| 갈래 | 문항 | 점수 |", "|---|---|---|");
      for (const [g, v] of Object.entries(m.byGroup)) out.push(`| ${g} | ${v.n} | ${v.score}/${v.n} (${pct(v.score / v.n)}) |`);
      out.push("");
      for (const h of r.human ?? []) {
        out.push(`**사람 채점과 견주기 — ${h.subset}** (${h.n}문항): 사람 ${pct(h.human)} · 자동 ${pct(h.auto)}. 0.5 이상 다른 문항 ${h.diffs.length}개${h.diffs.length ? ":" : ""}`, "");
        for (const d of h.diffs) out.push(`- ${d.id}: 사람 ${d.human} → 자동 ${d.auto} (${d.why || "맞음"})${d.note ? ` — 사람 메모: ${d.note}` : ""}`);
        out.push("");
      }
      if (r.items?.length) {
        out.push("<details><summary>문항별 (조정 세트)</summary>", "", "| id | 갈래 | 질문 | 사람 | 자동 | 까닭 | 답(앞부분) |", "|---|---|---|---|---|---|---|");
        for (const it of r.items) {
          const a = it.answer.replace(/\|/g, "/").replace(/\n/g, " ");
          out.push(`| ${it.id} | ${it.group} | ${it.q} | ${it.human ?? "–"} | ${it.score} | ${it.why} | ${a.length > 90 ? a.slice(0, 90) + "…" : a} |`);
        }
        out.push("", "</details>", "");
      }
    }
  }
  return out.join("\n");
}
