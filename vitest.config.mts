import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    // 가상 데이터의 날짜는 오늘을 기준으로 만들어지므로, 테스트에서는 오늘을 고정한다
    env: { DB_PATH: ":memory:", DEMO_TODAY: "2026-11-27" },
    include: ["tests/**/*.test.ts"],
    exclude: ["node_modules/**", "tests/eval/**"],
    testTimeout: 60000,
    // (6차 검증 P7) 시험은 CPU 를 다 쓰는 OCR 이 대부분이라 일꾼을 코어 수만큼 둔다(기본은 코어 수 − 1).
    // 4코어에서 190초 → 172초. 시험 수·단언은 그대로다. 사용자+시스템 CPU 합이 약 675초라 110초는 설정만으로 닿지 않는다(남은 한계).
    maxWorkers: "100%",
  },
});
