/**
 * 청구이음 — 전송받은 서류 검토의 리스 (6차 A04 · 엔지니어링 검토 ENG-01).
 *
 * 재현(ENG-01, 원자료 eng/multi.json): 같은 DB 를 쓰는 서버 두 개가 화면 조회(claimsOf → resumeReviews)마다 같은 청구를 다시 줄 세워
 * 두 프로세스가 같은 서류를 읽었다 — review.done 이 total 을 넘어(26장 중 31~46) 'failed'('database is locked'), 서류 2장이 pending 으로 남았다.
 * 이제: 검토는 리스(leaseOwner·leaseUntil)를 조건부 UPDATE 로 잡은 실행 하나만 돌고, 서류도 한 장씩 리스로 잡는다.
 * 진행 수는 '읽기 끝난 서류 수'로 센다(done ≤ total).
 *
 * 이 파일은 프로세스 두 개를 '프로세스 표'로 흉내 낸다: 한 프로세스의 메모리 상태(작업 줄·프로세스 표)는 globalThis 의
 * __claimIeumJobs · __claimIeumProcess 에 있으므로, 그것을 비우고 부르면 같은 DB 를 쓰는 다른 프로세스가 부른 것과 같다.
 * 판독 엔진은 대역(이미지 지문 → 정답)으로 바꾸고, 서류마다 몇 번 읽혔는지 센다.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ocr = vi.hoisted(() => ({
  table: new Map<string, unknown>(),
  /** true 면 판독이 문 앞에서 기다린다 (release 로 하나씩 보낸다) */
  gated: false,
  waiting: [] as (() => void)[],
  /** 이미지 지문 → 읽은 횟수 */
  reads: new Map<string, number>(),
}));

vi.mock("@/lib/ocr", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/ocr")>();
  const { createHash: hash } = await import("node:crypto");
  return {
    ...real,
    readDocument: async (image: Buffer) => {
      const sha = hash("sha256").update(image).digest("hex");
      ocr.reads.set(sha, (ocr.reads.get(sha) ?? 0) + 1);
      if (ocr.gated) await new Promise<void>((resolve) => ocr.waiting.push(resolve));
      const parsed = ocr.table.get(sha);
      if (!parsed) throw new Error("대역이 모르는 이미지");
      return JSON.parse(JSON.stringify(parsed));
    },
  };
});

import { casesOf, claimsOf, draftClaim, findGaps, flushJobs, sendClaim, type CaseView } from "@/lib/claims";
import { docsOfClaim, getClaimRow } from "@/lib/claims/store";
import { getUser, notificationsFor, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc } from "@/lib/hospital";
import { transmittableDocs } from "@/lib/silson24";
import type { DocModel, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const KEYS: FieldKey[] = [
  "hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal",
];
/** 서류의 정답을 판독 결과 모양으로 (tests/claims.jobs.test.ts 와 같은 대역) */
function perfect(m: DocModel): ParsedDoc {
  const t = m.truth as unknown as Record<string, string | number | null>;
  const fields: Partial<Record<FieldKey, OcrField<string | number>>> = {};
  for (const k of KEYS) if (t[k] !== null && t[k] !== undefined) fields[k] = { value: t[k], confidence: 95, bbox: { x0: 1, y0: 1, x1: 9, y1: 9 }, raw: String(t[k]), origin: "ocr" };
  const money = m.truth.totalAmount !== null;
  return {
    docType: m.docType, typeConfidence: 95, kind: m.truth.kind, fields,
    rows: (m.truth.rows ?? []).map((r) => ({ ...r, confidence: 92 })),
    drugs: (m.truth.drugs ?? []).map((d) => ({ ...d })),
    checks: [
      { id: "quality", label: "사진 품질", ok: true, detail: "" },
      ...(money ? [{ id: "sum_total", label: "진료비 총액", ok: true, detail: "" }] : []),
      ...(money && m.docType !== "detail" ? [{ id: "sum_patient", label: "환자부담 총액", ok: true, detail: "" }] : []),
      ...(m.docType === "detail" ? [{ id: "rows_sum", label: "줄의 합", ok: true, detail: "" }, { id: "row_split", label: "줄 검산", ok: true, detail: "" }] : []),
    ],
    confidence: 91, width: 1654, height: 2339, angle: 0, lines: [], ms: 3,
  };
}
function teach(c: CaseView): string[] {
  return transmittableDocs(c.visitId!).map((docType) => {
    const model = buildDoc(c.visitId!, docType)!;
    const key = sha(renderDoc(model));
    ocr.table.set(key, perfect(model));
    return key;
  });
}
const at = (hospital: string, date: string) => casesOf("u_kim").find((c) => c.hospitalName === hospital && c.date === date)!;
const tick = () => new Promise((r) => setTimeout(r, 5));
async function until(cond: () => boolean, what = "기다리던 일") {
  for (let i = 0; i < 600 && !cond(); i++) await tick();
  if (!cond()) throw new Error(`${what}이(가) 일어나지 않았다`);
}
const release = (n: number) => { for (let i = 0; i < n; i++) ocr.waiting.shift()?.(); };

/** 김영자의 실손24 건 세 개(서류 7장)로 청구서를 만들어 보낸다 */
async function sendThree() {
  const kim = self("u_kim");
  findGaps(kim);
  const cases = [at("달구벌대학교병원", "2026-04-16"), at("범어든든내과의원", "2026-07-30"), at("범어든든내과의원", "2026-05-15")];
  const shas = cases.flatMap(teach);
  const draft = draftClaim(kim, cases.map((c) => c.id));
  const sent = await sendClaim(kim, draft.id);
  if (!sent.sent) throw new Error(sent.reason);
  return { kim, cases, shas, draft, sent };
}

// ── '다른 프로세스' 흉내: 한 프로세스의 메모리 상태를 갈아 끼운다 ──
type Proc = { jobs: unknown; token: unknown };
const G = globalThis as unknown as { __claimIeumJobs?: unknown; __claimIeumProcess?: unknown };
const procs: Proc[] = [];
/** 지금 프로세스의 상태를 맡겨 두고 새 프로세스로 fn 을 부른 뒤, 원래 프로세스로 돌아온다. 새 프로세스의 상태를 돌려준다 */
function asOtherProcess(fn: () => void): Proc {
  const mine: Proc = { jobs: G.__claimIeumJobs, token: G.__claimIeumProcess };
  G.__claimIeumJobs = undefined;
  G.__claimIeumProcess = undefined;
  try {
    fn();
    const other: Proc = { jobs: G.__claimIeumJobs, token: G.__claimIeumProcess };
    procs.push(other);
    return other;
  } finally {
    G.__claimIeumJobs = mine.jobs;
    G.__claimIeumProcess = mine.token;
  }
}
/** 흉내 낸 다른 프로세스의 작업 줄까지 모두 끝나기를 기다린다 */
async function flushAll() {
  await flushJobs();
  for (const p of procs) {
    const chain = (p.jobs as { chain?: Promise<void> } | undefined)?.chain;
    if (chain) await chain;
  }
}

beforeEach(() => {
  resetDemo();
  ocr.table.clear();
  ocr.waiting.length = 0;
  ocr.gated = false;
  ocr.reads.clear();
  procs.length = 0;
});
afterEach(async () => {
  vi.useRealTimers();
  ocr.gated = false;
  release(ocr.waiting.length);
  await flushAll();
});

describe("A04 — 같은 청구를 두 실행이 이어받아도 서류마다 한 번만 읽는다", () => {
  it("다른 프로세스가 화면을 열어(resume) 같은 청구를 다시 줄 세워도 서류마다 판독 1번, done ≤ total, 검토 done", async () => {
    ocr.gated = true;
    const { shas, draft } = await sendThree();
    // 프로세스 A 가 두 장을 읽기 시작했다
    await until(() => ocr.waiting.length === 2, "A 의 판독 시작");
    // 프로세스 B(같은 DB)가 화면을 연다 — 예전에는 여기서 같은 청구를 B 의 작업 줄에도 세웠다
    asOtherProcess(() => { claimsOf("u_kim"); });
    await tick();

    const seen: { done: number; total: number }[] = [];
    while (ocr.waiting.length || getClaimRow(draft.id)!.reviewState !== "done") {
      release(1);
      await tick();
      const r = getClaimRow(draft.id)!;
      seen.push({ done: r.reviewDone, total: r.reviewTotal });
      // 두 프로세스가 번갈아 화면을 연다 (eng/multi.json 의 250ms 번갈아 GET 과 같게)
      if (seen.length % 2) asOtherProcess(() => { claimsOf("u_kim"); });
      else claimsOf("u_kim");
      if (seen.length > 400) throw new Error("검토가 끝나지 않았다");
    }
    await flushAll();

    // 서류마다 한 번만 읽었다
    expect(shas).toHaveLength(7);
    expect(shas.map((s) => ocr.reads.get(s) ?? 0)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    // 진행 수는 전체를 넘지 않는다
    expect(seen.every((s) => s.done <= s.total)).toBe(true);
    const row = getClaimRow(draft.id)!;
    expect(row).toMatchObject({ reviewState: "done", reviewDone: 7, reviewTotal: 7, reviewError: null });
    expect(docsOfClaim(draft.id).every((d) => d.readState === "done")).toBe(true);
    expect(claimsOf("u_kim")[0].review).toMatchObject({ state: "done", done: 7, total: 7 });
    // 서류 읽기 결과 알림은 한 번
    expect(notificationsFor("u_kim").filter((n) => n.kind === "ocr")).toHaveLength(1);
  });

  it("검토를 잡은 프로세스가 멈추면(리스가 끝나면) 다른 프로세스가 이어받아 남은 서류를 읽고, 멈췄던 쪽의 늦은 결과는 버린다", async () => {
    ocr.gated = true;
    const { shas, draft } = await sendThree();
    await until(() => ocr.waiting.length === 2, "A 의 판독 시작");
    // A 가 두 장을 끝내고, 다음 두 장을 읽다가 멈춘다(응답 없음)
    release(2);
    await until(() => getClaimRow(draft.id)!.reviewDone === 2 && ocr.waiting.length === 2, "A 의 두 장");
    const stuck = ocr.waiting.splice(0, 2);
    // 리스가 끝날 만큼 시간이 흐른다 (A 는 그동안 리스를 새로 잡지 못했다 — 멈춘 프로세스)
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 5 * 60_000);
    // B 가 화면을 열면 끝난 리스를 이어받아 남은 서류(멈춘 두 장 포함 5장)를 읽는다
    asOtherProcess(() => { claimsOf("u_kim"); });
    ocr.gated = false;
    release(ocr.waiting.length);
    await until(() => getClaimRow(draft.id)!.reviewState === "done", "B 의 검토 끝");
    expect(getClaimRow(draft.id)).toMatchObject({ reviewDone: 7, reviewTotal: 7 });
    // 멈췄던 A 의 판독이 뒤늦게 끝나도 결과를 덮어쓰거나 진행 수를 늘리지 않는다
    for (const go of stuck) go();
    await flushAll();
    const row = getClaimRow(draft.id)!;
    expect(row).toMatchObject({ reviewState: "done", reviewDone: 7, reviewTotal: 7 });
    // 멈춘 두 장만 두 번 읽혔고(A 가 읽다 멈춤 + B), 나머지는 한 번
    const counts = shas.map((s) => ocr.reads.get(s) ?? 0);
    expect(counts.filter((n) => n === 2)).toHaveLength(2);
    expect(counts.filter((n) => n === 1)).toHaveLength(5);
    expect(notificationsFor("u_kim").filter((n) => n.kind === "ocr")).toHaveLength(1);
  });

  it("살아 있는 리스는 다른 프로세스가 빼앗지 않는다 — 진행 중인 검토를 다시 세워도 아무것도 읽지 않는다", async () => {
    ocr.gated = true;
    const { draft } = await sendThree();
    await until(() => ocr.waiting.length === 2, "A 의 판독 시작");
    const before = [...ocr.reads.values()].reduce((s, n) => s + n, 0);
    for (let i = 0; i < 5; i++) asOtherProcess(() => { claimsOf("u_kim"); });
    await tick();
    await tick();
    // B 들은 아무것도 읽지 않았다
    expect([...ocr.reads.values()].reduce((s, n) => s + n, 0)).toBe(before);
    expect(getClaimRow(draft.id)!.reviewState).toBe("running");
    ocr.gated = false;
    release(ocr.waiting.length);
    await flushAll();
    expect(getClaimRow(draft.id)).toMatchObject({ reviewState: "done", reviewDone: 7, reviewTotal: 7 });
  });
});
