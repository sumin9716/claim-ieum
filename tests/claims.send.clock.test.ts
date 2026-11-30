/**
 * 시연 시계 (v3 2차 검토 R2-12) — 청구이음과 core 가 화면·이력에 남기는 시각은 모두 db.demoNow()(날짜는 DEMO_TODAY)를 따른다.
 *
 * 1차 수정으로 보낸 때·알림·접수 시각은 시연 시계(11-27)가 됐는데, 청구서·서류·건의 createdAt 은 실제 시계(11-29)였다.
 * 그래서 최은서 /family 에 '11월 29일 준비 · 접수(보냄)', 이순돌 /claims/[id] 에 '보낸 때 11월 27일'이 함께 보였다
 * (준비한 때가 보낸 때보다 이틀 늦음). 실제 날짜를 DEMO_TODAY 와 다른 날(11-29 오후)로 두고 한 흐름을 돌려 모든 시각의 날짜를 본다.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ocr = vi.hoisted(() => ({ table: new Map<string, unknown>() }));
vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  const { createHash: hash } = await import("node:crypto");
  return {
    ...real,
    readDocument: async (image: Buffer) => {
      const p = ocr.table.get(hash("sha256").update(image).digest("hex"));
      if (!p) throw new Error("대역이 모르는 이미지");
      return JSON.parse(JSON.stringify(p));
    },
  };
});

import { casesOf, claimView, draftClaim, findGaps, flushJobs, sendClaim, uploadDoc, type CaseView } from "@/lib/claims";
import { casesOfUser, claimsOfUser, docsOfUser } from "@/lib/claims/store";
import { activeDelegation, auditOf, delegationsOf, getUser, notificationsFor, requestDelegation, type Ctx } from "@/lib/core";
import { kstDate, resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc, docTypesOf, findHospitalByName, visitsOfPatient } from "@/lib/hospital";
import { claimsOf as insurerClaimsOf } from "@/lib/insurer";
import type { DocModel, DocType, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

const DEMO_DAY = "2026-11-27";
/** 실제 시각: DEMO_TODAY 이틀 뒤 오후 3시 15분(한국) */
const REAL = new Date("2026-11-29T06:15:00Z");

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
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
async function uploadPaper(ctx: Ctx, c: CaseView, types: DocType[]) {
  const h = findHospitalByName(c.hospitalName)!;
  const v = visitsOfPatient(ctx.subject).find((x) => x.hospitalId === h.id && x.date === c.date)!;
  for (const t of types.filter((x) => docTypesOf(v.id).includes(x))) {
    const model = buildDoc(v.id, t)!;
    const png = renderDoc(model);
    ocr.table.set(sha(png), perfect(model));
    await uploadDoc(ctx, png, "photo", { caseId: c.id });
  }
}
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
/** 그 시각의 한국 날짜 */
const day = (iso: string | null | undefined) => (iso ? kstDate(new Date(iso)) : null);

beforeEach(() => {
  expect(process.env.DEMO_TODAY).toBe(DEMO_DAY);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(REAL);
  resetDemo();
  ocr.table.clear();
});
afterEach(async () => {
  await flushJobs();
  vi.useRealTimers();
});

describe("R2-12 청구이음이 남기는 시각은 모두 시연 시계의 날짜다", () => {
  it("가족이 준비하고 본인이 보낸 청구: 건·서류·청구서·알림·감사·위임·접수의 날짜가 모두 DEMO_TODAY", async () => {
    const lee = getUser("u_lee")!;
    const choi = getUser("u_choi")!;
    const delegation = activeDelegation(lee.id, choi.id)!;
    expect(delegation).toBeDefined();
    const family: Ctx = { me: choi, subject: lee, delegation, canDraft: true, canSend: false };
    findGaps(family);
    // 서류 사진을 올려 확정한 종이 건 — 혼자 보내도 받을 돈이 있는 건으로 (v3 5차 K1: 2024-03-11 건은 같은 날 약국 건 없이
    // 이 건만 보내면 0원이라 청구서를 만들지 않는다. 이 시험이 보는 것은 날짜뿐이라 건만 바꿨다)
    const c = casesOf(lee.id).find((x) => x.hospitalName === "내당내과의원" && x.date === "2024-09-09")!;
    await uploadPaper(family, c, ["simple_receipt", "receipt", "detail", "prescription"]);
    const d = draftClaim(family, [c.id]);
    expect(day(d.createdAt)).toBe(DEMO_DAY);
    const s = await sendClaim(self(lee.id), d.id);
    expect(s.sent).toBe(true);
    await flushJobs();
    // 다른 가족 연결 요청 (위임 기록)
    requestDelegation(getUser("u_park")!, lee.phone, "아들", "view");

    const v = claimView(self(lee.id), d.id);
    expect(day(v.createdAt)).toBe(DEMO_DAY);
    expect(day(v.sentAt)).toBe(DEMO_DAY);
    // 준비한 때가 보낸 때보다 늦지 않다
    expect(v.createdAt <= v.sentAt!).toBe(true);

    const dates = new Map<string, string | null>();
    for (const x of casesOfUser(lee.id)) dates.set(`case ${x.id}`, day(x.createdAt));
    for (const x of docsOfUser(lee.id)) dates.set(`doc ${x.id}`, day(x.createdAt));
    for (const x of claimsOfUser(lee.id)) dates.set(`claim ${x.id} created`, day(x.createdAt)).set(`claim ${x.id} sent`, day(x.sentAt));
    for (const u of [lee.id, choi.id]) for (const n of notificationsFor(u)) dates.set(`note ${u} ${n.id} ${n.title}`, day(n.createdAt));
    for (const a of auditOf(lee.id, 500)) dates.set(`audit ${a.action} ${a.detail.slice(0, 20)}`, day(a.at));
    for (const x of delegationsOf(lee.id)) dates.set(`delegation ${x.id}`, day(x.requestedAt));
    for (const x of insurerClaimsOf(lee.id)) dates.set(`insurer ${x.receiptNo}`, day(x.receivedAt));
    expect(dates.size).toBeGreaterThan(10);
    const wrong = [...dates].filter(([, v]) => v !== DEMO_DAY);
    expect(wrong).toEqual([]);
  });
});
