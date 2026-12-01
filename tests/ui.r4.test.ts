/**
 * 청구이음 화면의 v3 4차 검토 회귀 테스트 (UI4). 화면(서버 컴포넌트)을 그대로 그려 글을 본다.
 *   R4-3  화면의 금액 범위 말(rangeText·rangeIs·isUpTo·upToText·UPTO_HINT)은 @/lib/format 의 공용 함수 하나를 쓴다
 *   R4-4  실손24 로 받은 영수증(reasonAllowed false)에는 '까닭 고르기'를 내놓지 않는다
 *   R4-5  (화면) 본인 확인을 기다리는 동안(what 'confirm')은 담당자 확인 단계·빨간 태그로 보이지 않는다
 *   R4-6  고친 금액 때문에 담당자 확인으로 가는 건(roughReason 'held'): '서류를 읽기 전'이라 하지 않고 담당자가 정한다고 말한다. 카드·청구서 이름표 '예상 보험금 (어림)'
 *   R4-9  어림 안내('…정확해져요')는 한 화면에 한 번 — 건 카드에는 짧은 표시('(어림)')만
 * 판독(readDocument)은 대역이다 (tests/ui.r3.test.ts 와 같은 대역).
 */
import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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
import SendPage from "@/app/(app)/claim/[id]/page";
import PickPage from "@/app/(app)/claim/page";
import CaseDetail from "@/app/(app)/gaps/[id]/page";
import GapsPage from "@/app/(app)/gaps/page";
import HomePage from "@/app/(app)/home/page";
import { DocCard } from "@/components/cases/DocCard";
import * as casesText from "@/components/cases/text";
import { ESTIMATE_CAVEAT, estimateCaveat, estimateNote, rangeWon, roughWhy } from "@/components/cases/text";
import * as flowText from "@/components/flow/text";
import {
  casesOf, caseView, claimView, confirmDoc, docDetail, draftClaim, estimateNoteText, findGaps, flushJobs, PAID_MISMATCH_REASONS, sendClaim, summaryFor, uploadDoc, type CaseView,
} from "@/lib/claims";
import { getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import * as format from "@/lib/format";
import { buildDoc, docTypesOf, findHospitalByName, visitsOfPatient } from "@/lib/hospital";
import { PAID_AFTER_SEC } from "@/lib/insurer";
import type { DocModel, DocType, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

// ───────────────────────── 준비 (tests/ui.r3.test.ts 와 같다) ─────────────────────────

const login = (id: string) => {
  jar.cookies.clear();
  jar.cookies.set("sid", id);
};
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&")
  .replace(/​/g, "").replace(/\s+/g, " ");
async function page(el: Promise<React.ReactElement> | React.ReactElement): Promise<{ html: string; text: string }> {
  const html = renderToStaticMarkup(await el);
  return { html, text: textOf(html) };
}
const claimPage = (id: string) => page(ClaimDetail({ params: Promise.resolve({ id }) }) as Promise<React.ReactElement>);
const sendPage = (id: string) => page(SendPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
const casePage = (id: string) => page(CaseDetail({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
const pickPage = (ids: string[]) => page(PickPage({ searchParams: Promise.resolve({ cases: ids }) }) as Promise<React.ReactElement>);
const gapsPage = () => page(GapsPage({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
const homePage = () => page(HomePage() as Promise<React.ReactElement>);
/** 글에서 어떤 말이 몇 번 나오는지 */
const count = (text: string, re: RegExp) => (text.match(new RegExp(re.source, "g")) ?? []).length;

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
const at = (userId: string, hospital: string, date: string) => casesOf(userId).find((c) => c.hospitalName === hospital && c.date === date)!;
const later = (ms: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + ms);
};
const tick = () => new Promise((r) => setTimeout(r, 15));
const PAID = PAID_AFTER_SEC + 5;
const MONEY = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"] as const;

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

/** 한옥분 수성튼튼정형외과의원 2026-06-02 (어림 0~57,520) — 받은 영수증의 비급여를 흐리게 잘못 읽어 검산이 틀림 (R3-2 f5) */
async function f5() {
  const han = self("u_han");
  findGaps(han);
  const c = at("u_han", "수성튼튼정형외과의원", "2026-06-02");
  const truth: Record<string, number> = {};
  teachVisit(c.visitId!, (t, p) => {
    if (t === "receipt" || t === "simple_receipt") {
      for (const k of ["coveredSelf", "fullSelf", "noncovered", "totalAmount", "patientTotal"] as const) truth[k] = Number(p.fields[k]?.value ?? 0);
      p.fields.noncovered = { ...p.fields.noncovered!, value: 8000, confidence: 50 };
      p.checks.find((x) => x.id === "sum_total")!.ok = false;
      p.checks.find((x) => x.id === "sum_patient")!.ok = false;
    }
  });
  const d = draftClaim(han, [c.id]);
  const s = await sendClaim(han, d.id);
  if (!s.sent) throw new Error("보내지 못했다");
  await flushJobs();
  return { han, c, d, s, truth };
}

/** 김영자 범어든든내과의원(카드 10,300원) 간이 영수증을 10배로 고치고 '일부를 현금으로 냈어요' — 담당자 확인(held). 처방전·통원확인서도 올린다 (R4-6) */
async function heldKim() {
  const kim = self("u_kim");
  findGaps(kim);
  const c = casesOf("u_kim").find((x) => x.open && x.route === "paper" && x.hospitalName === "범어든든내과의원" && x.paid === 10300)!;
  const rough = { low: c.estimate.low, high: c.estimate.high };
  const v = visitOf("u_kim", findHospitalByName(c.hospitalName)!.id, c.date);
  const imgs = teachVisit(v.id, (t, p) => { if (t === "simple_receipt") p.fields.patientName = { ...p.fields.patientName!, confidence: 50 }; });
  const truth = buildDoc(v.id, "simple_receipt")!.truth as unknown as Record<string, number>;
  const up = await uploadDoc(kim, imgs.get("simple_receipt")!, "photo", { caseId: c.id });
  const corr: Record<string, number> = {};
  for (const k of MONEY) if (truth[k] != null) corr[k] = truth[k] * 10;
  confirmDoc(kim, up.doc.id, corr);
  const held = confirmDoc(kim, up.doc.id, {}, { paidReason: "split_payment" });
  expect(held.doc.amountHold?.held).toBe(true);
  for (const t of ["prescription", "visit_cert"] as const) if (imgs.get(t)) await uploadDoc(kim, imgs.get(t)!, "photo", { caseId: c.id });
  const cv = caseView(kim, c.id);
  expect(cv.estimate.roughReason).toBe("held");
  return { kim, c: cv, rough, docId: up.doc.id };
}

// ───────────────────────── R4-3 ─────────────────────────

describe("R4-3 화면의 금액 범위 말은 @/lib/format 의 공용 함수 하나", () => {
  it("flow/text 와 cases/text 가 내보내는 범위 함수·덧말은 format 의 것과 같은 것이다 (따로 한 벌을 두지 않는다)", () => {
    expect(flowText.rangeText).toBe(format.rangeText);
    expect(flowText.rangeIs).toBe(format.rangeIs);
    expect(flowText.isUpTo).toBe(format.isUpTo);
    expect(flowText.upToText).toBe(format.upToText);
    expect(flowText.UPTO_HINT).toBe(format.UPTO_HINT);
    expect(casesText.isUpTo).toBe(format.isUpTo);
    expect(casesText.UPTO_HINT).toBe(format.UPTO_HINT);
  });
  it("cases/text 의 rangeWon 도 하한 0 이면 format.upToText 와 같은 글", () => {
    for (const high of [1, 57520, 252640]) expect(rangeWon(0, high)).toBe(format.upToText(high));
    expect(rangeWon(5000, 5000)).toBe(format.rangeText(5000, 5000));
  });
});

// ───────────────────────── R4-4 ─────────────────────────

const docCard = (d: ReturnType<typeof docDetail>, name: string) => page(createElement(DocCard, {
  doc: d, subjectName: name, canEdit: true, lockedWhy: null, onChanged: () => {}, paidReasons: PAID_MISMATCH_REASONS,
}));

describe("R4-4 실손24 로 받은 영수증에는 '까닭 고르기'를 내놓지 않는다", () => {
  it("받은 영수증의 금액을 고쳐 찾은 금액과 다르면: 까닭 고르기 대신 서류의 숫자를 다시 확인하라는 말", async () => {
    login("u_han");
    const { han, d, truth } = await f5();
    const docId = claimView(han, d.id).waitingForReview!.confirmDocs[0].docId;
    const add = 10000;
    confirmDoc(han, docId, { noncovered: truth.noncovered + add, totalAmount: truth.totalAmount + add, patientTotal: truth.patientTotal + add });
    const dd = docDetail(han, docId);
    expect(dd.paidMismatch?.reasonAllowed).toBe(false);
    const { text, html } = await docCard(dd, "한옥분");
    // 3차에는 '왜 다른가요?'와 까닭 단추가 나왔지만 본체는 그 까닭을 쓰지 않았다
    expect(text).not.toContain("왜 다른가요");
    expect(html).not.toContain("reason-pick");
    for (const r of PAID_MISMATCH_REASONS) expect(text).not.toContain(r.label);
    expect(text).toContain("서류의 숫자를 다시 확인해 주세요");
    expect(text).toContain("실손24로 받은 서류는 까닭을 골라 넘길 수 없어요");
    // 고쳐 적을 칸은 그대로 있다
    expect(text).toContain("확인했어요, 이 값으로 확정");
  });

  it("사진으로 올린 영수증은 그대로 까닭을 고를 수 있다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = casesOf("u_kim").find((x) => x.open && x.route === "paper" && x.hospitalName === "범어든든내과의원" && x.paid === 10300)!;
    const v = visitOf("u_kim", findHospitalByName(c.hospitalName)!.id, c.date);
    const imgs = teachVisit(v.id, (t, p) => {
      if (t === "simple_receipt") for (const k of ["coveredSelf", "totalAmount", "patientTotal"] as const) p.fields[k] = { ...p.fields[k]!, value: Number(p.fields[k]!.value) + 5000 };
    });
    const up = await uploadDoc(kim, imgs.get("simple_receipt")!, "photo", { caseId: c.id });
    const dd = docDetail(kim, up.doc.id);
    expect(dd.paidMismatch?.reasonAllowed).toBe(true);
    const { text } = await docCard(dd, "김영자");
    expect(text).toContain("왜 다른가요");
    for (const r of PAID_MISMATCH_REASONS) expect(text).toContain(r.label);
    expect(text).not.toContain("실손24로 받은 서류는 까닭을 골라 넘길 수 없어요");
  });
});

// ───────────────────────── R4-5 (화면) ─────────────────────────

describe("R4-5 (화면) 본인 확인을 기다리는 동안은 담당자 확인 단계로 보이지 않는다", () => {
  it("what 'confirm': 상태 태그 '서류 확인 대기'가 빨간 담당자 태그가 아니고, 단계 제목도 '담당자가 원본 서류를 확인하고 있어요'가 아니다", async () => {
    login("u_han");
    const { d } = await f5();
    later(30_000);
    const v = claimView(self("u_han"), d.id);
    expect(v.waitingForReview?.what).toBe("confirm");
    expect(v.staffCheck).toBe("needed");
    const { text, html } = await claimPage(d.id);
    expect(html).not.toContain("<span class=\"tag red\">서류 확인 대기</span>");
    expect(text).not.toContain("보험사 담당자가 원본 서류를 확인하고 있어요");
    expect(text).toContain(flowText.WAIT_TITLE.confirm);
    // 금액 칸도 확인을 기다린다고 말한다 (담당자가 정한다는 말이 먼저 나오지 않는다)
    expect(text).toContain("받은 서류에 확인할 곳이 있어 아직 어림이에요");
    expect(text).not.toContain("서류로 금액을 다 정하지 못해 어림한 범위예요");
  });
});

// ───────────────────────── R4-6 ─────────────────────────

describe("R4-6 고친 금액 때문에 담당자 확인으로 가는 건 (roughReason 'held')", () => {
  it("roughWhy·estimateNote·estimateCaveat 이 '서류를 읽기 전'이라 하지 않고 담당자가 정한다고 말한다", () => {
    const held = { exact: false, roughReason: "held" as const, basis: { source: "card", text: "카드 결제 금액만 알아서 범위가 넓어요." } };
    const w = roughWhy(held, { receiptRead: true })!;
    expect(w.text).toContain("보험사 담당자가 병원 기록으로");
    expect(w.text).not.toMatch(/읽기 전|다른 서류가 모자라|정확해져요/);
    const one = estimateNote([{ estimate: held }])!;
    expect(one).toContain("보험사 담당자가");
    expect(one).not.toContain("서류를 읽기 전");
    expect(estimateNote([{ estimate: { exact: true } }, { estimate: { exact: false, roughReason: "own_docs" } }, { estimate: held }]))
      .toBe("3건 가운데 1건은 서류로 확인한 금액, 1건은 서류를 읽기 전의 어림, 1건은 고친 금액이라 보험사 담당자가 정할 때까지 찾을 때의 낸 돈으로 어림한 금액이에요.");
    expect(estimateCaveat([{ estimate: held }])).not.toBe(ESTIMATE_CAVEAT);
    expect(estimateCaveat([{ estimate: held }])).not.toContain("서류를 읽기 전");
  });

  it("건 화면·받을 돈·첫 화면: 담당자가 정한다고 말하고, 받을 돈 덧말은 본체(estimateNoteText)와 같은 말로 센다", async () => {
    const { c } = await heldKim();
    const detail = await casePage(c.id);
    expect(detail.text).toContain("고친 영수증 금액은 보험사 담당자가 병원 기록으로 확인해 정해요(모의)");
    expect(detail.text).not.toContain("영수증은 읽었지만 다른 서류가 모자라");
    expect(detail.text).toContain("예상 보험금 (어림)");
    // 낸 돈 칸: 고친 금액을 '영수증에서 읽은 금액'이라 하지 않는다.
    // '낸 돈'과 계산 줄은 어림에 쓴 카드 결제액, 고친 금액은 따로 보인다 (4차 재검증: '낸 돈 103,000원 − 내가 내는 몫 102,700원'이던 것)
    expect(detail.text).toContain("낸 돈 10,300원 (카드로 결제한 금액)");
    expect(detail.text).toContain("고친 영수증 금액 103,000원 (보험사 담당자가 병원 기록으로 확인해요, 모의)");
    expect(detail.text).toContain("낸 돈 10,300원 − 내가 내는 몫 10,000원 = 받을 돈 약 300원");
    expect(detail.text).toContain("고친 영수증 금액 보기");
    expect(detail.text).not.toContain("영수증에서 읽은 금액");
    const sum = summaryFor("u_kim")!;
    expect(sum.held).toBe(1);
    const phrase = "1건은 고친 금액이라 보험사 담당자가 정할 때까지 찾을 때의 낸 돈으로 어림한 금액";
    expect(estimateNoteText(sum)).toContain(phrase);
    expect((await gapsPage()).text).toContain(phrase);
    expect((await homePage()).text).toContain(phrase);
  });

  it("청구서 화면: 건 카드 이름표 '예상 보험금 (어림)', 합계 덧말은 담당자가 정한다는 말 — '병원 서류는 보내는 순간에 가요'·'서류를 읽으면 정확해져요'가 아니다", async () => {
    const { kim, c } = await heldKim();
    const d = draftClaim(kim, [c.id]);
    expect(d.estExact).toBe(false);
    const { text } = await sendPage(d.id);
    // 범위는 찾을 때의 낸 돈(카드 10,300원)으로 어림한 것 — 건 카드와 합계, 보내기 단추 위의 확인 요약(6차 A03 ConfirmCard) 모두 '(어림)'
    expect(count(text, new RegExp(`예상 보험금 \\(어림\\) ${rangeWon(d.estLow, d.estHigh)}`))).toBe(3);
    expect(count(text, /고친 영수증 금액은 보험사 담당자가 병원 기록으로 확인해 정해요\(모의\)/)).toBe(1);
    expect(text).not.toContain("병원 서류는 보내는 순간에 가요");
    expect(text).not.toContain("정확해져요");
    expect(text).not.toContain("서류를 읽고 계산한 금액이에요");
  });
});

// ───────────────────────── R4-9 ─────────────────────────

/** 한옥분 수성튼튼정형외과의원 실손24 4건 (합계 0~252,640) 을 한 청구서에 */
function hanFour() {
  const han = self("u_han");
  findGaps(han);
  const four = casesOf("u_han").filter((x) => x.open && x.hospitalName === "수성튼튼정형외과의원" && x.route === "s24");
  expect(four.length).toBe(4);
  for (const c of four) teachVisit(c.visitId!);
  const d = draftClaim(han, four.map((x) => x.id));
  expect(d.estLow).toBe(0);
  return { han, four, d };
}
const HINT = /정확해져요|금액이 정해져요/;

describe("R4-9 어림 안내는 한 화면에 한 번, 건 카드에는 '(어림)'만", () => {
  it("청구서(/claim/[id]): '정확해져요'와 '적게는 0원'은 합계에 한 번, 건 카드 4장은 '예상 보험금 (어림)', 범위의 근거도 한 번", async () => {
    login("u_han");
    const { four, d } = hanFour();
    const { text } = await sendPage(d.id);
    expect(count(text, HINT)).toBe(1);
    expect(count(text, /적게는 0원/)).toBe(1);
    // 건 카드 4장 + 합계의 이름표 + 보내기 단추 위의 확인 요약 (6차 A03 — 병원·건수·예상 금액·계좌를 단추 위에)
    expect(count(text, /예상 보험금 \(어림\) 많게는/)).toBe(6);
    const basis = (four[0].estimate as { basis?: { text: string } }).basis!.text;
    expect(count(text, new RegExp(basis.replace(/[.()]/g, "\\$&")))).toBe(1);
    // 3차 R3-8 의 덧말은 그대로 (합계에서)
    expect(text).toContain("서류를 읽으면 정확해져요 — 서류를 읽기 전에는 공제를 빼고 얼마가 남을지 몰라, 적게는 0원일 수도 있어요.");
  });

  it("청구 진행(/claims/[id]) 지급 전, 서류를 읽는 중: 안내는 한 번, 건 카드 이름표 '예상 보험금 (어림)'", async () => {
    login("u_han");
    const { han, d } = hanFour();
    ocr.mode = "hold";
    const s = await sendClaim(han, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    for (let i = 0; i < 200 && ocr.held.length < 1; i++) await tick();
    const v = claimView(han, d.id);
    expect(v.review.state === "queued" || v.review.state === "running").toBe(true);
    const { text } = await claimPage(d.id);
    expect(count(text, HINT)).toBe(1);
    expect(count(text, /적게는 0원/)).toBeLessThanOrEqual(1);
    // 건 카드 4장 + 합계 제목
    expect(count(text, /예상 보험금 \(어림\)/)).toBe(5);
    expect(text).not.toContain("받을 돈(어림)");
    // 기다리는 칸의 제목이 본문 머리에 또 나오지 않는다
    expect(count(text, new RegExp(flowText.WAIT_TITLE.reading))).toBe(1);
  });

  it("청구 진행: 읽기가 끝나지 않은 채 담당자 확인이 아니고 기다리는 것이 없어도(지급 전 어림) 안내는 한 번", async () => {
    login("u_han");
    const { han, d } = hanFour();
    ocr.mode = "fail";
    const s = await sendClaim(han, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    const { text } = await claimPage(d.id);
    expect(count(text, HINT)).toBeLessThanOrEqual(1);
    expect(count(text, /적게는 0원/)).toBeLessThanOrEqual(1);
  });

  it("청구서 준비(/claim, 진료 고르기): 고른 4건 카드는 '예상 보험금 (어림)', '정확해져요'와 '적게는 0원'은 아래 한 번", async () => {
    login("u_han");
    const han = self("u_han");
    findGaps(han);
    const four = casesOf("u_han").filter((x) => x.open && x.hospitalName === "수성튼튼정형외과의원" && x.route === "s24");
    const { text } = await pickPage(four.map((x) => x.id));
    expect(text).toContain("예상 보험금 (어림) 많게는 57,520원까지");
    expect(count(text, /정확해져요/)).toBe(1);
    expect(count(text, /적게는 0원/)).toBe(1);
    expect(text).toContain("병원 서류는 보내는 순간에 가요. 보낸 뒤 서류를 읽으면 정확해져요");
  });

  it("받을 돈(/gaps): 하한 0 인 건 카드마다 덧말을 되풀이하지 않는다 — 덧말은 위에 한 번", async () => {
    login("u_han");
    findGaps(self("u_han"));
    const zero = casesOf("u_han").filter((c) => c.open && c.estimate.low === 0 && c.estimate.high > 0);
    expect(zero.length).toBeGreaterThan(3);
    const { text } = await gapsPage();
    expect(text).toContain("많게는 57,520원까지");
    expect(count(text, /정확해져요/)).toBe(1);
  });
});

void (null as unknown as CaseView);
