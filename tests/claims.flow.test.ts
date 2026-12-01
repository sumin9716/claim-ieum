/**
 * 청구이음 통합 테스트 — 실제 OCR(Tesseract)로 가상 서류를 읽으며 처음부터 끝까지 돌려 본다.
 *   서류 올리기(종이 사진 → 새 건 → 금액 확정) · 거부되는 서류 · 사람이 고치기
 *   청구서(가족 작성 → 본인 전송 → 접수 뒤 서류 검토) · 병원이 응답하지 않을 때 · 보상 제외와 특약
 * 서류 한 장을 읽는 데 2~4초가 걸려, 대표 흐름에만 OCR 을 쓴다(모두 20장 안팎).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MissingDocsError, casesOf, caseView, claimView, claimsOf, confirmDoc, demoPhoto, demoPhotoOfVisit, demoUnlistedPhotos, discardDraft, docDetail,
  docImage, draftClaim, fetchFromHospitalApp, findGaps, flushJobs, sendClaim, summaryFor, uploadDoc, type CaseView,
} from "@/lib/claims";
import { AppError, activeDelegation, getUser, notificationsFor, type Ctx } from "@/lib/core";
import { all, resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc, findHospitalByName, getVisit, setOnline, visitsOfPatient } from "@/lib/hospital";
import { claimsOf as insurerClaimsOf, getClaim as insurerClaim, getReview } from "@/lib/insurer";
import { claimHistory } from "@/lib/mydata";
import { terminateOcr } from "@/lib/ocr";
import { getTransmission, listTransmissions, transmissionDocs } from "@/lib/silson24";
import { patientTotal } from "@/lib/types";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const family = (seniorId: string, delegateId: string): Ctx => {
  const d = activeDelegation(seniorId, delegateId)!;
  return { me: getUser(delegateId)!, subject: getUser(seniorId)!, delegation: d, canDraft: d.scope === "claim", canSend: false };
};
const at = (userId: string, hospital: string, date: string): CaseView => {
  const c = casesOf(userId).find((x) => x.hospitalName === hospital && x.date === date);
  if (!c) throw new Error(`건이 없다: ${hospital} ${date}`);
  return c;
};
const errorOf = async (fn: () => unknown): Promise<AppError> => {
  try {
    await fn();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("AppError 가 나지 않았다");
};
const audits = (action: string) => all<{ actorId: string; detail: string }>("SELECT actorId, detail FROM audit WHERE action = ? ORDER BY id", action);

beforeEach(() => resetDemo());
afterEach(async () => {
  vi.useRealTimers();
  // 다음 테스트가 시연 데이터를 처음으로 돌리기 전에, 남은 서류 검토 작업을 끝낸다
  await flushJobs();
});
afterAll(() => terminateOcr());

describe("서류 올리기 — K5: 현금으로 낸 미연계 안과 (카드에도 조회에도 없는 진료)", () => {
  it("종이 영수증 사진을 올리면 새 건이 생기고, 세부내역서까지 읽으면 금액이 병원 기록과 같게 확정된다. 그대로 청구까지 간다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const before = casesOf("u_kim").length;
    const [k5] = demoUnlistedPhotos(kim);
    const visit = getVisit(k5.visitId)!;
    expect(visit.paidBy).toBe("cash");

    // ① 간이 영수증 사진 (휴대전화로 찍은 사진 흉내, 1단계)
    const r1 = await demoPhotoOfVisit(kim, k5.visitId, "simple_receipt", 1);
    expect(r1.doc).toMatchObject({ status: "ok", issues: [], source: "photo", docType: "simple_receipt", uploadedBy: "u_kim", mime: "image/jpeg" });
    expect(r1.createdCase).toBe(true);
    expect(r1.message).toContain("새로 찾았어요");
    const made = r1.case!;
    expect(made).toMatchObject({
      foundBy: "upload", route: "paper", blocked: "NOT_LINKED", visitId: null, hospitalName: "수성맑은빛안과의원", hospitalType: "clinic",
      date: visit.date, endDate: visit.endDate, kind: "outpatient",
      // 영수증에서 읽은 금액이 병원 기록과 같다
      coveredSelf: visit.coveredSelf, fullSelf: visit.fullSelf, noncovered: visit.noncovered, paid: patientTotal(visit),
    });
    expect(casesOf("u_kim")).toHaveLength(before + 1);
    // 비급여가 있어 세부내역서를 읽기 전에는 금액을 확정하지 않는다
    expect(made).toMatchObject({ stage: "found", confirmed: false, nextAction: "need_docs" });
    expect(made.estimate.exact).toBe(false);
    expect(made.missing.map((m) => m.id)).toEqual(["detail", "kcd"]);

    // ② 세부산정내역 → 금액 확정
    const r2 = await demoPhotoOfVisit(kim, k5.visitId, "detail", 1);
    expect(r2.doc.status).toBe("ok");
    expect(r2.createdCase).toBe(false);
    expect(r2.case).toMatchObject({ id: made.id, stage: "ready", confirmed: true, excluded: 0, manual: 0, injection: 0, mri: 0 });
    // 2세대 초기 계약: 낸 돈 68,400 − 의원 통원 공제 10,000
    expect(r2.case!.estimate).toMatchObject({ amount: patientTotal(visit) - 10000, exact: true });
    expect(r2.case!.estimate.low).toBe(r2.case!.estimate.high);
    expect(r2.case!.missing.map((m) => m.id)).toEqual(["kcd"]);

    // 서류가 모자라면 청구서를 만들 수 없다 (어떤 서류가 모자란지 알려 준다)
    const short = await errorOf(() => draftClaim(kim, [made.id]));
    expect(short).toBeInstanceOf(MissingDocsError);
    expect(short.status).toBe(409);
    expect((short as MissingDocsError).missing).toEqual([expect.objectContaining({ caseId: made.id, docs: [expect.objectContaining({ id: "kcd" })] })]);

    // ③ 통원확인서 (3만원을 넘는 통원: 질병분류기호가 적힌 서류)
    const r3 = await demoPhotoOfVisit(kim, k5.visitId, "visit_cert", 1);
    expect(r3.doc.status).toBe("ok");
    expect(r3.case).toMatchObject({ kcd: visit.kcd, nextAction: "send", missing: [] });
    expect(r3.case!.docs.map((d) => [d.docType, d.status, d.source])).toEqual([
      ["simple_receipt", "ok", "photo"], ["detail", "ok", "photo"], ["visit_cert", "ok", "photo"],
    ]);
    expect(demoUnlistedPhotos(kim)).toEqual([]);

    // 읽은 자리(bbox)는 남기고 줄 글자는 보관하지 않는다. 원본 이미지는 그대로 돌려준다
    const d = docDetail(kim, r1.doc.id);
    expect(d.parsed!.fields.patientTotal).toMatchObject({ value: patientTotal(visit) });
    expect(d.parsed!.fields.patientTotal!.bbox).toMatchObject({ x0: expect.any(Number), y1: expect.any(Number) });
    expect(d.parsed).not.toHaveProperty("lines");
    expect(d.parsed!.checks.find((c) => c.id === "identity")).toMatchObject({ ok: true });
    const img = docImage(kim, r1.doc.id);
    expect(img.mime).toBe("image/jpeg");
    expect(img.image.subarray(0, 2).toString("hex")).toBe("ffd8");

    // ④ 같은 사진을 또 올리면 읽지도 않고 거부, 같은 영수증을 다시 찍어 올려도 거부
    const same = await demoPhotoOfVisit(kim, k5.visitId, "simple_receipt", 1);
    expect(same.doc.status).toBe("rejected");
    expect(same.doc.issues[0]).toContain("이미 올린 서류예요");
    expect(same.case).toBeNull();
    const retake = await demoPhotoOfVisit(kim, k5.visitId, "simple_receipt", 2);
    expect(retake.doc.status).toBe("rejected");
    expect(retake.doc.issues[0]).toContain("이미 올린 서류예요");
    expect(casesOf("u_kim")).toHaveLength(before + 1);
    expect(caseView(kim, made.id)).toMatchObject({ stage: "ready", confirmed: true });

    // 다시 찾아도 이 건이 또 생기지 않는다
    expect(findGaps(kim)).toMatchObject({ created: 0 });
    expect(audits("doc.upload")).toHaveLength(5);

    // ⑤ 올린 서류만으로 청구: 실손24 전송 없이 바로 접수되고, 금액은 이미 확정이다
    const draft = draftClaim(kim, [made.id]);
    expect(draft).toMatchObject({ state: "draft", estAmount: 58400, estLow: 58400, estHigh: 58400, estExact: true, paperCases: 1, s24Cases: 0, draftedByOther: false });
    const sent = await sendClaim(kim, draft.id);
    if (!sent.sent) throw new Error(sent.reason);
    expect(sent).toMatchObject({ transmissionNo: null, docsToRead: 0 });
    expect(sent.receiptNo).toMatch(/^EP-20261127-\d{5}$/);
    expect(sent.claim.review).toMatchObject({ state: "done", total: 0 });
    expect(sent.claim.review.result).toMatchObject({ payable: 58400 });
    const received = insurerClaim(sent.receiptNo)!;
    expect(received).toMatchObject({ userId: "u_kim", estAmount: 58400, transmissionNo: null, draftedByName: null, account: getUser("u_kim")!.account });
    expect(received.docs.map((x) => [x.docType, x.source])).toEqual([["simple_receipt", "photo"], ["detail", "photo"], ["visit_cert", "photo"]]);
    expect(received.docs[0].sha256).toBe(d.sha256);
    expect(caseView(kim, made.id)).toMatchObject({ stage: "claimed", nextAction: "none", claimId: draft.id });
    expect(claimHistory(getUser("u_kim")!).find((h) => h.hospitalName === "수성맑은빛안과의원")).toMatchObject({ date: visit.date, channel: "청구이음(서류 사진)" });
    expect(listTransmissions(50, "u_kim")).toEqual([]);
  }, 120_000);
});

describe("서류 올리기 — 쓸 수 없는 서류와 사람이 고치기", () => {
  it("남의 서류 · 카드 전표 · 이미지가 아닌 파일은 받지 않는다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const before = casesOf("u_kim").length;

    // 이순돌의 영수증을 김영자가 올린다
    const lee = getUser("u_lee")!;
    const theirs = visitsOfPatient(lee).find((v) => v.kind === "outpatient" && v.date === "2025-07-10")!;
    const png = renderDoc(buildDoc(theirs.id, "receipt")!);
    const r = await uploadDoc(kim, png, "app");
    expect(r.doc.status).toBe("rejected");
    expect(r.doc.issues).toEqual([expect.stringContaining("다른 분의 서류예요")]);
    expect(r.doc.issues[0]).toContain("이순돌");
    expect(r.case).toBeNull();
    expect(r.createdCase).toBe(false);
    expect(casesOf("u_kim")).toHaveLength(before);
    expect(casesOf("u_lee")).toEqual([]);

    // 카드 전표: 무엇이 필요한지 알려 주며 거부한다. 고른 건의 화면에서 사유를 볼 수 있다
    const k1 = at("u_kim", "수성튼튼정형외과의원", "2024-01-12");
    const slip = await demoPhoto(kim, k1.id, "card_slip", 1);
    expect(slip.doc).toMatchObject({ status: "rejected", docType: "card_slip" });
    expect(slip.doc.issues[0]).toContain("카드 전표로는 청구할 수 없어요");
    expect(slip.doc.issues[0]).toContain("진료비 영수증이 필요해요");
    expect(slip.message).toContain("카드 전표");
    const after = caseView(kim, k1.id);
    expect(after).toMatchObject({ stage: "found", coveredSelf: null, nextAction: "need_docs" });
    expect(after.docs).toEqual([expect.objectContaining({ id: slip.doc.id, status: "rejected" })]);

    expect((await errorOf(() => uploadDoc(kim, Buffer.from("이것은 사진이 아니다"), "photo"))).status).toBe(400);
    expect((await errorOf(() => uploadDoc(kim, Buffer.alloc(0), "photo"))).status).toBe(400);
    expect((await errorOf(() => uploadDoc(kim, png, "fax" as never))).status).toBe(400);
  }, 60_000);

  it("읽지 못한 항목이 있는 서류는 '확인 필요'가 되고, 사람이 확인하면(confirmDoc) 통과한다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const k1 = at("u_kim", "수성튼튼정형외과의원", "2024-01-12");
    // 어두운 곳에서 급히 찍은 처방전(3단계): 환자 이름 칸을 읽지 못한다
    const r = await demoPhoto(kim, k1.id, "prescription", 3);
    expect(r.doc.status).toBe("review");
    expect(r.doc.reviewFields).toContain("patientName");
    expect(r.doc.issues.join(" ")).toContain("환자 이름");
    expect(r.case).toMatchObject({ id: k1.id, stage: "review", nextAction: "review", kcd: null });
    expect(summaryFor("u_kim")!.review).toBe(1);
    // 확인이 끝나지 않은 건으로는 청구서를 만들 수 없다
    expect((await errorOf(() => draftClaim(kim, [k1.id]))).status).toBe(409);

    const fixed = confirmDoc(kim, r.doc.id, { patientName: "김영자" });
    expect(fixed.doc).toMatchObject({ status: "ok", issues: [], reviewFields: [] });
    expect(docDetail(kim, r.doc.id).parsed!.fields.patientName).toMatchObject({ value: "김영자", origin: "user" });
    // 처방전에서 질병분류기호를 얻었다. 영수증은 아직 없으니 다시 '찾음' 단계다
    expect(fixed.case).toMatchObject({ id: k1.id, stage: "found", kcd: "M17.9", nextAction: "need_docs" });
    expect(fixed.case!.missing.map((m) => m.id)).toEqual(["receipt"]);
    expect(audits("doc.confirm")).toEqual([expect.objectContaining({ actorId: "u_kim", detail: expect.stringContaining('"patientName":[null,"김영자"]') })]);
  }, 60_000);
});

describe("청구서 — 가족이 작성하고 본인이 보낸다", () => {
  it("딸이 작성 → 본인 알림 → 딸의 보내기는 403 → 본인이 보내면 전송·접수 → 접수 뒤 서류를 읽어 금액 확정", async () => {
    const choi = family("u_lee", "u_choi");
    const lee = self("u_lee");
    findGaps(choi);
    // 당뇨 정기 진료와 같은 날 약국 조제 — 둘 다 실손24 로 바로 보낼 수 있다
    const out = at("u_lee", "내당내과의원", "2026-08-22");
    const fill = at("u_lee", "내당약국", "2026-08-22");
    expect(out).toMatchObject({ route: "s24", nextAction: "send", paid: 32300 });
    expect(fill).toMatchObject({ route: "s24", nextAction: "send", paid: 20400, groupKey: out.groupKey });

    // ── 딸이 청구서를 작성한다 ──
    const draft = draftClaim(choi, [out.id, fill.id]);
    expect(draft).toMatchObject({
      state: "draft", userId: "u_lee", draftedBy: "u_choi", draftedByName: "최은서", draftedByOther: true, waitingForOwner: true,
      statusLabel: "본인 보내기 대기", status: null, sentBy: null, receiptNo: null, transmissionNo: null,
      account: getUser("u_lee")!.account, policyId: "p_lee", s24Cases: 2, paperCases: 0, estExact: false,
    });
    // 서류를 읽기 전이라 범위다
    expect(draft.estLow).toBe(out.estimate.low + fill.estimate.low);
    expect(draft.estHigh).toBe(out.estimate.high + fill.estimate.high);
    expect(draft.estLow).toBeLessThan(draft.estHigh);
    expect(draft.estAmount).toBe(draft.estLow);
    expect(caseView(lee, out.id)).toMatchObject({ stage: "drafted", claimId: draft.id, nextAction: "send" });
    expect(summaryFor("u_lee")!.drafts).toBe(1);
    const told = notificationsFor("u_lee").filter((n) => n.kind === "claim");
    expect(told).toHaveLength(1);
    expect(told[0].title).toBe("최은서 님이 청구서를 준비했어요");
    expect(told[0].body).toContain("확인하고 보내기만 누르시면 돼요");
    // 같은 건을 다른 청구서에 또 담지 않는다 — (6차 A12) 전에는 409 였다. 같은 사람의 작성 중 청구서와 겹치면 새로 만들지 않고 그 청구서를
    // 고른 대로 고쳐 돌려준다(FINAL-PLAN 5절 계약). (6차 검증 ADV-04) 다만 다른 사람(여기서는 딸)이 만든 청구서는 '다시 고르기'로 조용히
    // 고치지 않는다 — 409 와 conflictClaimId 로 그 청구서를 알려 준다(바꾸려면 그 청구서를 열어 '이 진료 빼기'·지우기). 전에는 본인이 이 단계에서
    // 딸의 청구서를 고쳤다(revised true, 작성한 사람은 딸 그대로) — 가족이 본인의 청구서를 같은 길로 바꾸면 본인이 본 것과 다른 청구가 나갔다
    const again = await errorOf(() => draftClaim(lee, [out.id]));
    expect(again.status).toBe(409);
    expect(again.extra?.conflictClaimId).toBe(draft.id);
    expect(claimView(lee, draft.id).cases.map((x) => x.id).sort()).toEqual([out.id, fill.id].sort());
    expect(summaryFor("u_lee")!.drafts).toBe(1);

    // ── 딸은 보낼 수 없다 ──
    const denied = await errorOf(() => sendClaim(choi, draft.id));
    expect(denied.status).toBe(403);
    expect(denied.message).toContain("마지막 보내기는 본인만 할 수 있어요");
    expect(claimView(lee, draft.id).state).toBe("draft");
    expect(listTransmissions(50, "u_lee")).toEqual([]);
    expect(insurerClaimsOf("u_lee")).toEqual([]);

    // ── 본인이 보낸다 ──
    const sent = await sendClaim(lee, draft.id);
    if (!sent.sent) throw new Error(sent.reason);
    expect(sent.transmissionNo).toMatch(/^S24-20261127-\d{5}$/);
    expect(sent.receiptNo).toMatch(/^EP-20261127-\d{5}$/);
    // 의원: 영수증·세부내역·처방전 / 약국: 약제비 영수증
    expect(sent.docsToRead).toBe(4);
    expect(sent.claim).toMatchObject({ state: "sent", sentBy: "u_lee", sentByName: "이순돌", status: "received", statusLabel: "접수", waitingForOwner: false });
    expect(sent.claim.review).toMatchObject({ total: 4, result: null });
    expect(["queued", "running"]).toContain(sent.claim.review.state);

    // 실손24 전송 이력: 본인이 전송했고, 작성은 딸이 했다. 봉투의 지문이 접수 건의 서류 목록과 같다
    const tx = getTransmission(sent.transmissionNo!)!;
    expect(tx).toMatchObject({ status: "sent", requesterName: "이순돌", draftedByName: "최은서", patientId: "u_lee" });
    expect(tx.items.map((i) => i.visitId).sort()).toEqual([out.visitId, fill.visitId].sort());
    const received = insurerClaim(sent.receiptNo)!;
    expect(received).toMatchObject({
      claimId: draft.id, userId: "u_lee", insuredName: "이순돌", policyId: "p_lee", draftedByName: "최은서", transmissionNo: sent.transmissionNo,
      // 보험금은 누가 작성했든 본인 계좌로만
      account: getUser("u_lee")!.account,
    });
    expect(received.cases).toHaveLength(2);
    expect(received.docs.every((d) => d.source === "s24")).toBe(true);
    expect(received.docs.map((d) => d.sha256).sort()).toEqual(transmissionDocs(sent.transmissionNo!).map((d) => d.sha256).sort());

    // 건은 '청구함'이 되고 이력에 쌓인다. 딸에게는 본인이 보냈다는 알림이 간다
    expect(caseView(lee, out.id)).toMatchObject({ stage: "claimed", nextAction: "none" });
    const history = claimHistory(getUser("u_lee")!).filter((h) => h.date === "2026-08-22");
    expect(history.map((h) => h.hospitalName).sort()).toEqual(["내당내과의원", "내당약국"]);
    expect(history.every((h) => h.channel === "청구이음(실손24 전송)")).toBe(true);
    expect(notificationsFor("u_choi").some((n) => n.title === "이순돌 님이 청구서를 보냈어요" && n.body.includes(sent.receiptNo))).toBe(true);
    expect(summaryFor("u_lee")!.drafts).toBe(0);

    // ── 접수 뒤: 받은 서류를 백그라운드에서 읽는다 (화면은 진행 상황만 본다) ──
    const during = claimsOf("u_lee")[0];
    expect(during.review.done).toBeLessThanOrEqual(4);
    await flushJobs();
    const after = claimsOf("u_lee")[0];
    expect(after.review).toMatchObject({ state: "done", total: 4, done: 4, error: null });
    // 노후실손: 외래 32,300 + 약값 20,400 을 통원 1회로 묶어 3만원을 먼저 빼고, 남은 급여 22,700 의 80%
    expect(after).toMatchObject({ estAmount: 18160, estLow: 18160, estHigh: 18160, estExact: true });
    expect(after.estAmount).toBeGreaterThanOrEqual(draft.estLow);
    expect(after.estAmount).toBeLessThanOrEqual(draft.estHigh);
    const review = after.review.result!;
    expect(review.payable).toBe(18160);
    expect(review.lines.at(-1)).toEqual({ label: "지급 예정액 합계", amount: 18160 });
    expect(review.docs.map((d) => d.docType).sort()).toEqual(["detail", "pharmacy_receipt", "prescription", "simple_receipt"]);
    expect(review.docs.every((d) => d.status === "ok")).toBe(true);
    expect(getReview(sent.receiptNo)).toEqual(review);
    expect(after.cases.map((c) => c.estimate.amount).reduce((a, b) => a + b, 0)).toBe(18160);

    // 건에 서류에서 읽은 값이 들어갔다 (병원 기록과 같다)
    const visit = getVisit(out.visitId!)!;
    const read = caseView(lee, out.id);
    // (이 처방전의 질병분류기호 E11.9 는 판독 엔진이 읽지 못해 null 로 남는다 — 틀린 값을 넣지는 않는다)
    expect(read).toMatchObject({
      stage: "claimed", confirmed: true, coveredSelf: visit.coveredSelf, fullSelf: visit.fullSelf, noncovered: visit.noncovered,
    });
    expect([visit.kcd, null]).toContain(read.kcd);
    // 약국 건과는 여전히 한 묶음이다 (같은 날의 외래와 조제)
    expect(caseView(lee, fill.id).groupKey).toBe(read.groupKey);
    expect(read.estimate.exact).toBe(true);
    expect(read.docs.map((d) => [d.docType, d.source, d.status, d.readState]).sort()).toEqual([
      ["detail", "s24", "ok", "done"], ["prescription", "s24", "ok", "done"], ["simple_receipt", "s24", "ok", "done"],
    ]);
    for (const who of ["u_lee", "u_choi"]) {
      const n = notificationsFor(who).find((x) => x.kind === "ocr")!;
      expect(n.title, who).toContain("서류 4장을 읽었어요");
      expect(n.body, who).toContain("18,160원");
    }

    // ── 다시 찾아도 이 진료는 청구한 것으로 남는다 ──
    const count = casesOf("u_lee").length;
    expect(findGaps(lee)).toMatchObject({ created: 0 });
    expect(casesOf("u_lee")).toHaveLength(count);
    expect(caseView(lee, out.id).stage).toBe("claimed");
    expect(caseView(lee, fill.id).stage).toBe("claimed");

    // ── 보내기를 두 번 눌러도 한 번만 접수된다. 보낸 청구서는 지울 수 없다 ──
    const twice = await sendClaim(lee, draft.id);
    expect(twice).toMatchObject({ sent: true, receiptNo: sent.receiptNo });
    expect(insurerClaimsOf("u_lee")).toHaveLength(1);
    expect(listTransmissions(50, "u_lee")).toHaveLength(1);
    expect((await errorOf(() => discardDraft(lee, draft.id))).status).toBe(409);

    // ── 지급 완료가 되면 한 번만 알린다 ──
    expect(notificationsFor("u_lee").filter((n) => n.kind === "paid")).toHaveLength(0);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.now() + 61_000));
    const paid = claimsOf("u_lee")[0];
    expect(paid).toMatchObject({ status: "paid", statusLabel: "지급 완료", paidAmount: 18160, paidNotified: 1 });
    claimsOf("u_lee");
    const notes = notificationsFor("u_lee").filter((n) => n.kind === "paid");
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe("보험금 18,160원이 들어왔어요");
    expect(notificationsFor("u_choi").filter((n) => n.kind === "paid")).toHaveLength(1);
  }, 120_000);
});

describe("청구서 — 서류가 모자란 입원 건, 병원이 응답하지 않을 때", () => {
  it("입원 건은 입·퇴원확인서가 없으면 409 와 모자란 서류 목록을 돌려주고, 올리면 만들 수 있다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const k3 = casesOf("u_kim").find((c) => c.kind === "inpatient")!;
    const err = await errorOf(() => draftClaim(kim, [k3.id]));
    expect(err).toBeInstanceOf(MissingDocsError);
    expect(err.status).toBe(409);
    expect(err.message).toContain("입·퇴원확인서");
    expect((err as MissingDocsError).missing).toEqual([{
      caseId: k3.id, hospitalName: "달구벌대학교병원", date: "2026-04-30", kind: "inpatient",
      docs: [expect.objectContaining({ id: "admission", label: "입·퇴원확인서", paperOnly: true })],
    }]);
    expect(caseView(kim, k3.id).stage).toBe("found");
    expect(claimsOf("u_kim")).toEqual([]);
    // 여러 건을 고르면 하나라도 모자랄 때 아무것도 만들지 않는다
    const ok = casesOf("u_kim").find((c) => c.nextAction === "send")!;
    expect((await errorOf(() => draftClaim(kim, [ok.id, k3.id]))).status).toBe(409);
    expect(caseView(kim, ok.id).stage).toBe("found");
    // 서류를 올리지 않은 종이 경로 건, 청구 대상이 아닌 건, 빈 목록
    const k1 = at("u_kim", "수성튼튼정형외과의원", "2024-01-12");
    expect((await errorOf(() => draftClaim(kim, [k1.id]))).status).toBe(409);
    const skipped = casesOf("u_kim").find((c) => c.stage === "skipped")!;
    expect((await errorOf(() => draftClaim(kim, [skipped.id]))).status).toBe(409);
    expect((await errorOf(() => draftClaim(kim, []))).status).toBe(400);

    // 병원 앱에서 입·퇴원확인서를 받아 붙이면(실손24 로는 오지 않는 서류) 청구서를 만들 수 있다
    const cert = await fetchFromHospitalApp(kim, k3.id, "admission_cert");
    expect(cert.doc).toMatchObject({ status: "ok", docType: "admission_cert", source: "app" });
    expect(cert.case).toMatchObject({ id: k3.id, stage: "found", route: "s24", nextAction: "send", missing: [], kcd: "H25.9" });
    const draft = draftClaim(kim, [k3.id]);
    expect(draft).toMatchObject({ state: "draft", s24Cases: 1, estExact: false });
    // 지우면 건은 청구서를 만들기 전으로 돌아간다 (올린 서류는 그대로)
    expect(discardDraft(kim, draft.id)).toEqual({ ok: true });
    expect(caseView(kim, k3.id)).toMatchObject({ stage: "found", claimId: null, nextAction: "send" });
    expect(claimsOf("u_kim")).toEqual([]);
  }, 60_000);

  it("전송할 때 병원이 응답하지 않으면 아무것도 접수하지 않고, 사유를 알려 주며 청구서는 그대로 둔다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = at("u_kim", "범어든든내과의원", "2026-05-15");
    const draft = draftClaim(kim, [c.id]);
    const clinic = findHospitalByName("범어든든내과의원")!;
    setOnline(clinic.id, false);

    const r = await sendClaim(kim, draft.id);
    expect(r.sent).toBe(false);
    if (r.sent) return;
    expect(r.failureCode).toBe("HOSPITAL_OFFLINE");
    expect(r.reason).toContain("범어든든내과의원");
    expect(r.reason).toContain("응답하지 않아요");
    expect(r.reason).toContain("다시 보내 주세요");
    expect(r.blocked).toEqual([expect.objectContaining({ caseId: c.id, reason: "HOSPITAL_OFFLINE", hospitalName: "범어든든내과의원" })]);
    expect(r.claim).toMatchObject({ state: "draft", receiptNo: null, transmissionNo: null, waitingForOwner: true });
    expect(r.claim.lastError).toBe(r.reason);
    expect(insurerClaimsOf("u_kim")).toEqual([]);
    expect(caseView(kim, c.id)).toMatchObject({ stage: "drafted", s24Now: null });
    expect(claimHistory(getUser("u_kim")!).some((h) => h.channel.startsWith("청구이음"))).toBe(false);
    // 실패한 시도도 실손24 전송 이력에는 남는다
    expect(listTransmissions(50, "u_kim")).toEqual([expect.objectContaining({ status: "failed", failure: "HOSPITAL_OFFLINE" })]);

    // 병원이 다시 응답하면 같은 청구서를 그대로 보낼 수 있다
    setOnline(clinic.id, true);
    const again = await sendClaim(kim, draft.id);
    if (!again.sent) throw new Error(again.reason);
    expect(again.claim).toMatchObject({ state: "sent", lastError: null });
    expect(again.docsToRead).toBe(3);
    await flushJobs();
    const done = claimsOf("u_kim")[0];
    expect(done.review).toMatchObject({ state: "done", done: 3, total: 3 });
    // 낸 돈 10,300 − 의원 통원 공제 10,000
    expect(done).toMatchObject({ estAmount: 300, estExact: true });
  }, 60_000);
});

describe("보상 제외와 특약 — 정만복 (3세대, 특약은 도수·MRI 만)", () => {
  it("비급여 주사는 서류를 읽은 뒤 rider_missing, 영양주사는 excluded_item, 도수치료는 특약으로 보상", async () => {
    const jung = self("u_jung");
    findGaps(jung);

    // 비급여 주사(특약 미가입): 낸 돈만 알 때는 청구 대상으로 보이지만, 세부내역을 읽으면 받을 돈이 없다
    const inj = at("u_jung", "수성튼튼정형외과의원", "2026-08-29");
    expect(inj).toMatchObject({ stage: "found", open: true });
    expect(inj.estimate.high).toBeGreaterThan(0);
    await fetchFromHospitalApp(jung, inj.id, "receipt");
    const injDone = (await fetchFromHospitalApp(jung, inj.id, "detail")).case!;
    expect(injDone).toMatchObject({ stage: "skipped", skipReason: "rider_missing", injection: 90000, excluded: 0, confirmed: true, open: false, nextAction: "none" });
    expect(injDone.estimate).toMatchObject({ amount: 0, exact: true });
    expect(injDone.estimate.lines.some((l) => l.label.includes("특약 미가입") && l.amount === -90000)).toBe(true);
    expect(injDone.explain).toContain("특약");
    expect((await errorOf(() => draftClaim(jung, [inj.id]))).status).toBe(409);

    // 영양주사: 병원 앱이 없는 의원 → 종이를 찍은 사진으로
    const nut = at("u_jung", "범어든든내과의원", "2026-08-22");
    expect((await errorOf(() => fetchFromHospitalApp(jung, nut.id, "simple_receipt"))).status).toBe(400);
    await demoPhoto(jung, nut.id, "simple_receipt", 1);
    const nutDone = (await demoPhoto(jung, nut.id, "detail", 1)).case!;
    expect(nutDone).toMatchObject({ stage: "skipped", skipReason: "excluded_item", excluded: 60000, injection: 0, confirmed: true });
    expect(nutDone.excludedWhy).toEqual([expect.objectContaining({ tag: "nutrition", amount: 60000 })]);
    expect(nutDone.explain).toContain("영양제");
    expect(nutDone.estimate.amount).toBe(0);

    // 도수치료(특약 가입): 90,000 − max(2만원, 30%) = 63,000. 급여 1,900원은 공제 미만
    const man = at("u_jung", "수성튼튼정형외과의원", "2026-06-20");
    await fetchFromHospitalApp(jung, man.id, "receipt");
    const manDone = (await fetchFromHospitalApp(jung, man.id, "detail")).case!;
    expect(manDone).toMatchObject({ stage: "ready", manual: 90000, excluded: 0, confirmed: true, nextAction: "send" });
    expect(manDone.estimate).toMatchObject({ amount: 63000, exact: true });

    // 요약에서도 빠진다
    const s = summaryFor("u_jung")!;
    expect(casesOf("u_jung").filter((c) => c.open).some((c) => c.id === inj.id || c.id === nut.id)).toBe(false);
    expect(s.open).toBe(casesOf("u_jung").filter((c) => c.open).length);
  }, 120_000);
});
