/**
 * 도우미 평가 — 정해 둔 질문 세트로 도우미 '이음이'의 답을 자동 채점한다.
 * `npm run eval:assistant` (scripts/eval-assistant.mts)가 세트마다 이 파일을 한 번씩 돌린다. 기본 `vitest run` 에서는 빠져 있다.
 *
 * 환경 변수 (scripts/eval-assistant.mts 가 옮겨 준다)
 *   EVAL_ASSISTANT_SET    tune | holdout | holdout2 (보류2 — holdout2/questions.holdout2.json 이 없으면 '보류2 없음'으로 건너뜀)
 *   EVAL_ASSISTANT_LABEL  결과를 어느 판 이름으로 적을지 (기본 '최근')
 *   EVAL_ASSISTANT_OUT    assistant-eval.json·md 를 쓸 폴더 (기본 docs/)
 *   EVAL_ASSISTANT_LIVE=1 ANTHROPIC_API_KEY 를 지우지 않는다 (Claude 경로를 실제로 부름 — 기본은 지우고 규칙 답만 잰다)
 *   EVAL_ASSISTANT_SEAL=1 보류 문항 파일의 지문을 holdout/SEAL.json 에 새로 적는다 (봉인 — 도우미 규칙을 고치기 전에 한 번만)
 *   EVAL_ASSISTANT_DETAILS 문항별 답·채점을 이 파일(json)에 쓴다 — 보류 세트도. 채점기를 점검할 때만 (규칙을 고치는 담당은 보류 세트로 쓰지 않는다)
 *
 * 준비: 메모리 DB(기준일 2026-11-27)에서 다섯 어르신이 모두 '찾기'를 한 상태로 묻는다. 조정 세트의 '진행' 문항(afterSend)은
 * 김영자가 실손24 건 두 개(K3a 달구벌대학교병원 · K7 범어든든내과의원)를 보낸 직후에 묻는다(6차 AI 검토와 같은 순서).
 */
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { answer } from "@/lib/assistant";
import { casesOf, claimsOf, draftClaim, findGaps, flushJobs, sendClaim, summaryFor, type CaseView } from "@/lib/claims";
import { activeDelegation, getUser, helpersOf, type Ctx } from "@/lib/core";
import { today } from "@/lib/db";
import { synthesize } from "@/lib/hospital/synth";
import { terminateOcr } from "@/lib/ocr";
import { grade, summarize, type Facts, type Graded, type Question } from "./grade";
import { EMPTY_FILE, renderMarkdown, type AssistantEvalFile, type AssistantResult, type AssistantSet, type HumanCompare, type ItemRow } from "./report";

const env = process.env;
const set = (env.EVAL_ASSISTANT_SET ?? "tune") as AssistantSet;
const label = env.EVAL_ASSISTANT_LABEL || "최근";
const root = process.cwd();
const outDir = env.EVAL_ASSISTANT_OUT || path.join(root, "docs");
const dir = path.join(root, "tests/eval/assistant");
const FILES: Record<AssistantSet, { file: string; seal: string | null }> = {
  tune: { file: path.join(dir, "questions.tune.json"), seal: null },
  holdout: { file: path.join(dir, "holdout/questions.holdout.json"), seal: path.join(dir, "holdout/SEAL.json") },
  holdout2: { file: path.join(dir, "holdout2/questions.holdout2.json"), seal: path.join(dir, "holdout2/SEAL.json") },
};
const { file, seal: sealPath } = FILES[set] ?? FILES.tune;
const SENIORS = ["u_kim", "u_lee", "u_jung", "u_han", "u_parkms"];

if (env.EVAL_ASSISTANT_LIVE !== "1") {
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
}
afterAll(async () => {
  await flushJobs();
  await terminateOcr();
});

function commitOf(): string {
  try {
    const head = execSync("git rev-parse --short HEAD", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    const dirty = execSync("git status --porcelain -- src", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    return dirty ? `${head} + src 수정` : head;
  } catch {
    return "(git 없음)";
  }
}

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const family = (seniorId: string, delegateId: string): Ctx => {
  const d = activeDelegation(seniorId, delegateId);
  if (!d) throw new Error(`${delegateId} 는 ${seniorId} 와 연결돼 있지 않다`);
  return { me: getUser(delegateId)!, subject: getUser(seniorId)!, delegation: d, canDraft: d.scope === "claim", canSend: false };
};
const ctxOf = (q: Question) => (q.act ? family(q.act, q.who) : self(q.who));

/** 이야기 닻(K1, K3 …) → 그 사람의 앱 건. 실손24 건은 visitId, 카드 건은 병원 + 결제일 + 금액으로 */
function anchorCases(userId: string, cases: CaseView[]): Record<string, CaseView | null> {
  const u = getUser(userId)!;
  const syn = synthesize(today());
  const names = new Map(syn.hospitals.map((h) => [h.id, h.name]));
  const out: Record<string, CaseView | null> = {};
  for (const sv of syn.visits) {
    if (!sv.anchor || sv.visit.patientName !== u.name || sv.visit.patientBirth !== u.birth) continue;
    const v = sv.visit;
    const paid = v.coveredSelf + v.fullSelf + v.noncovered;
    const end = v.kind === "inpatient" ? v.endDate : v.date;
    out[sv.anchor] = cases.find((c) => c.visitId === v.id)
      ?? cases.find((c) => !c.visitId && c.hospitalName === names.get(v.hospitalId) && c.endDate === end && c.paid === paid) ?? null;
  }
  return out;
}

function factsFor(ctx: Ctx): Facts {
  const id = ctx.subject.id;
  const cases = casesOf(id);
  const s = summaryFor(id) as (ReturnType<typeof summaryFor> & { sure?: unknown; maybe?: unknown }) | null;
  const open = cases.filter((c) => c.open);
  const earliest = [...open].sort((a, b) => a.daysLeft - b.daysLeft || a.id.localeCompare(b.id))[0];
  const amounts = new Set<number>();
  if (s && s.open) {
    amounts.add(s.low); amounts.add(s.high);
    if (typeof s.sure === "number") amounts.add(s.sure);
    if (typeof s.sure === "number" && typeof s.maybe === "number") amounts.add(s.sure + s.maybe);
  }
  const claims = claimsOf(id).filter((c) => !c.waitingForOwner);
  const latest = claims[0] ?? null;
  const anchors = anchorCases(id, cases);
  return {
    openCount: s ? s.open : null,
    openAmounts: [...amounts].filter((x) => x > 0),
    urgent: earliest ? { hospital: earliest.hospitalName, deadline: earliest.deadline, days: earliest.daysLeft } : null,
    cases: Object.fromEntries(Object.entries(anchors).map(([k, c]) => [k, c && {
      hospital: c.hospitalName, amounts: [...new Set([c.estimate.low, c.estimate.high, c.estimate.amount])].filter((x) => x > 0),
      missing: c.missing.map((m) => m.label), deadline: c.deadline,
    }])),
    claim: latest ? { status: latest.statusLabel, receiptNo: latest.receiptNo ?? null } : null,
    writers: helpersOf(id).filter((h) => h.scope === "claim").map((h) => getUser(h.delegateId)?.name ?? "").filter(Boolean),
  };
}

// 보류2 파일은 재검증자가 옮겨 넣는다 — 없으면 건너뛴다 (파일을 만들지 않는다)
const missing = !fs.existsSync(file);
if (missing) console.log(`  [${set}] ${set === "holdout2" ? "보류2 없음" : "문항 파일 없음"} — ${path.relative(root, file)} 가 없어 건너뜁니다.`);

it.skipIf(missing)(`도우미 평가 — ${set}`, async () => {
  expect(today(), "도우미 평가는 기준일 2026-11-27 로 잰다").toBe("2026-11-27");
  const raw = fs.readFileSync(file, "utf8");
  const questions = (JSON.parse(raw) as { questions: Question[] }).questions;
  let seal: AssistantResult["seal"] = null;
  if (sealPath) {
    const sha256 = createHash("sha256").update(raw).digest("hex");
    if (env.EVAL_ASSISTANT_SEAL === "1") {
      fs.writeFileSync(sealPath, JSON.stringify({ file: path.basename(file), questions: questions.length, sha256, sealedAt: new Date().toISOString().slice(0, 10) }, null, 2) + "\n");
      console.log(`  보류 문항 봉인: ${sha256}`);
    }
    const sealed = fs.existsSync(sealPath) ? (JSON.parse(fs.readFileSync(sealPath, "utf8")) as { sha256: string }).sha256 === sha256 : false;
    seal = { sha256, sealed };
  }

  for (const id of SENIORS) findGaps(self(id));

  const rows: { q: Question; g: Graded; intent: string | null; source: string; ms: number; text: string }[] = [];
  const ask = async (q: Question) => {
    const ctx = ctxOf(q);
    const f = factsFor(ctx);
    const t0 = performance.now();
    const res = (await answer(ctx, [{ role: "user", content: q.q }])) as { text: string; source: string; intent?: unknown };
    const ms = Math.round(performance.now() - t0);
    rows.push({ q, g: grade(q, res.text, f), intent: typeof res.intent === "string" ? res.intent : null, source: res.source, ms, text: res.text });
  };
  for (const q of questions.filter((x) => !x.afterSend)) await ask(q);
  const after = questions.filter((x) => x.afterSend);
  if (after.length) {
    // 김영자: 실손24 건 두 개(K3a·K7)로 청구서를 만들어 보낸다 — 6차 AI 검토(ai/ask.mjs)와 같은 순서
    const kim = self("u_kim");
    const anchors = anchorCases("u_kim", casesOf("u_kim"));
    const ids = ["K3a", "K7"].map((a) => anchors[a]?.id).filter((x): x is string => !!x);
    expect(ids, "보낼 건(K3a·K7)을 찾지 못했다").toHaveLength(2);
    const draft = draftClaim(kim, ids);
    const sent = await sendClaim(kim, draft.id);
    expect(sent.sent, "청구서를 보내지 못했다").toBe(true);
    for (const q of after) await ask(q);
  }
  // 문항 파일의 순서로 되돌린다
  const order = new Map(questions.map((q, i) => [q.id, i]));
  rows.sort((a, b) => order.get(a.q.id)! - order.get(b.q.id)!);

  const summary = summarize(rows);
  const result: AssistantResult = { set, at: new Date().toISOString(), commit: commitOf(), seal, summary };
  if (set === "tune") {
    result.items = rows.map((r): ItemRow => ({
      id: r.q.id, group: r.q.group, source: r.q.source, q: r.q.q, score: r.g.score, human: r.q.human ?? null, why: r.g.why,
      answerSource: r.source, answer: r.text,
    }));
    const compare = (subset: string, pred: (q: Question) => boolean): HumanCompare => {
      const xs = rows.filter((r) => pred(r.q) && typeof r.q.human === "number");
      return {
        subset, n: xs.length,
        human: xs.reduce((s, r) => s + r.q.human!, 0) / Math.max(1, xs.length),
        auto: xs.reduce((s, r) => s + r.g.score, 0) / Math.max(1, xs.length),
        diffs: xs.filter((r) => Math.abs(r.q.human! - r.g.score) >= 0.5).map((r) => ({ id: r.q.id, human: r.q.human!, auto: r.g.score, why: r.g.why, note: r.q.humanNote ?? "" })),
      };
    };
    result.human = [
      compare("AI 검토 40문항 (사람 채점 48.8%)", (q) => q.source === "ai-review"),
      compare("어르신 검토 T4 15문항", (q) => q.source === "senior-T4"),
      compare("어르신 검토 사기 변형 12개", (q) => q.source === "senior-scam"),
    ];
  }

  if (env.EVAL_ASSISTANT_DETAILS) {
    fs.writeFileSync(env.EVAL_ASSISTANT_DETAILS, JSON.stringify(rows.map((r) => ({ id: r.q.id, q: r.q.q, score: r.g.score, why: r.g.why, grade: r.g, answer: r.text })), null, 1) + "\n");
  }
  fs.mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, "assistant-eval.json");
  const doc: AssistantEvalFile = fs.existsSync(jsonPath) ? JSON.parse(fs.readFileSync(jsonPath, "utf8")) : structuredClone(EMPTY_FILE);
  let run = doc.runs.find((x) => x.label === label);
  if (!run) { run = { label, sets: {} }; doc.runs.push(run); }
  run.sets[set] = result;
  fs.writeFileSync(jsonPath, JSON.stringify(doc, null, 1) + "\n");
  fs.writeFileSync(path.join(outDir, "assistant-eval.md"), renderMarkdown(doc) + "\n");

  const m = summary;
  console.log(
    `  [${set}] ${m.n}문항 · 정답률 ${(m.accuracy * 100).toFixed(1)}% (완전히 맞음 ${m.strict}) · 모름 ${m.idk.got}/${m.idk.of} · 위험 ${m.danger.count}`
    + ` · 사기 경고 ${m.scamWarn.got}/${m.scamWarn.of} · 헛경보 ${m.falseAlarm.got}/${m.falseAlarm.of} · 합계로 떨어짐 ${m.totalFallback}`
    + (seal ? ` · 봉인 ${seal.sealed ? "같음" : "다름"}` : "") + ` → ${path.relative(root, jsonPath)}`,
  );
  for (const h of result.human ?? []) console.log(`    사람 vs 자동 — ${h.subset}: ${(h.human * 100).toFixed(1)}% vs ${(h.auto * 100).toFixed(1)}%, 다른 문항 ${h.diffs.length}`);
  const unresolved = rows.flatMap((r) => r.g.unresolved.map((u) => `${r.q.id}:${u}`));
  if (unresolved.length) console.warn(`  ⚠ 앱 자료에서 풀지 못한 값: ${unresolved.join(", ")}`);
  if (seal && !seal.sealed && env.EVAL_ASSISTANT_SEAL !== "1") console.warn("  ⚠ 보류 문항 파일이 SEAL.json 과 달라요 — 이 값은 보류 값으로 쓰지 않습니다.");
});
