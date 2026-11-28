/**
 * OCR 평가 전용 vitest 설정. 기본 `vitest run` 에서는 tests/eval 이 빠져 있고, `npm run eval:ocr` 이 이 설정으로 돌린다.
 */
import path from "node:path";
import { defineConfig } from "vitest/config";

const root = path.resolve(import.meta.dirname, "../..");

export default defineConfig({
  root,
  resolve: { alias: { "@": path.resolve(root, "src") } },
  test: {
    // 가상 병원 이력의 날짜는 오늘을 기준으로 만들어지므로, 평가에서도 오늘을 고정한다 (언제 돌려도 같은 표본)
    env: { DB_PATH: ":memory:", DEMO_TODAY: "2026-11-27" },
    include: ["tests/eval/**/*.eval.ts"],
    exclude: ["legacy/**", "node_modules/**"],
    testTimeout: 40 * 60 * 1000,
    hookTimeout: 60 * 1000,
    // 진행 표시가 바로 보이게 한다
    disableConsoleIntercept: true,
    fileParallelism: false,
  },
});
