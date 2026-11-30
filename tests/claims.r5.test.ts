/**
 * 청구이음 — v3 5차(최종) 검토 회귀 테스트 (LOGIC5).
 *   K1   청구서의 예상액은 그 청구서에 담긴 건만으로 계산한다 (짝 건 없이 보내면 공제를 따로 뺀다 — 보험사 계산과 같게)
 *   L5-1 사람이 고친 금액은 견줄 결제 기록이 없거나 급여·비급여 나눔만 옮겨도 담당자 확인으로 간다
 *   L5-2 같은 날 짝 건은 어림 이유와 상관없이 함께 담고, 따로 보내면 순서와 상관없이 같은 금액
 *   L5-3 고친 금액(held) 건의 짝도 '금액이 정해지지 않은 짝'으로 센다
 *   L5-4 연결을 끊은 가족에게는 청구서 알림을 보내지 않는다
 *   L5-5 '서류 확인 대기' 알림은 확인하라고 말하고 어림의 작은 쪽을 '약 0원'이라 하지 않는다
 *   L5-6 지급액 0원 알림은 '들어왔어요'가 아니다
 *   L5-7 사진 서류만 낸 청구의 담당자 확인 안내
 *   L5-8 담당자가 지급한 뒤에는 건별 금액이 담당자 산정액이다
 * 판독(readDocument)은 대역이다: 병원이 그린 서류 이미지의 지문 → 정답(truth)을 그대로 읽은 결과(perfect).
 */
import { createHash } from "node:crypto";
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


import {
  casesOf, caseView, claimView, claimsOf, confirmDoc, discardDraft, docDetail, draftClaim, findGaps, flushJobs, looseDocs, removeDoc, removeFromDraft, sendClaim, uploadDoc,
  type CaseView,
} from "@/lib/claims";
import { estimateAll, heldCases, loadBoard } from "@/lib/claims/board";
import { activeDelegation, decideDelegation, delegationsOf, getUser, notificationsFor, requestDelegation, type Ctx } from "@/lib/core";
import { resetDemo, today } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc, catalogFor, createVisit, docTypesOf, findHospitalByName, visitsOfPatient } from "@/lib/hospital";
import { PAID_AFTER_SEC, confirmByStaff, getClaim as insurerClaim } from "@/lib/insurer";
import { transmittableDocs } from "@/lib/silson24";
import type { DocModel, DocType, FieldKey, OcrField, ParsedDoc } from "@/lib/types";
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
/** 시계를 앞으로 돌려 보험사의 '심사 중'·'지급' 단계를 본다 */
const later = (sec: number) => new Date(Date.now() + sec * 1000);
const PAID = PAID_AFTER_SEC + 5;
/** 청구이음 쪽 시계(claimView 의 '지금')까지 앞으로 돌린다 */
const clockAhead = (sec: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + sec * 1000);
};

beforeEach(() => {
  resetDemo();
  ocr.mode = "perfect";
  ocr.table.clear();
  ocr.held.length = 0;
  ocr.fallback = null;
});
afterEach(async () => {
  vi.useRealTimers();
  ocr.mode = "perfect";
  while (ocr.held.length) ocr.held.shift()!();
  await flushJobs();
});


const family = (seniorId: string, delegateId: string): Ctx => {
  const d = activeDelegation(seniorId, delegateId)!;
  return { me: getUser(delegateId)!, subject: getUser(seniorId)!, delegation: d, canDraft: d.scope === "claim", canSend: false };
};
const one = (uid: string, hospital: string, date: string) => at(uid, hospital, date)[0];
/** 실손24 로 병원이 보낼 서류만 대역이 알게 한다 */
const teachS24 = (visitId: string, tweak?: (t: DocType, p: ParsedDoc) => void) => {
  const send = new Set<DocType>(transmittableDocs(visitId));
  return teachVisit(visitId, (t, p) => { if (send.has(t)) tweak?.(t, p); });
};
/** 건의 병원 기록으로 서류를 올린다 (only: 올릴 종류) */
async function uploadFor(ctx: Ctx, c: CaseView, only?: readonly DocType[], tweak?: (t: DocType, p: ParsedDoc) => void) {
  const v = c.visitId ? { id: c.visitId } : visitOf(ctx.subject.id, findHospitalByName(c.hospitalName)!.id, c.date);
  const imgs = teachVisit(v.id, tweak);
  const out = new Map<DocType, Awaited<ReturnType<typeof uploadDoc>>>();
  for (const [t, img] of imgs) if (!only || only.includes(t)) out.set(t, await uploadDoc(ctx, img, "photo", { caseId: c.id }));
  return out;
}
const MONEY = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"] as const;
const notes = (uid: string, kind?: string) => notificationsFor(uid).filter((n) => !kind || n.kind === kind);

// ───────────────────────── L5-4 ─────────────────────────

describe("L5-4 — 연결을 끊은 가족에게는 청구서 알림이 가지 않는다", () => {
  /** 최은서가 이순돌의 청구서(실손24 3건)를 준비한다 */
  function choiDrafts() {
    const lee = self("u_lee");
    findGaps(lee);
    const choi = family("u_lee", "u_choi");
    const cs = casesOf("u_lee").filter((c) => c.route === "s24" && c.stage === "found" && c.nextAction === "send").slice(0, 3);
    const d = draftClaim(choi, cs.map((c) => c.id));
    expect(d.draftedByOther).toBe(true);
    return { lee, d };
  }
  const revoke = () => {
    decideDelegation(getUser("u_lee")!, delegationsOf("u_lee").find((x) => x.delegateId === "u_choi")!.id, "revoke");
    expect(activeDelegation("u_lee", "u_choi")).toBeFalsy();
  };

  it("연결을 끊은 뒤 본인이 진료를 빼거나 청구서를 지워도 끊긴 가족의 알림은 늘지 않는다 (전에는 남은 건수·예상 금액이 갔다)", () => {
    const { lee, d } = choiDrafts();
    revoke();
    const before = notes("u_choi").length;
    removeFromDraft(lee, d.id, [d.cases[0].id]);
    expect(notes("u_choi")).toHaveLength(before);
    discardDraft(lee, d.id);
    expect(notes("u_choi")).toHaveLength(before);
  });

  it("연결이 살아 있으면 지금처럼 간다", () => {
    const { lee, d } = choiDrafts();
    const before = notes("u_choi").length;
    removeFromDraft(lee, d.id, [d.cases[0].id]);
    expect(notes("u_choi")).toHaveLength(before + 1);
    expect(notes("u_choi")[0].title).toBe("이순돌 님이 청구서에서 1건을 뺐어요");
    discardDraft(lee, d.id);
    expect(notes("u_choi")).toHaveLength(before + 2);
    expect(notes("u_choi")[0].title).toBe("준비해 둔 청구서가 지워졌어요");
  });

  it("가족이 고쳤을 때 본인에게 가는 알림은 그대로다", () => {
    const { d } = choiDrafts();
    const before = notes("u_lee").length;
    removeFromDraft(family("u_lee", "u_choi"), d.id, [d.cases[0].id]);
    expect(notes("u_lee")).toHaveLength(before + 1);
    expect(notes("u_lee")[0].title).toBe("최은서 님이 청구서에서 1건을 뺐어요");
  });
});

// ───────────────────────── L5-5 ─────────────────────────

describe("L5-5 — '서류 확인 대기' 알림은 확인하라고 말하고, 어림의 작은 쪽을 금액처럼 말하지 않는다", () => {
  /** 한옥분 수성튼튼정형외과의원 2026-06-02 (실손24, 어림 0~57,520) — 받은 영수증의 합계 검사가 틀려 '확인 필요' */
  async function hanWaits() {
    const han = self("u_han");
    findGaps(han);
    const c = one("u_han", "수성튼튼정형외과의원", "2026-06-02");
    teachS24(c.visitId!, (t, p) => {
      if (t === "receipt" || t === "simple_receipt") {
        p.checks.find((x) => x.id === "sum_total")!.ok = false;
        p.fields.coveredInsurer = { ...p.fields.coveredInsurer!, confidence: 40 };
      }
    });
    const d = draftClaim(han, [c.id]);
    const s = await sendClaim(han, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    return { han, c, d };
  }

  it("받은 서류에 확인할 곳이 있으면: 제목 '받은 서류에 확인할 곳이 있어요', 본문에 확인하라는 말과 범위('많게는 …까지') — '약 0원'·'2장 가운데 2장'이 없다", async () => {
    const { han, d } = await hanWaits();
    const v = claimView(han, d.id);
    expect(v.statusLabel).toBe("서류 확인 대기");
    expect([v.estLow, v.estHigh]).toEqual([0, 57520]);
    const n = notes("u_han", "ocr")[0];
    expect(n.title).toBe("받은 서류에 확인할 곳이 있어요");
    expect(n.body).toContain("받은 서류 1장을 확인하면 바로 심사가 이어져요");
    expect(n.body).toContain("그대로 두면 보험사 담당자가 원본을 확인해요(모의)");
    expect(n.body).toContain("많게는 57,520원까지");
    expect(n.body).not.toContain("약 0원");
    expect(n.title).not.toContain("가운데");
  });

  it("가족에게도 같은 글이 간다 (박말순 — 윤서연)", async () => {
    const park = self("u_parkms");
    findGaps(park);
    const c = casesOf("u_parkms").find((x) => x.route === "s24" && x.stage === "found" && x.nextAction === "send")!;
    teachS24(c.visitId!, (t, p) => { if (/receipt/.test(t)) p.fields.coveredInsurer = { ...p.fields.coveredInsurer!, confidence: 40 }; });
    const d = draftClaim(park, [c.id]);
    await sendClaim(park, d.id);
    await flushJobs();
    expect(claimView(park, d.id).statusLabel).toBe("서류 확인 대기");
    const mine = notes("u_parkms", "ocr")[0], hers = notes("u_yoon", "ocr")[0];
    expect(mine.title).toBe("받은 서류에 확인할 곳이 있어요");
    expect(mine.body).toContain("확인하면 바로 심사가 이어져요");
    expect(hers.title).toBe("박말순 님의 받은 서류에 확인할 곳이 있어요");
    expect(hers.body).toBe(mine.body);
  });

  it("다 읽고 확인할 곳이 없으면 지금처럼 '서류 N장을 읽었어요 / 예상 지급액은 약 …원이에요'", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = one("u_kim", "달구벌대학교병원", "2026-04-16");
    teachS24(c.visitId!);
    await sendClaim(kim, draftClaim(kim, [c.id]).id);
    await flushJobs();
    const n = notes("u_kim", "ocr")[0];
    expect(n.title).toMatch(/^서류 \d+장을 읽었어요$/);
    expect(n.body).toContain("예상 지급액은 약 63,300원이에요");
  });
});

// ───────────────────────── L5-6 ─────────────────────────

describe("L5-6 — 지급액이 0원이면 '들어왔어요'라고 하지 않는다", () => {
  it("정만복 수성튼튼정형외과의원 2026-08-01 (특약 없는 비급여 주사 — 서류를 읽으면 0원): '심사가 끝났어요 — 받을 보험금이 없어요'와 까닭", async () => {
    const jung = self("u_jung");
    findGaps(jung);
    // 가족 알림도 보려고 박지훈(아들)을 잇는다
    decideDelegation(jung.me, requestDelegation(getUser("u_park")!, jung.me.phone, "아들", "claim"), "approve");
    const c = one("u_jung", "수성튼튼정형외과의원", "2026-08-01");
    teachS24(c.visitId!);
    const d = draftClaim(jung, [c.id]);
    await sendClaim(jung, d.id);
    await flushJobs();
    clockAhead(PAID);
    const v = claimsOf("u_jung").find((x) => x.id === d.id)!;
    expect(v).toMatchObject({ status: "paid", paidAmount: 0 });
    const paid = notes("u_jung", "paid");
    expect(paid).toHaveLength(1);
    expect(paid[0].title).toBe("심사가 끝났어요 — 받을 보험금이 없어요");
    expect(paid[0].title).not.toContain("들어왔어요");
    expect(paid[0].body).toContain("수성튼튼정형외과의원: ");
    expect(paid[0].body).toContain("받을 보험금이 없어요");
    expect(paid[0].body).toContain("가입하지 않은 특약");
    expect(paid[0].body).not.toContain("계좌로 지급됐어요");
    expect(paid[0].body).toContain("모의 심사라 실제 결과는 아니에요");
    expect(paid[0].href).toBe("/claims");
    // 가족 알림도 같은 말 — '보험금이 지급됐어요'가 아니다
    const fam = notes("u_park", "paid");
    expect(fam).toHaveLength(1);
    expect(fam[0].title).toBe("정만복 님의 청구 심사가 끝났어요 — 받을 보험금이 없어요");
    expect(fam[0].body).not.toContain("본인 계좌로 들어갔어요");
    // 화면이 같은 말을 쓰게 보기에도 싣는다
    expect(v.nothingPaid).toEqual({ title: "심사가 끝났어요 — 받을 보험금이 없어요", why: expect.stringContaining("가입하지 않은 특약") });
    // 한 번만 보낸다
    claimsOf("u_jung");
    expect(notes("u_jung", "paid")).toHaveLength(1);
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
    const v = claimsOf("u_kim").find((x) => x.id === d.id)!;
    expect(v.nothingPaid).toBeNull();
    const n = notes("u_kim", "paid")[0];
    expect(n.title).toBe("보험금 63,300원이 들어왔어요");
    expect(n.body).toContain("계좌로 지급됐어요. 모의 심사라 실제 지급은 아니에요.");
  });
});

// ───────────────────────── L5-1 ─────────────────────────

describe("L5-1 — 사람이 고친 금액은 독립된 확인 없이 확정되지 않는다", () => {
  /** 김영자가 수성맑은빛안과의원(미연계)에서 현금으로 낸 오늘 진료 — 카드에도 실손24 에도 없어 /upload 로 건이 생긴다 (본인부담 9,300원) */
  async function cashVisit() {
    const kim = self("u_kim");
    findGaps(kim);
    const h = findHospitalByName("수성맑은빛안과의원")!;
    const covered = catalogFor(h.id, "outpatient").filter((c) => c.coverage === "covered").slice(0, 2);
    const v = createVisit({ hospitalId: h.id, patientName: "김영자", patientBirth: "1948-03-12", date: today(), kind: "outpatient", paidBy: "cash", picks: covered.map((c) => ({ code: c.code })) });
    if ("error" in v) throw new Error(String(v.error));
    expect(v.coveredSelf).toBe(9300);
    // 영수증번호만 흐리다 — 금액은 또렷하게 읽혔다(확인하라고 묻지 않는다)
    const imgs = teachVisit(v.id, (t, p) => { if (/receipt/.test(t)) p.fields.receiptNo = { ...p.fields.receiptNo!, confidence: 30 }; });
    const type = [...imgs.keys()].find((t) => /receipt/.test(t))!;
    const up = await uploadDoc(kim, imgs.get(type)!, "photo", {});
    expect(up.doc.status).toBe("review");
    expect(up.createdCase).toBe(true);
    expect(up.case!.foundBy).toBe("upload");
    return { kim, v, imgs, up };
  }

  it("견줄 결제 기록이 없는 건(/upload 로 만든 현금 건): 금액을 10배로 고쳐 두 번 확인해도 통과(ok)하지 않는다 — 자동 지급 없이 담당자 확인, 담당자는 병원 기록으로 0원 (전에는 83,000원 자동 지급)", async () => {
    const { kim, imgs, up } = await cashVisit();
    const f = up.doc.parsed!.fields;
    const x10: Record<string, number> = {};
    for (const k of MONEY) x10[k] = Number(f[k]?.value ?? 0) * 10;
    expect(confirmDoc(kim, up.doc.id, x10).doc.status).toBe("review");
    const c2 = confirmDoc(kim, up.doc.id, {});
    expect(c2.doc.status).toBe("review");
    expect(c2.doc.amountHold).toMatchObject({ held: true, kind: "no_record", receipt: 93000, ocrReceipt: 9300, reason: null });
    expect(c2.doc.issues).toHaveLength(1);
    expect(c2.doc.issues[0]).toMatch(/^고친 금액\(93,000원\)을 견줄 결제 기록이 없어요 — 보험사 담당자가 확인해요\(모의\)/);
    expect(c2.doc.amountHold!.text).toBe(c2.doc.issues[0]);
    const cid = up.case!.id;
    // 고친 금액은 확정이 아니다 — 건은 서류에서 읽은 금액(9,300원)으로 어림하고, 낸 돈도 그 금액으로 보인다
    let cv = caseView(kim, cid);
    expect(cv).toMatchObject({ paid: 9300, heldPaid: 93000, heldKind: "no_record" });
    expect(cv.estimate).toMatchObject({ exact: false, roughReason: "held" });
    expect(cv.estimate.high).toBeLessThan(9300);
    expect(cv.explain).toContain("견줄 결제 기록이 없어");
    expect(cv.explain).not.toContain("83,000원");
    // 고친 금액이면 서류 요건도 커진다(3만원 초과 — 통원확인서)
    if (cv.missing.length) await uploadDoc(kim, imgs.get("visit_cert")!, "photo", { caseId: cid });
    cv = caseView(kim, cid);
    expect(cv.nextAction).toBe("send");
    const d = draftClaim(kim, [cid]);
    expect(d.estExact).toBe(false);
    expect(d.insurerChecks).toHaveLength(1);
    expect(d.insurerChecks[0].text).toContain("고친 금액을 견줄 결제 기록이 없어요 — 보험사 담당자가 확인해요(모의)");
    const s = await sendClaim(kim, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    expect(insurerClaim(s.receiptNo)!.estAmount).toBeNull();
    for (const sec of [PAID, 3600]) {
      expect(insurerClaim(s.receiptNo, later(sec)), `${sec}s`).toMatchObject({ status: "reviewing", paidAmount: null, staffCheck: "needed" });
    }
    const ins = insurerClaim(s.receiptNo, later(PAID))!;
    expect(ins.review!.holds!.map((h) => h.reason)).toEqual(["amount_changed"]);
    expect(ins.review!.holds![0].text).toContain("견줄 결제 기록이 없어요");
    clockAhead(PAID);
    const view = claimView(kim, d.id);
    expect(view.staffCheck).toBe("needed");
    expect(view.waitingForReview?.what).toBe("staff");
    expect(view.waitingForReview?.text).not.toContain("카드 결제액");
    // 담당자 확인(모의): 병원 진료비 내역으로 산정 — 9,300원은 공제 미만이라 0원
    const paid = confirmByStaff(s.receiptNo);
    expect(paid).toMatchObject({ status: "paid", paidAmount: 0 });
    // L5-7: 사진 서류만 낸 청구 — '병원이 보낸 원본 기록'이라고 하지 않는다
    const after = claimView(kim, d.id);
    expect(after.transmissionNo).toBeNull();
    expect(after.staffNote).toBe("보험사 담당자가 병원 진료비 내역으로 확인해 지급했어요(모의). 지급액은 담당자가 정한 금액이에요.");
  });

  it("카드로 찾은 건: 합계는 그대로 두고 비급여를 급여로 옮겨도 통과하지 않는다 — 담당자 확인 뒤 병원 기록으로 3,200원 (전에는 53,200원 자동 지급)", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = one("u_kim", "미소가득치과의원", "2026-08-31");
    expect(c.paid).toBe(63200);
    const v = visitOf("u_kim", c.hospitalId!, c.date);
    const imgs = teachVisit(v.id, (t, p) => { if (/receipt/.test(t)) p.fields.receiptNo = { ...p.fields.receiptNo!, confidence: 30 }; });
    const type = [...imgs.keys()].find((t) => /receipt/.test(t))!;
    const up = await uploadDoc(kim, imgs.get(type)!, "photo", { caseId: c.id });
    expect(up.doc.parsed!.fields).toMatchObject({ coveredSelf: { value: 13200 }, noncovered: { value: 50000 } });
    expect(confirmDoc(kim, up.doc.id, { coveredSelf: 63200, noncovered: 0 }).doc.status).toBe("review");
    const c2 = confirmDoc(kim, up.doc.id, {});
    expect(c2.doc.status).toBe("review");
    expect(c2.doc.amountHold).toMatchObject({ held: true, kind: "split_moved", receipt: 63200, ocrReceipt: 63200, reason: null });
    expect(c2.doc.issues).toEqual([expect.stringMatching(/^고친 금액의 급여·비급여 나눔이 서류에서 읽은 것과 달라요 — 보험사 담당자가 확인해요\(모의\)/)]);
    expect(c2.case!.estimate).toMatchObject({ exact: false, roughReason: "held" });
    for (const t of ["prescription", "visit_cert"] as const) if (imgs.get(t)) await uploadDoc(kim, imgs.get(t)!, "photo", { caseId: c.id });
    const d = draftClaim(kim, [c.id]);
    expect(d.insurerChecks[0].text).toContain("고친 금액의 급여·비급여 나눔이 서류에서 읽은 것과 달라요");
    const s = await sendClaim(kim, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    expect(insurerClaim(s.receiptNo, later(3600))).toMatchObject({ status: "reviewing", paidAmount: null, staffCheck: "needed" });
    expect(confirmByStaff(s.receiptNo, later(PAID))).toMatchObject({ status: "paid", paidAmount: 3200 });
  });

  it("정상 수정은 그대로 통과한다: 판독이 틀려 합이 카드 결제액과 달랐던 것을 고쳐 카드 결제액과 같아지면 ok", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const c = one("u_kim", "미소가득치과의원", "2026-08-31");
    const v = visitOf("u_kim", c.hospitalId!, c.date);
    // 비급여를 5,000원으로 잘못 읽었다(흐림) — 합이 카드 결제액과 다르다
    const imgs = teachVisit(v.id, (t, p) => {
      if (/receipt/.test(t)) {
        p.fields.noncovered = { ...p.fields.noncovered!, value: 5000, confidence: 40 };
        p.checks.find((x) => x.id === "sum_total")!.ok = false;
        p.checks.find((x) => x.id === "sum_patient")!.ok = false;
      }
    });
    const type = [...imgs.keys()].find((t) => /receipt/.test(t))!;
    const up = await uploadDoc(kim, imgs.get(type)!, "photo", { caseId: c.id });
    expect(up.doc.status).toBe("review");
    const fixed = confirmDoc(kim, up.doc.id, { noncovered: 50000 });
    expect(fixed.doc.status).toBe("ok");
    expect(fixed.doc.amountHold).toBeNull();
    expect(fixed.case!.paid).toBe(63200);
  });

  it("견줄 기록이 없는 건도 판독한 그대로 확인하면 통과하고, 고쳤다가 서류에서 읽은 대로 되돌리면 표시가 풀린다", async () => {
    const { kim, up } = await cashVisit();
    const f = up.doc.parsed!.fields;
    const x10: Record<string, number> = {}, back: Record<string, number> = {};
    for (const k of MONEY) { x10[k] = Number(f[k]?.value ?? 0) * 10; back[k] = Number(f[k]?.value ?? 0); }
    confirmDoc(kim, up.doc.id, x10);
    expect(confirmDoc(kim, up.doc.id, {}).doc.amountHold?.held).toBe(true);
    const r = confirmDoc(kim, up.doc.id, back);
    expect(r.doc.status).toBe("ok");
    expect(r.doc.amountHold).toBeNull();
    expect(r.case).toMatchObject({ paid: 9300, heldPaid: null, heldKind: null });
  });

  it("그대로 맞다고만 확인하면(금액을 고치지 않음) 통과한다", async () => {
    const { kim, up } = await cashVisit();
    const r = confirmDoc(kim, up.doc.id, {});
    expect(r.doc.status).toBe("ok");
    expect(r.doc.amountHold).toBeNull();
  });
});

// ───────────────────────── K1 ─────────────────────────

const RULE = "모의 규칙 — 실제로는 보험사가 합쳐 볼 수 있어요, 약관 확인 필요";
const failure = async (f: () => unknown): Promise<{ status: number; message: string }> => {
  try {
    await f();
  } catch (e) {
    return { status: (e as { status?: number }).status ?? 0, message: (e as Error).message };
  }
  throw new Error("실패해야 하는데 됐다");
};

describe("K1 — 청구서의 예상액은 그 청구서에 담긴 건만으로 계산한다 (보험사가 계산하는 방식과 같게 — 모의 규칙)", () => {
  /** 이순돌 내당내과의원 2024-03-11 (종이 경로, 서류를 다 올림) — 같은 날 내당약국 건(종이 경로, 서류 없음)과 공제를 함께 나눈다 */
  async function leePair() {
    const lee = self("u_lee");
    findGaps(lee);
    const c = one("u_lee", "내당내과의원", "2024-03-11");
    const rx = one("u_lee", "내당약국", "2024-03-11");
    await uploadFor(lee, c);
    return { lee, c, rx };
  }

  it("짝 건(내당약국)을 담을 수 없으면: 건 화면은 '함께 보낼 때'의 금액과 '이 건만 보내면 0원'을 말하고, 청구서는 만들지 않고 까닭을 말한다 (전에는 1,150~1,320원 청구서가 만들어져 0원이 지급됐다)", async () => {
    const { lee, c, rx } = await leePair();
    const cv = caseView(lee, c.id);
    // 건 화면의 어림은 지금처럼 묶음 기준이다 — '함께 보낼 때'임을 말한다
    expect(cv.estimate).toMatchObject({ exact: false, roughReason: "group_partner", low: 1150, high: 1320 });
    expect(cv.aloneEstimate).toEqual({ low: 0, high: 0 });
    expect(cv.togetherNote).toBe(`같은 날 내당약국 건과 한 청구서로 함께 보낼 때의 금액이에요. 이 건만 보내면 공제를 따로 빼서 0원이에요(${RULE}).`);
    expect(cv.estimate.notes).toContain(cv.togetherNote);
    expect(cv.explain).toContain("내당약국 건과 한 청구서에 함께 담아 보내야 해요");
    expect(cv.explain).not.toContain("청구서를 만들어 보내면 돼요");
    // 약국 건도 같은 말을 한다
    expect(caseView(lee, rx.id).togetherNote).toContain("같은 날 내당내과의원 건과 한 청구서로 함께 보낼 때의 금액이에요");

    const err = await failure(() => draftClaim(lee, [c.id]));
    expect(err.status).toBe(409);
    expect(err.message).toContain("내당약국 건과 함께 보내면 이 건은 1,150원~1,320원이에요.");
    expect(err.message).toContain(`이 건만 보내면 공제를 따로 빼서 0원이라 청구서를 만들지 않았어요(${RULE}).`);
    expect(err.message).toContain("내당약국 건의 서류를 갖춘 뒤 한 청구서에 함께 담아 주세요.");
    // 아무것도 만들어지지 않았고, 건은 그대로 청구 대상이다
    expect(claimsOf("u_lee")).toEqual([]);
    expect(caseView(lee, c.id)).toMatchObject({ stage: "ready", open: true, claimId: null });

    // 약국 서류를 갖추면 한 청구서에 함께 담기고, 청구서의 예상액 = 보험사 지급액
    await uploadFor(lee, rx);
    const d = draftClaim(lee, [c.id]);
    expect(d.cases.map((x) => x.id).sort()).toEqual([c.id, rx.id].sort());
    expect(d).toMatchObject({ estExact: true, estAmount: 3280, sendBlock: null });
    const s = await sendClaim(lee, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    expect(insurerClaim(s.receiptNo, later(PAID))).toMatchObject({ status: "paid", paidAmount: 3280 });
  });

  it("다른 진료와 한 청구서에 담으면: 이 건은 0원으로 계산되고(묶음 금액을 합계에 넣지 않는다), 보내기 전에 그 금액과 까닭을 말한다. 보험사 지급액 = 청구서의 예상액", async () => {
    const { lee, c, rx } = await leePair();
    // 혼자서도 받을 돈이 있는 다른 진료 하나 (서구중앙병원 2023-12-13 — 서류를 올려 확정)
    const o = one("u_lee", "서구중앙병원", "2023-12-13");
    await uploadFor(lee, o);
    const d = draftClaim(lee, [c.id, o.id]);
    expect(d.cases.find((x) => x.id === c.id)!.estimate).toEqual({ amount: 0, low: 0, high: 0, exact: true });
    expect(d.estHigh).toBe(d.cases.find((x) => x.id === o.id)!.estimate.high);
    expect(d.estHigh).toBeGreaterThan(0);
    const warn = d.partnerNotes.find((n) => n.kind === "separate" && n.caseId === c.id)!;
    expect(warn).toMatchObject({ caseId: c.id, partnerIds: [rx.id], alone: { low: 0, high: 0 }, together: { low: 1150, high: 1320 } });
    expect(warn.text).toBe(`같은 날 내당약국 건과 공제를 함께 나눠요. 함께 보내면 이 건은 1,150원~1,320원, 이 건만 보내면 공제를 따로 빼서 0원이에요. 따로 보내면 공제를 따로 빼서 덜 받을 수 있어요(${RULE}).`);
    // 청구서에 담긴 건의 화면도 공제를 따로 뺐다고 말한다
    const cv = caseView(lee, c.id);
    expect(cv.estimate).toMatchObject({ exact: true, amount: 0 });
    expect(cv.apartNote).toBe(`같은 날 내당약국 건과 공제를 함께 나누는데 이 청구서에 함께 담지 않아, 이 건에서 공제를 따로 뺐어요(${RULE}).`);
    expect(cv.togetherNote).toBeNull();
    // 다른 건에 받을 돈이 있으니 보낼 수는 있다
    expect(d.sendBlock).toBeNull();
    const s = await sendClaim(lee, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    expect(insurerClaim(s.receiptNo)!.cases.find((x) => x.hospitalName === "내당내과의원")).toMatchObject({ estimate: 0 });
    await flushJobs();
    const ins = insurerClaim(s.receiptNo, later(PAID))!;
    expect(ins.review!.flags.some((f) => f.includes("내당약국 건과 공제를 함께 나누는데 따로 청구해"))).toBe(true);
    const v = claimView(lee, d.id);
    expect(v.estExact).toBe(true);
    expect(ins).toMatchObject({ status: "paid", paidAmount: v.estAmount });
    expect(v.cases.find((x) => x.id === c.id)!.estimate.amount).toBe(0);
  });

  it("짝을 빼서 '이 건만 보내면 0원'인 건만 남은 청구서: 빼는 순간 예상액이 다시 계산되고, 보낼 수 없다 (sendBlock · 409 · 아무것도 접수하지 않음)", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const a = one("u_lee", "내당내과의원", "2026-08-22"), p = one("u_lee", "내당약국", "2026-08-22");
    teachS24(a.visitId!);
    teachS24(p.visitId!);
    const d = draftClaim(lee, [p.id]);
    expect(d).toMatchObject({ estLow: 15890, estHigh: 18160, sendBlock: null });
    const r = removeFromDraft(lee, d.id, [a.id]);
    // 전에는 빼기 전의 금액(6,150~7,030원)이 그대로 남았다
    expect(r).toMatchObject({ estLow: 0, estHigh: 0 });
    expect(r.cases.map((x) => x.id)).toEqual([p.id]);
    expect(r.partnerNotes.find((n) => n.kind === "separate")).toMatchObject({ caseId: p.id, partnerIds: [a.id], alone: { low: 0, high: 0 }, together: { low: 6150, high: 7030 } });
    expect(r.sendBlock).toContain("내당내과의원 건과 함께 보내면 이 건은 6,150원~7,030원이에요.");
    expect(r.sendBlock).toContain(`이 건만 보내면 공제를 따로 빼서 0원이라 보낼 수 없어요(${RULE}).`);
    // 짝 건은 병원이 서류를 보내 주는 건이라 바로 담을 수 있다 — '서류를 갖춘 뒤'라고 하지 않는다
    expect(r.sendBlock).toContain("이 청구서를 지우고 내당내과의원 건과 한 청구서에 함께 담아 주세요.");
    const err = await failure(() => sendClaim(lee, d.id));
    expect(err.status).toBe(409);
    expect(err.message).toBe(`${r.sendBlock} 아무것도 접수하지 않았어요.`);
    expect(claimView(lee, d.id)).toMatchObject({ state: "draft", sending: false, receiptNo: null });
    // 뺀 건은 다시 '함께 보낼 때'의 금액으로 보인다 (작성 중인 청구서의 짝과는 아직 함께 보낼 수 있다)
    expect(caseView(lee, a.id).estimate).toMatchObject({ low: 9740, high: 11130 });
  });
});

// ───────────────────────── L5-2 ─────────────────────────

describe("L5-2 — 같은 날 짝 건은 어림 이유와 상관없이 함께 담고, 따로 보내면 순서와 상관없이 같은 금액", () => {
  it("둘 다 실손24 경로인 짝(이순돌 내당내과의원·내당약국 2026-08-22): 내과만 골라도 약국이 함께 담긴다 — 18,160원 (전에는 내과만 담겨 1,840원)", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const a = one("u_lee", "내당내과의원", "2026-08-22"), p = one("u_lee", "내당약국", "2026-08-22");
    expect([a.route, p.route, a.stage, p.stage]).toEqual(["s24", "s24", "found", "found"]);
    teachS24(a.visitId!);
    teachS24(p.visitId!);
    const d = draftClaim(lee, [a.id]);
    expect(d.cases.map((x) => x.id).sort()).toEqual([a.id, p.id].sort());
    expect(d.partnerNotes).toEqual([{ kind: "added", caseId: a.id, partnerIds: [p.id], text: "같은 날 내당약국 건도 함께 넣었어요 — 공제를 한 번만 빼요." }]);
    expect(d).toMatchObject({ estLow: 15890, estHigh: 18160 });
    const s = await sendClaim(lee, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    expect(insurerClaim(s.receiptNo, later(PAID))).toMatchObject({ status: "paid", paidAmount: 18160 });
  });

  it("약국을 빼고 내과만 보내면 혼자 계산한 1,840원이고(경고에 금액), 남은 약국 건도 혼자 계산해 받을 돈이 없다 — 전에는 나중 건이 묶음 몫 7,030원을 받았다", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const a = one("u_lee", "내당내과의원", "2026-08-22"), p = one("u_lee", "내당약국", "2026-08-22");
    teachS24(a.visitId!);
    teachS24(p.visitId!);
    const d = draftClaim(lee, [a.id]);
    const r = removeFromDraft(lee, d.id, [p.id]);
    expect(r).toMatchObject({ estLow: 1610, estHigh: 1840, sendBlock: null });
    expect(r.partnerNotes.find((n) => n.kind === "separate")!.text).toBe(
      `같은 날 내당약국 건과 공제를 함께 나눠요. 함께 보내면 이 건은 9,740원~11,130원, 이 건만 보내면 1,610원~1,840원이에요. 따로 보내면 공제를 따로 빼서 덜 받을 수 있어요(${RULE}).`,
    );
    const s = await sendClaim(lee, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    const ins = insurerClaim(s.receiptNo, later(PAID))!;
    expect(ins).toMatchObject({ status: "paid", paidAmount: 1840 });
    expect(ins.review!.flags.some((f) => f.includes("내당약국 건과 공제를 함께 나누는데 따로 청구해"))).toBe(true);
    // 남은 약국 건: 이미 따로 보낸 내과와 묶지 않는다 — 혼자서는 공제 미만
    const left = caseView(lee, p.id);
    expect(left.estimate).toMatchObject({ low: 0, high: 0 });
    expect(left.open).toBe(false);
    expect(left.apartNote).toBe(`같은 날 내당내과의원 건과 공제를 함께 나누는데 그 건을 이미 따로 청구해, 이 건에서 공제를 따로 뺐어요(${RULE}).`);
    expect((await failure(() => draftClaim(lee, [p.id]))).status).toBe(409);
  });

  it("서류로 확정된 짝(2024-09-09)을 따로 보낸 셈 치면 어느 쪽을 먼저 보내든 내과 1,840원 · 약국 0원이다 (전에는 내과 먼저 8,870원 / 약국 먼저 11,130원)", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const a = one("u_lee", "내당내과의원", "2024-09-09"), p = one("u_lee", "내당약국", "2024-09-09");
    await uploadFor(lee, a);
    await uploadFor(lee, p);
    const b = loadBoard(getUser("u_lee")!);
    const amounts = (claimOf: Record<string, string>) => {
      const est = estimateAll(
        b.cases.map((c) => (claimOf[c.id] ? { ...c, claimId: claimOf[c.id], stage: "claimed" as const } : c)), b.policies, b.history, heldCases(b.docs),
      );
      return [est.get(a.id)!.estimate.amount, est.get(p.id)!.estimate.amount];
    };
    // 함께(아직 둘 다 보내지 않음 · 한 청구서): 묶어 계산
    expect(amounts({})).toEqual([11130, 7030]);
    expect(amounts({ [a.id]: "cl_x", [p.id]: "cl_x" })).toEqual([11130, 7030]);
    // 따로: 먼저 보낸 건도, 나중 건(아직 보내지 않았든 다른 청구서로 보냈든)도 혼자 계산
    expect(amounts({ [a.id]: "cl_x" })).toEqual([1840, 0]);
    expect(amounts({ [p.id]: "cl_y" })).toEqual([1840, 0]);
    expect(amounts({ [a.id]: "cl_x", [p.id]: "cl_y" })).toEqual([1840, 0]);
  });
});

// ───────────────────────── L5-3 ─────────────────────────

describe("L5-3 — 고친 금액(held) 건의 짝도 빠뜨리지 않는다: 함께 담거나, 못 담으면 금액과 까닭을 말한다", () => {
  /** 이순돌 내당내과의원 2024-03-11 영수증을 2배로 고치고 까닭(일부를 현금·다른 카드로)을 고른다 → 담당자 확인으로 넘기는 건(held) */
  async function heldPair(withDetail: boolean) {
    const lee = self("u_lee");
    findGaps(lee);
    const a = one("u_lee", "내당내과의원", "2024-03-11"), p = one("u_lee", "내당약국", "2024-03-11");
    await uploadFor(lee, p);
    await uploadFor(lee, a, withDetail ? undefined : ["simple_receipt", "receipt", "prescription", "visit_cert"], (t, pp) => {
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

  it("held 건만 골라도 짝(내당약국)이 함께 담긴다. 빼면 '이 건만 보내면 0원' 경고가 남는다 (전에는 혼자 담기고 경고도 없이 담당자가 0원 지급)", async () => {
    const { lee, a, p } = await heldPair(false);
    expect(caseView(lee, a.id)).toMatchObject({ stage: "ready", nextAction: "send", estimate: expect.objectContaining({ roughReason: "held", low: 1150, high: 1320 }) });
    const d = draftClaim(lee, [a.id]);
    expect(d.cases.map((x) => x.id).sort()).toEqual([a.id, p.id].sort());
    expect(d.partnerNotes.find((n) => n.kind === "added")).toMatchObject({ caseId: a.id, partnerIds: [p.id] });
    expect(d).toMatchObject({ estLow: 2870, estHigh: 3280, estExact: false });
    const r = removeFromDraft(lee, d.id, [p.id]);
    const warn = r.partnerNotes.find((n) => n.kind === "separate")!;
    expect(warn).toMatchObject({ caseId: a.id, partnerIds: [p.id], alone: { low: 0, high: 0 }, together: { low: 1150, high: 1320 } });
    expect(warn.text).toContain("함께 보내면 이 건은 1,150원~1,320원, 이 건만 보내면 공제를 따로 빼서 0원이에요.");
    expect(warn.text).toContain(`(${RULE})`);
    // 고친 금액은 담당자가 정하므로 어림이 0 이어도 보낼 수는 있다 (R4-6)
    expect(r.sendBlock).toBeNull();
    expect(r.insurerChecks).toHaveLength(1);
  });

  it("함께 담아 보내면 담당자 확인 뒤 병원 기록으로 3,280원", async () => {
    const { lee, a } = await heldPair(false);
    const d = draftClaim(lee, [a.id]);
    const s = await sendClaim(lee, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    expect(insurerClaim(s.receiptNo, later(PAID))).toMatchObject({ status: "reviewing", paidAmount: null, staffCheck: "needed" });
    expect(confirmByStaff(s.receiptNo, later(PAID))).toMatchObject({ status: "paid", paidAmount: 3280 });
  });

  it("짝(내과)이 확인 필요 서류 때문에 청구서에 못 들어오면: 약국만으로는 청구서를 만들지 않고 금액과 까닭을 말한다 (전에는 경고 없는 1,720~1,960원 청구서 → 0원 지급)", async () => {
    const { lee, a, p } = await heldPair(true);
    // 내과: 고친 영수증과 세부내역서가 어긋나 '확인 필요' — 청구서에 담을 수 없다
    expect(caseView(lee, a.id).stage).toBe("review");
    const pv = caseView(lee, p.id);
    expect(pv.estimate).toMatchObject({ exact: false, low: 1720, high: 1960 });
    expect(pv.togetherNote).toContain(`이 건만 보내면 공제를 따로 빼서 0원이에요(${RULE})`);
    const err = await failure(() => draftClaim(lee, [p.id]));
    expect(err.status).toBe(409);
    expect(err.message).toContain("내당내과의원 건과 함께 보내면 이 건은 1,720원~1,960원이에요.");
    expect(err.message).toContain(`이 건만 보내면 공제를 따로 빼서 0원이라 청구서를 만들지 않았어요(${RULE}).`);
    expect(claimsOf("u_lee")).toEqual([]);
    expect(caseView(lee, p.id)).toMatchObject({ stage: "ready", open: true });
  });
});

// ───────────────────────── L5-8 ─────────────────────────

describe("L5-8 — 담당자 확인으로 지급된 뒤에는 건별 금액이 담당자가 정한 금액이다 (지급 전의 어림·'확인해요'가 남지 않는다)", () => {
  const STAFF_PAID = "보험사 담당자가 병원 기록으로 금액을 정해 지급했어요(모의).";

  it("고친 금액 건 + 짝 건(이순돌 2024-03-11, 사진 청구): 지급 전에는 어림(2,870~3,280원), 담당자가 3,280원을 지급한 뒤에는 건마다 1,320원 · 1,960원 확정", async () => {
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
    confirmDoc(lee, doc.id, {}, { paidReason: "split_payment" });
    const d = draftClaim(lee, [a.id, p.id]);
    const s = await sendClaim(lee, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    clockAhead(PAID);

    // 지급 전(담당자 확인 중): 지금처럼 어림과 '담당자가 확인해요'
    const before = claimView(lee, d.id);
    expect(before).toMatchObject({ staffCheck: "needed", estLow: 2870, estHigh: 3280, estExact: false });
    expect(before.cases.find((x) => x.id === a.id)).toMatchObject({ heldPaid: 27400, estimate: { low: 1150, high: 1320, exact: false } });
    const heldBefore = caseView(lee, a.id);
    expect(heldBefore).toMatchObject({ stage: "claimed", heldPaid: 27400 });
    expect(heldBefore.estimate).toMatchObject({ exact: false, roughReason: "held" });
    expect(heldBefore.estimate.notes[0]).toContain("보험사 담당자가 병원 기록으로 확인해 정해요(모의)");

    const paid = confirmByStaff(s.receiptNo);
    expect(paid).toMatchObject({ status: "paid", paidAmount: 3280 });
    // 건마다 담당자가 정한 금액 (청구서의 진료 순서대로)
    expect(paid.staff!.caseAmounts).toEqual(d.cases.map((x) => (x.id === a.id ? 1320 : 1960)));

    const v = claimView(lee, d.id);
    expect(v).toMatchObject({ status: "paid", staffCheck: "done", paidAmount: 3280, estAmount: 3280, estLow: 3280, estHigh: 3280, estExact: true, belowRough: null });
    expect(v.cases.find((x) => x.id === a.id)).toMatchObject({ heldPaid: null, belowRough: null, estimate: { amount: 1320, low: 1320, high: 1320, exact: true } });
    expect(v.cases.find((x) => x.id === p.id)).toMatchObject({ heldPaid: null, belowRough: null, estimate: { amount: 1960, low: 1960, high: 1960, exact: true } });

    // 건 화면도 지급 전의 어림 문구를 현재형으로 보이지 않는다
    for (const [id, amount] of [[a.id, 1320], [p.id, 1960]] as const) {
      const cv = caseView(lee, id);
      expect(cv.estimate).toMatchObject({ amount, low: amount, high: amount, exact: true });
      expect(cv.estimate.roughReason).toBeUndefined();
      expect(cv.estimate.waitingFor).toBeUndefined();
      expect(cv.estimate.notes).toEqual([STAFF_PAID]);
      expect(cv.estimate.lines).toEqual([{ label: "보험사 담당자가 정한 금액", amount }]);
      expect(cv).toMatchObject({ heldPaid: null, heldKind: null, belowRough: null });
      expect(cv.explain).toContain(STAFF_PAID);
      expect(JSON.stringify(cv)).not.toContain("확인해 정해요");
      expect(JSON.stringify(cv)).not.toContain("서류를 읽으면 금액이 정해져요");
    }
    // 목록(casesOf)도 같다
    expect(casesOf("u_lee").find((x) => x.id === a.id)!.estimate).toMatchObject({ amount: 1320, exact: true });
    // DB 의 접수 때 값(보험사 화면의 청구서 예상액)은 그대로다
    expect(insurerClaim(s.receiptNo)!.estRange).toEqual({ low: 2870, high: 3280 });
  });

  it("읽지 못해 담당자가 지급한 실손24 청구(한옥분 2026-06-02): 지급 뒤 건 금액은 담당자가 정한 40,000원 (전에는 0~57,520원 어림 그대로)", async () => {
    const han = self("u_han");
    findGaps(han);
    const c = one("u_han", "수성튼튼정형외과의원", "2026-06-02");
    // 받은 서류를 읽지 못한다(대역이 모르는 이미지)
    const d = draftClaim(han, [c.id]);
    const s = await sendClaim(han, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    clockAhead(3600);
    expect(claimView(han, d.id)).toMatchObject({ staffCheck: "needed", estExact: false });
    expect(confirmByStaff(s.receiptNo)).toMatchObject({ status: "paid", paidAmount: 40000 });
    const v = claimView(han, d.id);
    expect(v).toMatchObject({ paidAmount: 40000, estAmount: 40000, estLow: 40000, estHigh: 40000, estExact: true });
    expect(v.cases[0].estimate).toEqual({ amount: 40000, low: 40000, high: 40000, exact: true });
    const cv = caseView(han, c.id);
    expect(cv.estimate).toMatchObject({ amount: 40000, exact: true, notes: [STAFF_PAID] });
  });

  it("자동 지급된 청구(담당자 확인 없음)의 건 금액·문구는 그대로다", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const a = one("u_lee", "내당내과의원", "2026-08-22"), p = one("u_lee", "내당약국", "2026-08-22");
    teachS24(a.visitId!);
    teachS24(p.visitId!);
    const d = draftClaim(lee, [a.id]);
    const s = await sendClaim(lee, d.id);
    if (!s.sent) throw new Error("보내지 못했다");
    await flushJobs();
    clockAhead(PAID);
    const v = claimView(lee, d.id);
    expect(v).toMatchObject({ status: "paid", staffCheck: null, paidAmount: 18160, estAmount: 18160, estExact: true });
    expect(v.cases.find((x) => x.id === a.id)!.estimate).toEqual({ amount: 11130, low: 11130, high: 11130, exact: true });
    const cv = caseView(lee, a.id);
    expect(cv.estimate.exact).toBe(true);
    expect(cv.estimate.lines.length).toBeGreaterThan(1);
    expect(cv.explain).toBe("청구를 보냈어요. 진행 상황은 '청구 내역'에서 볼 수 있어요.");
  });
});

// ───────────────────────── D5-1 (본체 쪽 — 화면은 UI 담당) ─────────────────────────

describe("D5-1 — 건에 붙지 못한 '확인 필요' 서류를 내준다 (looseDocs) — 화면이 확인 칸을 그릴 수 있게", () => {
  it("영수증보다 먼저 올린 통원확인서(병원 이름이 확인 대상): looseDocs 에 나오고, 확인하면 건에 붙어 목록에서 빠진다. 남의 목록에는 없다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const h = findHospitalByName("수성맑은빛안과의원")!;
    const covered = catalogFor(h.id, "outpatient").filter((c) => c.coverage === "covered").slice(0, 2);
    const v = createVisit({ hospitalId: h.id, patientName: "김영자", patientBirth: "1948-03-12", date: today(), kind: "outpatient", paidBy: "cash", picks: covered.map((c) => ({ code: c.code })) });
    if ("error" in v) throw new Error(String(v.error));
    // 통원확인서의 병원 이름이 흐리다 — 건을 찾지도 만들지도 못한다
    const imgs = teachVisit(v.id, (t, p) => { if (t === "visit_cert") p.fields.hospitalName = { ...p.fields.hospitalName!, confidence: 30 }; });
    expect(looseDocs(kim)).toEqual([]);
    const up = await uploadDoc(kim, imgs.get("visit_cert")!, "photo", {});
    expect(up.doc.status).toBe("review");
    expect(up.case).toBeNull();
    const loose = looseDocs(kim);
    expect(loose.map((d) => d.id)).toEqual([up.doc.id]);
    expect(loose[0]).toMatchObject({ caseId: null, docType: "visit_cert", status: "review", readState: "done" });
    expect(loose[0].reviewFields).toContain("hospitalName");
    expect(loose[0].parsed).not.toBeNull();
    // 남의 서류는 보이지 않는다
    expect(looseDocs(self("u_lee"))).toEqual([]);

    // 영수증을 올려 건이 생긴 뒤 확인서를 확인하면 그 건에 붙는다
    const receipt = [...imgs.keys()].find((t) => /receipt/.test(t))!;
    const made = await uploadDoc(kim, imgs.get(receipt)!, "photo", {});
    expect(made.createdCase).toBe(true);
    const done = confirmDoc(kim, up.doc.id, {});
    expect(done.doc.status).toBe("ok");
    expect(done.case?.id).toBe(made.case!.id);
    expect(looseDocs(kim)).toEqual([]);
  });

  it("지운 서류는 목록에서 빠진다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const h = findHospitalByName("수성맑은빛안과의원")!;
    const covered = catalogFor(h.id, "outpatient").filter((c) => c.coverage === "covered").slice(0, 2);
    const v = createVisit({ hospitalId: h.id, patientName: "김영자", patientBirth: "1948-03-12", date: today(), kind: "outpatient", paidBy: "cash", picks: covered.map((c) => ({ code: c.code })) });
    if ("error" in v) throw new Error(String(v.error));
    const imgs = teachVisit(v.id, (t, p) => { if (t === "visit_cert") p.fields.hospitalName = { ...p.fields.hospitalName!, confidence: 30 }; });
    const up = await uploadDoc(kim, imgs.get("visit_cert")!, "photo", {});
    expect(looseDocs(kim)).toHaveLength(1);
    removeDoc(kim, up.doc.id);
    expect(looseDocs(kim)).toEqual([]);
  });
});
