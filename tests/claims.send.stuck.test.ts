/**
 * 실손24 로 받은 서류를 끝내 읽지 못할 때 (v3 2차 검토 R2-2).
 *
 * 1차 수정으로 '서류를 다 읽은 검토 결과가 붙은 뒤에만 지급'이 됐는데, 판독이 늘 실패하면 +1시간 뒤에도 '심사 중'이었고
 * 청구이음 화면에는 왜 멈췄는지 아무 말이 없었다 (재현: fix/verify/flow/stuck.test.ts).
 * 이제: 자동 다시 읽기까지 다 써도 실패하면 검토 결과를 '읽지 못함'(unreadable)으로 붙이고, 청구 보기에 무엇을 기다리는지
 * (waitingForReview)와 '보험사 담당자 확인 중'을 내보내고, 알림을 한 번 보낸다. 담당자 확인(모의) 뒤에는 병원 기록으로 산정한 금액이 지급된다.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ocr = vi.hoisted(() => ({ mode: "fail" as "fail" | "perfect", table: new Map<string, unknown>(), calls: 0 }));
vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  const { createHash: hash } = await import("node:crypto");
  return {
    ...real,
    readDocument: async (image: Buffer) => {
      ocr.calls++;
      if (ocr.mode === "fail") throw new Error("대역: 읽지 못함");
      const p = ocr.table.get(hash("sha256").update(image).digest("hex"));
      if (!p) throw new Error("대역이 모르는 이미지");
      return JSON.parse(JSON.stringify(p));
    },
  };
});

import { casesOf, claimView, claimsOf, draftClaim, findGaps, flushJobs, retryReview, sendClaim, type CaseView } from "@/lib/claims";
import { AppError, getUser, notificationsFor, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc } from "@/lib/hospital";
import { confirmByStaff, getClaim, getReview } from "@/lib/insurer";
import { transmittableDocs } from "@/lib/silson24";
import type { DocModel, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const KEYS: FieldKey[] = [
  "hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal",
];
/** 서류의 정답을 판독 결과 모양으로 (완벽하게 읽은 것처럼) — tests/claims.jobs.test.ts 와 같은 대역 */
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
function teach(c: CaseView): void {
  for (const docType of transmittableDocs(c.visitId!)) {
    const model = buildDoc(c.visitId!, docType)!;
    ocr.table.set(createHash("sha256").update(renderDoc(model)).digest("hex"), perfect(model));
  }
}
const DALGU = "달구벌대학교병원";
const kimCase = () => casesOf("u_kim").find((c) => c.hospitalName === DALGU && c.date === "2026-04-16")!;

async function sendOne() {
  const kim = self("u_kim");
  findGaps(kim);
  const c = kimCase();
  teach(c);
  const d = draftClaim(kim, [c.id]);
  const s = await sendClaim(kim, d.id);
  if (!s.sent) throw new Error(s.reason);
  await flushJobs();
  return { kim, c, d, s };
}
const later = (ms: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + ms);
};

beforeEach(() => {
  resetDemo();
  ocr.mode = "fail";
  ocr.table.clear();
  ocr.calls = 0;
});
afterEach(async () => {
  vi.useRealTimers();
  await flushJobs();
});

describe("R2-2 받은 서류를 끝내 읽지 못하면", () => {
  it("자동으로 한 번 더 읽고, 그래도 실패하면 검토 결과를 '읽지 못함'으로 붙이고 무엇을 기다리는지 보여 준다", async () => {
    const { kim, d, s } = await sendOne();
    if (!s.sent) return;
    // 서류 2장 × (처음 + 자동 다시 읽기 1번)
    expect(ocr.calls).toBe(4);
    expect(getReview(s.receiptNo)).toMatchObject({ state: "unreadable" });
    const v = claimView(kim, d.id);
    expect(v.review.state).toBe("partial");
    expect(v.status).toBe("received");
    expect(v.waitingForReview).toMatchObject({ what: "unreadable", canRetry: true, failedDocs: 2 });
    expect(v.waitingForReview!.since).toBe(v.sentAt);
    expect(v.waitingForReview!.text).toContain("읽지 못했어요");
    // 읽지 못한 서류의 어림 금액을 '예상 지급액'으로 알리지 않는다
    const ocrNote = notificationsFor("u_kim").find((n) => n.kind === "ocr")!;
    expect(ocrNote.title).toBe("받은 서류 2장 가운데 2장을 읽지 못했어요");
    expect(ocrNote.body).not.toContain("예상 지급액");
    expect(ocrNote.body).toContain("담당자");
  });

  it("심사 단계에 오면 '보험사 담당자 확인 중'이 되고 알림은 한 번만 간다. 담당자 확인 뒤 지급액은 병원 기록으로 산정한 금액이다", async () => {
    // 먼저 같은 청구를 서류를 제대로 읽었을 때의 금액을 잰다 (병원 기록 = 서류의 정답)
    ocr.mode = "perfect";
    const good = await sendOne();
    const expected = getReview(good.s.sent ? good.s.receiptNo : "")!.payable;
    expect(expected).toBe(63300);

    resetDemo();
    ocr.mode = "fail";
    const { kim, d, s } = await sendOne();
    if (!s.sent) return;
    later(3600_000);
    const v = claimsOf("u_kim")[0];
    expect(v).toMatchObject({ status: "reviewing", staffCheck: "needed", statusLabel: "보험사 담당자 확인 중", paidAmount: null });
    expect(v.waitingForReview).toMatchObject({ what: "staff", canRetry: true });
    expect(v.waitingForReview!.text).toContain("보험사 담당자가 원본");
    expect(v.waitingForReview!.text).toContain("모의");
    claimsOf("u_kim");
    const staffNotes = notificationsFor("u_kim").filter((n) => n.title.includes("담당자"));
    expect(staffNotes).toHaveLength(1);
    expect(staffNotes[0].body).toContain("모의");

    // 담당자 확인 완료(모의) → 원본 기록으로 산정해 지급
    confirmByStaff(s.receiptNo);
    const paid = claimView(kim, d.id);
    expect(paid).toMatchObject({ status: "paid", staffCheck: "done", paidAmount: expected, waitingForReview: null });
    expect(paid.staffNote).toContain("담당자가 원본 서류로 확인");
    expect(getClaim(s.receiptNo)!.paidAmount).toBe(expected);
    // 지급 알림은 담당자 확인 금액으로 한 번
    claimsOf("u_kim");
    claimsOf("u_kim");
    const paidNotes = notificationsFor("u_kim").filter((n) => n.kind === "paid");
    expect(paidNotes).toHaveLength(1);
    expect(paidNotes[0].title).toContain("63,300원");
    // 지급을 마친 뒤의 다시 읽기는 막는다 (검토 결과를 붙일 수 없다 — 작업이 '실패'로 바뀌지 않게)
    let status = 0;
    try { retryReview(kim, d.id); } catch (e) { status = (e as AppError).status; }
    expect(status).toBe(409);
    await flushJobs();
    expect(claimView(kim, d.id).review.state).not.toBe("failed");
  });

  it("담당자 확인 전에 다시 읽기로 읽어 내면 담당자 확인이 풀리고 검토 결과대로 지급된다", async () => {
    const { kim, d, s } = await sendOne();
    if (!s.sent) return;
    ocr.mode = "perfect";
    retryReview(kim, d.id);
    await flushJobs();
    expect(getReview(s.receiptNo)).toMatchObject({ state: "complete", payable: 63300 });
    later(61_000);
    const v = claimView(kim, d.id);
    expect(v).toMatchObject({ status: "paid", paidAmount: 63300, staffCheck: null, waitingForReview: null });
  });

  it("읽는 중에는 '서류를 읽는 중이라 지급을 기다려요'", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = kimCase();
    const dd = draftClaim(kim, [c.id]);
    const s = await sendClaim(kim, dd.id);
    if (!s.sent) return;
    const v = claimView(kim, dd.id);
    expect(v.waitingForReview).toMatchObject({ what: "reading", canRetry: false });
    expect(v.waitingForReview!.text).toContain("서류를 읽는 중이라 지급을 기다려요");
    await flushJobs();
  });
});
