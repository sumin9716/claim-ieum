/**
 * npm run eval:assistant — 도우미 '이음이' 평가를 돌린다 (tests/eval/assistant/assistant.eval.ts 를 세트마다 vitest 로).
 *
 *   npm run eval:assistant                        조정 세트(검토 질문 67)만. docs/assistant-eval.json · docs/assistant-eval.md 의 '최근' 판을 다시 쓴다
 *   npm run eval:assistant -- --holdout           보류 세트(50)도 잰다 — 판마다 마지막에 한 번만 (규칙을 고치는 동안에는 쓰지 않는다)
 *   npm run eval:assistant -- --label "6차 후"    결과를 이 판 이름으로 적는다 (같은 이름·같은 세트만 바뀌고 다른 판은 그대로)
 *   npm run eval:assistant -- --only holdout      한 세트만 (tune | holdout)
 *   npm run eval:assistant -- --out DIR           json·md 를 docs/ 대신 이 폴더에 쓴다
 *   npm run eval:assistant -- --live              ANTHROPIC_API_KEY 를 지우지 않고 Claude 경로로 답하게 한다 (기본은 규칙 답만 — 키가 있어도 지운다)
 *   npm run eval:assistant -- --details F.json    문항별 답·채점을 F.json 에 (한 세트만 돌릴 때. 채점기 점검용 — 규칙을 고치는 담당은 보류 세트로 쓰지 않는다)
 *   npm run eval:assistant -- --seal              보류 문항 파일의 지문을 tests/eval/assistant/holdout/SEAL.json 에 새로 적는다 (다시 봉인)
 *
 * 서버·HTTP 없이 앱의 answer() 를 그대로 부른다(메모리 DB). 조정 세트는 '진행' 문항 때문에 청구서를 한 번 보내고
 * 받은 서류를 OCR 로 읽는 작업이 끝날 때까지 기다리므로 30초~1분쯤 걸린다. 프로젝트 루트에서 돌려야 한다.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";

const SETS = ["tune", "holdout"] as const;
type SetName = (typeof SETS)[number];

const args = process.argv.slice(2);
const env: Record<string, string | undefined> = { ...process.env };
let holdout = false;
let only: SetName | null = null;
const need = (i: number, name: string): string => {
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) {
    console.error(`${name} 뒤에 값이 필요합니다.`);
    process.exit(2);
  }
  return v;
};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--holdout") holdout = true;
  else if (a === "--label") env.EVAL_ASSISTANT_LABEL = need(i++, a);
  else if (a === "--out") env.EVAL_ASSISTANT_OUT = path.resolve(need(i++, a));
  else if (a === "--live") env.EVAL_ASSISTANT_LIVE = "1";
  else if (a === "--details") env.EVAL_ASSISTANT_DETAILS = path.resolve(need(i++, a));
  else if (a === "--seal") { env.EVAL_ASSISTANT_SEAL = "1"; holdout = true; }
  else if (a === "--only") {
    const v = need(i++, a);
    if (!(SETS as readonly string[]).includes(v)) { console.error(`--only 는 ${SETS.join(" | ")} 가운데 하나입니다.`); process.exit(2); }
    only = v as SetName;
  } else if (a === "--help" || a === "-h") {
    console.log("사용법: npm run eval:assistant -- [--holdout] [--label 이름] [--only tune|holdout] [--out DIR] [--details F.json] [--live] [--seal]");
    process.exit(0);
  } else {
    console.error(`모르는 옵션입니다: ${a} (--help 로 사용법을 볼 수 있습니다)`);
    process.exit(2);
  }
}

const sets: SetName[] = only ? [only] : holdout ? ["tune", "holdout"] : ["tune"];
if (sets.includes("holdout")) {
  console.log("※ 보류 세트를 잽니다. 도우미 규칙을 고치는 담당은 이 결과(와 보류 문항)를 보며 규칙을 고치지 않습니다 — 판마다 마지막에 한 번만 잽니다.");
}

const root = path.resolve(import.meta.dirname, "..");
const vitest = path.join(root, "node_modules", "vitest", "vitest.mjs");
for (const s of sets) {
  const r = spawnSync(process.execPath, [vitest, "run", "--config", "tests/eval/assistant/vitest.config.mts"], {
    cwd: root, env: { ...env, EVAL_ASSISTANT_SET: s }, stdio: "inherit",
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
