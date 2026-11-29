/**
 * npm run eval:ocr — OCR 평가를 돌린다 (tests/eval/ocr.eval.ts 를 vitest 로).
 *
 *   npm run eval:ocr                 전체. docs/ocr-eval.json · docs/ocr-eval.md 를 다시 쓴다
 *   npm run eval:ocr -- --quick      2~3분. 결과는 임시 폴더에 쓰고 docs/ 는 건드리지 않는다
 *   npm run eval:ocr -- --seeds 2    모든 서류를 두 시드로 찍는다
 *   npm run eval:ocr -- --sample 60  병원 이력에서 뽑는 장수
 *   npm run eval:ocr -- --out DIR    json·md 를 쓸 폴더
 *   npm run eval:ocr -- --cases DIR  틀린 값이 통과한 사례의 이미지·읽은 값을 남길 폴더
 *   npm run eval:ocr -- --jobs 3     나란히 읽을 장수 (기본 2)
 *   npm run eval:ocr -- --report-only  다시 읽지 않고 지난 실행의 낱장 기록으로 보고서만 다시 쓴다
 *   npm run eval:ocr -- --photo-seeds 505,606  사진 시드를 바꾼다 (규칙을 맞출 때 본 사진과 다른 사진으로 재 볼 때. --out 과 함께 쓴다)
 *                                    505,606 은 3차 수정의 보류 집합이었다(docs/ocr-eval-heldout2.md — 4차에서 그 결과로 청구이음 규칙을 더해 이제는 보류가 아니다), 303,404 는 2차 때의 보류 집합(docs/ocr-eval-heldout.md)
 *
 * vitest 는 모르는 옵션을 받으면 멈추므로, 옵션을 환경 변수로 옮겨 준다.
 * 프로젝트 루트에서 돌려야 한다(서류 글꼴과 OCR 언어 데이터를 현재 폴더 기준으로 찾는다).
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";

const args = process.argv.slice(2);
const env: Record<string, string | undefined> = { ...process.env };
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
  if (a === "--quick") env.EVAL_QUICK = "1";
  else if (a === "--seeds") env.EVAL_SEEDS = need(i++, a);
  else if (a === "--sample") env.EVAL_HOSPITAL_DOCS = need(i++, a);
  else if (a === "--out") env.EVAL_OUT_DIR = path.resolve(need(i++, a));
  else if (a === "--cases") env.EVAL_CASES_DIR = path.resolve(need(i++, a));
  else if (a === "--jobs") env.EVAL_CONCURRENCY = need(i++, a);
  else if (a === "--report-only") env.EVAL_REPORT_ONLY = "1";
  else if (a === "--photo-seeds") env.EVAL_PHOTO_SEEDS = need(i++, a);
  else if (a === "--help" || a === "-h") {
    console.log("사용법: npm run eval:ocr -- [--quick] [--seeds 1|2] [--sample N] [--out DIR] [--cases DIR] [--jobs N] [--report-only] [--photo-seeds A,B]");
    process.exit(0);
  } else {
    console.error(`모르는 옵션입니다: ${a} (--help 로 사용법을 볼 수 있습니다)`);
    process.exit(2);
  }
}

const root = path.resolve(import.meta.dirname, "..");
const vitest = path.join(root, "node_modules", "vitest", "vitest.mjs");
const r = spawnSync(process.execPath, [vitest, "run", "--config", "tests/eval/vitest.config.mts", "tests/eval/ocr.eval.ts"], {
  cwd: root, env, stdio: "inherit",
});
process.exit(r.status ?? 1);
