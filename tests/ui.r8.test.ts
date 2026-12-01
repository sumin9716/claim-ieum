/**
 * 청구이음 화면의 6차 보완 회귀 테스트 (UI-3 — should 항목). 화면(서버 컴포넌트·서류 카드)을 그대로 그려 글을 본다.
 *   A09  읽은 값 확인 쉽게: 서류의 번호로 등록 기관이 정해진 흐린 병원 이름은 "혹시 '○○'인가요? [네, 맞아요][아니요, 고칠게요]"(acceptRegistered),
 *        이름만 묻는 서류는 '○○ 님 서류가 맞나요? [맞아요][아니에요]' 한 번 누르기(nameConfirmed, 가족이 누르면 '가족이 확인' 기록),
 *        자동 통과 없음, 확인 칸 옆 사진 조각(?crop=), 조사는 받침에 맞게(화면 글 수집에서 '을(를)'·'이(가)'·'(으)로' 0), 판독 전 사진 안내(advice)
 *   A18  (should) 내 정보 — 동의한 날·범위·마지막으로 찾은 날·'가입 권유·광고에 쓰지 않아요', 동의 거두기(보낸 청구는 남아 지급까지,
 *        작성 중 청구서·찾은 건·올린 서류와 사진은 지움, 거둔 뒤 찾기 403·건 0, 다시 동의하면 처음부터 찾기, 가족은 거둘 수 없음 403)
 *   A15  (should, 일부) 가족 화면 맨 위 '가장 급한 일'(우선순위 첫 건 L1 · 그 건의 할 일 단추 하나 → 건 화면 #upload), 보내기를 기다리는 청구서,
 *        받은 보험금, 어림 근거는 출처마다 한 문장(roughTotalNote — UX-1)
 *   A19  (should, 가장 낮음) 입구 '시연 준비'(되돌리고 이순돌·한옥분 미리 찾기 — 되돌리기와 같은 출처·운영자 토큰 규칙), 병원 새 수납 '시연 추천 묶음',
 *        보험사 접수 '다음 단계로(시연)'(실제 시간이 아님 — 지급 규칙은 그대로)
 * 판독(readDocument)은 대역이다 (tests/ui.r5.test.ts 와 같은 대역 — 서류 그림의 지문 → 정답을 읽은 결과).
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
  notFound: () => { throw new Error("NOT_FOUND"); },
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
import FamilyPage from "@/app/(app)/family/page";
import CaseDetail from "@/app/(app)/gaps/[id]/page";
import GapsPage from "@/app/(app)/gaps/page";
import Home from "@/app/(app)/home/page";
import UploadPage from "@/app/(app)/upload/page";
import MyInfo from "@/app/(app)/me/page";
import { DELETE as consentDelete, GET as consentGet } from "@/app/api/consent/route";
import { GET as docImageGet } from "@/app/api/docs/[id]/image/route";
import { POST as gapsPost } from "@/app/api/gaps/route";
import { PATCH as docPatch } from "@/app/api/docs/[id]/route";
import InsurerDetail from "@/app/insurer/[receiptNo]/page";
import HospitalDesk from "@/app/hospital/[id]/page";
import Entrance from "@/app/page";
import { POST as preparePost } from "@/app/api/demo/prepare/route";
import { POST as advancePost } from "@/app/api/insurer/advance/route";
import { ruleFor } from "@/lib/limits/routes";
import { DocCard } from "@/components/cases/DocCard";
import { PhotoAdvice, ResultNote } from "@/components/cases/Uploader";
import { nextStepOf, roughTotalNote } from "@/components/cases/text";
import {
  PAID_MISMATCH_REASONS, casesOf, claimsOf, confirmDoc, consentOf, docDetail, docImage, draftClaim, findGaps, flushJobs, sendClaim, startUpload, uploadDoc,
  uploadProgress,
  type CaseView, type DocDetail, type UploadResult,
} from "@/lib/claims";
import { activeDelegation, decideDelegation, getUser, notificationsFor, requestDelegation, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { renderDoc, simulatePhoto } from "@/lib/docs";
import { buildDoc, docTypesOf, findHospitalByName, visitsOfPatient } from "@/lib/hospital";
import { PAID_AFTER_SEC, advanceDemo, getClaim } from "@/lib/insurer";
import { preprocessForView } from "@/lib/ocr";
import type { DocModel, DocType, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

// ───────────────────────── 준비 (tests/ui.r5.test.ts 와 같다) ─────────────────────────

const login = (id: string, acting?: string) => {
  jar.cookies.clear();
  jar.cookies.set("sid", id);
  if (acting) jar.cookies.set("acting", acting);
};
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
/** u_park(아들)이 김영자의 '청구서 작성까지' 허락을 받은 상태 */
function sonOfKim(): Ctx {
  const son = getUser("u_park")!;
  if (!activeDelegation("u_kim", "u_park")) {
    const id = requestDelegation(son, getUser("u_kim")!.phone, "아들", "claim");
    decideDelegation(getUser("u_kim")!, id, "approve");
  }
  const d = activeDelegation("u_kim", "u_park")!;
  return { me: son, subject: getUser("u_kim")!, delegation: d, canDraft: true, canSend: false };
}
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/​/g, "").replace(/\s+/g, " ");
async function page(el: Promise<React.ReactElement> | React.ReactElement): Promise<{ html: string; text: string }> {
  const html = renderToStaticMarkup(await el);
  return { html, text: textOf(html) };
}
const casePage = (id: string) => page(CaseDetail({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);
const docCard = (doc: DocDetail, subjectName = "김영자") => page(createElement(DocCard, {
  doc, subjectName, canEdit: true, lockedWhy: null, onChanged: () => {}, paidReasons: PAID_MISMATCH_REASONS,
}));
const patch = (docId: string, body: unknown) => docPatch(new Request(`http://localhost/api/docs/${docId}`, {
  method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
}), { params: Promise.resolve({ id: docId }) });

const KEYS: FieldKey[] = [
  "hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal",
];
function perfect(m: DocModel): ParsedDoc {
  const t = m.truth as unknown as Record<string, string | number | null>;
  const fields: Partial<Record<FieldKey, OcrField<string | number>>> = {};
  for (const k of KEYS) if (t[k] !== null && t[k] !== undefined) fields[k] = { value: t[k], confidence: 95, bbox: { x0: 100, y0: 100, x1: 400, y1: 140 }, raw: String(t[k]), origin: "ocr" };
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
const one = (uid: string, hospital: string, date: string) => casesOf(uid).find((c) => c.hospitalName === hospital && c.date === date)!;
/** 건의 병원 기록으로 서류 한 장을 올린다 */
async function upOne(ctx: Ctx, c: CaseView, type: DocType, tweak?: (p: ParsedDoc) => void): Promise<UploadResult> {
  const v = c.visitId ? { id: c.visitId } : visitOf(ctx.subject.id, findHospitalByName(c.hospitalName)!.id, c.date);
  const imgs = teachVisit(v.id, (t, p) => { if (t === type) tweak?.(p); });
  return uploadDoc(ctx, imgs.get(type)!, "photo", { caseId: c.id });
}
const K1 = () => one("u_kim", "수성튼튼정형외과의원", "2024-01-12");
/** 건의 가상 병원 기록 (진료) id */
const visitIdOf = (uid: string, c: CaseView) => c.visitId ?? visitOf(uid, findHospitalByName(c.hospitalName)!.id, c.date).id;
/** T3b(K1 어두운 사진) 모양: 영수증의 병원 이름만 흐리게 '수성튼톤정형외과의원'으로 읽힘 — 사업자등록번호는 또렷 */
const blurName = (p: ParsedDoc) => { p.fields.hospitalName = { ...p.fields.hospitalName!, value: "수성튼톤정형외과의원", raw: "수성튼톤정형외과의원", confidence: 41 }; };
/** T3b 의 처방전 모양: 환자 이름을 읽지 못함 */
const noName = (p: ParsedDoc) => { p.fields.patientName = { value: null, confidence: 0, bbox: null, raw: null, origin: "ocr" }; };

beforeEach(() => {
  resetDemo();
  ocr.table.clear();
  login("u_kim");
});
afterEach(async () => {
  vi.useRealTimers();
  await flushJobs();
});

// ───────────────────────── A09 등록 이름 예/아니요 ─────────────────────────

describe("A09 혹시 '○○'인가요? — 번호로 정해진 등록 이름을 예/아니요로", () => {
  it("흐린 병원 이름 + 또렷한 사업자등록번호: 서류 응답에 registeredName, 서류 카드는 확인 칸 대신 질문과 두 단추·사진 조각", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const r = await upOne(kim, K1(), "receipt", blurName);
    expect(r.doc.status).toBe("review");
    expect(r.doc.reviewFields).toEqual(["hospitalName"]);
    expect(r.doc.registeredName).toBe("수성튼튼정형외과의원");
    expect(r.doc.nameOnly).toBe(false);
    const { text, html } = await docCard(r.doc);
    expect(text).toContain("혹시 ‘수성튼튼정형외과의원’인가요?");
    expect(text).toContain("네, 맞아요");
    expect(text).toContain("아니요, 고칠게요");
    expect(text).toContain("서류에 적힌 번호(사업자등록번호·요양기관기호)로 찾은 등록 병원이에요");
    expect(html).toContain(`/api/docs/${r.doc.id}/image?crop=hospitalName`);
    // 한 칸뿐이라 '네'가 바로 확정한다 — 처음에는 긴 확인 칸을 그리지 않는다
    expect(text).not.toContain("확인했어요, 이 값으로 확정");
    // 결과 상자는 그 질문을 가리킨다
    const note = renderToStaticMarkup(createElement(ResultNote, { result: r, reviewAt: "above", subjectName: "김영자" }));
    expect(textOf(note)).toContain("‘혹시 수성튼튼정형외과의원인가요?’에 답해 주세요");
  });

  it("'네, 맞아요'(PATCH acceptRegistered) → 등록 이름으로 확정(ok)·누가 확인했는지 기록 — 화면이 보낸 이름은 쓰지 않는다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const r = await upOne(kim, K1(), "receipt", blurName);
    const res = await patch(r.doc.id, { acceptRegistered: true });
    expect(res.status).toBe(200);
    const d = docDetail(kim, r.doc.id);
    expect(d.status).toBe("ok");
    expect(d.parsed!.fields.hospitalName!.value).toBe("수성튼튼정형외과의원");
    expect(d.parsed!.fields.hospitalName!.origin).toBe("user");
    expect(d.parsed!.checks.find((c) => c.id === "confirm_by")?.detail).toBe("김영자 님(본인)이 확인 — 서류의 번호로 찾은 등록 이름 '수성튼튼정형외과의원'이 맞아요");
    expect(d.registeredName).toBeNull();
    // 고칠 값과 함께 보내면 400, 같은 서류를 다시 누르면(이미 확정) 409
    expect((await patch(r.doc.id, { acceptRegistered: true })).status).toBe(409);
    const r2 = await upOne(kim, one("u_kim", "달구벌대학교병원", "2026-04-30"), "receipt", (p) => {
      p.fields.hospitalName = { ...p.fields.hospitalName!, confidence: 30 };
    });
    expect((await patch(r2.doc.id, { acceptRegistered: true, corrections: { hospitalName: "아무 병원" } })).status).toBe(400);
    expect((await patch(r2.doc.id, { acceptRegistered: "yes" })).status).toBe(400);
  });

  it("병원 이름 말고도 확인할 칸이 있으면: 질문은 확인 칸 안에(네 → 칸에 등록 이름), 한 번 누르기 요청은 409 — 다른 칸을 묻지 않은 채 확정하지 않는다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const r = await upOne(kim, K1(), "receipt", (p) => { blurName(p); p.fields.receiptNo = { ...p.fields.receiptNo!, confidence: 35 }; });
    expect(r.doc.reviewFields.sort()).toEqual(["hospitalName", "receiptNo"]);
    expect(r.doc.registeredName).toBe("수성튼튼정형외과의원");
    const { text } = await docCard(r.doc);
    expect(text).toContain("혹시 ‘수성튼튼정형외과의원’인가요?");
    expect(text).toContain("확인했어요, 이 값으로 확정");
    const res = await patch(r.doc.id, { acceptRegistered: true });
    expect(res.status).toBe(409);
    expect(docDetail(kim, r.doc.id).status).toBe("review");
  });

  it("번호로 정해지지 않은 기관(이름만 흐림, 번호 없음)은 묻지 않는다 — 원래 확인 칸", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const r = await upOne(kim, K1(), "receipt", (p) => { blurName(p); delete p.fields.bizNo; });
    expect(r.doc.registeredName).toBeNull();
    const { text } = await docCard(r.doc);
    expect(text).not.toContain("인가요?");
    expect(text).toContain("확인했어요, 이 값으로 확정");
  });
});

// ───────────────────────── A09 이름 한 번 누르기 ─────────────────────────

describe("A09 '○○ 님 서류가 맞나요?' — 이름만 묻는 서류의 한 번 누르기 (자동 통과 없음)", () => {
  it("이름을 읽지 못한 처방전: 올린 뒤에도 '확인 필요'(저절로 통과하지 않음), nameOnly, 서류 카드의 질문과 두 단추", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    await upOne(kim, K1(), "receipt");
    const r = await upOne(kim, K1(), "prescription", noName);
    expect(r.doc.status).toBe("review");
    expect(r.doc.reviewFields).toEqual(["patientName"]);
    expect(r.doc.nameOnly).toBe(true);
    const { text, html } = await docCard(r.doc);
    expect(text).toContain("김영자 님 서류가 맞나요?");
    expect(text).toContain("맞아요");
    expect(text).toContain("아니에요");
    expect(text).toContain("이름이 비슷한 가족(형제·자매)의 서류일 수 있어서, 저절로 넘기지 않고 한 번 여쭤봐요");
    expect(text).toContain("사진에서 이름을 읽지 못했어요");
    expect(html).not.toContain("image?crop=patientName");
    expect(text).not.toContain("확인했어요, 이 값으로 확정");
  });

  it("본인이 '맞아요'(PATCH nameConfirmed) → 확정, 기록은 '본인이 확인'", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    await upOne(kim, K1(), "receipt");
    const r = await upOne(kim, K1(), "prescription", noName);
    const res = await patch(r.doc.id, { nameConfirmed: true });
    expect(res.status).toBe(200);
    const d = docDetail(kim, r.doc.id);
    expect(d.status).toBe("ok");
    expect(d.parsed!.fields.patientName!.value).toBe("김영자");
    expect(d.parsed!.checks.find((c) => c.id === "confirm_by")?.detail).toBe("김영자 님(본인)이 확인 — 김영자 님 서류가 맞아요");
  });

  it("가족이 누르면 '가족(○○ 님)이 확인' — 서류 카드에도 그 기록이 보인다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    await upOne(kim, K1(), "receipt");
    const r = await upOne(kim, K1(), "prescription", noName);
    const son = sonOfKim();
    const out = confirmDoc(son, r.doc.id, {}, { nameConfirmed: true });
    expect(out.doc.status).toBe("ok");
    const d = docDetail(kim, r.doc.id);
    expect(d.parsed!.checks.find((c) => c.id === "confirm_by")?.detail).toBe("가족(박지훈 님)이 확인 — 김영자 님 서류가 맞아요");
    const { text } = await docCard(d);
    expect(text).toContain("가족(박지훈 님)이 확인");
  });

  it("이름 말고도 확인할 칸이 있으면 nameOnly 가 아니고 한 번 누르기 요청은 409", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    await upOne(kim, K1(), "receipt");
    const r = await upOne(kim, K1(), "prescription", (p) => { noName(p); p.fields.rxNo = { ...p.fields.rxNo!, confidence: 20 }; });
    expect(r.doc.nameOnly).toBe(false);
    expect((await patch(r.doc.id, { nameConfirmed: true })).status).toBe(409);
    expect((await patch(r.doc.id, { nameConfirmed: true, acceptRegistered: true })).status).toBe(400);
    expect(docDetail(kim, r.doc.id).status).toBe("review");
  });

  it("확인 칸의 이름 단추는 받침에 맞는 조사('김영자'가 — '이' 아님)", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    await upOne(kim, K1(), "receipt");
    // 이름이 한 글자 다르게 읽히고 환자등록번호도 흐려 두 칸을 묻는 처방전 → 확인 칸이 열린다
    const r = await upOne(kim, K1(), "prescription", (p) => {
      p.fields.patientName = { ...p.fields.patientName!, value: "김영지", raw: "김영지" };
      p.fields.rxNo = { ...p.fields.rxNo!, confidence: 20 };
    });
    const { text } = await docCard(r.doc);
    expect(text).toContain("서류의 이름이 ‘김영자’가 맞아요");
    expect(text).not.toContain("‘김영자’이 맞아요");
  });
});

// ───────────────────────── A09 사진 조각 · 판독 전 안내 ─────────────────────────

describe("A09 확인 칸 옆 사진 조각 (?crop=) · 판독 전 사진 안내", () => {
  it("읽은 그림에서 그 칸의 자리만 잘라 JPEG 로 — 모르는 칸 400, 자리를 모르는 칸 404", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = K1();
    const v = { id: visitIdOf("u_kim", c) };
    const img = renderDoc(buildDoc(v.id, "receipt")!);
    const prep = await preprocessForView(img);
    const p = perfect(buildDoc(v.id, "receipt")!);
    p.width = prep.width; p.height = prep.height;
    p.fields.hospitalName = { ...p.fields.hospitalName!, confidence: 41, bbox: { x0: 60, y0: 80, x1: 520, y1: 130 } };
    delete p.fields.chartNo;
    ocr.table.set(sha(img), p);
    const r = await uploadDoc(kim, img, "photo", { caseId: c.id });
    const get = (q: string) => docImageGet(new Request(`http://localhost/api/docs/${r.doc.id}/image?${q}`), { params: Promise.resolve({ id: r.doc.id }) });
    const ok = await get("crop=hospitalName");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/jpeg");
    const meta = await sharp(Buffer.from(await ok.arrayBuffer())).metadata();
    expect(meta.width).toBeGreaterThan(100);
    expect(meta.width! / meta.height!).toBeGreaterThan(2);
    expect((await get("crop=../etc")).status).toBe(400);
    expect((await get("crop=chartNo")).status).toBe(404);
  });

  it("어두운 사진을 표와 함께 올리면 판독 전에 진행표에 '사진이 어두워요' 안내가 실린다 (판독은 그대로 간다)", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = K1();
    const vid = visitIdOf("u_kim", c);
    const img = renderDoc(buildDoc(vid, "receipt")!);
    // 어두운 곳에서 급히 찍은 사진 흉내 (시연 3단계) — 대역은 이 사진의 지문으로 정답을 돌려준다
    const dark = await simulatePhoto(img, 3, 7);
    ocr.table.set(sha(dark), perfect(buildDoc(vid, "receipt")!));
    const ticket = "t-advice-0001";
    const out = await startUpload(kim, dark, "photo", { caseId: c.id, ticket, async: true });
    expect("queued" in out).toBe(true);
    let advice: string[] = [];
    for (let i = 0; i < 50 && !advice.length; i++) {
      await new Promise((res) => setTimeout(res, 50));
      advice = uploadProgress(kim, ticket)?.advice ?? [];
    }
    expect(advice.join(" ")).toMatch(/어두워요|흐려요|작게 찍혔어요/);
    if ("wait" in out) await out.wait();
    const html = renderToStaticMarkup(createElement(PhotoAdvice, { advice }));
    expect(textOf(html)).toContain("읽기 전에 사진을 먼저 봤어요");
    expect(textOf(html)).toContain("그래도 지금 사진으로 끝까지 읽어 볼게요");
    expect(renderToStaticMarkup(createElement(PhotoAdvice, { advice: [] }))).toBe("");
  });

  it("병원 앱 이미지(source app)·표 없는 올리기는 안내를 재지 않는다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = K1();
    const vid = visitIdOf("u_kim", c);
    const img = renderDoc(buildDoc(vid, "receipt")!);
    ocr.table.set(sha(img), perfect(buildDoc(vid, "receipt")!));
    const out = await startUpload(kim, img, "app", { caseId: c.id, ticket: "t-advice-0002", async: true });
    if ("wait" in out) await out.wait();
    expect(uploadProgress(kim, "t-advice-0002")?.advice).toEqual([]);
  });
});

// ───────────────────────── A09 조사 — 화면 글 수집 ─────────────────────────

const JOSA = /을\(를\)|이\(가\)|은\(는\)|과\(와\)|\(으\)로|으로\(로\)/;

describe("A09 조사는 받침에 맞게 — 화면 글 수집에서 '을(를)'·'이(가)'·'(으)로' 0", () => {
  it("판독 사유를 만드는 곳(ocr assessDoc)부터 받침에 맞는 조사", async () => {
    const { assessDoc } = await import("@/lib/ocr");
    findGaps(self("u_kim"));
    const m = buildDoc(visitIdOf("u_kim", K1()), "receipt")!;
    const p = perfect(m);
    p.fields.receiptNo = { value: null, confidence: 0, bbox: null, raw: null, origin: "ocr" };
    p.typeConfidence = 40;
    const a = assessDoc({ ...p, lines: [] });
    expect(a.issues.join(" ")).toContain("영수증번호를 읽지 못했어요");
    expect(a.issues.join(" ")).toContain("진료비 계산서·영수증으로 보이지만 확실하지 않아요");
    expect(a.issues.join(" ")).not.toMatch(JOSA);
  });

  it("다섯 어르신: 서류를 올리고 확인·청구한 뒤의 처음 화면·받을 돈·건 화면·올리기·청구 내역·청구 상세·보험사 접수 상세", async () => {
    findGaps(self("u_kim"));
    const kim = self("u_kim");
    // 사유가 생기는 서류들: 흐린 병원 이름(등록 이름 묻기), 이름 못 읽은 처방전, 사람이 고친 병원 이름(등록과 안 맞음), 번호를 못 읽은 영수증
    await upOne(kim, K1(), "receipt", blurName);
    await upOne(kim, K1(), "prescription", noName);
    const k3 = one("u_kim", "달구벌대학교병원", "2026-04-30");
    const fixed = await upOne(kim, k3, "receipt", (p) => { p.fields.hospitalName = { ...p.fields.hospitalName!, confidence: 30 }; });
    confirmDoc(sonOfKim(), fixed.doc.id, { hospitalName: "다른이름병원" });
    const others = casesOf("u_kim").filter((c) => c.open && c.route === "paper" && c.id !== K1().id && c.id !== k3.id);
    if (others[0]) await upOne(kim, others[0], "receipt", (p) => { p.fields.receiptNo = { value: null, confidence: 0, bbox: null, raw: null, origin: "ocr" }; });
    // 하나는 보내 둔다 (청구 내역·보험사 화면)
    const sendable = casesOf("u_kim").find((c) => c.nextAction === "send" && !c.waitMate);
    let receiptNo: string | null = null;
    if (sendable) {
      const d = draftClaim(kim, [sendable.id]);
      const s = await sendClaim(kim, d.id);
      receiptNo = s.sent ? s.receiptNo : null;
    }

    const bad: string[] = [];
    const look = (where: string, text: string) => {
      const m = new RegExp(`.{0,24}(${JOSA.source}).{0,8}`).exec(text);
      if (m) bad.push(`${where}: '${m[0]}'`);
    };
    for (const id of ["u_kim", "u_lee", "u_jung", "u_han", "u_parkms"]) {
      login(id);
      if (id !== "u_kim") findGaps(self(id));
      look(`${id} home`, (await page(Home() as Promise<React.ReactElement>)).text);
      look(`${id} gaps`, (await page(GapsPage({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>)).text);
      look(`${id} upload`, (await page(UploadPage() as Promise<React.ReactElement>)).text);
      look(`${id} claims`, (await page(ClaimsPage() as Promise<React.ReactElement>)).text);
      look(`${id} me`, (await myInfo()).text);
      for (const c of casesOf(id).filter((x) => x.open || x.docs.length > 0 || x.stage !== "skipped").slice(0, 40)) look(`${id} ${c.hospitalName} ${c.date}`, (await casePage(c.id)).text);
    }
    login("u_kim");
    for (const cl of claimsOf("u_kim")) {
      look(`claim ${cl.id}`, (await page(ClaimDetail({ params: Promise.resolve({ id: cl.id }) }) as Promise<React.ReactElement>)).text);
    }
    if (receiptNo) look("insurer", (await page(InsurerDetail({ params: Promise.resolve({ receiptNo }) }) as Promise<React.ReactElement>)).text);
    expect(bad).toEqual([]);
    // 사유가 있는 서류들이 실제로 화면에 그려졌다 (수집이 빈 화면만 본 것이 아님)
    const k1 = (await casePage(K1().id)).text;
    expect(k1).toContain("읽은 값을 확인할 서류 2장");
    expect(k1).toContain("혹시 ‘수성튼튼정형외과의원’인가요?");
    expect(k1).toContain("김영자 님 서류가 맞나요?");
    expect(k1).toContain("환자 이름을 읽지 못했어요");
    expect((await casePage(k3.id)).text).toContain("등록된 병원과 맞지 않아요");
    expect(receiptNo).not.toBeNull();
  }, 240_000);
});

// ───────────────────────── A18 내 정보 · 동의 거두기 ─────────────────────────

const req = (method: string, url: string, body?: unknown) => new Request(`http://localhost${url}`, {
  method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
});
const findByRoute = (body: unknown) => gapsPost(req("POST", "/api/gaps", body));
type Route = (r: Request) => Promise<Response>;
/** 본문 없는 경로(handler 의 둘째 인자를 쓰지 않음)도 실제처럼 Request 를 넘겨 부른다 */
const revoke = () => (consentDelete as unknown as Route)(req("DELETE", "/api/consent"));
const myInfo = () => page(MyInfo() as Promise<React.ReactElement>);
const clockAhead = (sec: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + sec * 1000);
};

describe("A18 내 정보 — 조회 동의한 날·범위·마지막으로 찾은 날, 동의 거두기", () => {
  it("처음 찾기(세 가지 동의) 뒤: 동의한 날·범위·마지막으로 찾은 날·'가입 권유·광고에 쓰지 않아요'·거두기 단추와 무엇이 지워지는지", async () => {
    expect(consentOf("u_kim")).toMatchObject({ given: false, at: null, revokedAt: null });
    expect((await findByRoute({ consents: ["card", "history", "s24"] })).status).toBe(200);
    const c = consentOf("u_kim");
    expect(c).toMatchObject({ given: true, scopes: ["card", "history", "s24"], revokedAt: null });
    expect(c.at).toBeTruthy();
    expect(c.lastFoundAt).toBeTruthy();
    const { text, html } = await myInfo();
    expect(text).toContain("내 조회 동의");
    expect(text).toContain("동의한 날");
    expect(text).toContain("마지막으로 찾은 날");
    for (const t of ["카드 결제내역 (병원·약국)", "보험금 청구·지급 이력", "실손24 진료내역 조회"]) expect(text).toContain(t);
    expect(text).toContain("보험 가입 권유·광고에는 쓰지 않아요");
    expect(text).toContain("조회 동의 거두기");
    expect(text).toContain("이미 보낸 청구는 보험사 기록이라 그대로 두고, 지급까지 진행돼요");
    expect(text).toContain("준비 중인 청구서");
    expect(text).toContain("다시 동의하면 처음부터 다시 찾아요");
    expect(text).toContain("모의 규칙");
    expect(html).toContain("조회 동의 거두기</button>");
    // 처음 화면에서 '내 정보'로 가는 길
    expect((await page(Home() as Promise<React.ReactElement>)).html).toContain('href="/me"');
    // API 로도 같은 내용
    const g = await (consentGet as unknown as Route)(req("GET", "/api/consent"));
    expect(((await g.json()) as { consent: { given: boolean } }).consent.given).toBe(true);
  });

  it("거두면: 보낸 청구는 남아 지급까지, 작성 중 청구서·찾은 건·올린 서류와 사진은 지움, 거둔 뒤 찾기 403, 가족에게 알림, 다시 동의하면 처음부터 찾기", async () => {
    const kim = self("u_kim");
    expect((await findByRoute({ consents: ["card", "history", "s24"] })).status).toBe(200);
    sonOfKim();
    // 보낸 청구 하나 (실손24 로 바로 보낼 수 있는 건)
    const sendable = casesOf("u_kim").find((c) => c.nextAction === "send" && !c.waitMate && c.route === "s24")!;
    teachVisit(visitIdOf("u_kim", sendable));
    const sent = draftClaim(kim, [sendable.id]);
    expect((await sendClaim(kim, sent.id)).sent).toBe(true);
    await flushJobs();
    // 작성 중 청구서 하나 · 올린 서류 하나
    const other = casesOf("u_kim").find((c) => c.nextAction === "send" && !c.waitMate && c.id !== sendable.id);
    const draft = other ? draftClaim(kim, [other.id]) : null;
    const up = await upOne(kim, K1(), "receipt");
    expect(up.doc.status).toBe("ok");

    const res = await revoke();
    expect(res.status).toBe(200);
    const out = (await res.json()) as { removed: { cases: number; drafts: number; docs: number }; keptClaims: number };
    expect(out.keptClaims).toBe(1);
    expect(out.removed.drafts).toBe(draft ? 1 : 0);
    expect(out.removed.docs).toBeGreaterThanOrEqual(1);
    // 남은 건은 보낸 청구에 담긴 건뿐 — 받을 돈(열린 건) 0
    const left = casesOf("u_kim");
    expect(left.map((c) => c.id)).toEqual([sendable.id]);
    expect(left.filter((c) => c.open)).toHaveLength(0);
    expect(claimsOf("u_kim").map((c) => c.id)).toEqual([sent.id]);
    // 올린 서류와 사진은 없다
    expect(() => docImage(kim, up.doc.id)).toThrow();
    // 거둔 뒤 다시 동의하지 않고 찾으면 403 (가족도 403)
    expect((await findByRoute({})).status).toBe(403);
    expect(consentOf("u_kim")).toMatchObject({ given: false, keptClaims: 1 });
    expect(consentOf("u_kim").revokedAt).toBeTruthy();
    // 가족에게 알림 (링크·전화번호·계좌번호 없는 글)
    const note = notificationsFor("u_park").find((n) => n.title === "김영자 님이 조회 동의를 거뒀어요");
    expect(note?.body).toContain("이미 보낸 청구는 그대로 지급까지 진행돼요");
    // 내 정보·처음 화면: 거둔 날, 남은 보낸 청구, 다시 동의
    const me = await myInfo();
    expect(me.text).toContain("조회 동의를 거뒀어요");
    expect(me.text).toContain("이미 보낸 청구 1건은 보험사 기록이라 그대로 두었고, 지급까지 진행돼요");
    expect(me.text).not.toContain("조회 동의 거두기");
    const home = await page(Home() as Promise<React.ReactElement>);
    expect(home.text).toContain("조회 동의를 거두셨어요");
    expect(home.text).toContain("놓친 보험금 찾기");
    // 보낸 청구는 거둔 뒤에도 지급까지 간다
    clockAhead(PAID_AFTER_SEC + 5);
    expect(claimsOf("u_kim").find((c) => c.id === sent.id)?.status).toBe("paid");
    vi.useRealTimers();
    // 다시 동의하면 처음부터 찾는다
    expect((await findByRoute({ consents: ["card", "history", "s24"] })).status).toBe(200);
    expect(consentOf("u_kim")).toMatchObject({ given: true, revokedAt: null });
    expect(casesOf("u_kim").filter((c) => c.open).length).toBeGreaterThan(3);
    expect(casesOf("u_kim").filter((c) => c.id === sendable.id)).toHaveLength(1);
  });

  it("보낸 청구가 없으면 거둔 뒤 건 0 · 가족은 거둘 수 없다(403) · 찾기 전에는 거둘 것이 없다(409)", async () => {
    expect((await revoke()).status).toBe(409);
    expect((await findByRoute({ consents: ["card", "history", "s24"] })).status).toBe(200);
    sonOfKim();
    login("u_park", "u_kim");
    expect((await revoke()).status).toBe(403);
    const fam = await myInfo();
    expect(fam.text).toContain("김영자 님의 조회 동의");
    expect(fam.text).toContain("조회 동의는 김영자 님 본인만 거둘 수 있어요");
    expect(fam.html).not.toContain("조회 동의 거두기</button>");
    login("u_kim");
    expect((await revoke()).status).toBe(200);
    expect(casesOf("u_kim")).toHaveLength(0);
    expect(getUser("u_kim")!.linked).toBe(0);
  });
});

// ───────────────────────── A15 가족 화면 맨 위 '가장 급한 일' ─────────────────────────

const familyPage = () => page(FamilyPage({ searchParams: Promise.resolve({}) }) as Promise<React.ReactElement>);

describe("A15 가족 화면 맨 위 — 가장 급한 일 · 보내기를 기다리는 청구서 · 받은 보험금", () => {
  it("최은서(딸, 준비까지) → 이순돌: 맨 위가 L1(서구중앙병원 2023-12-13, 16일 남음, 서류 3장) — 단추 하나가 그 건의 서류 올리기 자리로", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    login("u_choi");
    const { text } = await familyPage();
    const top = text.indexOf("가장 급한 일");
    expect(top).toBeGreaterThan(-1);
    expect(top).toBeLessThan(text.indexOf("내가 도와드리는 분"));
    expect(text).toContain("이순돌 님 — 서구중앙병원 2023년 12월 13일 진료");
    expect(text).toContain("2026년 12월 13일까지 · 16일 남았어요 · 서류 3장이 더 필요해요");
    expect(top).toBeLessThan(text.indexOf("부모님의 받을 돈을 함께 보고"));
    expect(text).toContain("청구 기한이 16일 남았어요");
    expect(text).toContain("서류 올리러 가기");
    expect(text).toContain("지금까지 받은 보험금: 아직 없어요");
    // 단추가 가는 곳: 그분 화면으로 들어가 그 건의 '서류 올리기'(#upload) — 가족 화면에서 사진 찍기까지 누름 2번
    const l1 = casesOf("u_lee").find((c) => c.open)!;
    expect(l1.hospitalName).toBe("서구중앙병원");
    expect(nextStepOf(l1, true).href).toBe(`/gaps/${l1.id}#upload`);
  });

  it("보내기를 기다리는 청구서와 받은 보험금이 맨 위 칸에 보인다", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const ready = casesOf("u_lee").filter((c) => c.nextAction === "send" && !c.waitMate && c.route === "s24");
    expect(ready.length).toBeGreaterThanOrEqual(1);
    // 함께 담길 같은 날 짝 건(약국)의 서류까지 대역이 알게 한다
    for (const c of casesOf("u_lee")) if (c.visitId) teachVisit(c.visitId);
    const first = draftClaim(lee, [ready[0].id]);
    await sendClaim(lee, first.id);
    await flushJobs();
    const choi: Ctx = { me: getUser("u_choi")!, subject: getUser("u_lee")!, delegation: activeDelegation("u_lee", "u_choi")!, canDraft: true, canSend: false };
    // 첫 청구서에 같은 날 짝 건이 함께 담겼을 수 있다 — 아직 열려 있는 건을 다시 고른다
    const next = casesOf("u_lee").find((c) => c.open && c.nextAction === "send" && !c.waitMate)!;
    draftClaim(choi, [next.id]);
    clockAhead(PAID_AFTER_SEC + 5);
    const paid = claimsOf("u_lee").find((c) => c.id === first.id)!;
    expect(paid.status).toBe("paid");
    login("u_choi");
    const { text } = await familyPage();
    expect(text).toContain("이순돌 님의 ‘보내기’를 기다리는 청구서 1개");
    expect(text).toContain("보내기는 이순돌 님 본인만 눌러요");
    expect(text).toContain(`지금까지 받은 보험금: ${paid.paidAmount!.toLocaleString("ko-KR")}원 (1건)`);
  });

  it("어림 근거는 출처마다 한 문장 — 한 값 어림과 범위 어림이 섞여도 같은 뜻을 두 번 말하지 않는다 (UX-1)", () => {
    const range = { source: "s24", text: "실손24 조회로 진료 종류는 알지만, 급여·비급여 나눔은 서류를 읽어야 알 수 있어 범위가 넓어요." };
    const single = { source: "s24", text: "실손24 조회로 진료 종류는 알지만, 급여·비급여 나눔은 서류를 읽어야 알 수 있어요. 보상하지 않는 항목이 있으면 줄 수 있어요." };
    const card = { source: "card", text: "카드 결제 금액만 알아서 범위가 넓어요. 진료 종류도 병원 이름으로 짐작했어요." };
    const note = roughTotalNote([
      { estimate: { exact: false, roughReason: "own_docs", basis: single }, route: "s24" },
      { estimate: { exact: false, roughReason: "own_docs", basis: range }, route: "s24" },
      { estimate: { exact: false, roughReason: "own_docs", basis: card }, route: "paper" },
    ], { stage: "draft", upTo: false })!;
    expect(note.split("실손24 조회로 진료 종류는 알지만").length - 1).toBe(1);
    expect(note).toContain(range.text);
    expect(note).not.toContain(single.text);
    expect(note).toContain(card.text);
    // 한 값 어림뿐이면 그 문장 하나
    const only = roughTotalNote([{ estimate: { exact: false, roughReason: "own_docs", basis: single }, route: "s24" }], { stage: "draft", upTo: false })!;
    expect(only).toContain(single.text);
  });
});

// ───────────────────────── A19 시연 정비 ─────────────────────────

describe("A19 시연 준비 · 병원 '시연 추천 묶음' · 보험사 '다음 단계로(시연)'", () => {
  it("입구 '시연 준비': 되돌린 뒤 이순돌·한옥분만 미리 찾은 상태 — 다른 사이트에서 온 요청은 403, 운영자 토큰·DEMO_CONSOLES 규칙은 되돌리기와 같다", async () => {
    findGaps(self("u_kim"));
    expect(textOf(renderToStaticMarkup(Entrance()))).toContain("▶ 시연 준비 — 되돌리고 이순돌·한옥분 미리 찾기");
    const cross = await preparePost(new Request("http://localhost/api/demo/prepare", { method: "POST", headers: { "sec-fetch-site": "cross-site" } }));
    expect(cross.status).toBe(403);
    const res = await preparePost(new Request("http://localhost/api/demo/prepare", { method: "POST" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { prepared: { name: string; open: number }[] };
    expect(body.prepared.map((p) => p.name)).toEqual(["이순돌", "한옥분"]);
    expect(getUser("u_lee")!.linked).toBe(1);
    expect(getUser("u_han")!.linked).toBe(1);
    expect(getUser("u_kim")!.linked).toBe(0);
    expect(casesOf("u_kim")).toHaveLength(0);
    expect(casesOf("u_lee").filter((c) => c.open).length).toBe(body.prepared[0].open);
    expect(consentOf("u_lee").given).toBe(true);
    expect(ruleFor("/api/demo/prepare")).toMatchObject({ console: true, operator: true });
  });

  it("병원 새 수납 등록: 정형외과 의원에 '시연 추천 묶음'(재진진찰료 + 무릎 X선 + 도수치료 30분, 카드)", async () => {
    const h = findHospitalByName("수성튼튼정형외과의원")!;
    const html = renderToStaticMarkup(await HospitalDesk({ params: Promise.resolve({ id: h.id }), searchParams: Promise.resolve({ tab: "new" }) }));
    expect(textOf(html)).toContain("시연 추천 묶음");
    expect(textOf(html)).toContain("재진진찰료 + 무릎 X선 + 도수치료 30분, 카드 결제");
    // 약국에는 없다
    const ph = findHospitalByName("내당약국")!;
    const html2 = renderToStaticMarkup(await HospitalDesk({ params: Promise.resolve({ id: ph.id }), searchParams: Promise.resolve({ tab: "new" }) }));
    expect(textOf(html2)).not.toContain("시연 추천 묶음");
  });

  it("보험사 접수 '다음 단계로(시연)': 접수 → 심사 중 → 지급 완료를 한 단계씩 — 실제 시간이 아니라고 밝히고, 지급 뒤에는 단추가 없다", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    for (const c of casesOf("u_lee")) if (c.visitId) teachVisit(c.visitId);
    const ready = casesOf("u_lee").find((c) => c.nextAction === "send" && !c.waitMate && c.route === "s24")!;
    const d = draftClaim(lee, [ready.id]);
    const s = await sendClaim(lee, d.id);
    if (!s.sent) throw new Error("보내지 못함");
    await flushJobs();
    expect(getClaim(s.receiptNo)!.status).toBe("received");
    const page1 = textOf(renderToStaticMarkup(await InsurerDetail({ params: Promise.resolve({ receiptNo: s.receiptNo }) })));
    expect(page1).toContain("다음 단계로(시연) — ‘심사 중’");
    expect(page1).toContain("실제 시간이 아니에요");
    const r1 = await advancePost(new Request("http://localhost/api/insurer/advance", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ receiptNo: s.receiptNo }),
    }));
    expect(r1.status).toBe(200);
    expect(getClaim(s.receiptNo)!.status).toBe("reviewing");
    expect(advanceDemo(s.receiptNo).status).toBe("paid");
    expect(claimsOf("u_lee").find((c) => c.id === d.id)?.status).toBe("paid");
    expect(() => advanceDemo(s.receiptNo)).toThrow(/이미 지급/);
    const page2 = textOf(renderToStaticMarkup(await InsurerDetail({ params: Promise.resolve({ receiptNo: s.receiptNo }) })));
    expect(page2).not.toContain("다음 단계로(시연)");
    expect((await advancePost(new Request("http://localhost/api/insurer/advance", { method: "POST", body: "{}" }))).status).toBe(400);
  });
});
