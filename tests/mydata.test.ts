/**
 * 가상 마이데이터(카드 결제내역)·가상 신용정보원(청구·지급 이력) 테스트.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { AppError, getUser, listUsers, policiesOf } from "@/lib/core";
import { db, resetDemo, today } from "@/lib/db";
import { createVisit, findHospitalByName, getHospital, itemsOf, seededClaimedVisits, visitsOfPatient } from "@/lib/hospital";
import { cardPayments, claimHistory, recordClaim } from "@/lib/mydata";
import { pastPayout } from "@/lib/mydata/payout";
import { patientTotal, type Policy, type User, type Visit, type VisitItem } from "@/lib/types";

const user = (id: string): User => getUser(id)!;
const SINCE = "2023-11-27";
const SENIORS = ["u_kim", "u_lee", "u_jung", "u_han", "u_parkms"];
const at = (u: User, hospitalName: string) => {
  const h = findHospitalByName(hospitalName)!;
  return visitsOfPatient(u).filter((v) => v.hospitalId === h.id);
};
const key = (date: string, merchant: string, amount: number) => `${date}|${merchant}|${amount}`;
const rowCount = (table: string, userId: string) =>
  (db().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE userId = ?`).get(userId) as { n: number }).n;
const catchApp = (fn: () => unknown): AppError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("AppError 가 나지 않았다");
};

beforeEach(() => resetDemo());

describe("카드 결제내역", () => {
  it("가입자마다: 카드로 낸 최근 3년 수납과 하나씩 맞고, 현금 결제는 없다", () => {
    expect(today()).toBe("2026-11-27");
    for (const id of SENIORS) {
      const u = user(id);
      const visits = visitsOfPatient(u);
      const pays = cardPayments(u);
      const expected = visits.filter((v) => v.paidBy === "card" && v.endDate >= SINCE);
      expect(pays.length, id).toBe(expected.length);
      expect(pays.length).toBeGreaterThan(15);
      // 가맹점명 = 병원 상호, 금액 = 환자부담 총액, 결제일 = 통원·조제일 또는 퇴원일
      expect(pays.map((p) => key(p.date, p.merchant, p.amount)).sort())
        .toEqual(expected.map((v) => key(v.endDate, getHospital(v.hospitalId)!.name, patientTotal(v))).sort());
      for (const p of pays) {
        expect(Object.keys(p).sort()).toEqual(["amount", "date", "id", "merchant", "userId"]);
        expect(p.userId).toBe(id);
        expect(p.id).toMatch(/^cp_\d{5}$/);
        expect(p.date >= SINCE && p.date <= today()).toBe(true);
        expect(p.amount).toBeGreaterThan(0);
      }
      // 최근 것부터
      for (let i = 1; i < pays.length; i++) expect(pays[i - 1].date >= pays[i].date).toBe(true);
      expect(new Set(pays.map((p) => p.id)).size).toBe(pays.length);
      // 3년이 넘은 결제는 카드사에는 있지만(테이블) 조회에는 나오지 않는다
      expect(rowCount("md_card_payments", id)).toBe(visits.filter((v) => v.paidBy === "card").length);
      expect(visits.some((v) => v.paidBy === "card" && v.endDate < SINCE)).toBe(true);
    }
  });

  it("닻: 김영자 K1(카드)은 결제내역에 있고, K5(현금)는 없다", () => {
    const kim = user("u_kim");
    const pays = cardPayments(kim);
    const k1 = at(kim, "수성튼튼정형외과의원").find((v) => v.date === "2024-01-12")!;
    expect(k1.paidBy).toBe("card");
    expect(pays.filter((p) => p.date === "2024-01-12" && p.merchant === "수성튼튼정형외과의원"))
      .toMatchObject([{ amount: patientTotal(k1), userId: "u_kim" }]);
    expect(patientTotal(k1)).toBe(97200);

    const k5 = at(kim, "수성맑은빛안과의원")[0];
    expect(k5.paidBy).toBe("cash");
    expect(pays.some((p) => p.merchant === "수성맑은빛안과의원")).toBe(false);
    expect(pays.some((p) => p.date === k5.date && p.amount === patientTotal(k5))).toBe(false);
    // 김영자의 현금 결제는 그 한 건뿐
    expect(pays).toHaveLength(visitsOfPatient(kim).filter((v) => v.endDate >= SINCE).length - 1);

    // 입원은 퇴원일에 결제된다 (백내장 입원 K3: 2026-04-30 ~ 2026-05-01)
    const k3 = at(kim, "달구벌대학교병원").find((v) => v.kind === "inpatient")!;
    expect(pays.find((p) => p.merchant === "달구벌대학교병원" && p.amount === patientTotal(k3))).toMatchObject({ date: k3.endDate });
    expect(pays.some((p) => p.merchant === "달구벌대학교병원" && p.date === k3.date)).toBe(false);
  });

  it("남의 결제는 섞이지 않고, 진료 기록이 없는 가족 계정은 비어 있다", () => {
    const seen = new Set<string>();
    for (const id of SENIORS) {
      for (const p of cardPayments(user(id))) {
        expect(seen.has(p.id)).toBe(false);
        seen.add(p.id);
      }
    }
    for (const u of listUsers().filter((x) => x.role === "family")) expect(cardPayments(u)).toEqual([]);
  });

  it("병원에서 새로 카드로 수납하면 다음 조회에 잡힌다 (현금 수납은 잡히지 않는다)", () => {
    const kim = user("u_kim");
    const before = cardPayments(kim);
    const eye = findHospitalByName("수성맑은빛안과의원")!;
    const code = itemsOf(at(kim, eye.name)[0].id)[0].code;
    const make = (paidBy: "card" | "cash", date: string) => {
      const v = createVisit({ hospitalId: eye.id, patientName: kim.name, patientBirth: kim.birth, date, kind: "outpatient", paidBy, picks: [{ code }] });
      if ("error" in v) throw new Error(v.error);
      return v;
    };
    const card = make("card", "2026-11-26");
    make("cash", "2026-11-27");
    const after = cardPayments(kim);
    expect(after).toHaveLength(before.length + 1);
    expect(after[0]).toMatchObject({ date: "2026-11-26", merchant: eye.name, amount: patientTotal(card), userId: "u_kim" });
    expect(after.slice(1)).toEqual(before);
    // 다시 조회해도 두 번 쌓이지 않는다
    expect(cardPayments(kim)).toEqual(after);
    // 가족 계정도 병원에 다녀와 카드로 내면 결제가 생긴다
    const park = user("u_park");
    const v = createVisit({ hospitalId: eye.id, patientName: park.name, patientBirth: park.birth, date: "2026-11-20", kind: "outpatient", paidBy: "card", picks: [{ code }] });
    expect("error" in v).toBe(false);
    expect(cardPayments(park)).toMatchObject([{ merchant: eye.name, date: "2026-11-20" }]);
  });

  it("처음으로 되돌리면 똑같은 내역이 다시 만들어진다", () => {
    const first = SENIORS.map((id) => cardPayments(user(id)));
    resetDemo();
    expect(SENIORS.map((id) => cardPayments(user(id)))).toEqual(first);
  });
});

describe("청구·지급 이력", () => {
  it("예전에 청구한 것으로 심어 둔 진료가 이력에 있다", () => {
    let total = 0;
    for (const id of SENIORS) {
      const u = user(id);
      const seeded = seededClaimedVisits(u);
      const history = claimHistory(u);
      expect(history.length, id).toBe(seeded.length);
      total += history.length;
      expect(history.map((h) => `${h.hospitalName}|${h.date}|${h.endDate}`).sort())
        .toEqual(seeded.map((v) => `${getHospital(v.hospitalId)!.name}|${v.date}|${v.endDate}`).sort());
      for (let i = 1; i < history.length; i++) expect(history[i - 1].date >= history[i].date).toBe(true);
      for (const h of history) {
        const v = seeded.find((x) => getHospital(x.hospitalId)!.name === h.hospitalName && x.date === h.date)!;
        expect(h.userId).toBe(id);
        expect(h.id).toMatch(/^ch_\d{5}$/);
        // 지급액은 낸 돈보다 적다 (공제·자기부담만큼)
        expect(h.paidAmount).toBeGreaterThanOrEqual(0);
        expect(h.paidAmount).toBeLessThan(patientTotal(v));
        expect(h.paidAmount % 10).toBe(0);
        expect(h.paidAmount).toBe(pastPayout(policiesOf(id)[0], getHospital(v.hospitalId)!.type, v, itemsOf(v.id)));
        expect(h.memo === null).toBe(h.paidAmount > 0);
        // 진료 2~21일 뒤, 창구 업무시간 안에 접수
        const day = h.claimedAt.slice(0, 10);
        expect(day > v.endDate && day <= today()).toBe(true);
        expect(h.claimedAt).toMatch(/^\d{4}-\d{2}-\d{2}T0[0-7]:\d{2}:00\.000Z$/);
        expect(["우체국 창구", "우체국보험 앱", "팩스", "우편"]).toContain(h.channel);
      }
    }
    expect(total).toBe(9);
    expect(claimHistory(user("u_parkms"))).toEqual([]);
    expect(claimHistory(user("u_park"))).toEqual([]);
  });

  it("닻: 김영자 K2(2024-12-27 수성튼튼정형외과의원)는 이미 청구한 이력이다", () => {
    const history = claimHistory(user("u_kim"));
    expect(history.map((h) => [h.hospitalName, h.date])).toEqual([
      ["수성튼튼정형외과의원", "2025-01-03"], ["수성튼튼정형외과의원", "2024-12-27"],
    ]);
    // 2012년 가입(통원 공제 의원 1만원)이라 1만원이 안 되는 진료는 청구해도 받은 돈이 없다
    for (const h of history) expect(h).toMatchObject({ paidAmount: 0, memo: "자기부담금(공제금액)보다 적어 지급액 없음" });
    // 미청구인 K1 은 이력에 없다
    expect(history.some((h) => h.date === "2024-01-12")).toBe(false);
  });

  it("지급액의 대략값: 판(세대)마다 다른 자기부담 구조를 따른다", () => {
    // 정만복 (3세대 선택형 + 도수 특약): 급여 1,900원은 공제 미만, 도수 90,000원은 max(2만, 30%) 를 뺀 63,000원
    const jung = claimHistory(user("u_jung"));
    expect(jung).toHaveLength(3);
    expect(jung.map((h) => h.paidAmount).sort((a, b) => a - b)).toEqual([56800, 63000, 63000]);
    // 한옥분 (4세대): 같은 날 종합병원 외래와 약국 조제를 함께 청구 — 접수일·채널이 같다
    const han = claimHistory(user("u_han"));
    expect(han.map((h) => h.hospitalName).sort()).toEqual(["대구시민종합병원", "대학로새봄약국"]);
    expect(han[0].claimedAt).toBe(han[1].claimedAt);
    expect(han[0].channel).toBe(han[1].channel);
    expect(han.find((h) => h.hospitalName === "대구시민종합병원")!.paidAmount).toBe(600 + 60000);
    expect(han.find((h) => h.hospitalName === "대학로새봄약국")!.paidAmount).toBe(3280);
    // 이순돌 (노후실손): 통원 3만원을 먼저 빼고 급여의 80%
    const lee = claimHistory(user("u_lee"));
    expect(lee.find((h) => h.hospitalName === "대구시민종합병원")!.paidAmount).toBe((85300 - 30000) * 0.8);
    expect(lee.find((h) => h.hospitalName === "대학로새봄약국")!.paidAmount).toBe(0);
  });

  it("pastPayout 모의 규칙", () => {
    const policy = (over: Partial<Policy>): Policy => ({
      id: "p", userId: "u", insurer: "", product: "", plan: "gen2a", variant: null, riderManual: 0, riderInjection: 0, riderMri: 0,
      startDate: "2012-01-01", status: "active", endDate: null, ...over,
    });
    const visit = (over: Partial<Visit>): Visit => ({
      id: "v", hospitalId: "h", receiptNo: "", chartNo: "", patientName: "", patientBirth: "", date: "2026-01-05", endDate: "2026-01-05",
      kind: "outpatient", dept: "", doctor: "", kcd: "", diagnosis: "", coveredSelf: 0, coveredInsurer: 0, fullSelf: 0, noncovered: 0,
      paidBy: "card", rxNo: null, ...over,
    });
    const item = (noncovered: number, tag: VisitItem["tag"]): VisitItem => ({
      visitId: "v", seq: 1, date: "2026-01-05", category: "기타", code: "X", name: "x", unitPrice: noncovered, qty: 1, days: 1, total: noncovered,
      coveredSelf: 0, coveredInsurer: 0, fullSelf: 0, noncovered, tag,
    });
    const out = visit({ coveredSelf: 20000, noncovered: 100000 });
    // 계약이 없으면 받은 것도 없다
    expect(pastPayout(undefined, "clinic", out, [])).toBe(0);
    // 2세대 초기: 종별 정액 공제 (의원 1만 / 병원 1.5만 / 상급종합 2만 / 약국 8천)
    expect(pastPayout(policy({}), "clinic", out, [])).toBe(110000);
    expect(pastPayout(policy({}), "general", out, [])).toBe(105000);
    expect(pastPayout(policy({}), "tertiary", out, [])).toBe(100000);
    expect(pastPayout(policy({}), "pharmacy", visit({ coveredSelf: 9000 }), [])).toBe(1000);
    expect(pastPayout(policy({}), "pharmacy", visit({ coveredSelf: 5000 }), [])).toBe(0);
    // 입원 90%
    expect(pastPayout(policy({}), "general", visit({ kind: "inpatient", coveredSelf: 200000, noncovered: 300000 }), [])).toBe(450000);
    // 보상 제외 항목(영양주사)은 빼고 계산한다
    expect(pastPayout(policy({}), "clinic", out, [item(50000, "nutrition")])).toBe(60000);
    // 표준형 20%
    expect(pastPayout(policy({ plan: "gen2b", variant: "standard" }), "clinic", out, [])).toBe(96000);
    // 3세대 선택형: max(1만, 급여 10% + 비급여 20%) = 22,000
    expect(pastPayout(policy({ plan: "gen3", variant: "select" }), "clinic", out, [])).toBe(98000);
    // 3세대, 도수 특약이 없으면 도수치료는 제외 / 있으면 max(2만, 30%)
    expect(pastPayout(policy({ plan: "gen3", variant: "select" }), "clinic", out, [item(100000, "manual")])).toBe(10000);
    expect(pastPayout(policy({ plan: "gen3", variant: "select", riderManual: 1 }), "clinic", out, [item(100000, "manual")])).toBe(10000 + 70000);
    // 4세대: 급여 max(1만, 20%) + 비급여 max(3만, 30%)
    expect(pastPayout(policy({ plan: "gen4" }), "clinic", out, [])).toBe(10000 + 70000);
    // 유병력자: max(2만, 30%), 약국은 보장하지 않는다
    expect(pastPayout(policy({ plan: "simple" }), "clinic", out, [])).toBe(84000);
    expect(pastPayout(policy({ plan: "simple" }), "pharmacy", visit({ coveredSelf: 30000 }), [])).toBe(0);
    // 노후실손 입원: 30만원을 먼저 뺀다
    expect(pastPayout(policy({ plan: "senior" }), "general", visit({ kind: "inpatient", coveredSelf: 500000, noncovered: 100000 }), []))
      .toBe(200000 * 0.8 + 100000 * 0.7);
  });

  it("recordClaim 뒤에는 이력에 보인다. 같은 건을 다시 넣어도 한 번만 남는다", () => {
    const kim = user("u_kim");
    const before = claimHistory(kim);
    const rec = {
      userId: "u_kim", hospitalName: "달구벌대학교병원", date: "2026-04-30", endDate: "2026-05-01",
      claimedAt: "2026-11-27T02:10:00.000Z", paidAmount: 512300, channel: "청구이음 → 실손24",
    };
    recordClaim(rec);
    const after = claimHistory(kim);
    expect(after).toHaveLength(before.length + 1);
    expect(after[0]).toMatchObject({ ...rec, memo: null });
    expect(after[0].id).toMatch(/^ch_\d{5}$/);
    expect(after.slice(1)).toEqual(before);
    recordClaim(rec);
    expect(claimHistory(kim)).toEqual(after);
    // endDate 를 생략하면 진료일과 같다. 다른 가입자의 이력에는 섞이지 않는다
    recordClaim({ userId: "u_parkms", hospitalName: "내당약국", date: "2026-11-01", claimedAt: "2026-11-27T02:11:00.000Z", paidAmount: 0, channel: "청구이음" });
    expect(claimHistory(user("u_parkms"))).toMatchObject([{ hospitalName: "내당약국", date: "2026-11-01", endDate: "2026-11-01", paidAmount: 0 }]);
    expect(claimHistory(kim)).toEqual(after);
    expect(new Set([...claimHistory(kim), ...claimHistory(user("u_parkms"))].map((h) => h.id)).size).toBe(after.length + 1);
    // 처음으로 되돌리면 시드만 남는다
    resetDemo();
    expect(claimHistory(kim)).toEqual(before);
  });

  it("recordClaim 은 모양이 틀린 기록을 받지 않는다", () => {
    const ok = { userId: "u_kim", hospitalName: "내당약국", date: "2026-11-01", claimedAt: "2026-11-27T02:11:00.000Z", paidAmount: 1000, channel: "청구이음" };
    const bads = [
      { ...ok, userId: "" }, { ...ok, hospitalName: " " }, { ...ok, date: "2026/11/01" }, { ...ok, endDate: "2026-10-01" },
      { ...ok, claimedAt: "어제" }, { ...ok, paidAmount: -1 }, { ...ok, paidAmount: Number.NaN }, { ...ok, channel: "" },
    ];
    for (const b of bads) expect(catchApp(() => recordClaim(b)).status, JSON.stringify(b)).toBe(400);
    expect(rowCount("md_claim_history", "u_kim")).toBe(2);
  });
});
