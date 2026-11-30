/**
 * 미청구 탐지 평가(eval:gaps) 전용 vitest 설정. 기본 `vitest run` 에서는 tests/eval 이 빠져 있고,
 * `npm run eval:gaps`(scripts/eval-gaps.mts)가 묶음마다 이 설정으로 한 번씩 돌린다(묶음마다 기준일이 달라 프로세스를 나눈다).
 */
import path from "node:path";
import { defineConfig } from "vitest/config";

const root = path.resolve(import.meta.dirname, "../../..");

export default defineConfig({
  root,
  resolve: { alias: { "@": path.resolve(root, "src") } },
  test: {
    // DEMO_TODAY 는 scripts/eval-gaps.mts 가 묶음의 기준일로 넘긴다 (조정 묶음은 2026-11-27)
    env: { DB_PATH: ":memory:" },
    include: ["tests/eval/gaps/**/*.eval.ts"],
    testTimeout: 10 * 60 * 1000,
    disableConsoleIntercept: true,
    fileParallelism: false,
  },
});
