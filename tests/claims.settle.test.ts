/**
 * 청구이음 — '때가 된 일'을 한곳(settleDueClaims)에서 (6차 A04 · 엔지니어링 검토 ENG-08 · 가족 검토 FAM-1).
 *
 * 재현(ENG-08): 이순돌의 청구를 보낸 뒤 화면을 열지 않으면, 우체국보험 화면은 79초에 '지급 완료'인데 본인·가족 지급 알림이 0건이었다.
 * 84초에 이순돌이 청구 내역을 열자 그제야 알림이 생겼다 — 어르신이 앱을 열지 않으면 본인도 가족도 지급을 알 수 없었다.
 * 또 화면 조회(claimsOf)가 paidNotified 를 조건 없이 1로 바꾸고 알려, 같은 순간 두 곳이 읽으면 알림이 두 번 갈 수 있었다.
 * 이제: settleDueClaims(now) 가 지급 알림·담당자 확인 알림·리스 끝난 검토 재개·멈춘 보내기 되살핌을 모아 하고,
 * 서버 안 30초 주기(instrumentation)와 POST /api/internal/tick 이 부른다. 화면 조회도 같은 함수로 계산한다.
 * 알림은 조건부 UPDATE(paidNotified 0 → 1) 또는 알림 기록(ci_notices)의 INSERT 가 1행일 때만 보낸다. 지급 알림의 시각은 실제 지급 시각.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ocr = vi.hoisted(() => ({ mode: "perfect" as "perfect" | "fail", table: new Map<string, unknown>(), gated: false, waiting: [] as (() => void)[] }));
/** 우체국보험 접수 건을 읽는 순간 한 번 끼어드는 일 — '다른 프로세스가 같은 순간에 settle 했다'를 흉내 낸다 */
const race = vi.hoisted(() => ({ once: null as null | (() => void) }));

vi.mock("@/lib/ocr", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/ocr")>();
  const { createHash: hash } = await import("node:crypto");
  return {
    ...real,
    readDocument: async (image: Buffer) => {
      if (ocr.gated) await new Promise<void>((resolve) => ocr.waiting.push(resolve));
      if (ocr.mode === "fail") throw new Error("대역: 읽지 못함");
      const parsed = ocr.table.get(hash("sha256").update(image).digest("hex"));
      if (!parsed) throw new Error("대역이 모르는 이미지");
      return JSON.parse(JSON.stringify(parsed));
    },
  };
});
vi.mock("@/lib/insurer", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/insurer")>();
  return {
    ...real,
    getClaim: (...args: Parameters<typeof real.getClaim>) => {
      const f = race.once;
      if (f) { race.once = null; f(); }
      return real.getClaim(...args);
    },
  };
});

import { casesOf, claimsOf, draftClaim, findGaps, flushJobs, sendClaim, settleDueClaims, type CaseView } from "@/lib/claims";
import { markSending } from "@/lib/claims/claim";
import { getClaimRow } from "@/lib/claims/store";
import { getUser, notificationsFor, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc } from "@/lib/hospital";
import { getClaim as insurerClaim, PAID_AFTER_SEC, REVIEW_AFTER_SEC } from "@/lib/insurer";
import { transmittableDocs } from "@/lib/silson24";
import type { DocModel, FieldKey, OcrField, ParsedDoc } from "@/lib/types";
import { POST as tickPost } from "@/app/api/internal/tick/route";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const KEYS: FieldKey[] = [
  "hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal",
];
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
const teach = (c: CaseView) => {
  for (const docType of transmittableDocs(c.visitId!)) {
    const model = buildDoc(c.visitId!, docType)!;
    ocr.table.set(sha(renderDoc(model)), perfect(model));
  }
};
const at = (user: string, hospital: string, date: string) => casesOf(user).find((c) => c.hospitalName === hospital && c.date === date)!;
const notes = (user: string, kind: string) => notificationsFor(user).filter((n) => n.kind === kind);
const clockAhead = (sec: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + sec * 1000);
};
const tick = () => new Promise((r) => setTimeout(r, 5));

// '다른 프로세스' 흉내 (tests/claims.lease.test.ts 와 같다)
const G = globalThis as unknown as { __claimIeumJobs?: unknown; __claimIeumProcess?: unknown };
const others: unknown[] = [];
function asOtherProcess(fn: () => void): void {
  const mine = { jobs: G.__claimIeumJobs, token: G.__claimIeumProcess };
  G.__claimIeumJobs = undefined;
  G.__claimIeumProcess = undefined;
  try { fn(); others.push(G.__claimIeumJobs); } finally { G.__claimIeumJobs = mine.jobs; G.__claimIeumProcess = mine.token; }
}

/** 이순돌(딸 최은서가 연결돼 있다)의 내당내과의원 + 내당약국 2026-08-22 를 본인이 보내고 서류 검토까지 마친다 */
async function sendLee() {
  const lee = self("u_lee");
  findGaps(lee);
  const out = at("u_lee", "내당내과의원", "2026-08-22");
  const fill = at("u_lee", "내당약국", "2026-08-22");
  teach(out);
  teach(fill);
  const draft = draftClaim(lee, [out.id, fill.id]);
  const sent = await sendClaim(lee, draft.id);
  if (!sent.sent) throw new Error(sent.reason);
  await flushJobs();
  return { lee, draft, sent };
}

beforeEach(() => {
  resetDemo();
  ocr.mode = "perfect";
  ocr.table.clear();
  ocr.gated = false;
  ocr.waiting.length = 0;
  race.once = null;
  others.length = 0;
  delete process.env.INTERNAL_TICK_TOKEN;
});
afterEach(async () => {
  vi.useRealTimers();
  ocr.gated = false;
  while (ocr.waiting.length) ocr.waiting.shift()!();
  await flushJobs();
  for (const j of others) await (j as { chain?: Promise<void> } | undefined)?.chain;
  delete process.env.INTERNAL_TICK_TOKEN;
});

describe("A04 — 화면을 열지 않아도 때가 된 일이 일어난다", () => {
  it("tick 만으로 본인·가족에게 지급 알림이 한 번씩 가고, 알림 시각은 실제 지급 시각이다", async () => {
    const { draft, sent } = await sendLee();
    expect(notes("u_lee", "paid")).toHaveLength(0);
    // 아직 지급 전 — 알릴 것이 없다
    expect(settleDueClaims().paid).toBe(0);
    clockAhead(PAID_AFTER_SEC + 25);
    // 화면(claimsOf)을 열지 않고 tick 만 부른다
    const out = settleDueClaims();
    expect(out).toMatchObject({ paid: 1 });
    expect(out.notified).toBeGreaterThanOrEqual(2);
    const mine = notes("u_lee", "paid");
    const fam = notes("u_choi", "paid");
    expect(mine).toHaveLength(1);
    expect(fam).toHaveLength(1);
    expect(mine[0].title).toBe("보험금 18,160원이 들어왔어요");
    expect(fam[0].title).toBe("이순돌 님의 보험금이 지급됐어요");
    // 알림 시각 = 실제 지급 시각(접수 + 60초, 시연 시계) — tick 을 부른 때(접수 + 85초)가 아니다
    const ins = insurerClaim(sent.receiptNo)!;
    const paidAt = Date.parse(ins.receivedAt) + PAID_AFTER_SEC * 1000;
    expect(ins.paidAt).toBe(new Date(paidAt).toISOString());
    expect(Date.parse(mine[0].createdAt)).toBe(paidAt);
    expect(Date.parse(fam[0].createdAt)).toBe(paidAt);
    expect(getClaimRow(draft.id)!.paidNotified).toBe(1);
    // 다시 불러도, 화면을 열어도 더 가지 않는다
    expect(settleDueClaims().paid).toBe(0);
    const v = claimsOf("u_lee").find((c) => c.id === draft.id)!;
    expect(v).toMatchObject({ status: "paid", paidAmount: 18160, paidNotified: 1, paidAt: ins.paidAt });
    expect(notes("u_lee", "paid")).toHaveLength(1);
    expect(notes("u_choi", "paid")).toHaveLength(1);
  }, 60_000);

  it("POST /api/internal/tick 도 같은 일을 한다 — 토큰이 없으면 같은 출처만, 토큰이 있으면 그 헤더가 있어야 한다", async () => {
    await sendLee();
    clockAhead(PAID_AFTER_SEC + 5);
    const post = (headers: Record<string, string> = {}) => tickPost(new Request("http://localhost:3000/api/internal/tick", { method: "POST", headers }));
    // 다른 사이트에서 온 요청은 막는다
    expect((await post({ origin: "https://evil.example", "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(notes("u_lee", "paid")).toHaveLength(0);
    // 같은 출처(또는 Origin 없는 도구)
    const ok = await post({ host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "same-origin" });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toContain("no-store");
    expect(await ok.json()).toMatchObject({ ok: true, paid: 1, resumed: 0 });
    expect(notes("u_lee", "paid")).toHaveLength(1);

    // 토큰을 정하면 같은 출처라도 토큰이 있어야 한다
    process.env.INTERNAL_TICK_TOKEN = "tick-secret-for-test";
    expect((await post({ host: "localhost:3000", origin: "http://localhost:3000" })).status).toBe(401);
    expect((await post({ authorization: "Bearer wrong-secret" })).status).toBe(401);
    const good = await post({ authorization: "Bearer tick-secret-for-test" });
    expect(good.status).toBe(200);
    expect(await good.json()).toMatchObject({ ok: true, paid: 0 });
    expect(notes("u_lee", "paid")).toHaveLength(1);
  }, 60_000);

  it("settle 이 같은 순간 두 번 돌아도(두 프로세스) 지급 알림은 본인·가족 한 번씩", async () => {
    await sendLee();
    clockAhead(PAID_AFTER_SEC + 5);
    // A 가 접수 건을 읽는 그 순간 B 가 settle 을 끝까지 한다 — 둘 다 '아직 알리지 않음'을 본 뒤다
    race.once = () => asOtherProcess(() => { settleDueClaims(); });
    settleDueClaims();
    expect(notes("u_lee", "paid")).toHaveLength(1);
    expect(notes("u_choi", "paid")).toHaveLength(1);
  }, 60_000);

  it("화면 조회(claimsOf)가 같은 순간 두 번 돌아도 지급 알림은 한 번 — 화면도 같은 함수로 계산한다", async () => {
    await sendLee();
    clockAhead(PAID_AFTER_SEC + 5);
    race.once = () => asOtherProcess(() => { claimsOf("u_lee"); });
    claimsOf("u_lee");
    expect(notes("u_lee", "paid")).toHaveLength(1);
    expect(notes("u_choi", "paid")).toHaveLength(1);
  }, 60_000);

  it("받은 서류를 읽지 못해 담당자 확인으로 넘어가면, 화면을 열지 않아도 한 번 알린다 (동시에 두 번 돌아도 한 번)", async () => {
    ocr.mode = "fail";
    const { draft } = await sendLee();
    expect(getClaimRow(draft.id)!.reviewState).toBe("partial");
    clockAhead(REVIEW_AFTER_SEC + 5);
    race.once = () => asOtherProcess(() => { settleDueClaims(); });
    settleDueClaims();
    const staff = (u: string) => notificationsFor(u).filter((n) => n.title.includes("담당자가 원본") || n.title.includes("담당자가 확인"));
    expect(staff("u_lee")).toHaveLength(1);
    expect(staff("u_choi")).toHaveLength(1);
    settleDueClaims();
    claimsOf("u_lee");
    expect(staff("u_lee")).toHaveLength(1);
  }, 60_000);

  it("멈춘 서류 검토(리스가 끝남)를 tick 이 이어 읽는다 — 화면을 열지 않아도", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const out = at("u_lee", "내당내과의원", "2026-08-22");
    const fill = at("u_lee", "내당약국", "2026-08-22");
    teach(out);
    teach(fill);
    ocr.gated = true;
    const draft = draftClaim(lee, [out.id, fill.id]);
    await sendClaim(lee, draft.id);
    for (let i = 0; i < 200 && ocr.waiting.length < 2; i++) await tick();
    // 이 프로세스가 멈췄다(판독이 돌아오지 않음) — 리스가 끝날 만큼 시간이 흐른다
    const stuck = ocr.waiting.splice(0);
    clockAhead(5 * 60);
    ocr.gated = false;
    let out2 = { paid: 0, notified: 0, resumed: 0 };
    asOtherProcess(() => { out2 = settleDueClaims(); });
    expect(out2.resumed).toBe(1);
    for (let i = 0; i < 400 && getClaimRow(draft.id)!.reviewState !== "done"; i++) await tick();
    expect(getClaimRow(draft.id)).toMatchObject({ reviewState: "done", reviewDone: 4, reviewTotal: 4 });
    for (const go of stuck) go();
    await flushJobs();
    for (const j of others) await (j as { chain?: Promise<void> } | undefined)?.chain;
    expect(getClaimRow(draft.id)).toMatchObject({ reviewState: "done", reviewDone: 4, reviewTotal: 4 });
  }, 60_000);

  it("보내는 중에 멈춘 청구서를 tick 이 되살핀다 (접수 기록이 없으면 작성 중으로)", () => {
    const lee = self("u_lee");
    findGaps(lee);
    const out = at("u_lee", "내당내과의원", "2026-08-22");
    const fill = at("u_lee", "내당약국", "2026-08-22");
    const draft = draftClaim(lee, [out.id, fill.id]);
    markSending(draft.id, "u_lee", new Date(Date.now() - 10 * 60_000), "p-dead-process");
    expect(getClaimRow(draft.id)!.state).toBe("sending");
    settleDueClaims();
    expect(getClaimRow(draft.id)).toMatchObject({ state: "draft", lastError: expect.stringContaining("다시 보내 주세요") });
  });
});
