/**
 * OCR 평가 — "이 OCR 을 믿어도 되는가"에 숫자로 답한다.
 * `npm run eval:ocr` (scripts/eval-ocr.mts)이 이 파일을 vitest 로 돌린다. 기본 `vitest run` 에서는 빠져 있다.
 *
 * 환경 변수 (scripts/eval-ocr.mts 가 명령줄 옵션을 옮겨 준다)
 *   EVAL_QUICK=1          빠른 실행 (2~3분)
 *   EVAL_HOSPITAL_DOCS=n  병원 이력에서 뽑을 장수
 *   EVAL_SEEDS=1|2        사진 한 조건에 쓸 시드 수
 *   EVAL_PHOTO_SEEDS=a,b  사진 시드 두 개 (기본 101,202 — 다른 시드는 맞춘 표본과 재는 표본을 나눠 볼 때)
 *   EVAL_CONCURRENCY=n    나란히 읽을 장수 (기본 2 — 인식 워커 수와 같다)
 *   EVAL_OUT_DIR          json·md 를 쓸 폴더 (전체 실행의 기본은 docs/)
 *   EVAL_CASES_DIR        틀린 값이 통과한 사례를 남길 폴더
 *   EVAL_TMP_DIR          낱장 기록(디버깅용)과 빠른 실행의 결과를 둘 폴더 (기본은 OS 임시 폴더)
 *   EVAL_REPORT_ONLY=1    다시 읽지 않고, 지난 실행의 낱장 기록으로 보고서(json·md)만 다시 쓴다
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import type { EvalReport } from "@/app/lab/_lib/eval-report";
import { today } from "@/lib/db";
import { MIN_FIELD_CONFIDENCE, MIN_PAGE_CONFIDENCE, MIN_TEXT_HEIGHT, terminateOcr } from "@/lib/ocr";
import { buildReport } from "./lib/aggregate";
import { buildPlan, HOSPITAL_RULE } from "./lib/cases";
import { runCase, wrongKinds, type CaseRecord } from "./lib/record";
import { renderConsole, renderMarkdown } from "./lib/report";

afterAll(() => terminateOcr());

const env = process.env;
const quick = env.EVAL_QUICK === "1";
const tmp = env.EVAL_TMP_DIR || path.join(os.tmpdir(), "claim-ieum-ocr-eval");
const outDir = env.EVAL_OUT_DIR || (quick ? tmp : path.join(process.cwd(), "docs"));
const casesDir = env.EVAL_CASES_DIR || path.join(tmp, "cases");
const concurrency = Math.max(1, Math.min(4, Number(env.EVAL_CONCURRENCY) || 2));
const hospitalDocs = Math.max(1, Number(env.EVAL_HOSPITAL_DOCS) || (quick ? 6 : 45));
const seedsPerShot = env.EVAL_SEEDS === "2" ? 2 : 1;

const reportOnly = env.EVAL_REPORT_ONLY === "1";

const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

it("OCR 평가", async () => {
  const t0 = Date.now();
  const plan = buildPlan({ quick, hospitalDocs, seedsPerShot });
  const total = plan.cases.length;
  const mode = quick ? "quick" : "full";
  const recordsPath = path.join(tmp, `records-${mode}.json`);
  const sample = {
    fixtures: plan.fixtures, hospital: plan.hospital.picks.length, hospitalPopulation: plan.hospital.population, hospitalVisits: plan.hospital.visits,
    seeds: [], seedRule: plan.seedRule, hospitalRule: HOSPITAL_RULE, strata: plan.hospital.strata, kcdCovered: plan.hospital.kcdCovered,
  };

  if (reportOnly) {
    // 보고서의 글·표만 고쳤을 때: 지난 실행의 기록과 실행 정보(만든 때·걸린 시간)를 그대로 쓴다
    const records = JSON.parse(fs.readFileSync(recordsPath, "utf8")) as CaseRecord[];
    const last = JSON.parse(fs.readFileSync(path.join(outDir, "ocr-eval.json"), "utf8")) as EvalReport;
    expect(records.map((r) => r.id), "낱장 기록이 지금의 평가 집합과 다릅니다. 전체를 다시 돌리세요").toEqual(plan.cases.map((c) => c.id));
    const again = buildReport(records, {
      mode, generatedAt: last.generatedAt, today: last.today, durationSec: last.durationSec, env: last.env, thresholds: last.thresholds, sample,
    });
    fs.writeFileSync(path.join(outDir, "ocr-eval.json"), JSON.stringify(again, null, 2) + "\n");
    fs.writeFileSync(path.join(outDir, "ocr-eval.md"), renderMarkdown(again));
    console.log(renderConsole(again));
    console.log(`  (다시 읽지 않고 보고서만 다시 썼습니다: ${outDir})`);
    return;
  }

  console.log(`[OCR 평가] ${quick ? "빠른 실행" : "전체 실행"} · 이미지 ${total}장 (서식 견본 ${plan.fixtures}장, 병원 이력 ${plan.hospital.picks.length}장 × 촬영 조건, 넘겨야 하는 경우·알려진 문제 포함) · ${concurrency}장씩 나란히`);
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(casesDir, { recursive: true });

  const records: CaseRecord[] = new Array(total);
  let next = 0, done = 0, lastShown = 0;
  const worker = async () => {
    while (next < total) {
      const i = next++;
      const c = plan.cases[i];
      const { record, image, ext, parsed } = await runCase(c);
      records[i] = record;
      done++;

      // 틀린 값이 통과한 사례는 이미지와 읽은 값을 남긴다 (OCR 담당이 다시 볼 수 있게)
      const g = record.grade;
      const bad = record.status === "ok" && (!g || record.docType === "card_slip" || wrongKinds(g).any || !g.linesOk);
      if (bad) {
        fs.writeFileSync(path.join(casesDir, `${c.id}.${ext}`), image);
        fs.writeFileSync(path.join(casesDir, `${c.id}.json`), JSON.stringify({
          id: c.id, set: c.set, category: c.category, docType: c.docType, level: c.level, seed: c.seed, note: record.note,
          status: record.status, readType: record.readType, pageConfidence: record.confidence,
          wrong: g?.fields.filter((f) => f.outcome !== "match") ?? [],
          rows: g?.rows ?? null, drugs: g?.drugs ?? null,
          truth: c.truth, read: parsed ? { ...parsed, lines: undefined } : null,
        }, null, 2));
      }

      const now = Date.now();
      if (done === total || now - lastShown > 5000) {
        lastShown = now;
        const elapsed = now - t0;
        const eta = done ? (elapsed / done) * (total - done) : 0;
        console.log(`  [${String(done).padStart(String(total).length)}/${total}] ${String(Math.round((100 * done) / total)).padStart(3)}%  경과 ${clock(elapsed)}  남은 시간 약 ${clock(eta)}  · ${c.id}`);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));

  const report = buildReport(records, {
    mode,
    generatedAt: new Date().toISOString(),
    today: today(),
    durationSec: Math.round((Date.now() - t0) / 100) / 10,
    env: {
      node: process.version, cpus: os.cpus().length,
      ocrWorkers: Math.max(1, Math.min(4, Number(env.OCR_WORKERS) || 2)), concurrency, platform: `${os.platform()} ${os.arch()}`,
    },
    thresholds: { minPageConfidence: MIN_PAGE_CONFIDENCE, minTextHeight: MIN_TEXT_HEIGHT, minFieldConfidence: MIN_FIELD_CONFIDENCE },
    sample,
  });

  fs.writeFileSync(path.join(outDir, "ocr-eval.json"), JSON.stringify(report, null, 2) + "\n");
  fs.writeFileSync(path.join(outDir, "ocr-eval.md"), renderMarkdown(report));
  // 낱장 기록은 크고 디버깅용이라 임시 폴더에만 둔다
  fs.mkdirSync(tmp, { recursive: true });
  fs.writeFileSync(recordsPath, JSON.stringify(records, null, 1));

  console.log(renderConsole(report));
  console.log(`  결과: ${path.join(outDir, "ocr-eval.md")} · ${path.join(outDir, "ocr-eval.json")}`);
  console.log(`  낱장 기록: ${recordsPath} · 틀린 값이 통과한 사례: ${casesDir}`);

  // 평가는 점수를 재는 도구라 수치로 실패시키지 않는다. 집합이 온전히 돌았는지만 확인한다
  expect(records.filter(Boolean).length).toBe(total);
  expect(report.levels[0].docs).toBeGreaterThan(0);
});
