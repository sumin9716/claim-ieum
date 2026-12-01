/**
 * 청구이음 화면의 v3 5차(최종) 검토 회귀 테스트 (UI5). 화면(서버 컴포넌트)을 그대로 그려 글을 본다.
 *   K1       (화면) 짝 건 없이 이 건만 보내면 0원인 건: 건 화면·고르기 화면이 그 금액과 까닭을 말하고, 그런 건만 남은 청구서는 보내기 단추 대신 까닭
 *   K2       쓰지 않는 CSS(.upto)를 지웠다
 *   L5-6-UI  지급액 0원인 청구: '보험금이 들어왔어요·계좌로 지급됐어요·지급액 0원' 대신 '심사가 끝났어요 — 받을 보험금이 없어요'
 *   L5-7-UI  사진 서류만 낸 청구의 담당자 확인: '병원이 보낸 원본 기록'이라고 하지 않는다
 *   L5-8-UI  담당자가 지급한 청구의 진료별 금액: 이름표 '담당자가 정한 금액', 지급 전의 어림 까닭·계산 줄 없음
 *   L5-1     (화면) 견줄 결제 기록이 없는 고친 금액: '낸 돈' 덧말과 서류 카드의 안내
 *   D5-1     건에 붙지 못한 '확인 필요' 서류를 /upload 에서 확인할 수 있다
 *   D5-3     담당자 확인으로 넘어갈 청구를 보낸 직후 '1분쯤 뒤 지급 완료'라고 하지 않는다
 *   D5-4     고친 금액 건: 고르기 화면과 보내기 화면이 같은 서류 장수를 말한다
 *   D5-6     보관하지 않은 사진(남의 서류)의 결과 알림에 깨진 그림을 두지 않는다
 *   D5-7     입구의 순서 ①은 영수증·세부내역서·처방전을 올리라고 한다
 * 판독(readDocument)은 대역이다 (tests/ui.r4.test.ts 와 같은 대역).
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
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

import ClaimDetail from "@/app/(app)/claims/[id]/page";
import ClaimsPage from "@/app/(app)/claims/page";
import SendPage from "@/app/(app)/claim/[id]/page";
import PickPage from "@/app/(app)/claim/page";
import CaseDetail from "@/app/(app)/gaps/[id]/page";
import UploadPage from "@/app/(app)/upload/page";
import Entrance from "@/app/page";
import { DocCard } from "@/components/cases/DocCard";
import { ResultNote } from "@/components/cases/Uploader";
import { nextStepFor } from "@/components/cases/text";
import { sentHold, sentHoldNote } from "@/components/flow/text";
import {
  casesOf, caseView, claimView, claimsOf, confirmDoc, docDetail, draftClaim, findGaps, flushJobs, looseDocs, removeFromDraft, sendClaim, uploadDoc,
  type CaseView, type UploadResult,
} from "@/lib/claims";
import { activeDelegation, decideDelegation, getUser, requestDelegation, type Ctx } from "@/lib/core";
import { resetDemo, today } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc, catalogFor, createVisit, docTypesOf, findHospitalByName, visitsOfPatient } from "@/lib/hospital";
import { PAID_AFTER_SEC, confirmByStaff } from "@/lib/insurer";
import type { DocModel, DocType, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

// ───────────────────────── 준비 (tests/ui.r4.test.ts · tests/claims.r5.test.ts 와 같다) ─────────────────────────

const login = (id: string, acting?: string) => {
  jar.cookies.clear();
  jar.cookies.set("sid", id);
  if (acting) jar.cookies.set("acting", acting);
};
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const family = (seniorId: string, delegateId: string): Ctx => {
  const d = activeDelegation(seniorId, delegateId)!;
  return { me: getUser(delegateId)!, subject: getUser(seniorId)!, delegation: d, canDraft: d.scope === "claim", canSend: false };
};
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&")
  .replace(/​/g, "").replace(/\s+/g, " ");
async function page(el: Promise<React.ReactElement> | React.ReactElement): Promise<{ html: string; text: string }> {
  const html = renderToStaticMarkup(await el);
  return { html, text: textOf(html) };
}
const claimPage = (id: string) => page(ClaimDetail({ params: Promise.resolve({ id }) }) as Promise<React.ReactElement>);
const claimsPage = () => page(ClaimsPage() as Promise<React.ReactElement>);
const sendPage = (id: string) => page(SendPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
const casePage = (id: string) => page(CaseDetail({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
const pickPage = (ids: string[]) => page(PickPage({ searchParams: Promise.resolve({ cases: ids }) }) as Promise<React.ReactElement>);
const uploadPage = () => page(UploadPage() as Promise<React.ReactElement>);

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
/** 실손24 로 병원이 보낼 서류를 대역이 알게 한다 (그 진료의 서류를 모두 알려 주면 된다) */
const teachS24 = (visitId: string) => teachVisit(visitId);
const visitOf = (uid: string, hospitalId: string, date: string) => visitsOfPatient(getUser(uid)!).find((v) => v.hospitalId === hospitalId && v.date === date)!;
const one = (uid: string, hospital: string, date: string) => casesOf(uid).find((c) => c.hospitalName === hospital && c.date === date)!;
/** 건의 병원 기록으로 서류를 올린다 (only: 올릴 종류) */
async function uploadFor(ctx: Ctx, c: CaseView, only?: readonly DocType[], tweak?: (t: DocType, p: ParsedDoc) => void) {
  const v = c.visitId ? { id: c.visitId } : visitOf(ctx.subject.id, findHospitalByName(c.hospitalName)!.id, c.date);
  const imgs = teachVisit(v.id, tweak);
  for (const [t, img] of imgs) if (!only || only.includes(t)) await uploadDoc(ctx, img, "photo", { caseId: c.id });
  return imgs;
}
const clockAhead = (sec: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + sec * 1000);
};
const PAID = PAID_AFTER_SEC + 5;
const MONEY = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"] as const;
const RULE = "모의 규칙 — 실제로는 보험사가 합쳐 볼 수 있어요, 약관 확인 필요";

beforeEach(() => {
  resetDemo();
  ocr.table.clear();
  login("u_kim");
});
afterEach(async () => {
  vi.useRealTimers();
  await flushJobs();
});

/** 이순돌 내당내과의원 2024-03-11 영수증을 2배로 고치고 까닭을 골라 담당자 확인으로 넘긴다(held). 짝 건 내당약국의 서류도 올린다 — 모두 사진 서류 */
async function heldPairLee() {
  const lee = self("u_lee");
  findGaps(lee);
  const a = one("u_lee", "내당내과의원", "2024-03-11"), p = one("u_lee", "내당약국", "2024-03-11");
  await uploadFor(lee, p);
  await uploadFor(lee, a, ["simple_receipt", "receipt", "prescription", "visit_cert"], (t, pp) => {
    if (/receipt/.test(t)) pp.fields.receiptNo = { ...pp.fields.receiptNo!, confidence: 30 };
  });
  const doc = caseView(lee, a.id).docs.find((d) => /receipt/.test(d.docType))!;
  const f = docDetail(lee, doc.id).parsed!.fields;
  const x2: Record<string, number> = {};
  for (const k of MONEY) x2[k] = Number(f[k]?.value ?? 0) * 2;
  confirmDoc(lee, doc.id, x2);
  expect(confirmDoc(lee, doc.id, {}, { paidReason: "split_payment" }).doc.held).toBe(true);
  return { lee, a, p };
}

/** 김영자가 수성맑은빛안과의원(미연계)에서 현금으로 낸 오늘 진료 — 카드에도 실손24 에도 없다 (본인부담 9,300원) */
function cashVisit() {
  const kim = self("u_kim");
  findGaps(kim);
  const h = findHospitalByName("수성맑은빛안과의원")!;
  const covered = catalogFor(h.id, "outpatient").filter((c) => c.coverage === "covered").slice(0, 2);
  const v = createVisit({ hospitalId: h.id, patientName: "김영자", patientBirth: "1948-03-12", date: today(), kind: "outpatient", paidBy: "cash", picks: covered.map((c) => ({ code: c.code })) });
  if ("error" in v) throw new Error(String(v.error));
  return { kim, v };
}

// ───────────────────────── K2 ─────────────────────────

describe("K2 쓰지 않는 CSS", () => {
  it(".upto 규칙이 없고, 그 이름을 쓰는 화면도 없다", () => {
    const root = path.resolve(__dirname, "..");
    expect(fs.readFileSync(path.join(root, "src/app/globals.css"), "utf8")).not.toMatch(/\.upto\b/);
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(dir, e.name));
        else if (/\.(tsx|ts|css)$/.test(e.name)) files.push(path.join(dir, e.name));
      }
    };
    walk(path.join(root, "src"));
    for (const f of files) expect(fs.readFileSync(f, "utf8"), f).not.toMatch(/className="[^"]*\bupto\b/);
  });
});

// ───────────────────────── L5-6-UI ─────────────────────────

describe("L5-6-UI 지급액이 0원이면 '보험금이 들어왔어요'라고 하지 않는다", () => {
  it("정만복 수성튼튼정형외과의원 2026-08-01 (서류를 읽으면 0원): 청구 진행·청구 내역이 '심사가 끝났어요 — 받을 보험금이 없어요'와 까닭을 말한다", async () => {
    login("u_jung");
    const jung = self("u_jung");
    findGaps(jung);
    const c = one("u_jung", "수성튼튼정형외과의원", "2026-08-01");
    teachS24(c.visitId!);
    const d = draftClaim(jung, [c.id]);
    await sendClaim(jung, d.id);
    await flushJobs();
    clockAhead(PAID);
    expect(claimsOf("u_jung").find((x) => x.id === d.id)).toMatchObject({ status: "paid", paidAmount: 0 });

    const { text } = await claimPage(d.id);
    expect(text).toContain("심사가 끝났어요 — 받을 보험금이 없어요");
    expect(text).toContain("가입하지 않은 특약");
    // 전에는: '보험금이 들어왔어요 · 본인 이름의 계좌로 지급됐어요 · 💰 지급액 0원 … 지급된 보험금 0원 · 서류를 읽고 계산한 금액으로 지급됐어요'
    expect(text).not.toContain("보험금이 들어왔어요");
    expect(text).not.toContain("계좌로 지급됐어요");
    expect(text).not.toContain("지급액 0원");
    expect(text).not.toContain("지급된 보험금 0원");
    expect(text).not.toContain("금액으로 지급됐어요");
    expect(text).toContain("심사 결과 0원");
    expect(text).toContain("받을 보험금이 없어요(모의)");
    // 단계 표시(보험사 상태)는 그대로
    expect(text).toContain("지급 완료");

    const list = await claimsPage();
    expect(list.text).toContain("받을 보험금이 없어요 (심사 끝)");
    expect(list.text).not.toContain("이 들어왔어요");
  });

  it("0원보다 크면 지금 글 그대로", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = one("u_kim", "달구벌대학교병원", "2026-04-16");
    teachS24(c.visitId!);
    const d = draftClaim(kim, [c.id]);
    await sendClaim(kim, d.id);
    await flushJobs();
    clockAhead(PAID);
    const { text } = await claimPage(d.id);
    expect(text).toContain("보험금이 들어왔어요");
    expect(text).toContain("본인 이름의 계좌로 지급됐어요");
    expect(text).toContain("지급액 63,300원");
    expect(text).toContain("지급된 보험금 63,300원");
    expect(text).toContain("서류를 읽고 계산한 금액으로 지급됐어요(모의).");
    expect(text).not.toContain("받을 보험금이 없어요");
    expect((await claimsPage()).text).toContain("보험금 63,300원 이 들어왔어요");
  });
});

// ───────────────────────── L5-7-UI · L5-8-UI ─────────────────────────

describe("L5-7-UI · L5-8-UI 담당자 확인 청구의 청구 진행 화면", () => {
  it("사진 서류만 낸 청구(이순돌 2024-03-11 고친 금액 + 짝 건): 확인 중에는 '병원 진료비 내역(담당자가 병원에 확인 — 모의)', 지급 뒤에는 건마다 '담당자가 정한 금액'", async () => {
    login("u_lee");
    const { lee, a, p } = await heldPairLee();
    const d = draftClaim(lee, [a.id, p.id]);
    const s = await sendClaim(lee, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    clockAhead(PAID);

    // 담당자 확인 중 — 실손24 전송이 없으니 '병원이 보낸' 서류는 없다 (L5-7)
    const before = await claimPage(d.id);
    expect(claimView(lee, d.id)).toMatchObject({ staffCheck: "needed", transmissionNo: null });
    expect(before.text).toContain("우체국보험 담당자가 병원 진료비 내역(담당자가 병원에 확인 — 모의)으로 금액을 정해요");
    expect(before.text).not.toContain("병원이 보낸 원본 기록");
    // 지급 전의 어림 표시는 그대로다 (R4-6)
    expect(before.text).toContain("예상 보험금 (어림)");
    expect(before.text).toContain("(고친 영수증 금액 27,400원은 보험사 담당자가 확인해요)");

    expect(confirmByStaff(s.receiptNo)).toMatchObject({ status: "paid", paidAmount: 3280 });
    const { text } = await claimPage(d.id);
    expect(text).toContain("지급된 보험금 3,280원");
    expect(text).toContain("보험사 담당자가 병원 진료비 내역(담당자가 병원에 확인 — 모의)으로 정한 금액으로 지급됐어요(모의).");
    expect(text).toContain("보험사 담당자가 병원 진료비 내역으로 확인해 지급했어요(모의)");
    expect(text).not.toContain("병원이 보낸 원본 기록");
    // L5-8: 건 카드는 담당자가 정한 금액 — 전에는 '예상 보험금 (어림) 1,720원~1,960원 같은 날 … 읽으면 금액이 정해져요', '…은 보험사 담당자가 확인해요)'
    expect(text).toContain("담당자가 정한 금액 1,320원");
    expect(text).toContain("담당자가 정한 금액 1,960원");
    expect(text).not.toContain("예상 보험금 (어림)");
    expect(text).not.toContain("읽으면 금액이 정해져요");
    expect(text).not.toContain("보험사 담당자가 확인해요)");
    expect(text).not.toContain("어떻게 계산했는지 보기");
    expect(text).not.toContain("적은 쪽 기준");
  });

  it("실손24 로 받은 서류를 읽지 못해 담당자가 지급한 청구(한옥분 2026-06-02)는 지금처럼 '병원이 보낸 원본 기록'", async () => {
    login("u_han");
    const han = self("u_han");
    findGaps(han);
    const c = one("u_han", "수성튼튼정형외과의원", "2026-06-02");
    // 받은 서류를 읽지 못한다 (대역이 모르는 이미지)
    const d = draftClaim(han, [c.id]);
    const s = await sendClaim(han, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    clockAhead(3600);
    const before = await claimPage(d.id);
    expect(claimView(han, d.id).transmissionNo).toBeTruthy();
    expect(before.text).toContain("우체국보험 담당자가 병원이 보낸 원본 기록으로 금액을 정해요");
    expect(confirmByStaff(s.receiptNo)).toMatchObject({ status: "paid", paidAmount: 40000 });
    const { text } = await claimPage(d.id);
    expect(text).toContain("보험사 담당자가 병원이 보낸 원본 기록으로 정한 금액으로 지급됐어요(모의).");
    expect(text).toContain("담당자가 정한 금액 40,000원");
    expect(text).not.toContain("예상 보험금 (어림)");
  });

  it("자동 지급된 청구의 진료별 금액 칸은 그대로다 ('예상 보험금 약 …'과 계산 보기)", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = one("u_kim", "달구벌대학교병원", "2026-04-16");
    teachS24(c.visitId!);
    const d = draftClaim(kim, [c.id]);
    await sendClaim(kim, d.id);
    await flushJobs();
    clockAhead(PAID);
    const { text } = await claimPage(d.id);
    expect(text).toContain("예상 보험금 약 63,300원");
    expect(text).toContain("어떻게 계산했는지 보기");
    expect(text).not.toContain("담당자가 정한 금액");
  });
});

// ───────────────────────── K1 (화면) ─────────────────────────

describe("K1 (화면) 짝 건 없이 이 건만 보내면 0원인 건", () => {
  it("짝 건(내당약국)의 서류가 없으면: 건 화면은 '함께 보내야 해요'와 '함께 보낼 때의 금액'을 말하고 청구서 준비 단추 대신 짝 건으로 보낸다. 고르기 화면은 0원과 까닭", async () => {
    login("u_lee");
    const lee = self("u_lee");
    findGaps(lee);
    const c = one("u_lee", "내당내과의원", "2024-03-11"), rx = one("u_lee", "내당약국", "2024-03-11");
    await uploadFor(lee, c);
    const cv = caseView(lee, c.id);
    expect(cv).toMatchObject({ nextAction: "send", aloneEstimate: { low: 0, high: 0 } });

    const { text, html } = await casePage(c.id);
    // 전에는 '✅ 청구서를 준비할 수 있어요'와 '청구서 준비하기' 단추 — 눌러 만든 청구서는 0원이 지급됐다
    expect(text).toContain("같은 날 다른 건과 함께 보내야 해요");
    expect(text).not.toContain("청구서를 준비할 수 있어요");
    expect(html).not.toContain(`href="/claim?cases=${c.id}"`);
    expect(html).toContain(`href="/gaps/${rx.id}"`);
    expect(text).toContain("내당약국 건 서류 챙기러 가기");
    // 금액 칸: 이 금액은 '함께 보낼 때'의 금액이다
    expect(text).toContain(`같은 날 내당약국 건과 한 청구서로 함께 보낼 때의 금액이에요. 이 건만 보내면 공제를 따로 빼서 0원이에요(${RULE}).`);

    // 고르기 화면: 이 건만 고르면 0원 — (6차) 이런 건은 본체가 CaseView.waitMate 로 알려 '바로 보낼 수 있는 건'에서 빠지고,
    // 고르기 화면에서도 고를 수 없는 건으로 그 까닭(0원·짝 건의 모자란 서류)을 보인다. 전에는 고를 수 있게 두고 고르면 '약 0원'을 보였다
    expect(cv.waitMate).toContain("이 건만 보내면 공제를 따로 빼서 0원이에요");
    const pick = await pickPage([c.id]);
    expect(pick.text).toContain(`고를 수 없는 까닭: ${cv.waitMate}`);
    expect(pick.text).toContain("내당약국 건에 약제비 계산서·영수증이 더 필요해요");
    expect(pick.text).toMatch(/고른 진료 0건/);
    expect(pick.text).not.toMatch(/고른 진료 1건 예상 보험금 \(어림\) 1,150원~1,320원/);

    // 약국 서류를 갖추면 평소처럼 함께 준비한다
    await uploadFor(lee, rx);
    const ready = await casePage(c.id);
    expect(ready.text).toContain("청구서를 준비할 수 있어요");
    expect(ready.text).toContain("같은 날 2건 함께 청구서 준비하기");
    // '이 건만 청구서 준비하기'는 없다 — 본체가 짝 건을 저절로 함께 담는다 (L5-2)
    expect(ready.text).not.toContain("이 건만 청구서 준비하기");
    const both = await pickPage([c.id, rx.id]);
    expect(both.text).not.toContain("같은 날 내당약국 건과 공제를 함께 나눠요. 함께 보내면");
    expect(both.text).toMatch(/고른 진료 2건 예상 보험금 약 3,280원/);
  });

  it("짝을 빼서 '이 건만 보내면 0원'인 건만 남은 청구서: 본인 화면은 보내기 단추·동의 칸 대신 까닭과 '지우고 다시 준비하기', 가족 화면도 '보내기를 눌러요'라고 하지 않는다", async () => {
    login("u_lee");
    const lee = self("u_lee");
    findGaps(lee);
    const a = one("u_lee", "내당내과의원", "2026-08-22"), p = one("u_lee", "내당약국", "2026-08-22");
    const d = draftClaim(lee, [p.id]);
    // 보낼 수 있는 청구서(짝이 함께 담김)는 평소 화면이다
    const okPage = await sendPage(d.id);
    expect(okPage.text).toContain("확인하고 보내 주세요");
    expect(okPage.text).toContain("보내기 전에 동의해 주세요");
    expect(okPage.text).not.toContain("이 청구서는 지금 보낼 수 없어요");

    const r = removeFromDraft(lee, d.id, [a.id]);
    expect(r.sendBlock).toBeTruthy();
    const { text, html } = await sendPage(r.id);
    expect(text).toContain("이 청구서는 보낼 수 없어요");
    expect(text).toContain("이 청구서는 지금 보낼 수 없어요");
    expect(text).toContain(r.sendBlock!);
    expect(text).toContain("내당내과의원 건과 함께 보내면 이 건은 6,150원~7,030원이에요.");
    expect(text).toContain("이 청구서 지우고 다시 준비하기");
    expect(text).not.toContain("보내기 전에 동의해 주세요");
    expect(text).not.toContain("확인하고 보내 주세요");
    expect(html).not.toContain("f-send");
    // 청구 내역의 그 청구서도 '확인하고 보내기'가 아니라 까닭을 보라고 한다
    const list = await claimsPage();
    expect(list.text).toContain("이 청구서는 지금은 보낼 수 없어요");
    expect(list.text).toContain("까닭 보기");
    expect(list.text).not.toContain("확인하고 보내기");
    // 따로 보낼 때의 경고(R3-3)와 청구서 내용은 그대로 보인다
    expect(text).toContain("내당약국 건 — 같은 날 다른 건과 따로 보내요");
    expect(text).toContain(`따로 보내면 공제를 따로 빼서 덜 받을 수 있어요(${RULE})`);
    expect(text).toContain("청구할 진료 1건");

    // 가족(최은서 — 작성까지)
    login("u_choi", "u_lee");
    expect(family("u_lee", "u_choi").canDraft).toBe(true);
    const fam = await sendPage(r.id);
    expect(fam.text).toContain("이 청구서는 지금 보낼 수 없어요");
    expect(fam.text).not.toContain("본인 휴대전화에서 하실 일");
    expect(fam.text).toContain("이순돌 님의 청구서 — 지금은 보낼 수 없어요");
    expect(fam.text).not.toContain("보내기를 기다리고 있어요");
    expect(fam.text).not.toContain("보내기를 기다리는 중");
  });
});

// ───────────────────────── L5-1 (화면) ─────────────────────────

describe("L5-1 (화면) 견줄 결제 기록이 없는 건의 고친 금액", () => {
  it("건 화면의 '낸 돈'은 서류에서 읽은 금액이라고 말하고, 서류 카드는 '견줄 결제 기록이 없어요'라고 한다 ('…과 달라'라고 하지 않는다)", async () => {
    const { kim, v } = cashVisit();
    const imgs = teachVisit(v.id, (t, p) => { if (/receipt/.test(t)) p.fields.receiptNo = { ...p.fields.receiptNo!, confidence: 30 }; });
    const type = [...imgs.keys()].find((t) => /receipt/.test(t))!;
    const up = await uploadDoc(kim, imgs.get(type)!, "photo", {});
    const f = up.doc.parsed!.fields;
    const x10: Record<string, number> = {};
    for (const k of MONEY) x10[k] = Number(f[k]?.value ?? 0) * 10;
    confirmDoc(kim, up.doc.id, x10);
    const held = confirmDoc(kim, up.doc.id, {});
    expect(held.doc.amountHold).toMatchObject({ held: true, kind: "no_record" });
    const cid = up.case!.id;
    expect(caseView(kim, cid)).toMatchObject({ paid: 9300, heldPaid: 93000, heldKind: "no_record" });

    const { text } = await casePage(cid);
    expect(text).toContain("낸 돈 9,300원 (서류에서 읽은 금액)");
    expect(text).not.toContain("9,300원 (병원이 알려 준 금액)");
    expect(text).toContain("고친 영수증 금액 93,000원");

    const card = await page(createElement(DocCard, { doc: docDetail(kim, up.doc.id), subjectName: "김영자", canEdit: true, lockedWhy: null, onChanged: () => {} }));
    expect(card.text).toContain("고친 금액(93,000원)을 견줄 결제 기록이 없어요 — 보험사 담당자가 확인해요(모의)");
    expect(card.text).not.toContain("서류에서 읽은 금액(9,300원)과 달라");
    expect(card.text).toContain("서류에서 읽은 금액은 9,300원 이에요");
    expect(card.text).toContain("금액을 서류에서 읽은 대로 되돌리기");
  });
});

// ───────────────────────── D5-1 ─────────────────────────

describe("D5-1 건에 붙지 못한 '확인 필요' 서류를 /upload 에서 확인할 수 있다", () => {
  /** 영수증보다 먼저 올린 통원확인서 — 병원 이름이 흐려 건을 찾지도 만들지도 못한다 */
  async function looseCert() {
    const { kim, v } = cashVisit();
    const imgs = teachVisit(v.id, (t, p) => { if (t === "visit_cert") p.fields.hospitalName = { ...p.fields.hospitalName!, confidence: 30 }; });
    const up = await uploadDoc(kim, imgs.get("visit_cert")!, "photo", {});
    expect(up).toMatchObject({ case: null, doc: { status: "review" } });
    return { kim, imgs, up };
  }

  it("확인을 기다리는 서류가 없으면 그 칸이 없다", async () => {
    findGaps(self("u_kim"));
    const { text } = await uploadPage();
    expect(text).toContain("목록에 없는 진료 올리기");
    expect(text).not.toContain("확인을 기다리는 서류");
  });

  it("올린 서류가 건에 붙지 못하면 '확인을 기다리는 서류'에 서류 카드와 확정 단추가 나온다 — 화면을 떠났다 와도 남아 있다. 확정해 건에 붙으면 사라진다", async () => {
    const { kim, imgs, up } = await looseCert();
    const { text, html } = await uploadPage();
    expect(text).toContain("확인을 기다리는 서류 1장");
    expect(html).toContain("id=\"loose\"");
    expect(text).toContain("통원확인서");
    expect(text).toContain("읽은 값을 확인해 주세요");
    expect(text).toContain("확인했어요, 이 값으로 확정");
    expect(text).toContain("이 서류 지우기");
    expect(html).toContain(`/api/docs/${up.doc.id}/image`);

    // 영수증을 올려 건이 생긴 뒤 확인서를 확정하면 그 건에 붙고 목록에서 빠진다
    const receipt = [...imgs.keys()].find((t) => /receipt/.test(t))!;
    const made = await uploadDoc(kim, imgs.get(receipt)!, "photo", {});
    const done = confirmDoc(kim, up.doc.id, {});
    expect(done.case?.id).toBe(made.case!.id);
    expect(looseDocs(kim)).toEqual([]);
    expect((await uploadPage()).text).not.toContain("확인을 기다리는 서류");
  });

  it("'보기만' 허락받은 가족에게는 서류는 보이지만 확정·지우기 단추가 없다", async () => {
    await looseCert();
    // 박지훈(아들)을 김영자의 '보기만'으로 잇고 김영자 화면에 들어간다
    const kim = getUser("u_kim")!, park = getUser("u_park")!;
    if (!activeDelegation("u_kim", "u_park")) decideDelegation(kim, requestDelegation(park, kim.phone, "아들", "view"), "approve");
    login("u_park", "u_kim");
    expect(family("u_kim", "u_park").canDraft).toBe(false);
    const { text } = await uploadPage();
    expect(text).toContain("확인을 기다리는 서류 1장");
    expect(text).not.toContain("확인했어요, 이 값으로 확정");
    expect(text).not.toContain("이 서류 지우기");
    expect(text).toContain("내역 확인만 허락받았어요");
  });

  it("결과 알림의 '이렇게 하세요'는 확인 칸이 실제로 있는 곳을 가리킨다", async () => {
    const { up } = await looseCert();
    const note = (props: Partial<Parameters<typeof ResultNote>[0]>) => page(createElement(ResultNote, { result: up, ...props })).then((x) => x.text);
    // /upload: 바로 아래의 '확인을 기다리는 서류'
    expect(await note({ caseLink: true, thumb: true, reviewAt: "loose-below" })).toContain("바로 아래 ‘확인을 기다리는 서류’에서 표시된 값을 확인하고 ‘확정’을 눌러 주세요");
    // 건 화면에서 올렸는데 그 건에 붙지 못했으면 그 화면에는 서류가 없다 — /upload 로 보낸다
    const onCase = await page(createElement(ResultNote, { result: up, reviewAt: "above" }));
    expect(onCase.text).toContain("‘목록에 없는 진료 올리기’ 화면의 ‘확인을 기다리는 서류’에서");
    expect(onCase.html).toContain("href=\"/upload#loose\"");
    expect(onCase.text).not.toContain("아래 서류에서");
    // 건에 붙은 '확인 필요' 서류: 건 화면에서는 알림 위의 '읽은 값을 확인할 서류'
    const attached = { ...up, case: { id: "gc_x", hospitalName: "수성맑은빛안과의원" } as unknown as CaseView } satisfies UploadResult;
    const above = await page(createElement(ResultNote, { result: attached, reviewAt: "above" }));
    expect(above.text).toContain("위의 ‘읽은 값을 확인할 서류’에서 표시된 값을 확인하고 ‘확정’을 눌러 주세요");
  });

  it("같은 서류를 다시 올렸을 때의 안내는 아직 진료에 붙지 못한 서류가 어디 있는지도 말한다", () => {
    const next = nextStepFor("이미 올린 서류예요 (같은 사진). 다시 올리지 않아도 돼요");
    expect(next).toContain("'받을 돈' 목록에서 그 진료를 확인해 보세요");
    expect(next).toContain("'목록에 없는 진료 올리기' 화면의 '확인을 기다리는 서류'");
  });
});

// ───────────────────────── D5-3 · D5-4 ─────────────────────────

describe("D5-3 · D5-4 고친 금액이 담긴 청구서", () => {
  /** 김영자 범어든든내과의원(카드 10,300원) 간이 영수증을 10배로 고치고 까닭을 고른다(held). 처방전·통원확인서도 올린다 */
  async function heldKim() {
    const kim = self("u_kim");
    findGaps(kim);
    const c = casesOf("u_kim").find((x) => x.open && x.route === "paper" && x.hospitalName === "범어든든내과의원" && x.paid === 10300)!;
    const v = visitOf("u_kim", findHospitalByName(c.hospitalName)!.id, c.date);
    const imgs = teachVisit(v.id, (t, p) => { if (t === "simple_receipt") p.fields.patientName = { ...p.fields.patientName!, confidence: 50 }; });
    const truth = buildDoc(v.id, "simple_receipt")!.truth as unknown as Record<string, number>;
    const up = await uploadDoc(kim, imgs.get("simple_receipt")!, "photo", { caseId: c.id });
    const corr: Record<string, number> = {};
    for (const k of MONEY) if (truth[k] != null) corr[k] = truth[k] * 10;
    confirmDoc(kim, up.doc.id, corr);
    expect(confirmDoc(kim, up.doc.id, {}, { paidReason: "split_payment" }).doc.held).toBe(true);
    let n = 1;
    for (const t of ["prescription", "visit_cert"] as const) if (imgs.get(t)) { await uploadDoc(kim, imgs.get(t)!, "photo", { caseId: c.id }); n++; }
    return { kim, c, n };
  }

  it("D5-4 고르기 화면과 보내기 화면이 같은 서류 장수를 말한다 — 담당자 확인으로 넘긴 영수증(held)도 함께 간다", async () => {
    const { kim, c, n } = await heldKim();
    expect(n).toBeGreaterThan(1);
    const pick = await pickPage([c.id]);
    // 전에는 held 영수증을 빼고 세어 한 장 적었다
    expect(pick.text).toContain(`올린 서류 ${n}장으로 보내요`);
    const d = draftClaim(kim, [c.id]);
    const send = await sendPage(d.id);
    expect(send.text).toContain(`올리신 서류 ${n}장(`);
  });

  it("D5-3 보낸 직후의 안내: 고친 금액이 담긴 청구는 '1분쯤 뒤 지급 완료'가 아니라 담당자 확인이 끝나야 지급된다고 말한다", async () => {
    const { kim, c } = await heldKim();
    const d = draftClaim(kim, [c.id]);
    const s = await sendClaim(kim, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    // 보내기 응답에 실린 청구(화면이 처음 그리는 것)와 그 뒤 다시 읽은 청구 모두
    expect(sentHold(s.claim)).toBe("staff");
    await flushJobs();
    expect(sentHold(claimView(kim, d.id))).toBe("staff");
    const note = sentHoldNote("staff");
    expect(note).toContain("보험사 담당자 확인이 끝나야 지급돼요");
    expect(note).not.toContain("지급 완료");
    expect(sentHoldNote("confirm")).toContain("서류 확인이 끝나야 지급돼요");
    // 화면(SendPanel)은 이 판정으로 문구를 가른다 — 조건 없이 '1분쯤 뒤 지급 완료'를 쓰지 않는다
    const src = fs.readFileSync(path.resolve(__dirname, "../src/components/flow/SendPanel.tsx"), "utf8");
    expect(src).toMatch(/\{hold \? \(/);
    expect(src).toContain("sentHoldNote(hold)");
  });

  it("D5-3 평소 청구(사람이 확인할 것이 없음)는 지금처럼 시간이 지나면 지급된다고 본다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = one("u_kim", "달구벌대학교병원", "2026-04-16");
    teachS24(c.visitId!);
    const d = draftClaim(kim, [c.id]);
    const s = await sendClaim(kim, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    expect(sentHold(s.claim)).toBeNull();
    await flushJobs();
    expect(sentHold(claimView(kim, d.id))).toBeNull();
  });
});

// ───────────────────────── D5-6 · D5-7 ─────────────────────────

describe("D5-6 · D5-7", () => {
  it("D5-6 결과 알림의 작은 그림은 불러오지 못하면 숨긴다 (남의 서류 사진은 보관하지 않아 404 다)", async () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../src/components/cases/Uploader.tsx"), "utf8");
    const note = src.slice(src.indexOf("export function ResultNote"), src.indexOf("export function Uploader"));
    expect(note).toMatch(/thumb && !noImage/);
    expect(note).toMatch(/className="result-thumb"[^>]*onError=\{\(\) => setNoImage\(true\)\}/);
  });

  it("D5-7 입구의 '이런 순서로 써 보세요 ①'은 영수증·세부내역서·처방전을 올리라고 한다 (그 진료는 세부내역서가 있어야 청구서를 만들 수 있다)", async () => {
    const { text } = await page(Entrance());
    expect(text).toContain("영수증·세부내역서·처방전을 사진으로 올리고(시연 도우미)");
    expect(text).not.toContain("영수증과 처방전을 사진으로 올리고");
  });
});
