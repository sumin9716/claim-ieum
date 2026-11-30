/**
 * 청구이음 — 미청구 찾기(findGaps), 건 보기(casesOf·caseView·summaryFor), 접근 통제.
 * 서류 판독(OCR)을 쓰지 않는 빠른 테스트다. 날짜는 DEMO_TODAY=2026-11-27 기준으로 고정돼 있다.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  casesOf, caseView, claimView, claimsOf, confirmDoc, demoPhoto, demoUnlistedPhotos, discardDraft, docDetail, docImage, draftClaim,
  fetchFromHospitalApp, findGaps, removeDoc, retryReview, sendClaim, summaryFor, uploadDoc, type CaseView,
} from "@/lib/claims";
import { AppError, activeDelegation, decideDelegation, getUser, notificationsFor, requestDelegation, type Ctx } from "@/lib/core";
import { all, resetDemo } from "@/lib/db";
import { createVisit, findHospitalByName, setOnline, visitsOfPatient } from "@/lib/hospital";
import { cardPayments, claimHistory } from "@/lib/mydata";
import { inquire, listInquiries } from "@/lib/silson24";
import { patientTotal } from "@/lib/types";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
/** 가족이 어르신 화면을 보고 있을 때 (session.getCtx 와 같은 규칙) */
const family = (seniorId: string, delegateId: string): Ctx => {
  const d = activeDelegation(seniorId, delegateId)!;
  return { me: getUser(delegateId)!, subject: getUser(seniorId)!, delegation: d, canDraft: d.scope === "claim", canSend: false };
};
const at = (cases: CaseView[], hospital: string, date: string) => cases.find((c) => c.hospitalName === hospital && c.date === date);
const status = async (fn: () => unknown): Promise<number> => {
  try {
    await fn();
  } catch (e) {
    if (e instanceof AppError) return e.status;
    throw e;
  }
  return 0;
};
const audits = (action: string) => all<{ actorId: string; subjectId: string; detail: string }>("SELECT actorId, subjectId, detail FROM audit WHERE action = ?", action);

beforeEach(() => resetDemo());

describe("findGaps — 김영자 (2세대 초기, 혼자 병원에 다님)", () => {
  it("처음엔 비어 있고, 찾기를 누르면 카드·조회로 찾을 수 있는 진료가 모두 건으로 생긴다", () => {
    expect(casesOf("u_kim")).toEqual([]);
    expect(summaryFor("u_kim")).toMatchObject({ linked: false, open: 0, low: 0, high: 0 });

    const kim = getUser("u_kim")!;
    const cards = cardPayments(kim);
    const refs = inquire(kim, kim).flatMap((g) => g.visits);
    const r = findGaps(self("u_kim"));
    const cases = casesOf("u_kim");

    // 카드 결제마다, 조회된 진료마다 건이 하나씩 있다 (같은 진료는 한 건으로 합쳐진다)
    for (const p of cards) {
      expect(cases.some((c) => c.hospitalName === p.merchant && c.endDate === p.date && c.paid === p.amount), `${p.merchant} ${p.date}`).toBe(true);
    }
    for (const v of refs) expect(cases.some((c) => c.visitId === v.visitId), v.visitId).toBe(true);
    // 김영자는 조회되는 진료를 모두 카드로 냈다 → 건 수는 카드 결제 수와 같다
    expect(cases).toHaveLength(cards.length);
    expect(r.created).toBe(cards.length);
    expect(cases.filter((c) => c.route === "s24")).toHaveLength(refs.length);
    for (const c of cases.filter((x) => x.route === "s24")) {
      expect(c.foundBy).toBe("card,s24");
      expect(c.blocked).toBeNull();
      expect(c.visitId).toBeTruthy();
    }
    for (const c of cases.filter((x) => x.route === "paper")) {
      expect(c.foundBy).toBe("card");
      expect(c.visitId).toBeNull();
      expect(c.blocked).not.toBeNull();
    }

    // 찾은 수 = 청구 대상인 건 수, 요약도 같다
    expect(r.found).toBe(cases.filter((c) => c.open).length);
    expect(r.summary.open).toBe(r.found);
    expect(r.found).toBeGreaterThan(5);
    expect(r.summary.low).toBeGreaterThan(0);
    expect(r.summary.high).toBeGreaterThanOrEqual(r.summary.low);
    expect(r.summary.exact).toBe(false);
    expect(r.summary.s24 + r.summary.paper).toBe(r.summary.open);
    expect(r.unreachable).toEqual([]);
    expect(getUser("u_kim")).toMatchObject({ linked: 1 });
    expect(getUser("u_kim")!.lastSyncAt).toBeTruthy();
    expect(summaryFor("u_kim")).toMatchObject({ linked: true, open: r.found });
  });

  it("K1: 시행 전 의원 진료라 종이 경로 + BEFORE_LAUNCH, 기한이 임박했다", () => {
    findGaps(self("u_kim"));
    const k1 = at(casesOf("u_kim"), "수성튼튼정형외과의원", "2024-01-12")!;
    expect(k1).toMatchObject({
      route: "paper", blocked: "BEFORE_LAUNCH", stage: "found", kind: "outpatient", paid: 97200, foundBy: "card",
      urgent: true, nextAction: "need_docs", open: true, hospitalType: "clinic", confirmed: false,
    });
    expect(k1.daysLeft).toBe(46);
    expect(k1.deadline).toBe("2027-01-12");
    // 낸 돈만 아는 단계: 범위(exact=false)이고, 필요한 서류를 알려 준다
    expect(k1.estimate.exact).toBe(false);
    expect(k1.estimate.high).toBeGreaterThan(0);
    expect(k1.missing.map((m) => m.id)).toEqual(expect.arrayContaining(["receipt", "kcd"]));
    expect(k1.explain).toContain("사진");
    expect(k1.risk.grade).toBe("high");
    expect(k1.hospital).toMatchObject({ hasApp: true });
    // 6차 A08: 목록은 청구공백 점수 v2(기한 긴급도 × 기대 금액 − 수고 — @/lib/ai/priority) 순이다. 전에는 위험도 높은 순이라 K1 이 맨 앞이었다.
    // 이제는 받을 돈이 훨씬 큰 백내장 입원(K3, 약 634,240원, 기한 2년 넘게 남음)이 1위이고, 기한 46일·87,200원인 K1 은 위 3건 안에 든다
    // (임박은 urgent·Summary.urgent 로 따로 알린다)
    expect(casesOf("u_kim").filter((c) => c.open).findIndex((c) => c.id === k1.id)).toBeLessThan(3);
  });

  it("K2: 이미 청구한 진료는 skipped/claimed, K5(현금 + 미연계)는 찾을 수 없다", () => {
    const kim = getUser("u_kim")!;
    findGaps(self("u_kim"));
    const cases = casesOf("u_kim");
    const history = claimHistory(kim);
    expect(history).toHaveLength(2);
    for (const h of history) {
      const c = at(cases, h.hospitalName, h.date)!;
      expect(c, `${h.hospitalName} ${h.date}`).toBeDefined();
      expect(c).toMatchObject({ stage: "skipped", skipReason: "claimed", open: false, nextAction: "none" });
      expect(c.estimate.amount).toBe(0);
      expect(c.explain).toContain("이미 청구");
    }
    // K5: 현금으로 냈고 실손24 에도 연계되지 않은 안과 — 카드에도 조회에도 없다. 영수증을 올려야 생긴다(의도된 한계)
    const k5 = visitsOfPatient(kim).find((v) => v.paidBy === "cash")!;
    expect(findHospitalByName("수성맑은빛안과의원")!.id).toBe(k5.hospitalId);
    expect(cases.some((c) => c.hospitalName === "수성맑은빛안과의원")).toBe(false);
    // 시연용 목록에는 "종이로만 찾을 수 있는 진료"로 나온다
    expect(demoUnlistedPhotos(self("u_kim"))).toEqual([
      expect.objectContaining({ visitId: k5.id, hospitalName: "수성맑은빛안과의원", paid: patientTotal(k5), kind: "outpatient" }),
    ]);
  });

  it("공제금액에 못 미치는 소액 진료는 below_deductible 로 빠지고, 입원 건은 추가 서류가 필요하다", () => {
    findGaps(self("u_kim"));
    const cases = casesOf("u_kim");
    // 고혈압 정기 진료: 의원 1,500원 · 약국 1,000원
    const small = cases.filter((c) => c.paid <= 1600);
    expect(small.length).toBeGreaterThan(10);
    for (const c of small) expect(c).toMatchObject({ stage: "skipped", skipReason: "below_deductible" });
    // K3: 백내장 수술 입원 — 병원이 영수증·세부내역은 보내지만 입·퇴원확인서는 사진으로 올려야 한다
    const k3 = cases.find((c) => c.kind === "inpatient")!;
    expect(k3).toMatchObject({ route: "s24", hospitalName: "달구벌대학교병원", date: "2026-04-30", endDate: "2026-05-01", nextAction: "need_docs" });
    expect(k3.missing.map((m) => m.id)).toEqual(["admission"]);
    expect(k3.s24DocTypes).toEqual(["receipt", "detail"]);
    expect(k3.groupKey).toBe(`in:${k3.id}`);
  });

  it("두 번 눌러도 건이 늘지 않고, 알림도 다시 가지 않는다", () => {
    const first = findGaps(self("u_kim"));
    const before = casesOf("u_kim").map((c) => [c.id, c.stage, c.route, c.foundBy, c.paid]);
    const again = findGaps(self("u_kim"));
    expect(again).toMatchObject({ found: 0, created: 0, upgraded: 0 });
    expect(again.summary.open).toBe(first.summary.open);
    expect(casesOf("u_kim").map((c) => [c.id, c.stage, c.route, c.foundBy, c.paid])).toEqual(before);
    expect(notificationsFor("u_kim").filter((n) => n.kind === "gap")).toHaveLength(1);
    // 누를 때마다 감사 기록과 실손24 조회 이력은 남는다. 화면을 그리는 함수는 조회를 부르지 않는다
    expect(audits("gaps.find")).toHaveLength(2);
    const inquiries = listInquiries().length;
    casesOf("u_kim");
    summaryFor("u_kim");
    caseView(self("u_kim"), before[0][0] as string);
    claimsOf("u_kim");
    expect(listInquiries()).toHaveLength(inquiries);
  });

  it("병원에서 새로 카드 수납이 생기면 다음 찾기에 잡힌다", () => {
    findGaps(self("u_kim"));
    const n = casesOf("u_kim").length;
    const eye = findHospitalByName("수성맑은빛안과의원")!;
    const made = createVisit({
      hospitalId: eye.id, patientName: "김영자", patientBirth: "1948-03-12", date: "2026-11-20", kind: "outpatient", paidBy: "card",
      picks: [{ code: "AA154" }, { code: "EC210" }, { code: "EC220" }, { code: "ZE401" }],
    });
    if ("error" in made) throw new Error(made.error);
    const r = findGaps(self("u_kim"));
    expect(r.created).toBe(1);
    const cases = casesOf("u_kim");
    expect(cases).toHaveLength(n + 1);
    expect(at(cases, eye.name, "2026-11-20")).toMatchObject({ route: "paper", blocked: "NOT_LINKED", paid: patientTotal(made), foundBy: "card" });
  });
});

describe("findGaps — 이순돌 (노후실손, 딸이 돕는다)", () => {
  it("L1: 기한이 가장 급한 종이 경로 건이고, 같은 날 약국 건과 한 묶음이다", () => {
    const r = findGaps(self("u_lee"));
    const cases = casesOf("u_lee");
    const l1 = at(cases, "서구중앙병원", "2023-12-13")!;
    expect(l1).toMatchObject({ route: "paper", blocked: "BEFORE_LAUNCH", stage: "found", paid: 412500, urgent: true, hospitalType: "hospital" });
    expect(l1.daysLeft).toBe(16);
    expect(l1.missing.map((m) => m.id)).toEqual(expect.arrayContaining(["receipt", "kcd", "diagnosis"]));
    expect(l1.note).toContain("입원");
    expect(cases[0].id).toBe(l1.id);
    // 같은 날 처방 조제: 노후실손은 외래와 합쳐 한 번만 공제하므로 묶음으로 본다
    const fill = at(cases, "내당약국", "2023-12-13")!;
    expect(fill.groupKey).toBe(l1.groupKey);
    expect(l1.groupMates).toEqual([fill.id]);
    expect(fill.estimate.high).toBeGreaterThan(0);
    expect(r.summary.urgent).toBe(2);
    expect(r.summary.nearestDeadline).toBe("2026-12-13");
    // 노후실손은 급여와 비급여의 자기부담률이 달라 범위가 벌어진다
    expect(l1.estimate.low).toBeLessThan(l1.estimate.high);
    expect(r.summary.low).toBeLessThan(r.summary.high);
  });

  it("L4: 당뇨 정기 진료는 날짜에 따라 실손24 와 종이 경로로 갈린다", () => {
    findGaps(self("u_lee"));
    const cases = casesOf("u_lee");
    const clinic = cases.filter((c) => c.hospitalName === "내당내과의원");
    const pharmacy = cases.filter((c) => c.hospitalName === "내당약국");
    expect(clinic.length).toBeGreaterThan(10);
    // 의원 연계일 2025-10-25 · 약국 연계일 2025-12-01
    for (const c of clinic) {
      expect(c.route, `의원 ${c.date}`).toBe(c.date >= "2025-10-25" ? "s24" : "paper");
      if (c.route === "paper") expect(c.blocked).toBe("BEFORE_LAUNCH");
    }
    for (const c of pharmacy) expect(c.route, `약국 ${c.date}`).toBe(c.date >= "2025-12-01" ? "s24" : "paper");
    // 2025-11-08: 의원은 전산으로, 같은 날 약국은 연계 전이라 종이로
    expect(at(cases, "내당내과의원", "2025-11-08")).toMatchObject({ route: "s24" });
    expect(at(cases, "내당약국", "2025-11-08")).toMatchObject({ route: "paper", blocked: "BEFORE_LINK" });
    expect(clinic.some((c) => c.route === "s24")).toBe(true);
    expect(clinic.some((c) => c.route === "paper")).toBe(true);
  });

  it("새로 찾으면 본인과 연결된 가족에게 알림이 간다 (건수 · 금액 범위 · 임박 건수)", () => {
    const r = findGaps(self("u_lee"));
    const mine = notificationsFor("u_lee").filter((n) => n.kind === "gap");
    expect(mine).toHaveLength(1);
    expect(mine[0].title).toBe(`받지 못한 보험금 ${r.found}건을 찾았어요`);
    expect(mine[0].body).toContain(`${r.summary.open}건`);
    expect(mine[0].body).toContain("2건은 청구 기한");
    expect(mine[0].body).toMatch(/[\d,]+원~[\d,]+원/);
    const daughter = notificationsFor("u_choi").filter((n) => n.kind === "gap");
    expect(daughter).toHaveLength(1);
    expect(daughter[0].title).toContain("이순돌 님");
    expect(daughter[0].body).toContain("마지막 보내기는 본인");
    // 연결되지 않은 가족에게는 가지 않는다
    expect(notificationsFor("u_park")).toHaveLength(0);
  });

  it("가족이 눌러도 된다 — 누른 사람이 감사 기록과 실손24 조회 이력에 남는다", () => {
    const r = findGaps(family("u_lee", "u_choi"));
    expect(r.found).toBeGreaterThan(0);
    expect(audits("gaps.find")).toEqual([expect.objectContaining({ actorId: "u_choi", subjectId: "u_lee" })]);
    expect(listInquiries()[0]).toMatchObject({ requesterId: "u_choi", patientId: "u_lee" });
    expect(getUser("u_lee")!.linked).toBe(1);
    expect(notificationsFor("u_lee").some((n) => n.kind === "gap")).toBe(true);
    // 딸 본인의 건은 생기지 않는다
    expect(casesOf("u_choi")).toEqual([]);
  });
});

describe("findGaps — 병원이 응답하지 않을 때", () => {
  it("조회하지 못한 병원을 알려 주고, 그 병원의 카드 결제는 종이 경로 + HOSPITAL_OFFLINE 으로 둔다. 다시 찾으면 바로 보낼 수 있게 바뀐다", () => {
    const dgu = findHospitalByName("달구벌대학교병원")!;
    setOnline(dgu.id, false);
    const r = findGaps(self("u_kim"));
    expect(r.unreachable).toEqual([expect.objectContaining({ hospitalId: dgu.id, hospitalName: dgu.name, reason: "HOSPITAL_OFFLINE" })]);
    expect(r.unreachable[0].message).toContain("나중에 다시 찾으면");
    const before = casesOf("u_kim");
    const mine = before.filter((c) => c.hospitalName === dgu.name);
    expect(mine).toHaveLength(3);
    for (const c of mine) {
      expect(c).toMatchObject({ route: "paper", blocked: "HOSPITAL_OFFLINE", foundBy: "card", visitId: null });
      // 화면이 "지금은 병원이 응답하지 않아요. 나중에 다시 찾으면 바로 보낼 수 있어요"라고 말할 수 있다
      if (c.open) expect(c.explain).toContain("지금은 병원이 응답하지 않아요");
    }
    // 카드 결제일(퇴원일)만 알아 입원인지 모른다 — 외래로 어림하고 금액이 크다는 덧말을 붙인다
    const k3 = mine.find((c) => c.paid === 704720)!;
    expect(k3).toMatchObject({ kind: "outpatient", date: "2026-05-01", endDate: "2026-05-01" });
    expect(k3.note).toContain("입원");

    setOnline(dgu.id, true);
    const again = findGaps(self("u_kim"));
    expect(again).toMatchObject({ created: 0, upgraded: 3, unreachable: [] });
    const after = casesOf("u_kim");
    expect(after).toHaveLength(before.length);
    for (const c of after.filter((x) => x.hospitalName === dgu.name)) {
      expect(c).toMatchObject({ route: "s24", blocked: null, foundBy: "card,s24" });
      expect(c.visitId).toBeTruthy();
    }
    // 같은 건이 병원 기록과 이어지면서 입원으로 바로잡힌다
    expect(after.find((c) => c.id === k3.id)).toMatchObject({ kind: "inpatient", date: "2026-04-30", endDate: "2026-05-01", note: null });
  });

  it("실손24 경로로 찾아 둔 건은 병원이 꺼져도 그대로 두고, 지금 보낼 수 없다는 것만 알린다", () => {
    findGaps(self("u_kim"));
    const dgu = findHospitalByName("달구벌대학교병원")!;
    const c = casesOf("u_kim").find((x) => x.hospitalName === dgu.name && x.open)!;
    expect(c.s24Now).toBeNull();
    setOnline(dgu.id, false);
    const off = caseView(self("u_kim"), c.id);
    expect(off).toMatchObject({ route: "s24", s24Now: "HOSPITAL_OFFLINE" });
    expect(off.explain).toContain("병원이 응답하지 않아요");
  });
});

describe("findGaps — 약관에 따른 건너뜀", () => {
  it("박말순(유병력자 실손)의 약국 건은 pharmacy_not_covered", () => {
    const r = findGaps(self("u_parkms"));
    const cases = casesOf("u_parkms");
    const fills = cases.filter((c) => c.kind === "pharmacy");
    expect(fills.length).toBeGreaterThan(20);
    for (const c of fills) {
      expect(c, `${c.date} ${c.paid}`).toMatchObject({ stage: "skipped", skipReason: "pharmacy_not_covered", open: false });
      expect(c.explain).toContain("약국");
    }
    // 대퇴골 골절 입원은 청구 대상이고, 손녀에게도 알림이 간다
    const hip = cases.find((c) => c.kind === "inpatient")!;
    expect(hip).toMatchObject({ stage: "found", route: "s24", paid: 1580160 });
    expect(r.found).toBe(cases.filter((c) => c.open).length);
    expect(notificationsFor("u_yoon").some((n) => n.kind === "gap")).toBe(true);
  });

  it("정만복·한옥분: 이미 청구한 이력과 맞는 건은 빠지고, 실손24 건은 바로 보낼 수 있다", () => {
    for (const id of ["u_jung", "u_han"]) {
      const r = findGaps(self(id));
      const cases = casesOf(id);
      const history = claimHistory(getUser(id)!);
      for (const h of history) expect(at(cases, h.hospitalName, h.date), `${id} ${h.hospitalName} ${h.date}`).toMatchObject({ skipReason: "claimed" });
      expect(r.summary.sendable).toBeGreaterThan(0);
      expect(cases.filter((c) => c.open && c.nextAction === "send").every((c) => c.route === "s24")).toBe(true);
    }
    // 정만복의 도수치료(3만원 초과, 처방전 없음): 병원이 보낼 처방전이 없다는 것을 알려 주되 청구는 막지 않는다
    const manual = at(casesOf("u_jung"), "수성튼튼정형외과의원", "2026-06-20")!;
    expect(manual).toMatchObject({ route: "s24", nextAction: "send", missing: [] });
    expect(manual.s24DocTypes).toEqual(["receipt", "detail"]);
    expect(manual.docNotes.join(" ")).toContain("처방전이 없어요");
  });
});

describe("건 보기", () => {
  it("정렬: 청구 대상을 청구공백 점수 v2 높은 순(동점이면 기한 순)으로, 그 뒤에 청구 대상이 아닌 건", () => {
    // 6차 A08: 위험도(risk.score) 순에서 점수 v2(priority.score — @/lib/ai/priority byPriority) 순으로 바뀌었다. 위험도는 그대로 계산해 둔다
    findGaps(self("u_lee"));
    const cases = casesOf("u_lee");
    const open = cases.filter((c) => c.open);
    expect(cases.slice(0, open.length).every((c) => c.open)).toBe(true);
    for (let i = 1; i < open.length; i++) {
      const a = open[i - 1], b = open[i];
      expect(a.priority.score > b.priority.score || (a.priority.score === b.priority.score && a.deadline <= b.deadline), `${a.id} → ${b.id}`).toBe(true);
    }
    for (const c of cases) {
      expect(c.risk.score).toBeGreaterThanOrEqual(0);
      expect(c.risk.score).toBeLessThanOrEqual(100);
      expect(c.explain.length).toBeGreaterThan(5);
      expect(c.estimate.low).toBeLessThanOrEqual(c.estimate.high);
      expect(c.docs).toEqual([]);
      if (c.open) expect(c.estimate.high).toBeGreaterThan(0);
      else expect(c.nextAction).toBe("none");
    }
    const s = summaryFor("u_lee")!;
    expect(s.open).toBe(open.length);
    expect(s.low).toBe(open.reduce((n, c) => n + c.estimate.low, 0));
    expect(s.high).toBe(open.reduce((n, c) => n + c.estimate.high, 0));
    // 6차(5차 남은 한계): 혼자 보내면 0원인데 짝 건을 지금 함께 담을 수 없는 건(이순돌 내당약국 2026-06-30)은 sendable 이 아니라 waitMate 로 센다
    expect(s.sendable + s.waitMate + s.needDocs + s.review).toBe(s.open);
    expect(s.waitMate).toBe(1);
    expect(s.drafts).toBe(0);
    expect(s.skipped).toBe(cases.length - open.length);
  });

  it("caseView 는 화면이 바로 쓸 수 있는 모양을 돌려준다", () => {
    findGaps(self("u_han"));
    const c = casesOf("u_han").find((x) => x.route === "s24" && x.open)!;
    const v = caseView(self("u_han"), c.id);
    expect(v).toEqual(c);
    expect(v).toMatchObject({ userId: "u_han", planLabel: expect.any(String), claimId: null, zeroReason: null });
    expect(Object.keys(v)).toEqual(expect.arrayContaining([
      "estimate", "deadline", "daysLeft", "urgent", "risk", "required", "missing", "docs", "nextAction", "explain", "groupMates", "hospital", "s24Now",
    ]));
    expect(v.required.length).toBeGreaterThan(0);
    // 내부용 열은 싣지 않는다
    expect(v).not.toHaveProperty("cardPaymentId");
  });
});

describe("접근 통제", () => {
  it("남의 건·서류·청구서는 어떤 함수로도 볼 수도 바꿀 수도 없다 (404)", async () => {
    findGaps(self("u_lee"));
    const theirs = casesOf("u_lee").find((c) => c.open && c.nextAction === "send")!;
    const claim = draftClaim(self("u_lee"), [theirs.id]);
    const kim = self("u_kim");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

    expect(await status(() => caseView(kim, theirs.id))).toBe(404);
    expect(await status(() => draftClaim(kim, [theirs.id]))).toBe(404);
    expect(await status(() => uploadDoc(kim, png, "photo", { caseId: theirs.id }))).toBe(404);
    expect(await status(() => fetchFromHospitalApp(kim, theirs.id, "receipt"))).toBe(404);
    expect(await status(() => demoPhoto(kim, theirs.id, "receipt", 1))).toBe(404);
    expect(await status(() => claimView(kim, claim.id))).toBe(404);
    expect(await status(() => sendClaim(kim, claim.id))).toBe(404);
    expect(await status(() => discardDraft(kim, claim.id))).toBe(404);
    expect(await status(() => retryReview(kim, claim.id))).toBe(404);
    expect(await status(() => confirmDoc(kim, "doc_없는서류", {}))).toBe(404);
    expect(await status(() => removeDoc(kim, "doc_없는서류"))).toBe(404);
    expect(await status(() => docDetail(kim, "doc_없는서류"))).toBe(404);
    expect(await status(() => docImage(kim, "doc_없는서류"))).toBe(404);
    // 아무것도 바뀌지 않았다
    // (v3 5차 L5-2: 고른 건의 같은 날 짝 건도 청구서에 함께 담긴다 — 전에는 고른 한 건만 담긴다고 기대했다. 여기서 볼 것은 '그대로인가'다)
    expect(claim.caseIds).toContain(theirs.id);
    expect(claimView(self("u_lee"), claim.id)).toMatchObject({ state: "draft", caseIds: claim.caseIds });
    expect(casesOf("u_kim")).toEqual([]);
    expect(claimsOf("u_kim")).toEqual([]);
  });

  it("내역 확인만 허락받은 가족은 볼 수는 있어도 청구서를 만들거나 서류를 올릴 수 없다 (403)", async () => {
    const son = getUser("u_park")!, kim = getUser("u_kim")!;
    const id = requestDelegation(son, kim.phone, "아들", "view");
    decideDelegation(kim, id, "approve");
    const viewer = family("u_kim", "u_park");
    expect(viewer).toMatchObject({ canDraft: false, canSend: false });

    // 조회 권한이면 찾기와 보기는 된다
    const r = findGaps(viewer);
    expect(r.found).toBeGreaterThan(0);
    const c = casesOf("u_kim").find((x) => x.nextAction === "send")!;
    expect(caseView(viewer, c.id).id).toBe(c.id);

    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    expect(await status(() => draftClaim(viewer, [c.id]))).toBe(403);
    expect(await status(() => uploadDoc(viewer, png, "photo"))).toBe(403);
    expect(await status(() => fetchFromHospitalApp(viewer, c.id, "receipt"))).toBe(403);
    expect(await status(() => demoPhoto(viewer, c.id, "receipt", 1))).toBe(403);
    // 본인이 만든 청구서도 가족은 보낼 수도 지울 수도 없다
    const claim = draftClaim(self("u_kim"), [c.id]);
    expect(await status(() => sendClaim(viewer, claim.id))).toBe(403);
    expect(await status(() => discardDraft(viewer, claim.id))).toBe(403);
    expect(claimView(viewer, claim.id).state).toBe("draft");
  });
});
