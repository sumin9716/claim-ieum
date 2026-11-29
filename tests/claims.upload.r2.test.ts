/**
 * 청구이음 — 서류와 건의 2차 회귀 테스트 (v3 2차 검토 CLAIMS-A2: R2-3 · R2-4 · R2-5 · R2-13).
 * 판독(readDocument)은 손으로 만든 결과를 돌려주게 바꾼다 — 판정(assessDoc)과 청구이음의 검사는 진짜를 쓴다.
 * 실제 사진(Tesseract)으로 K5 흐름을 도는 것은 tests/claims.flow.test.ts 다.
 */
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  return { ...real, readDocument: vi.fn() };
});

import {
  caseView, confirmDoc, docDetail, findGaps, PAID_MISMATCH_REASONS, uploadDoc,
} from "@/lib/claims";
import { applyDocs, estimateAll, loadBoard, refreshStages } from "@/lib/claims/board";
import { casesOfUser, docsOfUser, insertDoc, type StoredParsed } from "@/lib/claims/store";
import { judge } from "@/lib/claims/upload";
import { activeDelegation, decideDelegation, getUser, notificationsFor, requestDelegation, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { findHospitalByName } from "@/lib/hospital";
import { readDocument } from "@/lib/ocr";
import type { DocType, FieldKey, OcrCheck, OcrField, ParsedDoc, ParsedRow } from "@/lib/types";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const kim = () => getUser("u_kim")!;
function helperOfKim(): Ctx {
  const son = getUser("u_park")!;
  if (!activeDelegation("u_kim", "u_park")) {
    const id = requestDelegation(son, kim().phone, "아들", "claim");
    decideDelegation(kim(), id, "approve");
  }
  const d = activeDelegation("u_kim", "u_park")!;
  return { me: son, subject: kim(), delegation: d, canDraft: d.scope === "claim", canSend: false };
}

const f = (value: string | number | null, confidence = 95): OcrField<string | number> =>
  ({ value, confidence: value === null ? 0 : confidence, bbox: value === null ? null : { x0: 10, y0: 20, x1: 110, y1: 44 }, raw: value === null ? null : String(value), origin: "ocr" });
const checks = (...ids: string[]): OcrCheck[] => ["quality", ...ids].map((id) => ({ id, label: id, ok: true, detail: "" }));
const fieldsOf = (v: Record<string, string | number | null>, conf: Partial<Record<FieldKey, number>>) =>
  Object.fromEntries(Object.entries(v).map(([k, x]) => [k, f(x, conf[k as FieldKey] ?? 95)]));

const K1 = { hospitalName: "수성튼튼정형외과의원", date: "2024-01-12" };
/** 김영자 K1(수성튼튼정형외과의원 2024-01-12, 카드 97,200원) 영수증 */
function receipt(over: Partial<Record<FieldKey, string | number | null>> = {}, conf: Partial<Record<FieldKey, number>> = {}): StoredParsed {
  return {
    docType: "receipt", typeConfidence: 95, kind: "outpatient",
    fields: fieldsOf({
      hospitalName: K1.hospitalName, bizNo: "905-90-00015", receiptNo: "202401-00903", patientName: "김영자", chartNo: "357901",
      periodStart: K1.date, periodEnd: K1.date, dept: "정형외과",
      coveredSelf: 17200, coveredInsurer: 40400, fullSelf: 0, noncovered: 80000, totalAmount: 137600, patientTotal: 97200, ...over,
    }, conf),
    rows: [], drugs: [], checks: checks("sum_total", "sum_patient"), confidence: 90, width: 1654, height: 2339, angle: 0, ms: 1,
  };
}
const row = (name: string, covered: number, insurer: number, noncovered: number): ParsedRow => ({
  date: K1.date, category: null, code: null, name, total: covered + insurer + noncovered, coveredSelf: covered, coveredInsurer: insurer, fullSelf: 0,
  noncovered, confidence: 90,
});
/** 같은 진료의 세부내역서 (세부내역서에는 사업자등록번호·영수증번호가 없다) */
function detail(over: Partial<Record<FieldKey, string | number | null>> = {}, conf: Partial<Record<FieldKey, number>> = {}): StoredParsed {
  return {
    docType: "detail", typeConfidence: 95, kind: "outpatient",
    fields: fieldsOf({
      hospitalName: K1.hospitalName, patientName: "김영자", periodStart: K1.date, periodEnd: K1.date,
      coveredSelf: 17200, coveredInsurer: 40400, fullSelf: 0, noncovered: 80000, totalAmount: 137600, patientTotal: 97200, ...over,
    }, conf),
    rows: [row("재진진찰료", 17200, 40400, 0), row("도수치료", 0, 0, 80000)], drugs: [],
    checks: checks("sum_total", "rows_sum", "row_split"), confidence: 90, width: 1654, height: 2339, angle: 0, ms: 1,
  };
}
function cert(docType: "visit_cert" | "prescription", fields: Partial<Record<FieldKey, string | number | null>>, conf: Partial<Record<FieldKey, number>> = {}): StoredParsed {
  const v = { hospitalName: K1.hospitalName, patientName: "김영자", periodStart: K1.date, periodEnd: K1.date, ...fields } as Record<string, string | number | null>;
  return { ...receipt(), docType, kind: docType === "visit_cert" ? "outpatient" : null, fields: fieldsOf(v, { ...Object.fromEntries(Object.keys(v).map((k) => [k, 88])), ...conf }), checks: checks() };
}

let seq = 0;
function put(caseId: string | null, docType: DocType, p: StoredParsed, over: { status?: "ok" | "review"; reviewFields?: FieldKey[]; issues?: string[]; userId?: string } = {}) {
  const s = (k: FieldKey) => (p.fields[k]?.value ?? null) as string | null;
  return insertDoc({
    caseId, userId: over.userId ?? "u_kim", uploadedBy: over.userId ?? "u_kim", source: "photo", docType, status: over.status ?? "ok",
    issues: over.issues ?? [], confidence: 88, image: Buffer.from(`가짜 이미지 ${++seq}`), mime: "image/jpeg", sha256: `r2-seed-${seq}`, parsed: p,
    reviewFields: over.reviewFields ?? [], hospitalId: findHospitalByName(s("hospitalName") ?? "")?.id ?? null, hospitalName: s("hospitalName"),
    receiptNo: s("receiptNo"), rxNo: s("rxNo"), chartNo: s("chartNo"), periodStart: s("periodStart"), periodEnd: s("periodEnd"),
    claimId: null, transferSha256: null, readState: "done",
  });
}
/** 판독기가 이 결과를 돌려주게 하고, 서로 다른(지문이 다른) 400×400 사진을 만든다 */
async function photoReading(p: StoredParsed): Promise<Buffer> {
  vi.mocked(readDocument).mockResolvedValueOnce({ ...structuredClone(p), lines: [] } as ParsedDoc);
  const n = ++seq;
  return sharp({ create: { width: 400, height: 400, channels: 3, background: { r: n % 256, g: (n * 7) % 256, b: (n * 13) % 256 } } }).png().toBuffer();
}
const k1Case = () => {
  findGaps(self("u_kim"));
  return casesOfUser("u_kim").find((c) => c.hospitalName === K1.hospitalName && c.date === K1.date)!;
};
const NAME_UNSURE = { hospitalName: 55 };

beforeEach(() => {
  resetDemo();
  vi.mocked(readDocument).mockReset();
});

// ───────────────────────── R2-4 ─────────────────────────

describe("R2-4 — 같은 건의 확인된 영수증과 기관 이름을 대조한다", () => {
  it("한 글자 다르게 읽혀 병원 이름만 '확인 필요'인 세부내역서는, 같은 건의 영수증 병원과 진료일·금액이 같으면 통과하고 이름은 등록 기관 이름이 된다", async () => {
    const k1 = k1Case();
    expect(k1.hospitalId).toBeTruthy();
    const ctx = self("u_kim");
    const r1 = await uploadDoc(ctx, await photoReading(receipt()), "photo", { caseId: k1.id });
    expect(r1.doc.status).toBe("ok");
    const r2 = await uploadDoc(ctx, await photoReading(detail({ hospitalName: "수성튼톤정형외과의원" }, NAME_UNSURE)), "photo", { caseId: k1.id });
    expect(r2.doc).toMatchObject({ status: "ok", issues: [], reviewFields: [], hospitalName: K1.hospitalName });
    expect(r2.case).toMatchObject({ id: k1.id, confirmed: true });
    const d = docDetail(ctx, r2.doc.id);
    expect(d.parsed!.fields.hospitalName).toMatchObject({ value: K1.hospitalName, origin: "derived", raw: "수성튼톤정형외과의원" });
    const check = d.parsed!.checks.find((c) => c.id === "hospital")!;
    expect(check.ok).toBe(true);
    expect(check.detail).toContain("같은 건의 영수증에서 확인한 병원과 같아요");
    expect(check.detail).toContain("수성튼톤정형외과의원");
  });

  it("이름을 그대로 읽었지만 확신이 낮았던 통원확인서도 같은 규칙으로 통과한다", async () => {
    const k1 = k1Case();
    const ctx = self("u_kim");
    await uploadDoc(ctx, await photoReading(receipt()), "photo", { caseId: k1.id });
    const r = await uploadDoc(ctx, await photoReading(cert("visit_cert", { kcd: "M17.9", diagnosis: "무릎관절증" }, NAME_UNSURE)), "photo", { caseId: k1.id });
    expect(r.doc.status).toBe("ok");
  });

  it("세부내역서를 먼저 올려도, 나중에 영수증이 확인되면 그때 대조해 통과시킨다", async () => {
    const k1 = k1Case();
    const ctx = self("u_kim");
    const r1 = await uploadDoc(ctx, await photoReading(detail({ hospitalName: "수성튼톤정형외과의원" }, NAME_UNSURE)), "photo", { caseId: k1.id });
    expect(r1.doc).toMatchObject({ status: "review", reviewFields: ["hospitalName"] });
    const r2 = await uploadDoc(ctx, await photoReading(receipt()), "photo", { caseId: k1.id });
    expect(r2.doc.status).toBe("ok");
    expect(docDetail(ctx, r1.doc.id)).toMatchObject({ status: "ok", hospitalName: K1.hospitalName });
    expect(caseView(ctx, k1.id)).toMatchObject({ confirmed: true });
  });

  it("두 글자 이상 다르거나, 금액·진료일이 다르거나, 다른 항목도 확인 필요면 그대로 '확인 필요'", async () => {
    const k1 = k1Case();
    const ctx = self("u_kim");
    await uploadDoc(ctx, await photoReading(receipt()), "photo", { caseId: k1.id });
    // 두 글자 다름
    const far = await uploadDoc(ctx, await photoReading(cert("visit_cert", { hospitalName: "수성튼톤정형의과의원", kcd: "M17.9" }, NAME_UNSURE)), "photo", { caseId: k1.id });
    expect(far.doc.status).toBe("review");
    expect(far.doc.reviewFields).toContain("hospitalName");
    // 금액이 영수증과 다름 (세부내역서)
    const money = await uploadDoc(ctx, await photoReading(detail({ hospitalName: "수성튼톤정형외과의원", coveredSelf: 17300, totalAmount: 137700, patientTotal: 97300 }, NAME_UNSURE)), "photo", { caseId: k1.id });
    expect(money.doc.status).toBe("review");
    // 환자 이름도 흐림
    const both = await uploadDoc(ctx, await photoReading(cert("prescription", { kcd: "M17.9", rxNo: "20240112-제00009호", hospitalCode: "37300015" }, { hospitalName: 55, patientName: 40 })), "photo", { caseId: k1.id });
    expect(both.doc.status).toBe("review");
    expect(both.doc.reviewFields).toEqual(expect.arrayContaining(["patientName"]));
  });

  it("같은 건의 영수증이 아직 '확인 필요'면(확인된 서류가 없으면) 대조하지 않는다", async () => {
    const k1 = k1Case();
    const ctx = self("u_kim");
    put(k1.id, "receipt", receipt({}, { receiptNo: 40 }), { status: "review", reviewFields: ["receiptNo"], issues: ["또렷하지 않은 글자가 있어요"] });
    const r = await uploadDoc(ctx, await photoReading(detail({ hospitalName: "수성튼톤정형외과의원" }, NAME_UNSURE)), "photo", { caseId: k1.id });
    expect(r.doc.status).toBe("review");
  });

  it("등록되지 않은 기관: 고른 건과 이름이 한 글자 다르게 또렷이 읽힌 서류는 새 건을 만들지 않고 고른 건에 붙여 병원 이름을 묻는다", async () => {
    const ctx = self("u_kim");
    const unlisted = { hospitalName: "가상한빛병원", bizNo: null, receiptNo: "HB-0001", chartNo: null, periodStart: "2026-02-03", periodEnd: "2026-02-03",
      coveredSelf: 12000, coveredInsurer: 28000, fullSelf: 0, noncovered: 0, totalAmount: 40000, patientTotal: 12000 };
    const r1 = await uploadDoc(ctx, await photoReading(receipt(unlisted)), "photo");
    // (4차 R4-7) 등록되지 않은 기관의 이름은 판독이 또렷해도 사람이 확인한다 — 확인하면 그 이름으로 건이 생긴다.
    // 3차까지는 올리자마자 건이 생겼다(r1.createdCase true). 이 시험의 요점(고른 건에 붙여 이름을 묻는다)은 그대로다
    expect(r1.doc).toMatchObject({ status: "review" });
    expect(r1.doc.reviewFields).toContain("hospitalName");
    const c1 = confirmDoc(ctx, r1.doc.id, {});
    expect(c1.doc.status).toBe("ok");
    expect(c1.createdCase).toBe(true);
    const made = c1.case!;
    const before = casesOfUser("u_kim").length;
    const misread = { ...detail({ ...unlisted, hospitalName: "가상한빚병원" }), rows: [{ ...row("진찰료", 12000, 28000, 0), date: "2026-02-03" }] };
    const r2 = await uploadDoc(ctx, await photoReading(misread), "photo", { caseId: made.id });
    expect(r2.createdCase).toBe(false);
    expect(casesOfUser("u_kim")).toHaveLength(before);
    expect(r2.doc).toMatchObject({ status: "review", caseId: made.id });
    expect(r2.doc.reviewFields).toContain("hospitalName");
    expect(r2.doc.issues.join(" ")).toContain("가상한빚병원");
    // 사람이 맞는 이름으로 고치면 통과한다
    const fixed = confirmDoc(ctx, r2.doc.id, { hospitalName: "가상한빛병원" });
    expect(fixed.doc).toMatchObject({ status: "ok", caseId: made.id });
  });
});

// ───────────────────────── R2-5 ─────────────────────────

describe("R2-5 — 같은 날 영수증 연결로 본인 확인을 대신하는 것은 이름이 정확히 같을 때만", () => {
  const OK = { status: "ok" as const, issues: [], reviewFields: [] };
  it("환자 이름이 한 글자 다른 처방전·확인서(환자등록번호 없음)는 같은 날 본인 영수증이 있어도 '확인 필요'", () => {
    const mine = put(null, "receipt", receipt());
    for (const [docType, name] of [["prescription", "김영숙"], ["prescription", "김영지"], ["visit_cert", "김영숙"]] as const) {
      const p = cert(docType, { patientName: name, kcd: "M17.9", chartNo: null, rxNo: docType === "prescription" ? "20240112-제00009호" : null, hospitalCode: docType === "prescription" ? "37300015" : null });
      const j = judge(kim(), docType, p, OK, [mine]);
      expect(j.status, `${docType} ${name}`).toBe("review");
      expect(j.reviewFields).toContain("patientName");
      expect(j.issues.join(" ")).toContain(`서류의 환자 이름(${name})이 본인(김영자)과 달라요`);
      expect(j.issues.join(" ")).toContain("본인 서류가 맞는지 확인해 주세요");
      expect(j.checks.find((c) => c.id === "identity")).toMatchObject({ ok: false });
    }
  });

  it("환자등록번호·영수증번호처럼 서류를 가리는 번호가 본인 서류와 같으면 한 글자 오독으로 본다 (1차 그대로)", () => {
    const mine = put(null, "receipt", receipt());
    expect(judge(kim(), "visit_cert", cert("visit_cert", { patientName: "김영지", chartNo: "357901", kcd: "M17.9" }), OK, [mine]).status).toBe("ok");
    expect(judge(kim(), "detail", { ...detail({ patientName: "김영지", receiptNo: "202401-00903" }) }, OK, [mine]).status).toBe("ok");
  });

  it("이름이 정확히 같으면 통과하고, 이름을 읽지 못했으면 '확인 필요' — 같은 날 영수증이 있다는 사실은 검사 기록에 남긴다", () => {
    const mine = put(null, "receipt", receipt());
    expect(judge(kim(), "prescription", cert("prescription", { kcd: "M17.9", rxNo: "20240112-제00009호", hospitalCode: "37300015" }), OK, [mine]).status).toBe("ok");
    const unread = judge(kim(), "prescription", cert("prescription", { patientName: null, kcd: "M17.9", rxNo: "20240112-제00009호", hospitalCode: "37300015" }), OK, [mine]);
    expect(unread.status).toBe("review");
    expect(unread.reviewFields).toContain("patientName");
    const id = unread.checks.find((c) => c.id === "identity")!;
    expect(id.ok).toBe(false);
    expect(id.detail).toContain("환자 이름을 읽지 못했어요");
    expect(id.detail).toContain("같은 병원 같은 날의 영수증");
  });
});

// ───────────────────────── R2-3 ─────────────────────────

describe("R2-3 — 카드 결제액과 영수증 금액이 정당하게 다를 때 까닭을 골라 확인한다", () => {
  /** 영수증 금액(127,200)이 카드 결제(97,200)보다 크다 — 3만원을 현금으로 더 낸 경우 */
  const bigger = () => receipt({ coveredSelf: 47200, totalAmount: 167600, patientTotal: 127200 });
  const seedMismatch = (p: StoredParsed) => {
    const k1 = k1Case();
    const doc = put(k1.id, "receipt", p);
    expect(applyDocs(casesOfUser("u_kim").find((c) => c.id === k1.id)!, docsOfUser("u_kim"))).toMatchObject({ paidMismatch: true });
    refreshStages(kim());
    return { k1, doc };
  };

  it("까닭 목록은 공개 상수다 ('잘 모르겠어요' 포함)", () => {
    expect(PAID_MISMATCH_REASONS.map((r) => r.id)).toEqual(["split_payment", "combined_payment", "unsure"]);
    expect(PAID_MISMATCH_REASONS.find((r) => r.id === "unsure")!.label).toBe("잘 모르겠어요");
    expect(PAID_MISMATCH_REASONS.every((r) => r.label.length > 0)).toBe(true);
  });

  it("영수증 화면이 까닭을 물어야 하는지 안다 (DocDetail.paidMismatch)", () => {
    const { doc } = seedMismatch(bigger());
    expect(docDetail(self("u_kim"), doc.id)).toMatchObject({ status: "review", paidMismatch: { receipt: 127200, found: 97200 } });
  });

  it("'일부를 현금·다른 카드로 냈어요'를 고르면 통과하고 건의 금액은 영수증대로, 고른 까닭은 서류의 검사 기록에 남는다", () => {
    const { k1, doc } = seedMismatch(bigger());
    const r = confirmDoc(self("u_kim"), doc.id, {}, { paidReason: "split_payment" });
    expect(r.doc.status).toBe("ok");
    expect(caseView(self("u_kim"), k1.id)).toMatchObject({ paid: 127200, coveredSelf: 47200, noncovered: 80000 });
    const d = docDetail(self("u_kim"), doc.id);
    expect(d.paidMismatch).toBeNull();
    expect(d.paidReason).toMatchObject({ reason: "split_payment", receipt: 127200, found: 97200, by: "u_kim" });
    const c = d.parsed!.checks.find((x) => x.id === "paid_match")!;
    expect(c.ok).toBe(true);
    expect(c.detail).toContain("일부를 현금·다른 카드로 냈어요");
  });

  it("까닭 없이 확인하거나 '잘 모르겠어요'를 고르면 지금처럼 '확인 필요'에 남는다", () => {
    const { k1, doc } = seedMismatch(bigger());
    expect(confirmDoc(self("u_kim"), doc.id).doc.status).toBe("review");
    const r = confirmDoc(self("u_kim"), doc.id, {}, { paidReason: "unsure" });
    expect(r.doc.status).toBe("review");
    expect(r.doc.issues.join(" ")).toContain("카드로 결제한 금액(97,200원)과 달라요");
    expect(caseView(self("u_kim"), k1.id)).toMatchObject({ paid: 97200, coveredSelf: null, confirmed: false });
  });

  it("고른 까닭이 금액의 방향과 맞지 않으면 통과하지 않는다 (영수증이 더 큰데 '다른 진료와 합쳐 결제')", () => {
    const { doc } = seedMismatch(bigger());
    const r = confirmDoc(self("u_kim"), doc.id, {}, { paidReason: "combined_payment" });
    expect(r.doc.status).toBe("review");
    expect(r.doc.issues[0]).toContain("고르신 까닭");
  });

  it("영수증이 카드 결제보다 작고 '다른 진료와 합쳐 결제'를 고르면 통과한다", () => {
    const { k1, doc } = seedMismatch(receipt({ noncovered: 50000, totalAmount: 107600, patientTotal: 67200 }));
    expect(confirmDoc(self("u_kim"), doc.id, {}, { paidReason: "combined_payment" }).doc.status).toBe("ok");
    expect(caseView(self("u_kim"), k1.id)).toMatchObject({ paid: 67200 });
  });

  it("까닭을 고른 뒤 금액을 또 바꾸면 그 까닭은 쓰지 않는다 — 1차의 보호(묻지 않은 금액을 부풀리면 다시 묻기)는 그대로", () => {
    const { doc } = seedMismatch(bigger());
    confirmDoc(self("u_kim"), doc.id, {}, { paidReason: "split_payment" });
    // 이미 통과한 서류는 확인할 것이 없다(409). 다른 서류를 부풀려 고치는 경우는 1차 테스트(claims.upload.test.ts access-1)가 본다
    const k1b = casesOfUser("u_kim").find((c) => c.hospitalName === K1.hospitalName && c.date === K1.date)!;
    // 금액이 까닭을 고른 때와 다르면(예: 다른 사진으로 바뀜) 까닭을 쓰지 않는다
    const again = put(k1b.id, "receipt", receipt({ coveredSelf: 977200, totalAmount: 1097600, patientTotal: 1057200 }));
    applyDocs(casesOfUser("u_kim").find((c) => c.id === k1b.id)!, docsOfUser("u_kim"));
    expect(docDetail(self("u_kim"), again.id).status).toBe("review");
  });

  it("가족이 까닭을 골라 확인하면 본인에게 고른 까닭과 함께 알린다", () => {
    const { doc } = seedMismatch(bigger());
    const helper = helperOfKim();
    const r = confirmDoc(helper, doc.id, {}, { paidReason: "split_payment" });
    expect(r.doc.status).toBe("ok");
    const n = notificationsFor("u_kim")[0];
    expect(n.title).toContain(`${getUser("u_park")!.name} 님이`);
    expect(n.body).toContain("일부를 현금·다른 카드로 냈어요");
  });

  it("없는 까닭은 400", async () => {
    const { doc } = seedMismatch(bigger());
    let status = 0;
    try { confirmDoc(self("u_kim"), doc.id, {}, { paidReason: "lost" as never }); } catch (e) { status = (e as { status: number }).status; }
    expect(status).toBe(400);
  });
});

// ───────────────────────── R2-13 ─────────────────────────

describe("R2-13 — 어림인 이유를 구분한다 (자기 서류 전 · 묶음 상대 건)", () => {
  it("이순돌 내당내과의원 2024-03-11: 서류를 다 읽었지만 같은 날 내당약국 건이 아직이라 어림 — 이유는 group_partner, 문구는 '읽기 전'이 아니다", () => {
    findGaps(self("u_lee"));
    const lee = getUser("u_lee")!;
    const out = casesOfUser("u_lee").find((c) => c.hospitalName === "내당내과의원" && c.date === "2024-03-11")!;
    const rx = casesOfUser("u_lee").find((c) => c.hospitalName === "내당약국" && c.date === "2024-03-11")!;
    expect(out).toBeTruthy();
    expect(rx).toBeTruthy();
    const p: StoredParsed = {
      ...receipt({
        hospitalName: "내당내과의원", bizNo: null, receiptNo: "R-0311", patientName: "이순돌", chartNo: null, periodStart: "2024-03-11", periodEnd: "2024-03-11",
        dept: null, coveredSelf: out.paid, coveredInsurer: out.paid * 2, fullSelf: 0, noncovered: 0, totalAmount: out.paid * 3, patientTotal: out.paid,
      }), docType: "simple_receipt",
    };
    put(out.id, "simple_receipt", p, { userId: "u_lee" });
    applyDocs(casesOfUser("u_lee").find((c) => c.id === out.id)!, docsOfUser("u_lee"));
    refreshStages(lee);
    const b = loadBoard(lee);
    const confirmedRow = b.cases.find((c) => c.id === out.id)!;
    expect(confirmedRow.confirmed).toBe(true);
    const groupKey = confirmedRow.groupKey;
    const sharesGroup = b.cases.find((c) => c.id === rx.id)!.groupKey === groupKey && !!groupKey;
    const e = b.est.get(out.id)!;
    // 같은 날 외래와 약국이 한 묶음이다 (노후실손: 외래와 약국을 합쳐 공제)
    expect(sharesGroup).toBe(true);
    expect(e.estimate.exact).toBe(false);
    expect(e.reason).toBe("group_partner");
    expect(e.partnerIds).toEqual([rx.id]);
    expect(e.estimate.roughReason).toBe("group_partner");
    expect(e.estimate.waitingFor).toEqual([{ caseId: rx.id, hospitalName: "내당약국", date: "2024-03-11" }]);
    expect(e.estimate.notes.join(" ")).not.toContain("읽기 전");
    expect(e.estimate.notes[0]).toContain("같은 날 내당약국 건의 서류를 읽으면 금액이 정해져요");
    // 서류를 읽은 건은 급여·비급여 나눔을 안다
    expect((e.estimate as { basis?: { source: string } }).basis?.source).toBe("split");
    // 약국 건은 자기 서류가 아직이다
    const re = b.est.get(rx.id)!;
    expect(re.reason).toBe("own_docs");
    expect(re.estimate.roughReason).toBe("own_docs");
    // 화면의 건 보기에도 같은 값이 간다
    expect(caseView(self("u_lee"), out.id).estimate).toMatchObject({ roughReason: "group_partner" });
  });

  it("확정 건은 reason null, 카드로만 찾은 건은 own_docs 이고 범위 근거는 카드 결제", () => {
    findGaps(self("u_kim"));
    const b = loadBoard(kim());
    const k1 = b.cases.find((c) => c.hospitalName === K1.hospitalName && c.date === K1.date)!;
    const e = b.est.get(k1.id)!;
    expect(e).toMatchObject({ reason: "own_docs", partnerIds: [] });
    expect((e.estimate as { basis?: { source: string } }).basis?.source).toBe("card");
    const s24 = b.cases.find((c) => c.route === "s24" && c.stage === "found");
    if (s24) expect((b.est.get(s24.id)!.estimate as { basis?: { source: string } }).basis?.source).toBe("s24");
    const exact = [...b.est.values()].find((x) => x.estimate.exact);
    if (exact) expect(exact.reason).toBeNull();
    // estimateAll 의 서명은 그대로다
    expect(estimateAll(b.cases, b.policies).size).toBe(b.cases.length);
  });
});
