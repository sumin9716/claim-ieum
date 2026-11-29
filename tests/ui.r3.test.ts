/**
 * 청구이음 화면의 v3 3차 검토 회귀 테스트 (UI3). 화면(서버 컴포넌트)을 그대로 그려 글과 단추를 본다.
 *   R3-8  어림의 작은 쪽이 0원이면 '0원~57,520원' 대신 '많게는 57,520원까지 — 서류를 읽으면 정확해져요' (홈·찾기·건 상세·청구서 합계)
 *   R3-1  고친 금액이 카드 결제액과 달라 담당자 확인으로 가는 영수증: '확인하기'로 막지 않고 사유와 되돌리기를 보여 주고, 청구서에 미리 알린다
 *   R3-2  '보험사가 서류 확인을 기다려요 — 서류 확인하러 가기' 와, 보낸 건 화면에서 받은 서류를 확인하는 칸
 *   R3-3  같은 날 짝 건을 함께 넣었다는 알림과 뺄 때의 경고
 *   R3-4  시연 단추가 판독 대기표(ticket)를 보낸다 — '차례를 기다려요'
 *   R3-6  확인 응답의 '등록된 이름은 …이에요'를 확인 결과에 눈에 띄게 보인다
 * 판독(readDocument)은 대역이다 (tests/ui.r2.test.ts 와 같은 대역).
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
import GapsPage from "@/app/(app)/gaps/page";
import { PATCH as docPatch } from "@/app/api/docs/[id]/route";
import { GET as progressGet } from "@/app/api/docs/progress/route";
import { POST as docsPost } from "@/app/api/docs/route";
import { DocCard, ocrMoneyValues } from "@/components/cases/DocCard";
import { demoPhotoJob, hospitalAppJob } from "@/components/cases/DemoBox";
import { ResultNote } from "@/components/cases/Uploader";
import { POST as demoPhotoPost } from "@/app/api/demo/photo/route";
import { POST as withoutPost } from "@/app/api/claims/[id]/without/route";
import { Calc } from "@/components/cases/parts";
import { estimateNote, isUpTo, rangeShort, rangeWon, rangeWonIs, roughWhy } from "@/components/cases/text";
import { WAIT_TITLE, rangeIs, rangeText, reviewVerdict } from "@/components/flow/text";
import {
  caseView, casesOf, claimView, confirmDoc, demoDocTypes, docDetail, draftClaim, findGaps, flushJobs, PAID_MISMATCH_REASONS, removeFromDraft, sendClaim, summaryFor, uploadDoc, type CaseView,
} from "@/lib/claims";
import { markSending } from "@/lib/claims/claim";
import { applyDocs, refreshStages } from "@/lib/claims/board";
import { casesOfUser, docsOfUser, insertDoc, type StoredParsed } from "@/lib/claims/store";
import { decideDelegation, getUser, requestDelegation, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc, docTypesOf, findHospitalByName, visitsOfPatient } from "@/lib/hospital";
import { PAID_AFTER_SEC, confirmByStaff, getClaim as insurerClaim } from "@/lib/insurer";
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


const gapsPage = () => page(GapsPage({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
const homePage = () => page(HomePage() as Promise<React.ReactElement>);

// ───────────────────────── R3-8 ─────────────────────────

describe("R3-8 어림의 작은 쪽이 0원이면 '많게는 …까지'", () => {
  it("범위 글: 작은 쪽이 0원이면 '많게는 57,520원까지', 아니면 그대로 범위", () => {
    expect(rangeWon(0, 57520)).toBe("많게는 57,520원까지");
    expect(rangeText(0, 57520)).toBe("많게는 57,520원까지");
    expect(rangeShort(0, 252640)).toBe("많게는 252,640원까지");
    expect(rangeWonIs(0, 57520)).toBe("많게는 57,520원까지예요");
    expect(rangeIs(0, 57520)).toBe("많게는 57,520원까지예요");
    // 작은 쪽이 0원이 아니면 지금처럼
    expect(rangeWon(1150, 1320).replace(/​/g, "")).toBe("약 1,150~1,320원");
    expect(rangeText(1150, 1320)).toBe("1,150원~1,320원");
    expect(rangeWonIs(1150, 1320).replace(/​/g, "")).toBe("약 1,150~1,320원이에요");
    expect(rangeWon(0, 0)).toBe("0원");
    expect(rangeText(5000, 5000)).toBe("약 5,000원");
    expect(isUpTo(0, 10)).toBe(true);
    expect(isUpTo(0, 0)).toBe(false);
    expect(isUpTo(1, 10)).toBe(false);
  });

  it("한옥분: 찾기 목록·건 상세·청구서 합계 어디에도 '0원~'·'약 0~'이 없고 '많게는 …까지'와 덧말이 보인다", async () => {
    login("u_han");
    const han = self("u_han");
    findGaps(han);
    const zero = casesOf("u_han").filter((c) => c.open && c.estimate.low === 0);
    expect(zero.length).toBeGreaterThan(3);
    const ZERO = /(?<![\d,])0원?\s*~/;

    const list = await gapsPage();
    expect(list.text).not.toMatch(ZERO);
    // 4차 R4-9: 덧말은 카드마다(3차에는 12번) 되풀이하지 않고 목록 위에 한 번 — '많게는 …까지'와 덧말은 여전히 보인다
    expect(list.text).toContain("많게는 57,520원까지");
    expect(list.text).toContain("영수증을 읽으면 정확해져요");
    expect(list.text.match(/정확해져요/g)).toHaveLength(1);

    const c = at("u_han", "수성튼튼정형외과의원", "2026-06-02");
    const detail = await casePage(c.id);
    expect(detail.text).not.toMatch(ZERO);
    expect(detail.text).toContain("많게는 57,520원까지");

    const home = await homePage();
    expect(home.text).not.toMatch(ZERO);

    // 수성튼튼 4건을 한 청구서에 (합계 0~252,640)
    const four = casesOf("u_han").filter((x) => x.open && x.hospitalName === "수성튼튼정형외과의원" && x.route === "s24");
    const d = draftClaim(han, four.map((x) => x.id));
    expect(d.estLow).toBe(0);
    const send = await sendPage(d.id);
    expect(send.text).not.toMatch(ZERO);
    expect(send.text).toContain(`많게는 ${d.estHigh.toLocaleString("ko-KR")}원까지`);
    expect(send.text).toContain("서류를 읽으면 정확해져요 — 서류를 읽기 전에는 공제를 빼고 얼마가 남을지 몰라, 적게는 0원일 수도 있어요.");
  });
});

// ───────────────────────── 시나리오 (tests/claims.r3.test.ts 와 같은 것) ─────────────────────────

const MONEY = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"] as const;
const visitOf = (uid: string, hospitalId: string, date: string) => visitsOfPatient(getUser(uid)!).find((v) => v.hospitalId === hospitalId && v.date === date)!;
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
/** 김영자 범어든든내과의원(카드 10,300원) 간이 영수증 — 또렷하게 읽힌 금액을 두 배로 고치고 '일부를 현금으로 냈어요' (R3-1 infl) */
async function inflated() {
  const kim = self("u_kim");
  findGaps(kim);
  const c = casesOf("u_kim").find((x) => x.open && x.route === "paper" && x.hospitalName === "범어든든내과의원" && x.paid === 10300)!;
  const h = findHospitalByName(c.hospitalName)!;
  const v = visitOf("u_kim", h.id, c.date);
  const imgs = teachVisit(v.id, (t, p) => {
    if (t === "simple_receipt") p.fields.patientName = { ...p.fields.patientName!, confidence: 50 };
  });
  const truth = buildDoc(v.id, "simple_receipt")!.truth as unknown as Record<string, number>;
  const up = await uploadDoc(kim, imgs.get("simple_receipt")!, "photo", { caseId: c.id });
  const corr: Record<string, number> = {};
  for (const k of MONEY) if (truth[k] != null) corr[k] = truth[k] * 2;
  confirmDoc(kim, up.doc.id, corr);
  const held = confirmDoc(kim, up.doc.id, {}, { paidReason: "split_payment" });
  expect(held.doc.held).toBe(true);
  return { kim, c, docId: up.doc.id, truth };
}
const PAID = PAID_AFTER_SEC + 5;

// ───────────────────────── R3-1 ─────────────────────────

describe("R3-1 고친 금액이 카드 결제액과 달라 담당자 확인으로 가는 영수증", () => {
  it("건 화면: '읽은 값 확인하기'로 막지 않고 사유를 보이며, 확인 칸은 접어 두고 '서류에서 읽은 대로 되돌리기'를 준다", async () => {
    const { c, docId } = await inflated();
    const v = caseView(self("u_kim"), c.id);
    expect(v.nextAction).toBe("send");
    const { text, html } = await casePage(c.id);
    expect(text).toContain("청구서를 준비할 수 있어요");
    expect(text).not.toContain("읽은 값을 확인할 서류");
    expect(text).not.toContain("읽은 값 확인하러 가기");
    expect(text).toContain("보험사 담당자가 확인 (모의)");
    expect(text).toContain("보험사 담당자가 확인해요(모의)");
    expect(text).toContain("이대로 청구서에 담아 보낼 수 있어요");
    expect(html).toMatch(/<details class="held-fix"><summary>금액을 다시 고치기/);
    expect(text).toContain("금액을 서류에서 읽은 대로 되돌리기");
    expect(text).toContain("서류에서 읽은 금액은 10,300원");
    // 되돌리기 값: 본체가 남긴 판독 그대로의 금액(ocrMoney)과 판독 글자(raw)
    const d = docDetail(self("u_kim"), docId);
    const back = ocrMoneyValues(d.parsed!);
    expect(back.coveredSelf! + (back.fullSelf ?? 0) + (back.noncovered ?? 0)).toBe(10300);
    expect(back.patientTotal).toBe(10300);
  });

  it("되돌리기 값으로 다시 확정하면 담당자 확인 표시가 풀린다", async () => {
    const { kim, docId } = await inflated();
    const d = docDetail(kim, docId);
    const back = ocrMoneyValues(d.parsed!);
    const r = confirmDoc(kim, docId, back);
    expect(r.doc.status).toBe("ok");
    expect(r.doc.held).toBe(false);
  });

  it("청구서 화면: 보내기 전에 '보내면 보험사 담당자가 확인한 뒤 지급해요 (모의)'와 그 진료, 올린 서류도 함께 간다고 말한다", async () => {
    const { kim, c } = await inflated();
    const d = draftClaim(kim, [c.id]);
    expect(d.insurerChecks).toHaveLength(1);
    const { text, html } = await sendPage(d.id);
    expect(text).toContain("보내면 보험사 담당자가 확인한 뒤 지급해요 (모의)");
    expect(text).toContain(d.insurerChecks[0].text);
    expect(text).toContain("이 청구는 저절로 지급되지 않아요");
    expect(html).toContain(`href="/gaps/${c.id}#docs"`);
    expect(text).toContain("올리신 서류 1장(영수증)을 함께 보내요");
  });

  it("보낸 뒤 청구 진행 화면: 담당자 확인 중이고 낸 서류에 '담당자 확인(모의)'", async () => {
    const { kim, c } = await inflated();
    const d = draftClaim(kim, [c.id]);
    const s = await sendClaim(kim, d.id);
    if (!s.sent) throw new Error(s.reason);
    await flushJobs();
    later(PAID * 1000);
    const { text } = await claimPage(d.id);
    expect(text).toContain("보험사 담당자 확인 중");
    expect(text).toContain("고친 금액이 카드 결제액과 달라");
    expect(text).toContain("담당자 확인(모의)");
    expect(text).not.toContain("서류를 읽지 못해 어림한 범위예요");
    expect(text).not.toContain("보험금이 들어왔어요");
  });
});

// ───────────────────────── R3-2 ─────────────────────────

/** 한옥분 수성튼튼정형외과의원 2026-06-02 (어림 0~57,520) — 받은 영수증의 비급여를 흐리게 잘못 읽어 검산이 틀림 (R3-2 f5) */
async function f5() {
  const han = self("u_han");
  findGaps(han);
  const c = at("u_han", "수성튼튼정형외과의원", "2026-06-02");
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

describe("R3-2 보험사가 서류 확인을 기다려요 — 서류 확인하러 가기", () => {
  it("청구 진행 화면: 제목·본체의 글·그 서류의 확인 칸으로 가는 단추. 어림으로 지급하지 않는다고 말한다", async () => {
    login("u_han");
    const { d, c } = await f5();
    // 지급될 시간이 지나도 (전에는 어림의 작은 쪽 0원이 지급됐다)
    later(PAID * 1000);
    const v = claimView(self("u_han"), d.id);
    expect(v.waitingForReview?.what).toBe("confirm");
    const { text, html } = await claimPage(d.id);
    expect(text).toContain(WAIT_TITLE.confirm);
    expect(text).toContain("받은 서류 1장에 확인이 필요한 곳이 있어요");
    expect(text).toContain("확인할 서류: 진료비 계산서·영수증 (수성튼튼정형외과의원)");
    expect(text).toContain("확인이 필요한 서류가 있어요");
    expect(text).toContain("서류 확인하러 가기");
    expect(html).toContain(`href="/gaps/${c.id}#review"`);
    expect(text).toContain("어림 금액으로 지급하지 않아요");
    expect(text).not.toContain("보험금이 들어왔어요");
  });

  it("보낸 건 화면: 받은 서류의 확인 칸이 열리고, 확정하면 검토 결과가 다시 붙어 지급된다", async () => {
    login("u_han");
    const { han, c, d, s, truthNoncovered } = await f5();
    const { text, html } = await casePage(c.id);
    expect(text).toContain("청구를 보냈어요");
    expect(text).toContain("보험사가 서류 확인을 기다려요");
    expect(html).toContain("href=\"#review\"");
    expect(text).toContain("읽은 값을 확인할 서류 1장");
    expect(text).toContain("확인했어요, 이 값으로 확정");
    expect(text).not.toContain("이미 보낸 청구의 서류라 바꿀 수 없어요");
    // 확인 칸이 보내는 것과 같은 요청(PATCH /api/docs/[id])을 본체가 받는다
    const docId = claimView(han, d.id).waitingForReview!.confirmDocs[0].docId;
    const r = await docPatch(new Request(`http://localhost/api/docs/${docId}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ corrections: { noncovered: truthNoncovered } }),
    }), { params: Promise.resolve({ id: docId }) });
    expect(r.status).toBe(200);
    later(PAID * 1000);
    expect(insurerClaim(s.receiptNo)).toMatchObject({ status: "paid", paidAmount: 40000 });
    // 지급된 뒤에는 확인 칸이 닫힌다
    const after = await casePage(c.id);
    expect(after.text).not.toContain("확인했어요, 이 값으로 확정");
  });

  it("'보기만' 가족에게는 단추 대신 누가 확인할 수 있는지", async () => {
    const { d } = await f5();
    // 한옥분의 손녀(윤서연)를 '보기만'으로 잇고 한옥분 화면에 들어간다
    const han = getUser("u_han")!, yoon = getUser("u_yoon")!;
    decideDelegation(han, requestDelegation(yoon, han.phone, "손녀", "view"), "approve");
    login("u_yoon");
    jar.cookies.set("acting", "u_han");
    const { text } = await claimPage(d.id);
    expect(text).toContain(WAIT_TITLE.confirm);
    expect(text).toContain("‘보기만’ 허락받은 상태라 서류를 확인할 수 없어요");
    expect(text).not.toContain("서류 확인하러 가기");
  });
});

// ───────────────────────── R3-3 ─────────────────────────

describe("R3-3 같은 날 짝 건: 함께 넣었다는 알림과 뺄 때의 경고", () => {
  it("이순돌 평리비뇨의학과의원 + 내당약국 2026-06-30: 함께 넣었다고 알리고 '빼고 따로 보내기'에 경고를 단다. 빼면 경고 상자", async () => {
    login("u_lee");
    const lee = self("u_lee");
    findGaps(lee);
    const c = at("u_lee", "평리비뇨의학과의원", "2026-06-30");
    const rx = at("u_lee", "내당약국", "2026-06-30");
    for (const [, img] of teachVisit(visitOf("u_lee", c.hospitalId!, c.date).id)) await uploadDoc(lee, img, "photo", { caseId: c.id });
    const d = draftClaim(lee, [c.id]);
    expect(d.cases.map((x) => x.id).sort()).toEqual([c.id, rx.id].sort());
    const before = await sendPage(d.id);
    expect(before.text).toContain("같은 날 내당약국 건도 함께 넣었어요 — 공제를 한 번만 빼요.");
    expect(before.text).toContain("내당약국 건은 빼고 따로 보내기");
    expect(before.html).toContain("따로 보내면 공제를 따로 빼서 덜 받을 수 있어요(모의 규칙 — 실제로는 보험사가 합쳐 볼 수 있어요, 약관 확인 필요)");
    expect(before.text).toContain("청구할 진료 2건");

    removeFromDraft(lee, d.id, [rx.id]);
    const after = await sendPage(d.id);
    expect(after.text).not.toContain("함께 넣었어요");
    expect(after.text).toContain("평리비뇨의학과의원 건 — 같은 날 다른 건과 따로 보내요");
    expect(after.text).toContain("따로 보내면 공제를 따로 빼서 덜 받을 수 있어요(모의 규칙 — 실제로는 보험사가 합쳐 볼 수 있어요, 약관 확인 필요)");
    expect(after.html).toContain(`href="/gaps/${rx.id}"`);
  });

  it("'빼고 따로 보내기' 단추가 부르는 API(/api/claims/[id]/without)가 짝 건을 뺀다", async () => {
    login("u_lee");
    const lee = self("u_lee");
    findGaps(lee);
    const c = at("u_lee", "평리비뇨의학과의원", "2026-06-30");
    const rx = at("u_lee", "내당약국", "2026-06-30");
    for (const [, img] of teachVisit(visitOf("u_lee", c.hospitalId!, c.date).id)) await uploadDoc(lee, img, "photo", { caseId: c.id });
    const d = draftClaim(lee, [c.id]);
    const r = await withoutPost(new Request(`http://localhost/api/claims/${d.id}/without`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ exclude: [rx.id] }),
    }), { params: Promise.resolve({ id: d.id }) });
    expect(r.status).toBe(200);
    expect(claimView(lee, d.id).partnerNotes.map((n) => n.kind)).toEqual(["separate"]);
  });
});

// 판독 대기 (R2-16 과 같은 도우미)
const ticketOf = (n: number) => `ui-r3-ticket-${n}`;
async function photo(n: number): Promise<Buffer> {
  return sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 180 + n, g: 210, b: 200 } } }).png().toBuffer();
}
function postDoc(img: Buffer, ticket: string) {
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(img)], { type: "image/png" }), "p.png");
  form.append("source", "photo");
  form.append("ticket", ticket);
  return docsPost(new Request("http://localhost/api/docs", { method: "POST", body: form }));
}
const progress = async (ticket: string) => (await progressGet(new Request(`http://localhost/api/docs/progress?ticket=${ticket}`))).json();

// ───────────────────────── R3-4 ─────────────────────────

describe("R3-4 시연 단추가 판독 대기표를 보낸다", () => {
  it("종이 사진 흉내·병원 앱에서 받기·목록에 없는 진료의 사진 흉내 — 본문에 ticket", async () => {
    const bodies: { url: string; body: Record<string, unknown> }[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      bodies.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      await demoPhotoJob({ caseId: "gc_1" }, "receipt", 2)("tk-photo-0001");
      await hospitalAppJob("gc_1", "detail")("tk-app-00001");
      await demoPhotoJob({ visitId: "v_1" }, "simple_receipt", 1)("tk-visit-0001");
    } finally {
      globalThis.fetch = real;
    }
    expect(bodies).toEqual([
      { url: "/api/demo/photo", body: { caseId: "gc_1", docType: "receipt", level: 2, ticket: "tk-photo-0001" } },
      { url: "/api/demo/hospital-app", body: { caseId: "gc_1", docType: "detail", ticket: "tk-app-00001" } },
      { url: "/api/demo/photo", body: { visitId: "v_1", docType: "simple_receipt", level: 1, ticket: "tk-visit-0001" } },
    ]);
  });

  it("앞의 두 장이 판독 자리를 쓰는 동안 시연 API 로 올린 장의 진행은 '차례를 기다려요'", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    ocr.mode = "hold";
    const imgs = await Promise.all([1, 2].map(photo));
    const busy = imgs.map((img, i) => postDoc(img, ticketOf(i + 1)));
    for (let i = 0; i < 400 && ocr.held.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
    expect(ocr.held.length).toBe(2);
    const paperCase = casesOf("u_kim").find((c) => c.open && c.route === "paper" && c.hospitalId && demoDocTypes(kim, c.id).length)!;
    const t = "tk-demo-wait-0001";
    const req = demoPhotoJob({ caseId: paperCase.id }, demoDocTypes(kim, paperCase.id)[0], 1);
    // 화면의 api() 는 fetch 를 쓴다 — 시연 API 로 바로 잇는다
    const real = globalThis.fetch;
    globalThis.fetch = ((url: string, init?: RequestInit) => demoPhotoPost(new Request(`http://localhost${url}`, init))) as typeof fetch;
    let done: Promise<unknown>;
    try {
      done = req(t).catch(() => null);
    } finally {
      globalThis.fetch = real;
    }
    for (let i = 0; i < 400 && (await progress(t)).progress?.phase !== "waiting"; i++) await new Promise((r) => setTimeout(r, 5));
    expect((await progress(t)).progress).toMatchObject({ phase: "waiting", label: expect.stringContaining("차례를 기다려요") });
    ocr.mode = "fail";
    for (let i = 0; i < 400 && (ocr.held.length || (await progress(t)).progress?.phase !== "done"); i++) {
      for (const r of ocr.held.splice(0)) r();
      await new Promise((r) => setTimeout(r, 5));
    }
    await Promise.all([...busy, done!]);
  });
});

// ───────────────────────── R3-6 ─────────────────────────

describe("R3-6 '등록된 이름은 …이에요'", () => {
  it("확인 결과 상자가 등록 이름을 따로 눈에 띄게 보이고, 같은 말을 두 번 쓰지 않는다", async () => {
    const WRONG = "수성튼톤정형외과의원", RIGHT = "수성튼튼정형외과의원";
    const kim = self("u_kim");
    findGaps(kim);
    const c = at("u_kim", RIGHT, "2024-01-12");
    const h = findHospitalByName(RIGHT)!;
    const imgs = teachVisit(visitOf("u_kim", h.id, "2024-01-12").id, (t, p) => {
      if (t === "receipt") p.fields.hospitalName = { ...p.fields.hospitalName!, value: WRONG, raw: WRONG, confidence: 58 };
    });
    const up = await uploadDoc(kim, imgs.get("receipt")!, "photo", { caseId: c.id });
    expect(up.doc.status).toBe("review");
    const ok = confirmDoc(kim, up.doc.id, {});
    expect(ok.registeredName).toBe(RIGHT);
    const { html, text } = await page(createElement(ResultNote, { result: ok }));
    expect(html).toContain("class=\"reg-name\"");
    expect(text).toContain(`등록된 이름은 ${RIGHT}이에요`);
    expect(text.match(/등록된 이름은/g)).toHaveLength(1);
    // 본체 문장의 나머지(확인 결과)는 그대로 보인다
    const rest = ok.message.replace(/^등록된 이름은 [^.]*\. 서류에 적힌 번호[^.]*정리했어요\.\s*/, "");
    expect(rest.length).toBeGreaterThan(0);
    expect(text).toContain(textOf(rest).trim().slice(0, 20));
  });

  it("등록 이름이 없으면 예전처럼 본체의 글만", async () => {
    const r = { doc: { status: "ok", held: false, label: "영수증", issues: [], id: "d1" }, case: null, createdCase: false, message: "읽었어요.", registeredName: null };
    const { html, text } = await page(createElement(ResultNote, { result: r as never }));
    expect(html).not.toContain("reg-name");
    expect(text).toContain("읽었어요.");
  });
});
