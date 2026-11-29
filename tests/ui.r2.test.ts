/**
 * 청구이음 화면의 v3 2차 검토 회귀 테스트 (UI2). 화면(서버 컴포넌트)을 그대로 그려 글과 단추를 본다.
 *   R2-1  보내는 중인 청구서에는 지우기·보내기 단추 대신 '보내고 있어요'
 *   R2-2  실손24 서류를 읽지 못해 멈춘 청구: 무엇을 기다리는지, 다시 읽기, '보험사 담당자 확인 중(모의)', 담당자 확인 뒤 지급 안내
 *   R2-3  카드 결제액과 영수증 금액이 다를 때 까닭을 고르는 칸(큰 단추)과, 고른 까닭이 서류 확인 기록에 보이는지 — API 가 까닭을 넘기는지
 *   R2-6  검토 결과에 주의 표시가 하나라도 있으면 '걸리는 것이 없었어요'를 쓰지 않는다
 *   R2-9  서류를 읽어 어림보다 줄었으면 그 까닭(보상 제외 항목)을 금액 아래에 보인다
 *   R2-11 어림 범위의 근거 한 줄과 '서류를 읽으면 정확해져요'
 *   R2-13 같은 날 짝 건 때문에 어림인 건: 무엇을 기다리는지 + 그 건으로 가는 링크, 첫 화면 덧말은 '서류를 읽기 전'을 따로 센다
 *   R2-16 판독 대기 '차례를 기다려요' — 올리기 API 가 표(ticket)를 넘기고, 진행 API 가 그 표의 상태를 돌려준다
 * 판독(readDocument)은 대역이다: 서류의 정답을 그대로 돌려주거나(perfect), 늘 실패하거나(fail), 풀어 줄 때까지 기다린다(hold).
 */
import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`NEXT_REDIRECT ${to}`); },
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

const ocr = vi.hoisted(() => ({
  mode: "perfect" as "fail" | "perfect" | "hold",
  table: new Map<string, unknown>(),
  held: [] as (() => void)[],
}));
vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  const { createHash: hash } = await import("node:crypto");
  return {
    ...real,
    readDocument: async (image: Buffer) => {
      if (ocr.mode === "hold") await new Promise<void>((r) => ocr.held.push(r));
      if (ocr.mode === "fail") throw new Error("대역: 읽지 못함");
      const p = ocr.table.get(hash("sha256").update(image).digest("hex"));
      if (!p) throw new Error("대역이 모르는 이미지");
      return JSON.parse(JSON.stringify(p));
    },
  };
});

import ClaimDetail from "@/app/(app)/claims/[id]/page";
import ClaimsPage from "@/app/(app)/claims/page";
import SendPage from "@/app/(app)/claim/[id]/page";
import CaseDetail from "@/app/(app)/gaps/[id]/page";
import HomePage from "@/app/(app)/home/page";
import { PATCH as docPatch } from "@/app/api/docs/[id]/route";
import { GET as progressGet } from "@/app/api/docs/progress/route";
import { POST as docsPost } from "@/app/api/docs/route";
import { DocCard } from "@/components/cases/DocCard";
import { Calc } from "@/components/cases/parts";
import { estimateNote, roughWhy } from "@/components/cases/text";
import { WAIT_TITLE, reviewVerdict } from "@/components/flow/text";
import {
  caseView, casesOf, claimView, docDetail, draftClaim, findGaps, flushJobs, PAID_MISMATCH_REASONS, sendClaim, summaryFor, uploadDoc, type CaseView,
} from "@/lib/claims";
import { markSending } from "@/lib/claims/claim";
import { applyDocs, refreshStages } from "@/lib/claims/board";
import { casesOfUser, docsOfUser, insertDoc, type StoredParsed } from "@/lib/claims/store";
import { getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc, docTypesOf, findHospitalByName, visitsOfPatient } from "@/lib/hospital";
import { confirmByStaff } from "@/lib/insurer";
import { transmittableDocs } from "@/lib/silson24";
import type { DocModel, DocType, Estimate, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

// ───────────────────────── 준비 ─────────────────────────

const login = (id: string) => {
  jar.cookies.clear();
  jar.cookies.set("sid", id);
};
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
/** 화면 글을 비교하기 쉽게: 태그를 빼고, 줄바꿈 자리(U+200B)와 겹친 공백을 지운다 */
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&")
  .replace(/​/g, "").replace(/\s+/g, " ");
async function page(el: Promise<React.ReactElement> | React.ReactElement): Promise<{ html: string; text: string }> {
  const html = renderToStaticMarkup(await el);
  return { html, text: textOf(html) };
}
const claimPage = (id: string) => page(ClaimDetail({ params: Promise.resolve({ id }) }) as Promise<React.ReactElement>);
const sendPage = (id: string) => page(SendPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
const casePage = (id: string) => page(CaseDetail({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);

const KEYS: FieldKey[] = [
  "hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal",
];
/** 서류의 정답을 판독 결과 모양으로 (tests/claims.send.review.test.ts 와 같은 대역) */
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
function teach(c: CaseView): void {
  for (const docType of transmittableDocs(c.visitId!)) {
    const model = buildDoc(c.visitId!, docType)!;
    ocr.table.set(sha(renderDoc(model)), perfect(model));
  }
}
const at = (userId: string, hospital: string, date: string) => casesOf(userId).find((c) => c.hospitalName === hospital && c.date === date)!;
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
const DALGU = "달구벌대학교병원";
/** 김영자 달구벌대학교병원 2026-04-16 (실손24 로 바로 보냄, 확정 63,300원) 을 보낸다 */
async function sendKim(mode: "perfect" | "fail" | "hold") {
  const kim = self("u_kim");
  findGaps(kim);
  const c = at("u_kim", DALGU, "2026-04-16");
  teach(c);
  ocr.mode = mode;
  const d = draftClaim(kim, [c.id]);
  const s = await sendClaim(kim, d.id);
  if (!s.sent) throw new Error(s.reason);
  return { kim, c, d, receiptNo: s.receiptNo };
}
const later = (ms: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + ms);
};

beforeEach(() => {
  resetDemo();
  ocr.mode = "perfect";
  ocr.table.clear();
  for (const r of ocr.held.splice(0)) r();
  login("u_kim");
});
afterEach(async () => {
  vi.useRealTimers();
  ocr.mode = "fail";
  for (const r of ocr.held.splice(0)) r();
  await flushJobs();
});

// ───────────────────────── R2-2 ─────────────────────────

describe("R2-2 실손24 서류를 읽지 못해 멈춘 청구 (/claims/[id])", () => {
  it("읽는 중이면 '서류를 읽는 중이라 지급을 기다려요'", async () => {
    const { d } = await sendKim("hold");
    const { text } = await claimPage(d.id);
    expect(text).toContain(WAIT_TITLE.reading);
    expect(text).toContain("서류를 읽는 중이라 지급을 기다려요");
    expect(text).not.toContain("읽지 못한 서류 다시 읽기");
  });

  it("다시 읽기까지 읽지 못하면 무엇을 기다리는지와 언제부터인지, 다시 읽기 단추를 보여 준다", async () => {
    const { d } = await sendKim("fail");
    await flushJobs();
    const v = claimView(self("u_kim"), d.id);
    expect(v.waitingForReview).toMatchObject({ what: "unreadable", canRetry: true });
    const { text } = await claimPage(d.id);
    expect(text).toContain(WAIT_TITLE.unreadable);
    expect(text).toContain(v.waitingForReview!.text);
    expect(text).toMatch(/\d+월 \d+일 오[전후] \d+:\d{2}부터 기다리고 있어요/);
    expect(text).toContain("읽지 못한 서류 다시 읽기");
    // 다시 읽기 단추는 한 번만 (전에는 '서류 읽기' 칸에도 따로 있었다)
    expect(text.split("읽지 못한 서류 다시 읽기").length - 1).toBe(1);
    expect(text).not.toContain("서류에서 따로 걸리는 것이 없었어요");
  });

  it("심사 단계에서 '보험사 담당자 확인 중(모의)' — 담당자 확인 뒤에는 지급액과 '원본 서류로 확인' 안내, 다시 읽기 단추 없음", async () => {
    const { d, receiptNo } = await sendKim("fail");
    await flushJobs();
    later(3600_000);
    const before = await claimPage(d.id);
    expect(before.text).toContain("보험사 담당자 확인 중");
    expect(before.text).toContain(WAIT_TITLE.staff);
    expect(before.text).toContain("보험사 담당자가 원본을 확인해요(모의)");
    expect(before.text).toContain("보통 며칠 걸려요(모의 안내)");
    expect(before.text).toContain("읽지 못한 서류 다시 읽기");

    confirmByStaff(receiptNo);
    const v = claimView(self("u_kim"), d.id);
    expect(v).toMatchObject({ status: "paid", staffCheck: "done", paidAmount: 63300 });
    const after = await claimPage(d.id);
    expect(after.text).toContain("63,300원");
    expect(after.text).toContain(v.staffNote!);
    expect(after.text).not.toContain("서류를 읽고 계산한 금액으로 지급됐어요");
    // 지급을 마친 청구는 다시 읽을 수 없다 (본체가 409) — 단추를 보이지 않는다
    expect(after.text).not.toContain("읽지 못한 서류 다시 읽기");
    expect(after.text).not.toContain(WAIT_TITLE.staff);
  });

  it("청구 내역(/claims)에도 무엇을 기다리는지 한 줄로", async () => {
    const { d } = await sendKim("fail");
    await flushJobs();
    later(3600_000);
    const { text } = await page(ClaimsPage() as Promise<React.ReactElement>);
    expect(text).toContain("보험사 담당자 확인 중");
    expect(text).toContain(claimView(self("u_kim"), d.id).waitingForReview!.text);
  });
});

// ───────────────────────── R2-6 ─────────────────────────

describe("R2-6 검토 결과에 주의 표시가 있으면 '걸리는 것이 없었어요'를 쓰지 않는다", () => {
  it("reviewVerdict: '모의 산식' 안내만 있고 다 읽었을 때만 깨끗하다", () => {
    const general = "모의 산식으로 계산한 예상 금액이에요. 실제 지급액은 약관과 심사 결과에 따라 달라질 수 있어요.";
    expect(reviewVerdict({ flags: [general], state: "complete" })).toEqual({ flags: [], clean: true });
    expect(reviewVerdict({ flags: [general] })).toEqual({ flags: [], clean: true });
    expect(reviewVerdict({ flags: ["달구벌: 질병분류기호가 적힌 서류(처방전·통원확인서)가 없어요", general], state: "complete" }))
      .toEqual({ flags: ["달구벌: 질병분류기호가 적힌 서류(처방전·통원확인서)가 없어요"], clean: false });
    expect(reviewVerdict({ flags: [general], state: "partial" }).clean).toBe(false);
    expect(reviewVerdict({ flags: [general], state: "unreadable" }).clean).toBe(false);
    expect(reviewVerdict(null)).toEqual({ flags: [], clean: false });
  });

  it("김영자 달구벌대학교병원 4/16 을 보내고 지급되면: 질병분류기호 서류 이야기가 보이고 '걸리는 것이 없었어요'는 없다", async () => {
    const { d } = await sendKim("perfect");
    await flushJobs();
    later(61_000);
    const v = claimView(self("u_kim"), d.id);
    expect(v.status).toBe("paid");
    const { text } = await claimPage(d.id);
    expect(text).toContain("질병분류기호");
    expect(text).toContain("알아 두실 것");
    expect(text).not.toContain("걸리는 것이 없었어요");
  });
});

// ───────────────────────── R2-1 ─────────────────────────

describe("R2-1 보내는 중인 청구서", () => {
  it("본인 화면·청구 내역에 지우기·보내기 단추 대신 '보내고 있어요'", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at("u_kim", DALGU, "2026-04-16");
    const d = draftClaim(kim, [c.id]);
    markSending(d.id, "u_kim", new Date(), "t-ui-r2");
    expect(claimView(kim, d.id)).toMatchObject({ sending: true, state: "draft" });
    const send = await sendPage(d.id);
    expect(send.text).toContain("이 청구서를 보내고 있어요");
    expect(send.text).not.toContain("청구서 지우기");
    expect(send.html).not.toContain("f-send");
    const list = await page(ClaimsPage() as Promise<React.ReactElement>);
    expect(list.text).toContain("보내고 있어요");
    expect(list.text).not.toContain("확인하고 보내기");
  });
});

// ───────────────────────── R2-3 ─────────────────────────

const K1 = { hospitalName: "수성튼튼정형외과의원", date: "2024-01-12" };
const fv = (value: string | number | null) =>
  ({ value, confidence: value === null ? 0 : 95, bbox: value === null ? null : { x0: 10, y0: 20, x1: 110, y1: 44 }, raw: value === null ? null : String(value), origin: "ocr" as const });
/** 김영자 K1 영수증 — 카드 결제(97,200원)보다 3만원 많은 127,200원 (3만원을 현금으로 더 냈다) */
function biggerReceipt(): StoredParsed {
  const v: Record<string, string | number> = {
    hospitalName: K1.hospitalName, bizNo: "905-90-00015", receiptNo: "202401-00903", patientName: "김영자", chartNo: "357901",
    periodStart: K1.date, periodEnd: K1.date, dept: "정형외과",
    coveredSelf: 47200, coveredInsurer: 40400, fullSelf: 0, noncovered: 80000, totalAmount: 167600, patientTotal: 127200,
  };
  return {
    docType: "receipt", typeConfidence: 95, kind: "outpatient",
    fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fv(x)])),
    rows: [], drugs: [], checks: ["quality", "sum_total", "sum_patient"].map((id) => ({ id, label: id, ok: true, detail: "" })),
    confidence: 90, width: 1654, height: 2339, angle: 0, ms: 1,
  };
}
function seedMismatch() {
  findGaps(self("u_kim"));
  const k1 = casesOfUser("u_kim").find((c) => c.hospitalName === K1.hospitalName && c.date === K1.date)!;
  const p = biggerReceipt();
  const doc = insertDoc({
    caseId: k1.id, userId: "u_kim", uploadedBy: "u_kim", source: "photo", docType: "receipt", status: "ok", issues: [], confidence: 88,
    image: Buffer.from("가짜 이미지 ui-r2"), mime: "image/jpeg", sha256: "ui-r2-seed", parsed: p, reviewFields: [],
    hospitalId: findHospitalByName(K1.hospitalName)?.id ?? null, hospitalName: K1.hospitalName, receiptNo: "202401-00903", rxNo: null, chartNo: "357901",
    periodStart: K1.date, periodEnd: K1.date, claimId: null, transferSha256: null, readState: "done",
  });
  applyDocs(casesOfUser("u_kim").find((c) => c.id === k1.id)!, docsOfUser("u_kim"));
  refreshStages(getUser("u_kim")!);
  return { k1, doc };
}
const patch = (id: string, body: unknown) => docPatch(
  new Request(`http://localhost/api/docs/${id}`, { method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  { params: Promise.resolve({ id }) },
);
const card = (doc: ReturnType<typeof docDetail>) => page(createElement(DocCard, {
  doc, subjectName: "김영자", canEdit: true, lockedWhy: null, onChanged: () => {}, paidReasons: PAID_MISMATCH_REASONS,
}));

describe("R2-3 금액 차이를 확인할 때 까닭을 고른다", () => {
  it("확인 칸이 두 금액과 까닭 셋을 큰 단추(라디오)로 묻는다", async () => {
    const { doc } = seedMismatch();
    const d = docDetail(self("u_kim"), doc.id);
    expect(d.paidMismatch).toMatchObject({ receipt: 127200, found: 97200 });
    const { html, text } = await card(d);
    expect(text).toContain("영수증 금액(127,200원)이 카드로 결제한 금액(97,200원)과 달라요");
    for (const r of PAID_MISMATCH_REASONS) expect(text).toContain(r.label);
    expect(html.match(/type="radio"/g)?.length).toBe(PAID_MISMATCH_REASONS.length);
    expect(html).toContain("reason-pick");
  });

  it("API 가 고른 까닭을 본체에 넘긴다 — 까닭을 고르면 통과, 없는 까닭은 400, 까닭 없이는 '확인 필요'", async () => {
    const { k1, doc } = seedMismatch();
    const bad = await patch(doc.id, { corrections: {}, paidReason: "because" });
    expect(bad.status).toBe(400);
    const none = await patch(doc.id, { corrections: {} });
    expect(none.status).toBe(200);
    expect((await none.json()).doc.status).toBe("review");
    const okRes = await patch(doc.id, { corrections: {}, paidReason: "split_payment" });
    expect(okRes.status).toBe(200);
    expect((await okRes.json()).doc.status).toBe("ok");
    expect(caseView(self("u_kim"), k1.id).paid).toBe(127200);
  });

  it("고른 까닭은 서류 카드의 확인 기록에 누가 골랐는지와 함께 보인다", async () => {
    const { doc } = seedMismatch();
    await patch(doc.id, { corrections: {}, paidReason: "split_payment" });
    const d = docDetail(self("u_kim"), doc.id);
    expect(d.paidReason).toMatchObject({ reason: "split_payment" });
    const { text, html } = await card(d);
    expect(text).toContain("금액이 다른 까닭: 일부를 현금·다른 카드로 냈어요");
    expect(text).toContain("김영자 님이 골랐어요");
    expect(text).toContain("찾을 때의 금액과 다른 까닭을 확인했어요");
    expect(html).not.toContain("type=\"radio\"");
  });

  it("건 화면(/gaps/[id])이 까닭 목록을 서류 카드에 넘긴다", async () => {
    const { k1 } = seedMismatch();
    const { text } = await casePage(k1.id);
    for (const r of PAID_MISMATCH_REASONS) expect(text).toContain(r.label);
  });
});

// ───────────────────────── R2-11 ─────────────────────────

const rough = (over: Partial<Estimate> & { basis?: { source: string; text: string } } = {}): Estimate => ({
  amount: 1000, low: 1000, high: 9000, exact: false, lines: [{ label: "낸 돈", amount: 20000 }, { label: "예상 보험금", amount: 1000 }], notes: [], ...over,
}) as Estimate;

describe("R2-11 어림 범위의 근거 한 줄", () => {
  it("roughWhy: 근거(basis.text) + '서류를 읽으면 정확해져요'. 확정이면 null", () => {
    const card = rough({ basis: { source: "card", text: "카드 결제 금액만 알아서 범위가 넓어요." } } as never);
    expect(roughWhy(card)!.text).toBe("영수증을 읽기 전이라 어림한 금액이에요. 카드 결제 금액만 알아서 범위가 넓어요. 서류를 읽으면 정확해져요.");
    expect(roughWhy(card, { receiptRead: true })!.text).toContain("영수증은 읽었지만 다른 서류가 모자라");
    expect(roughWhy({ ...card, exact: true })).toBeNull();
    // 근거가 없는 (옛) 어림도 '서류를 읽으면 정확해져요'는 말한다
    expect(roughWhy(rough())!.text).toContain("서류를 읽으면 정확해져요");
  });

  it("찾은 직후의 건 화면은 rules 가 준 근거(카드 결제만 / 실손24 조회)를 그대로 보여 준다", async () => {
    findGaps(self("u_kim"));
    const cards = casesOf("u_kim").filter((c) => c.open && !c.estimate.exact);
    expect(cards.length).toBeGreaterThan(0);
    const c = cards[0];
    const basis = (c.estimate as Estimate & { basis?: { text: string } }).basis;
    expect(basis?.text).toBeTruthy();
    const { text } = await casePage(c.id);
    expect(text).toContain(basis!.text);
    expect(text).toContain("서류를 읽으면 정확해져요");
  });

  it("청구서 화면(/claim/[id])의 건마다 범위 아래에도 근거가 나온다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at("u_kim", DALGU, "2026-04-16");
    const d = draftClaim(kim, [c.id]);
    const basis = (c.estimate as Estimate & { basis?: { text: string } }).basis!;
    const { text } = await sendPage(d.id);
    expect(text).toContain(basis.text);
  });
});

// ───────────────────────── R2-13 ─────────────────────────

describe("R2-13 같은 날 짝 건 때문에 어림인 건", () => {
  it("estimateNote: 짝 건을 기다리는 어림은 '서류를 읽기 전'으로 세지 않는다 (짝 건이 없으면 예전 문장 그대로)", () => {
    const e = (exact: boolean, roughReason?: "own_docs" | "group_partner") => ({ estimate: { exact, roughReason } });
    expect(estimateNote([e(true), e(false, "own_docs"), e(true)])).toBe("3건 가운데 2건은 서류로 확인한 금액이고, 나머지 1건은 서류를 읽기 전의 어림이에요.");
    expect(estimateNote([e(true), e(false, "own_docs"), e(false, "group_partner")])).toBe(
      "3건 가운데 1건은 서류로 확인한 금액, 1건은 서류를 읽기 전의 어림, 1건은 서류는 읽었지만 같은 날 다른 건(약국 등)의 서류를 기다리는 어림이에요.",
    );
    expect(estimateNote([e(false, "group_partner")])).toBe("서류는 읽었지만 같은 날 다른 건(약국 등)의 서류를 기다리는 어림이에요. 그 건의 서류를 읽으면 금액이 정해져요.");
  });

  it("roughWhy: 짝 건 이름과 링크할 건 id", () => {
    const w = roughWhy(rough({ roughReason: "group_partner", waitingFor: [{ caseId: "gc_9", hospitalName: "내당약국", date: "2024-03-11" }] }))!;
    expect(w.text).toBe("이 건의 서류는 다 확인했어요. 같은 날 내당약국 건의 서류를 읽으면 금액이 정해져요 (공제를 함께 나눠요).");
    expect(w.partners).toEqual([{ caseId: "gc_9", hospitalName: "내당약국", date: "2024-03-11" }]);
  });

  it("이순돌 내당내과의원 2024-03-11: 건 화면이 내당약국 건으로 가는 링크를 주고 '영수증을 읽기 전'이라 하지 않는다. 첫 화면도 따로 센다", async () => {
    login("u_lee");
    const lee = self("u_lee");
    findGaps(lee);
    const c = at("u_lee", "내당내과의원", "2024-03-11");
    const rx = at("u_lee", "내당약국", "2024-03-11");
    const ready = await uploadPaper(lee, c, ["simple_receipt", "receipt", "detail", "prescription"]);
    expect(ready.estimate).toMatchObject({ exact: false, roughReason: "group_partner" });
    const { html, text } = await casePage(c.id);
    expect(text).toContain("같은 날 내당약국 건의 서류를 읽으면 금액이 정해져요");
    expect(html).toContain(`href="/gaps/${rx.id}"`);
    expect(text).not.toContain("영수증을 읽기 전이라");
    expect(text).not.toContain("영수증은 읽었지만 다른 서류가 모자라");

    const sum = summaryFor("u_lee")!;
    expect(sum.waitingPartner).toBeGreaterThan(0);
    const home = await page(HomePage() as Promise<React.ReactElement>);
    expect(home.text).toContain(`${sum.waitingPartner}건은 서류는 읽었지만 같은 날 다른 건(약국 등)의 서류를 기다리는 어림`);
    expect(home.text).toContain(`${sum.beforeDocs}건은 서류를 읽기 전의 어림`);
  });
});

// ───────────────────────── R2-9 ─────────────────────────

describe("R2-9 서류를 읽어 어림보다 줄었으면 그 까닭을 금액 아래에", () => {
  it("박말순 달구벌대학교병원 입원(진단서 발급 수수료 20,000원 보상 제외): 청구 진행 화면에 설명이 보인다", async () => {
    login("u_parkms");
    const pm = self("u_parkms");
    findGaps(pm);
    const c = at("u_parkms", DALGU, "2026-03-22");
    const ready = await uploadPaper(pm, c, ["admission_cert"]);
    teach(ready);
    const d = draftClaim(pm, [c.id]);
    const s = await sendClaim(pm, d.id);
    if (!s.sent) throw new Error(s.reason);
    await flushJobs();
    const v = claimView(pm, d.id);
    expect(v.belowRough).not.toBeNull();
    const { text } = await claimPage(d.id);
    expect(text).toContain(textOf(v.belowRough!.text));
    const cp = await casePage(c.id);
    expect(cp.text).toContain(textOf(caseView(pm, c.id).belowRough!.text));
  });
});

// ───────────────────────── R2-16 ─────────────────────────

const ticketOf = (n: number) => `ui-r2-ticket-${n}`;
async function photo(n: number): Promise<Buffer> {
  return sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 200 + n, g: 200, b: 200 } } }).png().toBuffer();
}
function postDoc(img: Buffer, ticket: string) {
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(img)], { type: "image/png" }), "p.png");
  form.append("source", "photo");
  form.append("ticket", ticket);
  return docsPost(new Request("http://localhost/api/docs", { method: "POST", body: form }));
}
const progress = async (ticket: string) => (await progressGet(new Request(`http://localhost/api/docs/progress?ticket=${ticket}`))).json();

describe("R2-16 판독 대기 '차례를 기다려요'", () => {
  it("한꺼번에 세 장을 올리면 셋째 장의 진행은 '차례를 기다려요' — 표가 없거나 남의 표면 알 수 없음", async () => {
    findGaps(self("u_kim"));
    ocr.mode = "hold";
    const imgs = await Promise.all([1, 2, 3].map(photo));
    // 셋을 한꺼번에 보내면 어느 장이 먼저 판독 자리를 잡는지(본문 읽기·그림 머리말 읽기 순서) 정해지지 않아 가끔 첫째 장이 기다렸다.
    // 앞의 두 장이 자리를 잡은 것을 본 뒤에 셋째 장을 보낸다 (v3 3차 — 테스트 순서만 정했고 기대는 그대로다)
    const reqs = imgs.slice(0, 2).map((img, i) => postDoc(img, ticketOf(i + 1)));
    for (let i = 0; i < 400 && ocr.held.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
    expect(ocr.held.length).toBe(2);
    reqs.push(postDoc(imgs[2], ticketOf(3)));
    for (let i = 0; i < 400 && (await progress(ticketOf(3))).progress?.phase !== "waiting"; i++) await new Promise((r) => setTimeout(r, 5));
    expect((await progress(ticketOf(3))).progress).toMatchObject({ phase: "waiting", label: expect.stringContaining("차례를 기다려요") });
    expect((await progress(ticketOf(1))).progress).toMatchObject({ phase: "reading" });
    expect((await progress("no-such-ticket-123")).progress).toBeNull();
    login("u_lee");
    expect((await progress(ticketOf(3))).progress).toBeNull();
    login("u_kim");
    // 풀어 주면(대역은 이제 실패한다) 셋째 장도 차례가 와서 끝난다 — 읽지 못한 사진은 오류가 아니라 '쓸 수 없는 서류'로 돌아온다
    ocr.mode = "fail";
    for (const r of ocr.held.splice(0)) r();
    const res = await Promise.all(reqs);
    expect(res.map((r) => r.status)).toEqual([200, 200, 200]);
    expect((await progress(ticketOf(3))).progress).toMatchObject({ phase: "done" });
  });

  it("표의 모양이 틀리면 400", async () => {
    const r = await progressGet(new Request("http://localhost/api/docs/progress?ticket=%3Cscript%3E"));
    expect(r.status).toBe(400);
  });
});

// ───────────────────────── 작은 부품 ─────────────────────────

describe("Calc 가 어림의 까닭을 말한다", () => {
  it("짝 건이면 그 건으로 가는 링크", async () => {
    const e = rough({ roughReason: "group_partner", waitingFor: [{ caseId: "gc_77", hospitalName: "내당약국", date: "2024-03-11" }] });
    const { html, text } = await page(createElement(Calc, { paid: 20000, estimate: e, planLabel: null, receiptRead: true }));
    expect(html).toContain("href=\"/gaps/gc_77\"");
    expect(text).toContain("내당약국 건 보기");
    expect(text).not.toContain("영수증은 읽었지만 다른 서류가 모자라");
  });
});
