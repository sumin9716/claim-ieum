/**
 * 청구서·검토 결과가 말하는 것 (v3 2차 검토 R2-6 · R2-9 · R2-10 · R2-11).
 *   R2-6  실손24 로 보낸 건에 질병분류기호 서류가 없으면 검토 결과 flags 에 그 사실을 넣는다 (전에는 '걸리는 것이 없었어요')
 *   R2-9  서류를 읽어 확정액이 찾을 때의 어림보다 줄었으면 그 이유(보상 제외 항목 이름·금액)를 건·청구서 보기에 내보낸다
 *   R2-10 4세대 차등제 안내가 어림 건은 범위의 큰 쪽으로 판단하고 '어림이라 실제와 다를 수 있어요'를 단다
 *   R2-11 어림 건은 보험사에 예상액(어림의 작은 쪽)을 보내지 않는다 — estAmount null + 범위
 *   R2-13 어림인 이유(이 건의 서류를 읽기 전 / 같은 날 짝 건을 기다림)를 건 보기·요약·도우미가 구분한다
 * 판독은 대역으로 서류의 정답을 그대로 돌려준다.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ocr = vi.hoisted(() => ({ mode: "perfect" as "fail" | "perfect", table: new Map<string, unknown>(), calls: 0 }));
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

import { facts } from "@/lib/assistant";
import { caseView, casesOf, claimView, draftClaim, estimateNoteText, findGaps, flushJobs, sendClaim, summaryFor, uploadDoc, type CaseView } from "@/lib/claims";
import { getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc, docTypesOf, findHospitalByName, visitsOfPatient } from "@/lib/hospital";
import { getClaim, getReview } from "@/lib/insurer";
import { transmittableDocs } from "@/lib/silson24";
import type { DocModel, DocType, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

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
const at = (userId: string, hospital: string, date: string) => casesOf(userId).find((c) => c.hospitalName === hospital && c.date === date)!;
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
/** 그 진료의 서류를 병원에서 받아 사진으로 올린 것처럼 올린다 (대역이 완벽하게 읽는다) */
async function uploadPaper(ctx: Ctx, c: CaseView, types: DocType[]) {
  const h = findHospitalByName(c.hospitalName)!;
  const v = visitsOfPatient(ctx.subject).find((x) => x.hospitalId === h.id && x.date === c.date)!;
  const have = docTypesOf(v.id);
  for (const t of types.filter((x) => have.includes(x))) {
    const model = buildDoc(v.id, t)!;
    const png = renderDoc(model);
    ocr.table.set(sha(png), perfect(model));
    const r = await uploadDoc(ctx, png, "photo", { caseId: c.id });
    if (r.doc.status === "rejected") throw new Error(`올리기 거부: ${r.doc.issues.join(" / ")}`);
  }
  return caseView(ctx, c.id);
}

beforeEach(() => {
  resetDemo();
  ocr.mode = "perfect";
  ocr.table.clear();
  ocr.calls = 0;
});
afterEach(async () => {
  await flushJobs();
});

describe("R2-6 실손24 로 보낸 건에 질병분류기호 서류가 없으면 검토 결과가 그 사실을 말한다", () => {
  it("김영자 달구벌대학교병원 2026-04-16 (83,300원 통원, 병원이 보낼 처방전 없음)", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at("u_kim", "달구벌대학교병원", "2026-04-16");
    expect(c.docNotes.join(" ")).toContain("병원이 보낼 처방전이 없어요");
    teach(c);
    const d = draftClaim(kim, [c.id]);
    const s = await sendClaim(kim, d.id);
    if (!s.sent) throw new Error(s.reason);
    await flushJobs();
    const r = getReview(s.receiptNo)!;
    expect(r.state).toBe("complete");
    const kcd = r.flags.filter((f) => f.includes("질병분류기호"));
    expect(kcd).toHaveLength(1);
    expect(kcd[0]).toContain("달구벌대학교병원 2026-04-16");
    expect(kcd[0]).toContain("질병분류기호가 적힌 서류(처방전·통원확인서)가 없어요");
    expect(kcd[0]).toContain("보완을 요청할 수 있어요");
    expect(kcd[0]).toContain("이 시연에는 보완 요청 단계가 없어요");
    expect(claimView(kim, d.id).review.result!.flags).toEqual(r.flags);
  });

  it("처방전을 보내는 건에는 그 말을 넣지 않는다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at("u_kim", "범어든든내과의원", "2026-05-15");
    expect(c.s24DocTypes).toContain("prescription");
    teach(c);
    const d = draftClaim(kim, [c.id]);
    const s = await sendClaim(kim, d.id);
    if (!s.sent) throw new Error(s.reason);
    await flushJobs();
    expect(getReview(s.receiptNo)!.flags.some((f) => f.includes("질병분류기호"))).toBe(false);
  });
});

describe("R2-11 어림 건은 보험사에 금액 대신 범위를 보낸다", () => {
  it("실손24 어림 건: estAmount null + estRange, 건의 estimate null + estimateRange + 진료 번호", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at("u_kim", "달구벌대학교병원", "2026-04-16");
    expect(c.estimate.exact).toBe(false);
    teach(c);
    const d = draftClaim(kim, [c.id]);
    const s = await sendClaim(kim, d.id);
    if (!s.sent) throw new Error(s.reason);
    const got = getClaim(s.receiptNo)!;
    expect(got.estAmount).toBeNull();
    expect(got.estRange).toEqual({ low: d.estLow, high: d.estHigh });
    expect(got.cases).toEqual([expect.objectContaining({ estimate: null, estimateRange: { low: c.estimate.low, high: c.estimate.high }, visitId: c.visitId })]);
    await flushJobs();
    // 서류를 읽은 뒤 지급액은 검토 결과로 정해진다
    expect(getReview(s.receiptNo)!.payable).toBe(63300);
  });

  // v3 3차 검토 R3-3: 2차에는 이 경우 어림의 작은 쪽을 금액으로 보냈고 보험사가 그 금액(또는 혼자 계산한 0원)을 지급했다.
  // 어림 건은 경로와 상관없이 금액 없이(null) 범위만 보낸다 — 기대값을 그에 맞게 바꿨다 (400 은 여전히 나지 않는다)
  // (v3 5차 K1 로 건을 바꿨다) 전에는 내당내과의원 2024-03-11 한 건만 담은 사진 청구(짝 약국은 청구서 밖)를 묶음 기준 범위(1,150~1,320원)로
  // 보낸다고 기대했다 — 보험사는 그 건만으로 계산해 0원을 지급했다. 청구서는 이제 담긴 건만으로 계산하므로 그 건은 혼자 0원이고 청구서를
  // 만들지 않는다(tests/claims.r5 K1). '사진으로 낸 건이 같은 날 짝 건 때문에 어림'인 경우는 짝이 같은 청구서에 담겼을 때
  // (실손24 로 보낼 약국 건 — 서류를 아직 읽지 않음)만 남는다. 그때도 금액 없이 범위만 보낸다
  it("사진 서류로 낸 건도 같은 날 짝 건(약국)의 서류가 아직이라 어림이면 금액 없이 범위만 보낸다 (금액 없는 사진 건으로 400 이 나지 않는다)", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const c = at("u_lee", "평리비뇨의학과의원", "2026-06-30");
    const rx = at("u_lee", "내당약국", "2026-06-30");
    expect(c.route).toBe("paper");
    expect(rx.route).toBe("s24");
    const ready = await uploadPaper(lee, c, ["simple_receipt", "receipt", "detail", "prescription", "visit_cert"]);
    expect(ready.confirmed).toBe(true);
    expect(ready.estimate).toMatchObject({ exact: false, roughReason: "group_partner" });
    teach(rx);
    const d = draftClaim(lee, [c.id]);
    expect(d.cases.map((x) => x.id).sort()).toEqual([c.id, rx.id].sort());
    expect(d.estExact).toBe(false);
    const s = await sendClaim(lee, d.id);
    if (!s.sent) throw new Error(s.reason);
    const got = getClaim(s.receiptNo)!;
    expect(got.estAmount).toBeNull();
    expect(got.estRange).toEqual({ low: d.estLow, high: d.estHigh });
    const mine = d.cases.find((x) => x.id === c.id)!.estimate;
    const photo = got.cases.find((x) => x.hospitalName === "평리비뇨의학과의원")!;
    expect(photo).toMatchObject({ estimate: null, estimateRange: { low: mine.low, high: mine.high } });
    expect(photo.visitId ?? null).toBeNull();
  });

  it("사진 서류로 다 읽은 확정 건은 금액만 보낸다 (범위 없음)", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at("u_kim", "수성튼튼정형외과의원", "2024-01-12");
    const ready = await uploadPaper(kim, c, ["receipt", "simple_receipt", "detail", "visit_cert", "prescription"]);
    expect(ready).toMatchObject({ nextAction: "send", estimate: expect.objectContaining({ exact: true }) });
    const d = draftClaim(kim, [c.id]);
    const s = await sendClaim(kim, d.id);
    if (!s.sent) throw new Error(s.reason);
    const got = getClaim(s.receiptNo)!;
    expect(got.estAmount).toBe(d.estAmount);
    expect(got.estRange ?? null).toBeNull();
    expect(got.cases[0].estimate).toBe(d.estAmount);
  });
});

describe("R2-10 4세대 차등제 안내는 어림 건을 범위의 큰 쪽으로 판단한다", () => {
  it("한옥분 수성튼튼정형외과의원 실손24 건들: 청구서의 안내가 비어 있지 않고 '어림'이라고 밝힌다", () => {
    const han = self("u_han");
    findGaps(han);
    const ids = casesOf("u_han").filter((c) => c.route === "s24" && c.open && c.hospitalName === "수성튼튼정형외과의원").map((c) => c.id);
    expect(ids.length).toBeGreaterThan(0);
    const v = draftClaim(han, ids);
    expect(v.estExact).toBe(false);
    expect(v.premium).not.toBeNull();
    expect(v.premium!.total).toBeGreaterThan(0);
    expect(v.premium!.total).toBeLessThanOrEqual(v.estHigh);
    expect(v.premium!.message).not.toBeNull();
    expect(v.premium!.message).toContain("어림이라 실제와 다를 수 있어요");
    expect((v.premium as { rough?: boolean }).rough).toBe(true);
  });
});

describe("R2-9 서류를 읽어 확정액이 어림보다 줄면 그 이유(보상 제외 항목 이름·금액)를 보여 준다", () => {
  it("박말순 달구벌대학교병원 입원(P1): 어림 1,106,110원 → 확정 1,092,110원, 일반진단서 발급 수수료 20,000원", async () => {
    const pm = self("u_parkms");
    findGaps(pm);
    const c = at("u_parkms", "달구벌대학교병원", "2026-03-22");
    expect(c).toMatchObject({ route: "s24", kind: "inpatient" });
    expect(c.estimate).toMatchObject({ low: 1106110, exact: false });
    expect(c.belowRough).toBeNull();
    const ready = await uploadPaper(pm, c, ["admission_cert"]);
    expect(ready.missing).toEqual([]);
    teach(ready);
    const d = draftClaim(pm, [c.id]);
    const s = await sendClaim(pm, d.id);
    if (!s.sent) throw new Error(s.reason);
    await flushJobs();
    const v = claimView(pm, d.id);
    expect(v.estExact).toBe(true);
    expect(v.estAmount).toBe(1092110);
    expect(v.belowRough).not.toBeNull();
    expect(v.belowRough).toMatchObject({ roughLow: 1106110, amount: 1092110 });
    expect(v.belowRough!.items).toEqual([expect.objectContaining({ hospitalName: "달구벌대학교병원", amount: 20000 })]);
    expect(v.belowRough!.items[0].label).toContain("진단서");
    expect(v.belowRough!.text).toContain("보상하지 않는 항목");
    expect(v.belowRough!.text).toContain("20,000원");
    expect(v.belowRough!.text).toContain("1,106,110원");
    expect(v.cases[0].belowRough).toMatchObject({ roughLow: 1106110, amount: 1092110 });
    // 건 보기에도 같은 설명
    const cv = caseView(pm, c.id);
    expect(cv.belowRough).toMatchObject({ roughLow: 1106110, amount: 1092110 });
    expect(cv.belowRough!.text).toContain("20,000원");
  });

  it("확정액이 어림 범위 안이면 설명을 붙이지 않는다 (김영자 달구벌대학교병원 통원 63,300원)", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at("u_kim", "달구벌대학교병원", "2026-04-16");
    teach(c);
    const d = draftClaim(kim, [c.id]);
    const s = await sendClaim(kim, d.id);
    if (!s.sent) throw new Error(s.reason);
    await flushJobs();
    const v = claimView(kim, d.id);
    expect(v.estAmount).toBe(63300);
    expect(v.belowRough).toBeNull();
    expect(caseView(kim, c.id).belowRough).toBeNull();
  });
});

describe("R2-13 어림인 이유를 구분해 말하고 센다 (건 보기 · 요약)", () => {
  it("이순돌 내당내과의원 2024-03-11: 서류는 다 읽었지만 같은 날 내당약국 건 때문에 어림 — '서류를 읽기 전'으로 세지 않는다", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const before = summaryFor("u_lee")!;
    const c = at("u_lee", "내당내과의원", "2024-03-11");
    const ready = await uploadPaper(lee, c, ["simple_receipt", "receipt", "detail", "prescription"]);
    expect(ready.confirmed).toBe(true);
    expect(ready.estimate).toMatchObject({ exact: false, roughReason: "group_partner" });
    // 건 보기의 설명이 무엇을 기다리는지 말한다
    expect(ready.explain).toContain("내당약국");
    expect(ready.explain).toContain("공제를 함께 나눠요");
    expect(ready.explain).not.toContain("읽기 전");
    const after = summaryFor("u_lee")!;
    expect(after.waitingPartner).toBe(before.waitingPartner + 1);
    expect(after.beforeDocs).toBe(before.beforeDocs - 1);
    expect(after.beforeDocs + after.waitingPartner).toBe(casesOf("u_lee").filter((x) => x.open && !x.estimate.exact).length);
    const note = estimateNoteText(after)!;
    expect(note).toContain("같은 날 다른 건");
    expect(note).toContain(`${after.beforeDocs}건은 서류를 읽기 전의 어림`);
    // 도우미 자료도 같은 구분을 쓴다
    // 그 건(2024-03-11)을 물어 자료에 들게 하고 날짜로 고른다 — 6차 A08 로 목록 순서(청구공백 점수 v2)가 바뀌어 이 소액 건은 질문 없는 자료(위 12건)에
    // 들지 않고, 병원 이름만으로 고르면 다른 날의 '서류를 읽기 전' 건이 먼저 걸린다 (전에는 위험도 순이라 우연히 이 건이 먼저였다)
    const f = facts(lee, "내당내과의원 2024년 3월 11일 진료는 얼마 받아요?");
    const fact = f.받지_못한_보험금.find((x) => x.병원 === "내당내과의원" && x.진료일 === "2024년 3월 11일" && x.예상_보험금.includes("~"));
    expect(fact).toBeDefined();
    if (fact) expect(fact.예상_보험금).not.toContain("서류를 읽기 전");
    expect(f.요약!.서류를_읽기_전의_어림_건수).toBe(after.beforeDocs);
  });

  it("estimateNoteText: 모두 확정이면 null, 모두 읽기 전이면 '서류를 읽기 전의 어림'", () => {
    expect(estimateNoteText({ open: 2, exact: true, beforeDocs: 0, waitingPartner: 0 })).toBeNull();
    expect(estimateNoteText({ open: 3, exact: false, beforeDocs: 3, waitingPartner: 0 })).toBe("서류를 읽기 전의 어림이에요. 영수증을 읽으면 정확해져요.");
    expect(estimateNoteText({ open: 3, exact: false, beforeDocs: 1, waitingPartner: 1 })).toBe(
      "3건 가운데 1건은 서류로 확인한 금액, 1건은 서류를 읽기 전의 어림, 1건은 서류는 읽었지만 같은 날 다른 건(약국 등)의 서류를 기다리는 어림이에요.",
    );
  });
});
