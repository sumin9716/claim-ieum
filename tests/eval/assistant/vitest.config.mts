/**
 * 도우미 평가(eval:assistant) 전용 vitest 설정. 기본 `vitest run` 에서는 tests/eval 이 빠져 있고,
 * `npm run eval:assistant`(scripts/eval-assistant.mts)가 세트마다 이 설정으로 한 번씩 돌린다.
 */
import path from "node:path";
import { defineConfig } from "vitest/config";

const root = path.resolve(import.meta.dirname, "../../..");

export default defineConfig({
  root,
  resolve: { alias: { "@": path.resolve(root, "src") } },
  test: {
    // 문항의 기대 값(건수·기한·건 금액)은 그 순간의 앱 자료로 풀지만, 질문은 2026-11-27 의 시연 데이터를 두고 적었다
    env: { DB_PATH: ":memory:", DEMO_TODAY: "2026-11-27" },
    include: ["tests/eval/assistant/**/*.eval.ts"],
    testTimeout: 10 * 60 * 1000,
    hookTimeout: 5 * 60 * 1000,
    disableConsoleIntercept: true,
    fileParallelism: false,
  },
});
