import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    // 가상 데이터의 날짜는 오늘을 기준으로 만들어지므로, 테스트에서는 오늘을 고정한다
    env: { DB_PATH: ":memory:", DEMO_TODAY: "2026-11-27" },
    include: ["tests/**/*.test.ts"],
    exclude: ["legacy/**", "node_modules/**", "tests/eval/**"],
    testTimeout: 60000,
  },
});
