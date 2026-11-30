/**
 * 청구이음 — v3 3차 검토 회귀 테스트 (LOGIC3).
 *   R3-1 사람이 고친 금액이 카드 결제액과 다르면 '까닭 고르기'로 통과시키지 않는다 → 보험사 담당자 확인
 *   R3-2 확인이 필요한 서류가 있는 실손24 청구는 어림으로 자동 지급하지 않는다 → 본인 확인 또는 담당자 확인
 *   R3-3 같은 날 공제를 나누는 짝 건은 기본으로 함께 넣고, 어림 건은 금액 없이(범위로) 보낸다
 *   R3-4 시연 단추(demoPhoto·demoPhotoOfVisit·fetchFromHospitalApp)도 판독 대기표를 넘긴다
 *   R3-6 서류 사이 기관 대조의 기준은 등록 기관(사업자등록번호·요양기관기호)이다
 * 판독(readDocument)은 대역이다: 병원이 그린 서류 이미지의 지문 → 정답(truth)을 그대로 읽은 결과(perfect).
 */
import { createHash } from "node:crypto";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ocr = vi.hoisted(() => ({
  mode: "perfect" as "perfect" | "hold",
  table: new Map<string, unknown>(),
  held: [] as (() => void)[],
  fallback: null as unknown,
}));
vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  const { createHash: hash } = await import("node:crypto");
  return {
    ...real,
    readDocument: async (image: Buffer) => {
      if (ocr.mode === "hold") await new Promise<void>((r) => ocr.held.push(r));
      const p = ocr.table.get(hash("sha256").update(image).digest("hex")) ?? ocr.fallback;
      if (!p) throw new Error("대역이 모르는 이미지");
      return JSON.parse(JSON.stringify(p));
    },
  };
});

import { POST as hospitalAppPost } from "@/app/api/demo/hospital-app/route";
import { POST as demoPhotoPost } from "@/app/api/demo/photo/route";
import {
  casesOf, caseView, claimView, claimsOf, confirmDoc, demoDocTypes, demoPhoto, demoPhotoOfVisit, demoUnlistedPhotos, docDetail, draftClaim, fetchFromHospitalApp,
  findGaps, flushJobs, removeFromDraft, sendClaim, uploadDoc, uploadProgress, type CaseView,
} from "@/lib/claims";
import { readGateStats } from "@/lib/claims/gate";
import { docsOfUser } from "@/lib/claims/store";
import { getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc, docTypesOf, findHospitalByName, getHospital, visitsOfPatient } from "@/lib/hospital";
import { PAID_AFTER_SEC, confirmByStaff, getClaim as insurerClaim } from "@/lib/insurer";
import type { DocModel, DocType, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const KEYS: FieldKey[] = ["hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"];
function perfect(m: DocModel): ParsedDoc {
  const t = m.truth as unknown as Record<string, string | number | null>;
  const fields: Partial<Record<FieldKey, OcrField<string | number>>> = {};
  for (const k of KEYS) if (t[k] !== null && t[k] !== undefined) fields[k] = { value: t[k]!, confidence: 95, bbox: { x0: 1, y0: 1, x1: 9, y1: 9 }, raw: String(t[k]), origin: "ocr" };
  const money = m.truth.totalAmount !== null;
  return {
    docType: m.docType, typeConfidence: 95, kind: m.truth.kind, fields,
    rows: (m.truth.rows ?? []).map((r) => ({ ...r, confidence: 92 })), drugs: (m.truth.drugs ?? []).map((d) => ({ ...d })),
    checks: [
      { id: "quality", label: "사진 품질", ok: true, detail: "" },
      ...(money ? [{ id: "sum_total", label: "진료비 총액", ok: true, detail: "" }] : []),
      ...(money && m.docType !== "detail" ? [{ id: "sum_patient", label: "환자부담 총액", ok: true, detail: "" }] : []),
      ...(m.docType === "detail" ? [{ id: "rows_sum", label: "줄의 합", ok: true, detail: "" }, { id: "row_split", label: "줄 검산", ok: true, detail: "" }] : []),
    ],
    confidence: 91, width: 1654, height: 2339, angle: 0, lines: [], ms: 3,
  } as ParsedDoc;
}
/** 병원 기록 한 건의 모든 서류를 대역이 알게 한다 (tweak 으로 읽은 값을 바꿀 수 있다) */
function teachVisit(visitId: string, tweak?: (t: DocType, p: ParsedDoc) => void): Map<DocType, Buffer> {
  const out = new Map<DocType, Buffer>();
  for (const t of docTypesOf(visitId)) {
    const m = buildDoc(visitId, t);
    if (!m) continue;
    const img = renderDoc(m);
    const p = perfect(m);
    tweak?.(t, p);
    ocr.table.set(sha(img), p);
    out.set(t, img);
  }
  return out;
}
const visitOf = (uid: string, hospitalId: string, date: string) => visitsOfPatient(getUser(uid)!).find((v) => v.hospitalId === hospitalId && v.date === date)!;
const at = (uid: string, hospital: string, date: string, extra?: (c: CaseView) => boolean) =>
  casesOf(uid).filter((c) => c.hospitalName === hospital && c.date === date && (!extra || extra(c)));
const tick = () => new Promise((r) => setTimeout(r, 15));
async function until(cond: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("기다리는 조건이 오지 않았다");
    await tick();
  }
}
const unknownDoc = (): ParsedDoc => ({
  docType: "unknown", typeConfidence: 0, kind: null, fields: {}, rows: [], drugs: [], checks: [], confidence: 10,
  width: 400, height: 400, angle: 0, lines: [], ms: 1,
});
let seq = 0;
const blank = () => {
  const n = ++seq;
  return sharp({ create: { width: 400, height: 400, channels: 3, background: { r: (n * 37) % 256, g: (n * 11) % 256, b: 90 } } }).png().toBuffer();
};
/** 시계를 앞으로 돌려 보험사의 '심사 중'·'지급' 단계를 본다 */
const later = (sec: number) => new Date(Date.now() + sec * 1000);
const PAID = PAID_AFTER_SEC + 5;
const demoTypes = (ctx: Ctx, caseId: string) => demoDocTypes(ctx, caseId);

beforeEach(() => {
  resetDemo();
  ocr.mode = "perfect";
  ocr.table.clear();
  ocr.held.length = 0;
  ocr.fallback = null;
  jar.cookies.clear();
});
afterEach(async () => {
  ocr.mode = "perfect";
  while (ocr.held.length) ocr.held.shift()!();
  await flushJobs();
});

// ───────────────────────── R3-4 ─────────────────────────

describe("R3-4 — 시연 단추로 올려도 '차례를 기다려요'를 물을 수 있다", () => {
  it("demoPhoto · demoPhotoOfVisit · fetchFromHospitalApp 이 표를 판독 대기열에 넘긴다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    ocr.mode = "hold";
    ocr.fallback = unknownDoc();
    // 앞의 두 장이 판독 자리를 다 쓴다 — 다른 사람들이 올린 것으로 한다(6차 A05: 한 사람이 동시에 기다릴 수 있는 장수는 3장. 김영자는 아래 세 장을 올린다)
    const busy = [uploadDoc(self("u_lee"), await blank(), "photo"), uploadDoc(self("u_jung"), await blank(), "photo")];
    await until(() => ocr.held.length === 2);

    const paperCase = casesOf("u_kim").find((c) => c.open && c.route === "paper" && c.hospitalId)!;
    const appCase = casesOf("u_kim").find((c) => c.open && c.hospitalId && getHospital(c.hospitalId)?.hasApp && demoTypes(kim, c.id).length)!;
    const unlisted = demoUnlistedPhotos(kim)[0];
    expect(paperCase && appCase && unlisted).toBeTruthy();
    const p1 = demoPhoto(kim, paperCase.id, demoTypes(kim, paperCase.id)[0], 1, { ticket: "r3-demo-photo-0001" });
    const p2 = demoPhotoOfVisit(kim, unlisted.visitId, unlisted.docTypes[0], 1, { ticket: "r3-demo-visit-0001" });
    const p3 = fetchFromHospitalApp(kim, appCase.id, demoTypes(kim, appCase.id)[0], { ticket: "r3-demo-app-00001" });
    await until(() => readGateStats().waiting === 3);
    for (const t of ["r3-demo-photo-0001", "r3-demo-visit-0001", "r3-demo-app-00001"]) {
      const pr = uploadProgress(kim, t);
      expect(pr?.phase).toBe("waiting");
      expect(pr?.label).toMatch(/^차례를 기다려요/);
    }
    while (readGateStats().active + readGateStats().waiting > 0 || ocr.held.length) { while (ocr.held.length) ocr.held.shift()!(); await tick(); }
    await Promise.all([...busy, p1, p2, p3]);
    expect(uploadProgress(kim, "r3-demo-photo-0001")?.phase).toBe("done");
  });

  it("시연 API(/api/demo/photo · /api/demo/hospital-app)가 본문의 ticket 을 넘긴다 — 모양이 틀리면 400", async () => {
    jar.cookies.set("sid", "u_kim");
    const kim = self("u_kim");
    findGaps(kim);
    ocr.mode = "hold";
    ocr.fallback = unknownDoc();
    // 판독 자리를 채우는 두 장은 다른 사람이 올린다 (6차 A05 — 한 사람의 대기 상한 3장)
    const busy = [uploadDoc(self("u_lee"), await blank(), "photo"), uploadDoc(self("u_jung"), await blank(), "photo")];
    await until(() => ocr.held.length === 2);
    const paperCase = casesOf("u_kim").find((c) => c.open && c.route === "paper" && c.hospitalId)!;
    const appCase = casesOf("u_kim").find((c) => c.open && c.hospitalId && getHospital(c.hospitalId)?.hasApp && demoTypes(kim, c.id).length)!;
    const post = (fn: (r: Request) => Promise<Response>, url: string, body: unknown) =>
      fn(new Request(url, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
    const bad = await post(demoPhotoPost, "http://localhost/api/demo/photo", { caseId: paperCase.id, docType: demoTypes(kim, paperCase.id)[0], ticket: 12 });
    expect(bad.status).toBe(400);
    const r1 = post(demoPhotoPost, "http://localhost/api/demo/photo", { caseId: paperCase.id, docType: demoTypes(kim, paperCase.id)[0], ticket: "r3-api-photo-0001" });
    const r2 = post(hospitalAppPost, "http://localhost/api/demo/hospital-app", { caseId: appCase.id, docType: demoTypes(kim, appCase.id)[0], ticket: "r3-api-app-00001" });
    await until(() => readGateStats().waiting === 2);
    expect(uploadProgress(kim, "r3-api-photo-0001")?.phase).toBe("waiting");
    expect(uploadProgress(kim, "r3-api-app-00001")?.phase).toBe("waiting");
    while (readGateStats().active + readGateStats().waiting > 0 || ocr.held.length) { while (ocr.held.length) ocr.held.shift()!(); await tick(); }
    const [a, b] = await Promise.all([r1, r2, ...busy]);
    expect((a as Response).status).toBe(200);
    expect((b as Response).status).toBe(200);
  });
});

// ───────────────────────── R3-6 ─────────────────────────

describe("R3-6 — 서류 사이 기관 대조의 기준은 등록 기관(사업자등록번호·요양기관기호로 정해진 기관)이다", () => {
  const WRONG = "수성튼톤정형외과의원";
  const RIGHT = "수성튼튼정형외과의원";
  /** K1 김영자 수성튼튼정형외과의원 2024-01-12 — 영수증·통원확인서의 병원 이름을 한 글자 틀리게(흐리게) 읽은 사진 */
  function k1(opts: { receiptBizNo: boolean }) {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at("u_kim", RIGHT, "2024-01-12")[0];
    const h = findHospitalByName(RIGHT)!;
    const imgs = teachVisit(visitOf("u_kim", h.id, "2024-01-12").id, (t, p) => {
      if (t === "receipt" || t === "visit_cert") p.fields.hospitalName = { ...p.fields.hospitalName!, value: WRONG, raw: WRONG, confidence: t === "receipt" ? 58 : 55 };
      if (t === "receipt" && !opts.receiptBizNo) delete p.fields.bizNo;
    });
    return { kim, c, h, imgs };
  }

  it("사업자등록번호가 없는 영수증에서 잘못 읽힌 이름을 '그대로 맞다'고 확인해도, 그 영수증은 다른 서류를 통과시키는 기준이 되지 않는다", async () => {
    const { kim, c, imgs } = k1({ receiptBizNo: false });
    const rc = await uploadDoc(kim, imgs.get("receipt")!, "photo", { caseId: c.id });
    expect(rc.doc.status).toBe("review");
    expect(rc.doc.reviewFields).toContain("hospitalName");
    const ok = confirmDoc(kim, rc.doc.id, {});
    expect(ok.doc.status).toBe("ok");
    const vc = await uploadDoc(kim, imgs.get("visit_cert")!, "photo", { caseId: c.id });
    // 전에는 이 확인서가 '같은 건의 영수증에서 확인한 병원과 같아요'로 저절로 통과했다
    expect(vc.doc.status).toBe("review");
    expect(vc.doc.reviewFields).toEqual(["hospitalName"]);
    expect(docDetail(kim, vc.doc.id).parsed!.fields.hospitalName!.origin).not.toBe("derived");
  });

  it("사업자등록번호로 기관이 정해진 영수증이면: 확인 응답에 '등록된 이름은 …이에요', 건과 서류의 기관 이름은 등록 이름, 확인서는 대조로 통과", async () => {
    const { kim, c, imgs } = k1({ receiptBizNo: true });
    const rc = await uploadDoc(kim, imgs.get("receipt")!, "photo", { caseId: c.id });
    expect(rc.doc.status).toBe("review");
    const ok = confirmDoc(kim, rc.doc.id, {});
    expect(ok.doc.status).toBe("ok");
    expect(ok.message).toContain(`등록된 이름은 ${RIGHT}이에요`);
    expect(ok.registeredName).toBe(RIGHT);
    expect(ok.doc.hospitalName).toBe(RIGHT);
    expect(caseView(kim, c.id).hospitalName).toBe(RIGHT);
    const vc = await uploadDoc(kim, imgs.get("visit_cert")!, "photo", { caseId: c.id });
    expect(vc.doc.status).toBe("ok");
    expect(vc.doc.hospitalName).toBe(RIGHT);
  });
});

// ───────────────────────── R3-1 ─────────────────────────

describe("R3-1 — 고친 금액이 카드 결제액과 다르면 '까닭 고르기'로 통과시키지 않는다", () => {
  const MONEY = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"] as const;
  /** 김영자 범어든든내과의원, 카드 10,300원, 간이 영수증 — 금액은 또렷하게 읽혔고(확인하라고 묻지 않음) 이름만 흐림 */
  async function infl(times: number | null) {
    const kim = self("u_kim");
    findGaps(kim);
    const c = casesOf("u_kim").find((x) => x.open && x.route === "paper" && x.hospitalName === "범어든든내과의원" && x.paid === 10300)!;
    const h = findHospitalByName(c.hospitalName)!;
    const v = visitOf("u_kim", h.id, c.date);
    const imgs = teachVisit(v.id, (t, p) => {
      if (times !== null && t === "simple_receipt") p.fields.patientName = { ...p.fields.patientName!, confidence: 50 };
      // 판독한 그대로 영수증 금액이 카드보다 크다(일부를 현금으로 냄) — 정당한 경우
      if (times === null && t === "simple_receipt") {
        p.fields.coveredSelf = { ...p.fields.coveredSelf!, value: Number(p.fields.coveredSelf!.value) + 5000 };
        p.fields.totalAmount = { ...p.fields.totalAmount!, value: Number(p.fields.totalAmount!.value) + 5000 };
        p.fields.patientTotal = { ...p.fields.patientTotal!, value: Number(p.fields.patientTotal!.value) + 5000 };
      }
    });
    const truth = buildDoc(v.id, "simple_receipt")!.truth as unknown as Record<string, number>;
    const up = await uploadDoc(kim, imgs.get("simple_receipt")!, "photo", { caseId: c.id });
    expect(up.doc.status).toBe("review");
    return { kim, c, up, truth, imgs };
  }

  for (const times of [2, 10]) {
    it(`읽은 금액을 ${times}배로 고치고 '일부를 현금으로 냈어요'를 골라도 통과(ok)하지 않는다 — 보내면 자동 지급 없이 담당자 확인, 담당자는 병원 기록으로 지급`, async () => {
      const { kim, c, up, truth, imgs } = await infl(times);
      const corr: Record<string, number> = {};
      for (const k of MONEY) if (truth[k] != null) corr[k] = truth[k] * times;
      const c1 = confirmDoc(kim, up.doc.id, corr);
      expect(c1.doc.status).toBe("review");
      const c2 = confirmDoc(kim, up.doc.id, {}, { paidReason: "split_payment" });
      // 전에는 여기서 ok 가 됐다 (건 20,600원 → 보험사 10,600원 지급, 실제 300원)
      expect(c2.doc.status).toBe("review");
      expect(c2.doc.paidReason).toBeNull();
      expect(c2.doc.amountHold).toMatchObject({ held: true, receipt: truth.patientTotal * times, found: 10300, ocrReceipt: 10300, reason: "split_payment" });
      expect(c2.doc.issues).toHaveLength(1);
      expect(c2.doc.issues[0]).toContain("카드 결제액");
      expect(c2.doc.issues[0]).toContain("보험사 담당자가 확인해요(모의)");
      expect(c2.case!.stage).toBe("ready");
      expect(c2.case!.docs.find((d) => d.id === up.doc.id)!.held).toBe(true);
      expect(c2.case!.explain).toContain("보험사 담당자가 확인한 뒤 지급해요(모의)");

      // 금액이 커지면 서류 요건도 커진다(3만원 초과 처방전, 10만원 초과 통원확인서) — 그 서류는 맞게 읽힌다
      if (times > 3) for (const t of ["prescription", "visit_cert"] as const) expect((await uploadDoc(kim, imgs.get(t)!, "photo", { caseId: c.id })).doc.status).toBe("ok");
      // 그대로 보내려면 — 청구서에 '보험사 담당자가 확인'이 달린다
      const d = draftClaim(kim, [c.id]);
      expect(d.insurerChecks).toHaveLength(1);
      expect(d.insurerChecks[0].text).toContain("고친 금액이 카드 결제액과 달라요 — 보험사 담당자가 확인해요(모의)");
      const s = await sendClaim(kim, d.id);
      expect(s.sent).toBe(true);
      if (!s.sent) return;
      await flushJobs();
      const ins = insurerClaim(s.receiptNo, later(30))!;
      expect(ins.review!.holds!.map((x) => x.reason)).toEqual(["amount_changed"]);
      expect(ins.review!.flags.some((f) => f.includes("고친 금액이 카드 결제액과 달라요") && f.includes("서류에서 읽은 금액 10,300원"))).toBe(true);
      expect(ins.staffCheck).toBe("needed");
      for (const sec of [PAID, 3600]) {
        expect(insurerClaim(s.receiptNo, later(sec)), `${sec}s`).toMatchObject({ status: "reviewing", paidAmount: null, staffCheck: "needed" });
      }
      const view = claimView(kim, d.id);
      expect(view.waitingForReview?.what).toBe("staff");
      expect(view.waitingForReview?.text).toContain("고친 금액이 카드 결제액과 달라");
      // 담당자 확인(모의): 청구인이 고친 금액이 아니라 병원 진료비 내역으로 산정한다 — 완벽히 읽은 것과 같은 300원
      const paid = confirmByStaff(s.receiptNo, later(120));
      expect(paid.paidAmount).toBe(300);
      expect(paid.paidAmount).toBeLessThan(truth.patientTotal * times - 10300);
    });
  }

  it("정당한 경우: 판독한 그대로의 영수증 금액이 카드보다 크고 '일부를 현금으로 냈어요' → 통과(ok), 청구서 검토 결과에 그 사실이 남고 자동 지급", async () => {
    const { kim, c, up } = await infl(null);
    expect(up.doc.paidMismatch).toMatchObject({ receipt: 15300, found: 10300 });
    const ok = confirmDoc(kim, up.doc.id, {}, { paidReason: "split_payment" });
    expect(ok.doc.status).toBe("ok");
    expect(ok.doc.paidReason).toMatchObject({ reason: "split_payment", receipt: 15300, found: 10300 });
    expect(ok.doc.amountHold).toBeNull();
    const d = draftClaim(kim, [c.id]);
    expect(d.insurerChecks).toEqual([]);
    const s = await sendClaim(kim, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    const ins = insurerClaim(s.receiptNo, later(PAID))!;
    expect(ins.review!.flags.some((f) => f.includes("영수증 금액 15,300원이 카드 결제액 10,300원과 달라요") && f.includes("일부를 현금·다른 카드로 냈어요")
      && f.includes("서류에서 읽은 금액 그대로"))).toBe(true);
    expect(ins.review!.holds ?? []).toEqual([]);
    expect(ins).toMatchObject({ status: "paid", staffCheck: null });
  });

  it("고친 금액을 서류에서 읽은 대로 되돌려 다시 확인하면 담당자 표시가 풀린다", async () => {
    const { kim, up, truth } = await infl(2);
    const corr: Record<string, number> = {};
    for (const k of MONEY) if (truth[k] != null) corr[k] = truth[k] * 2;
    confirmDoc(kim, up.doc.id, corr);
    expect(confirmDoc(kim, up.doc.id, {}, { paidReason: "split_payment" }).doc.amountHold?.held).toBe(true);
    const back: Record<string, number> = {};
    for (const k of MONEY) if (truth[k] != null) back[k] = truth[k];
    const r = confirmDoc(kim, up.doc.id, back);
    expect(r.doc.status).toBe("ok");
    expect(r.doc.amountHold).toBeNull();
    expect(r.case!.docs.every((d) => !d.held)).toBe(true);
  });
});

// ───────────────────────── R3-2 ─────────────────────────

describe("R3-2 — 확인이 필요한 서류가 있는 실손24 청구는 어림으로 자동 지급하지 않는다", () => {
  /** 한옥분 수성튼튼정형외과의원 2026-06-02 (어림 0~57,520) — 받은 영수증의 비급여를 흐리게 잘못 읽어 검산이 틀림 */
  async function f5() {
    const han = self("u_han");
    findGaps(han);
    const c = at("u_han", "수성튼튼정형외과의원", "2026-06-02")[0];
    expect(c.route).toBe("s24");
    let truthNoncovered = 0;
    teachVisit(c.visitId!, (t, p) => {
      if (t === "receipt" || t === "simple_receipt") {
        truthNoncovered = Number(p.fields.noncovered!.value);
        p.fields.noncovered = { ...p.fields.noncovered!, value: 8000, confidence: 50 };
        p.checks.find((x) => x.id === "sum_total")!.ok = false;
        p.checks.find((x) => x.id === "sum_patient")!.ok = false;
      }
    });
    const d = draftClaim(han, [c.id]);
    const s = await sendClaim(han, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    return { han, c, d, s, truthNoncovered };
  }

  it("검토 결과에 확인 필요 서류·'확정하지 못함' 줄이 있으면 시간이 지나도 지급하지 않고 담당자 확인으로 간다 (전에는 0원 지급)", async () => {
    const { han, d, s } = await f5();
    const at30 = insurerClaim(s.receiptNo, later(30))!;
    expect(at30.review!.docs.map((x) => x.status).sort()).toEqual(["ok", "review"]);
    expect(at30.review!.holds!.map((x) => x.reason).sort()).toEqual(["doc_review", "unconfirmed"]);
    expect(at30.staffCheck).toBe("needed");
    for (const sec of [PAID, 3600]) {
      expect(insurerClaim(s.receiptNo, later(sec)), `${sec}s`).toMatchObject({ status: "reviewing", paidAmount: null, staffCheck: "needed" });
    }
    // 청구이음: '보험사가 서류 확인을 기다려요 — 서류 확인하러 가기'
    const v = claimView(han, d.id);
    expect(v.status).not.toBe("paid");
    expect(v.waitingForReview?.what).toBe("confirm");
    expect(v.waitingForReview?.text).toContain("보험사가 서류 확인을 기다려요");
    expect(v.waitingForReview?.confirmDocs).toHaveLength(1);
    expect(v.waitingForReview?.confirmDocs[0].href).toMatch(/^\/gaps\/.+#review$/);
  });

  it("그 사이 본인이 받은 서류를 확인하면 검토 결과를 다시 붙이고, 모두 확정되면 자동 지급으로 돌아간다 (40,000원)", async () => {
    const { han, d, s, truthNoncovered } = await f5();
    const docId = claimView(han, d.id).waitingForReview!.confirmDocs[0].docId;
    const r = confirmDoc(han, docId, { noncovered: truthNoncovered });
    expect(r.doc.status).toBe("ok");
    expect(r.message).toContain("서류 검토 결과를 다시 보냈어요");
    const ins = insurerClaim(s.receiptNo, later(PAID))!;
    expect(ins.review!.holds ?? []).toEqual([]);
    expect(ins).toMatchObject({ status: "paid", paidAmount: 40000, staffCheck: null });
    // 지급 뒤에는 고칠 수 없다
    expect(() => confirmDoc(han, docId, {})).toThrow();
  });

  it("본인이 확인하지 않으면 보험사 담당자가 원본 기록으로 산정해 지급한다 (어림의 작은 쪽 0원이 아니다)", async () => {
    const { s } = await f5();
    expect(confirmByStaff(s.receiptNo, later(120)).paidAmount).toBe(40000);
  });
});

// ───────────────────────── R3-3 ─────────────────────────

describe("R3-3 — 같은 날 공제를 나누는 짝 건: 기본으로 함께, 따로 보내면 경고, 어림 건은 금액 없이 범위로", () => {
  // (v3 5차 K1 로 기대를 바꿨다) 전에는 내당내과의원 2024-03-11 한 건만 담은 청구서가 묶음 기준 범위(1,150~1,320원)로 접수된다고 기대했다.
  // 그런데 보험사는 그 건만으로 계산해 0원을 지급했다 — 청구서의 예상액과 지급액이 달랐다(3차의 남은 것). 이제 청구서는 담긴 건만으로
  // 계산하고, 이 건만 보내면 0원인 청구서는 만들지 않고 까닭을 말한다. 혼자서도 받을 돈이 있는 건(2024-09-09)은 지금처럼 혼자 담기고
  // 경고가 남으며, 혼자 계산한 금액(확정)으로 접수된다. 어림 건을 금액 없이 범위로 보내는 것은 tests/claims.send.review R2-11 이 본다.
  it("짝 건(내당약국)을 청구할 수 없으면: 이 건만 보내면 0원인 건은 청구서를 만들지 않고 까닭을 말한다. 받을 돈이 있는 건은 혼자 담기고 경고가 남는다 — 혼자 계산한 금액으로 접수된다", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const c = at("u_lee", "내당내과의원", "2024-03-11")[0];
    for (const [, img] of teachVisit(visitOf("u_lee", c.hospitalId!, c.date).id)) await uploadDoc(lee, img, "photo", { caseId: c.id });
    const cv = caseView(lee, c.id);
    // 건 화면의 어림은 지금처럼 묶음 기준이다
    expect(cv.estimate).toMatchObject({ exact: false, roughReason: "group_partner", low: 1150, high: 1320 });
    let refused = "";
    try {
      draftClaim(lee, [c.id]);
    } catch (e) {
      refused = `${(e as { status?: number }).status} ${(e as Error).message}`;
    }
    expect(refused).toMatch(/^409 /);
    expect(refused).toContain("이 건만 보내면 공제를 따로 빼서 0원이라 청구서를 만들지 않았어요(모의 규칙 — 실제로는 보험사가 합쳐 볼 수 있어요, 약관 확인 필요)");

    const c2 = at("u_lee", "내당내과의원", "2024-09-09")[0];
    const rx2 = at("u_lee", "내당약국", "2024-09-09")[0];
    for (const [, img] of teachVisit(visitOf("u_lee", c2.hospitalId!, c2.date).id)) await uploadDoc(lee, img, "photo", { caseId: c2.id });
    expect(caseView(lee, c2.id).estimate).toMatchObject({ exact: false, roughReason: "group_partner", high: 11130 });
    const d = draftClaim(lee, [c2.id]);
    expect(d.cases.map((x) => x.id)).toEqual([c2.id]); // 약국 건은 서류가 없어 함께 넣지 못한다
    const warn = d.partnerNotes.find((n) => n.kind === "separate")!;
    expect(warn.partnerIds).toEqual([rx2.id]);
    expect(warn.text).toContain("따로 보내면 공제를 따로 빼서 덜 받을 수 있어요(모의 규칙 — 실제로는 보험사가 합쳐 볼 수 있어요, 약관 확인 필요)");
    // 청구서의 예상액은 이 청구서만으로 계산한 금액이다 (묶음 기준 9,740~11,130원이 아니다)
    expect(d).toMatchObject({ estExact: true, estAmount: 1840 });
    const s = await sendClaim(lee, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    const ins = insurerClaim(s.receiptNo)!;
    expect(ins.estAmount).toBe(1840);
    expect(ins.cases[0]).toMatchObject({ estimate: 1840 });
    await flushJobs();
    expect(insurerClaim(s.receiptNo)!.review!.flags.some((f) => f.includes("내당약국 건과 공제를 함께 나누는데 따로 청구해"))).toBe(true);
    expect(insurerClaim(s.receiptNo)!.review!.payable).toBe(1840);
  });

  it("짝 건도 청구할 수 있으면 기본으로 함께 넣고 알린다. 사람이 빼면 경고가 남는다", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const c = at("u_lee", "평리비뇨의학과의원", "2026-06-30")[0];
    const rx = at("u_lee", "내당약국", "2026-06-30")[0];
    expect(c.route).toBe("paper");
    expect(rx.route).toBe("s24");
    for (const [, img] of teachVisit(visitOf("u_lee", c.hospitalId!, c.date).id)) await uploadDoc(lee, img, "photo", { caseId: c.id });
    expect(caseView(lee, c.id).estimate.roughReason).toBe("group_partner");
    const d = draftClaim(lee, [c.id]);
    expect(d.cases.map((x) => x.id).sort()).toEqual([c.id, rx.id].sort());
    const added = d.partnerNotes.find((n) => n.kind === "added")!;
    expect(added).toMatchObject({ caseId: c.id, partnerIds: [rx.id] });
    expect(added.text).toBe("같은 날 내당약국 건도 함께 넣었어요 — 공제를 한 번만 빼요.");
    expect(d.partnerNotes.some((n) => n.kind === "separate")).toBe(false);
    const after = removeFromDraft(lee, d.id, [rx.id]);
    expect(after.partnerNotes.some((n) => n.kind === "added")).toBe(false);
    expect(after.partnerNotes.find((n) => n.kind === "separate")!.text).toContain("따로 보내면 공제를 따로 빼서 덜 받을 수 있어요");
  });
});
