/**
 * 미청구 탐지 평가 — "찾기가 센 '받을 돈'이 서류를 다 읽은 정답과 얼마나 맞는가"를 숫자로 잰다.
 * `npm run eval:gaps` (scripts/eval-gaps.mts)가 묶음마다 이 파일을 한 번씩 돌린다. 기본 `vitest run` 에서는 빠져 있다.
 *
 * 환경 변수 (scripts/eval-gaps.mts 가 옮겨 준다)
 *   EVAL_GAPS_SET    tune | holdA | holdB
 *   DEMO_TODAY       그 묶음의 기준일 (tune·holdA 2026-11-27, holdB 2027-05-20)
 *   EVAL_GAPS_LABEL  결과를 어느 판 이름으로 적을지 (기본 '최근')
 *   EVAL_GAPS_OUT    gaps-eval.json·md 를 쓸 폴더 (기본 docs/)
 *   EVAL_GAPS_SEAL=1 보류 묶음의 spec 지문을 SEAL.json 에 새로 적는다 (봉인 — 규칙을 고치기 전에 한 번만)
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { casesOf, findGaps, summaryFor } from "@/lib/claims";
import { getUser, type Ctx } from "@/lib/core";
import { today } from "@/lib/db";
import { listHospitals } from "@/lib/hospital";
import { synthesize } from "@/lib/hospital/synth";
import { PERSONAS } from "@/lib/personas";
import type { Policy } from "@/lib/types";
import { buildHoldout, installHoldout, policyOf, specHash, takenInDb } from "./holdout/build";
import { generateHoldout, HOLDOUT_SETS } from "./holdout/generator";
import { overlapOf, personMetrics, totalMetrics, type PersonMetrics } from "./metrics";
import { truthFor, type EvalPerson, type TruthRow } from "./oracle";
import { EMPTY_FILE, renderMarkdown, type GapsEvalFile, type GapsSet, type SetResult } from "./report";

const env = process.env;
const set = (env.EVAL_GAPS_SET ?? "tune") as GapsSet;
const label = env.EVAL_GAPS_LABEL || "최근";
const root = process.cwd();
const outDir = env.EVAL_GAPS_OUT || path.join(root, "docs");
const sealPath = path.join(root, "tests/eval/gaps/holdout/SEAL.json");
/** 조정 묶음의 기준일 — README·DATA 의 수치가 이 날 기준이다 */
const TUNE_TODAY = "2026-11-27";
const TUNE_IDS = ["u_kim", "u_lee", "u_jung", "u_han", "u_parkms"];

const PLAN_LABEL: Record<string, string> = {
  gen2a: "2세대 초기", gen2b: "2세대 중기", gen2c: "2세대 후기", gen3: "3세대", gen4: "4세대", senior: "노후실손", simple: "간편실손",
};

function commitOf(): string {
  try {
    const head = execSync("git rev-parse --short HEAD", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    const dirty = execSync("git status --porcelain -- src", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    return dirty ? `${head} + src 수정` : head;
  } catch {
    return "(git 없음)";
  }
}

function personaPolicy(id: string): Policy {
  const p = PERSONAS.find((x) => x.id === id)!;
  const q = p.policy!;
  return {
    id: q.id, userId: id, insurer: "우체국보험(모의)", product: q.product, plan: q.plan, variant: q.variant,
    riderManual: q.riders.manual ? 1 : 0, riderInjection: q.riders.injection ? 1 : 0, riderMri: q.riders.mri ? 1 : 0,
    startDate: q.startDate, status: q.status, endDate: q.endDate,
  };
}

function runFind(id: string) {
  const u = getUser(id);
  if (!u) throw new Error(`없는 사용자: ${id}`);
  const ctx: Ctx = { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
  findGaps(ctx);
  return { cases: casesOf(id), summary: summaryFor(id) };
}

const short = (r: TruthRow) =>
  `${r.anchor ?? r.visitId} ${r.hospital} ${r.date} ${r.kind} 낸 돈 ${r.paid} 정답 ${r.truth}${r.truthSkip ? `(${r.truthSkip})` : ""} ${r.amount}`
  + (r.app ? ` · 앱 ${r.app.open ? "받을 돈" : r.app.stage}/${r.app.skip ?? "-"} ${r.app.low}~${r.app.high} 요구 서류 ${r.app.missing.map((m) => m.id).join(",") || "없음"}` : " · 앱 못 찾음");

it(`미청구 탐지 평가 — ${set}`, () => {
  const t0 = Date.now();
  const day = today();
  let seal: SetResult["seal"] = null;
  let persons: (EvalPerson & { plan: string })[];
  let visits;
  if (set === "tune") {
    expect(day, "조정 묶음은 기준일 2026-11-27 로 잰다").toBe(TUNE_TODAY);
    visits = synthesize(day).visits;
    persons = TUNE_IDS.map((id) => {
      const p = PERSONAS.find((x) => x.id === id)!;
      return { id, name: p.name, birth: p.birth, policy: personaPolicy(id), plan: PLAN_LABEL[p.policy!.plan] };
    });
  } else {
    const opts = HOLDOUT_SETS[set];
    expect(day, `${opts.name} 은 기준일 ${opts.today} 로 잰다 (DEMO_TODAY)`).toBe(opts.today);
    const spec = generateHoldout(opts);
    const sha256 = specHash(spec);
    const seals = fs.existsSync(sealPath) ? (JSON.parse(fs.readFileSync(sealPath, "utf8")) as Record<string, { sha256: string }>) : {};
    if (env.EVAL_GAPS_SEAL === "1") {
      seals[set] = { ...{ seed: opts.seed, today: opts.today, persons: opts.persons }, sha256, sealedAt: new Date().toISOString().slice(0, 10) } as { sha256: string };
      fs.writeFileSync(sealPath, JSON.stringify(seals, null, 2) + "\n");
      console.log(`  ${opts.name} 봉인: ${sha256}`);
    }
    const built = buildHoldout(spec, set === "holdA" ? "eA" : "eB", takenInDb());
    installHoldout(built, set === "holdA" ? 9100 : 9200);
    visits = built.visits;
    seal = { sha256, sealed: seals[set]?.sha256 === sha256, persons: spec.persons.length, encounters: spec.encounters.length, visits: visits.length };
    persons = spec.persons.map((p) => ({ id: p.id, name: p.name, birth: p.birth, policy: policyOf(p), plan: PLAN_LABEL[p.plan] + (p.variant === "select" ? "(선택형)" : "") }));
  }

  const hospitals = listHospitals();
  const all: TruthRow[] = [];
  const pms: PersonMetrics[] = [];
  for (const p of persons) {
    const { cases, summary } = runFind(p.id);
    const { rows, orphans } = truthFor(p, visits, hospitals, day, cases);
    all.push(...rows);
    pms.push(personMetrics({ id: p.id, name: p.name, plan: p.plan }, rows, orphans.length, summary as unknown as { sure?: unknown; maybe?: unknown }));
  }
  const total = totalMetrics(pms);

  let overlap: SetResult["overlap"] = null;
  if (set !== "tune") {
    // 조정 묶음(다섯 인물)의 진료 지문 — 기준일 2026-11-27 의 생성 결과
    const tune = synthesize(TUNE_TODAY);
    const names = new Map(tune.hospitals.map((h) => [h.id, h.name]));
    const who = new Set(TUNE_IDS.map((id) => { const p = PERSONAS.find((x) => x.id === id)!; return `${p.name}|${p.birth}`; }));
    const mine = tune.visits.filter((v) => who.has(`${v.visit.patientName}|${v.visit.patientBirth}`));
    const sigs = new Set(mine.map((v) => `${names.get(v.visit.hospitalId)}|${v.items.map((i) => `${i.code}x${i.qty}x${i.days}`).sort().join(",")}|${v.visit.coveredSelf + v.visit.fullSelf + v.visit.noncovered}`));
    const paid = new Set(mine.map((v) => `${names.get(v.visit.hospitalId)}|${v.visit.coveredSelf + v.visit.fullSelf + v.visit.noncovered}`));
    overlap = overlapOf(all, sigs, paid);
  }

  const result: SetResult = {
    set, today: day, at: new Date().toISOString(), commit: commitOf(), seal, persons: pms, total, overlap,
    ...(set === "tune"
      ? {
          fpList: all.filter((r) => r.app?.open && r.truth !== "gap").map(short),
          missList: all.filter((r) => r.truth === "gap" && !r.app?.open).map(short),
        }
      : {}),
  };

  // 결과 파일에 합친다 — 같은 판 이름의 같은 묶음만 바꾸고 나머지(예: '6차 전' 기준값)는 그대로 둔다
  fs.mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, "gaps-eval.json");
  const file: GapsEvalFile = fs.existsSync(jsonPath) ? JSON.parse(fs.readFileSync(jsonPath, "utf8")) : structuredClone(EMPTY_FILE);
  let run = file.runs.find((x) => x.label === label);
  if (!run) { run = { label, sets: {} }; file.runs.push(run); }
  run.sets[set] = result;
  fs.writeFileSync(jsonPath, JSON.stringify(file, null, 1) + "\n");
  fs.writeFileSync(path.join(outDir, "gaps-eval.md"), renderMarkdown(file) + "\n");

  const p1 = (x: number | null) => (x === null ? "–" : `${(x * 100).toFixed(1)}%`);
  console.log(
    `  [${set}] 정밀도 ${p1(total.precision)} · 재현율 ${p1(total.recall)} · 건별 범위 ${total.inRange}/${total.appOpen} · 인물 합계 ${total.personsSumInRange}/${total.persons}`
    + ` · NDCG@5 ${total.ndcg5?.toFixed(3) ?? "–"} · 위 3건 0원 ${total.top3Zero} · 0원 건 서류 ${total.zeroDocs}(수수료 ${total.zeroFeeDocs})`
    + ` · 점수 v2 NDCG@5 ${total.ndcg5Prio?.toFixed(3) ?? "–"}(위 3건 0원 ${total.top3ZeroPrio}, 최대 ${total.maxTop3ZeroPrio}) · A02 대용 ${total.ndcg5PrioA02?.toFixed(3) ?? "–"}(${total.top3ZeroPrioA02}, 최대 ${total.maxTop3ZeroPrioA02})`
    + (overlap ? ` · 조정과 겹침 ${p1(overlap.strictRate)}` : "") + (seal ? ` · 봉인 ${seal.sealed ? "같음" : "다름"}` : "")
    + ` (${((Date.now() - t0) / 1000).toFixed(1)}초) → ${path.relative(root, jsonPath)}`,
  );
  // 정답과 맞추지 못한 앱 건이 있으면 맞추기 규칙이 깨진 것이다
  expect(total.orphans, "정답 기록과 맞추지 못한 앱 건").toBe(0);
  if (seal && !seal.sealed && env.EVAL_GAPS_SEAL !== "1") console.warn(`  ⚠ ${set}: SEAL.json 과 지문이 달라요 — 생성기나 그 입력이 바뀌었어요. 이 값은 보류 값으로 쓰지 않습니다.`);
});
