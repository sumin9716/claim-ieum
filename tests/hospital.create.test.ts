import { describe, expect, it } from "vitest";
import { resetDemo } from "@/lib/db";
import {
  buildDoc, createVisit, diagnosesFor, docTypesOf, drugCatalog, drugsOf, findHospitalByName, fullCatalog, getVisit, itemsOf,
  patientsAt, pharmacyPicksFor, visitsAt, visitsByRxNo, visitsOfPatient, type NewVisitInput,
} from "@/lib/hospital";
import { patientTotal, type Visit } from "@/lib/types";

const TODAY = "2026-11-27";
const id = (name: string) => findHospitalByName(name)!.id;
const OS = () => id("수성튼튼정형외과의원");
const NEW = { patientName: "홍길순", patientBirth: "1950-05-05" };

const base = (over: Partial<NewVisitInput> = {}): NewVisitInput => ({
  hospitalId: OS(), ...NEW, date: "2026-11-20", kind: "outpatient", paidBy: "card",
  picks: [{ code: "AA254" }, { code: "MM015" }, { code: "MM070" }, { code: "ZR122" }],
  ...over,
});
const errorOf = (r: Visit | { error: string }) => ("error" in r ? r.error : null);
const ok = (r: Visit | { error: string }): Visit => {
  if ("error" in r) throw new Error(r.error);
  return r;
};

describe("수납 등록 — 입력 검증", () => {
  it("없는 병원 · 이름 · 생년월일 · 날짜", () => {
    const before = visitsAt(OS()).length;
    expect(errorOf(createVisit(base({ hospitalId: "99999999" })))).toContain("병원");
    for (const patientName of ["홍", "Hong", "홍길동전우치전", "홍 길동", ""]) {
      expect(errorOf(createVisit(base({ patientName }))), patientName).toContain("한글 2~5자");
    }
    for (const patientBirth of ["19500505", "1950-13-01", "1950-02-30", "1850-01-01", "2030-01-01", ""]) {
      expect(errorOf(createVisit(base({ patientBirth }))), patientBirth).toContain("생년월일");
    }
    expect(errorOf(createVisit(base({ date: "2026-11-28" })))).toContain("앞날");
    expect(errorOf(createVisit(base({ date: "2026/11/20" })))).toContain("진료일");
    expect(errorOf(createVisit(base({ date: "2026-02-30" })))).toContain("진료일");
    expect(errorOf(createVisit(base({ patientBirth: "2026-11-25", date: "2026-11-20" })))).toContain("생년월일보다");
    expect(errorOf(createVisit(base({ endDate: "2026-11-22" })))).toContain("하루짜리");
    expect(errorOf(createVisit(base({ kind: "수술" as never })))).toContain("진료 종류");
    expect(errorOf(createVisit(base({ paidBy: "외상" as never })))).toContain("결제 수단");
    // 실패한 등록은 아무것도 남기지 않는다
    expect(visitsAt(OS())).toHaveLength(before);
    expect(visitsOfPatient({ name: NEW.patientName, birth: NEW.patientBirth })).toHaveLength(0);
    expect(patientsAt(OS()).some((p) => p.name === NEW.patientName)).toBe(false);
  });

  it("빈 picks · 카탈로그에 없는 코드 · 횟수와 일수 · 금액 상한", () => {
    expect(errorOf(createVisit(base({ picks: [] })))).toContain("하나 이상");
    expect(errorOf(createVisit(base({ picks: undefined as never })))).toContain("하나 이상");
    expect(errorOf(createVisit(base({ picks: [{ code: "XX999" }] })))).toContain("카탈로그에 없는");
    // 카탈로그에는 있지만 이 의원(정형외과)·외래에서는 쓸 수 없는 항목
    expect(errorOf(createVisit(base({ picks: [{ code: "AA157" }] })))).toContain("쓸 수 없는 항목");
    expect(errorOf(createVisit(base({ picks: [{ code: "ZM401" }] })))).toContain("쓸 수 없는 항목");
    expect(errorOf(createVisit(base({ picks: [{ code: "PH010" }] })))).toContain("쓸 수 없는 항목");
    for (const qty of [0, -1, 1.5, 100]) expect(errorOf(createVisit(base({ picks: [{ code: "AA254", qty }] }))), String(qty)).toContain("횟수");
    for (const days of [0, 366, 2.5]) expect(errorOf(createVisit(base({ picks: [{ code: "AA254", days }] }))), String(days)).toContain("일수");
    expect(errorOf(createVisit(base({ picks: [{ code: "ZR123", qty: 99, days: 365 }] })))).toContain("한도");
    expect(errorOf(createVisit(base({ picks: Array.from({ length: 61 }, () => ({ code: "AA254" })) })))).toContain("60줄");
    // 약만 있고 진료 항목이 없는 외래
    expect(errorOf(createVisit(base({ picks: [{ code: drugCatalog()[0].code }] })))).toContain("수납할 진료 항목");
  });

  it("기관 종류에 맞지 않는 수납", () => {
    expect(errorOf(createVisit(base({ kind: "pharmacy" })))).toContain("약국에서만");
    expect(errorOf(createVisit(base({ hospitalId: id("내당약국"), kind: "outpatient" })))).toContain("조제 수납만");
    expect(errorOf(createVisit(base({ kind: "inpatient", endDate: "2026-11-22" })))).toContain("입원 병동");
    const dgu = id("달구벌대학교병원");
    expect(errorOf(createVisit(base({ hospitalId: dgu, kind: "inpatient", date: "2026-11-20", endDate: "2026-11-19", picks: [{ code: "AB300" }] })))).toContain("퇴원일");
    expect(errorOf(createVisit(base({ hospitalId: dgu, kind: "inpatient", date: "2026-11-20", endDate: "2026-11-30", picks: [{ code: "AB300" }] })))).toContain("앞날");
    expect(errorOf(createVisit(base({ hospitalId: dgu, kind: "inpatient", date: "2026-11-20", endDate: "2026-11-22", picks: [{ code: "AB300", days: 9 }] })))).toContain("입원 기간");
    expect(errorOf(createVisit(base({ dept: "피부과" })))).toContain("진료과");
    expect(errorOf(createVisit(base({ kcd: "Q99.9" })))).toContain("질병분류기호");
  });
});

describe("수납 등록 — 정상 등록", () => {
  it("65세 이상 의원 외래: 본인부담 계산, 영수증번호·등록번호 발급, 서류", () => {
    resetDemo();
    const before = visitsAt(OS()).length;
    const v = ok(createVisit(base()));
    expect(v).toMatchObject({
      hospitalId: OS(), patientName: "홍길순", patientBirth: "1950-05-05", date: "2026-11-20", endDate: "2026-11-20",
      kind: "outpatient", dept: "정형외과", doctor: "마준혁", paidBy: "card", rxNo: null,
      // 급여 19,400원 → 65세 이상 10% (100원 미만 버림), 도수치료 80,000원은 비급여
      coveredSelf: 1900, coveredInsurer: 17500, fullSelf: 0, noncovered: 80000,
    });
    expect(v.id).toMatch(/^v\d{5}$/);
    expect(v.receiptNo).toMatch(/^202611-\d{5}$/);
    expect(v.chartNo).toMatch(/^\d{6}$/);
    expect(v.kcd).toBe("M17.9");
    expect(v).not.toHaveProperty("seedClaimed");
    expect(getVisit(v.id)).toEqual(v);
    expect(visitsAt(OS())).toHaveLength(before + 1);

    const items = itemsOf(v.id);
    expect(items.map((i) => i.code)).toEqual(["AA254", "MM015", "MM070", "ZR122"]);
    for (const i of items) {
      expect(i.total).toBe(i.unitPrice * i.qty * i.days);
      expect(i.coveredSelf + i.coveredInsurer + i.fullSelf + i.noncovered).toBe(i.total);
      expect(i.date).toBe("2026-11-20");
    }
    expect(items.reduce((s, i) => s + i.total, 0)).toBe(99400);
    expect(items[3]).toMatchObject({ tag: "manual", noncovered: 80000 });
    expect(patientTotal(v)).toBe(81900);

    expect(docTypesOf(v.id)).toEqual(["receipt", "detail", "visit_cert", "card_slip"]);
    expect(buildDoc(v.id, "receipt")!.truth).toMatchObject({ receiptNo: v.receiptNo, totalAmount: 99400, patientTotal: 81900 });
    expect(buildDoc(v.id, "receipt")!.formVersion).toBe("2024");
    expect(buildDoc(v.id, "prescription")).toBeNull();
  });

  it("같은 환자는 등록번호가 그대로고 영수증번호·id 는 새로 나온다. 65세 미만은 정률 30%", () => {
    const a = ok(createVisit(base({ date: "2026-11-21" })));
    const b = ok(createVisit(base({ date: "2026-11-21", paidBy: "cash", picks: [{ code: "AA254" }] })));
    expect(b.chartNo).toBe(a.chartNo);
    expect(b.receiptNo).not.toBe(a.receiptNo);
    expect(b.id).not.toBe(a.id);
    expect(b).toMatchObject({ coveredSelf: 1500, coveredInsurer: 11500, paidBy: "cash" });
    expect(docTypesOf(b.id)).not.toContain("card_slip");
    expect(patientsAt(OS()).filter((p) => p.name === "홍길순")).toMatchObject([{ chartNo: a.chartNo, visits: 3 }]);

    const young = ok(createVisit(base({ patientName: "나젊음", patientBirth: "1990-01-01", picks: [{ code: "AA254" }], kcd: "M54.5" })));
    expect(young).toMatchObject({ coveredSelf: 3900, coveredInsurer: 9100, kcd: "M54.5", diagnosis: "요통" });
    expect(young.chartNo).not.toBe(a.chartNo);

    // 이미 있던 환자(김영자)는 시드된 등록번호를 그대로 쓴다
    const kim = visitsOfPatient({ name: "김영자", birth: "1948-03-12" }).find((v) => v.hospitalId === OS())!;
    const again = ok(createVisit(base({ patientName: "김영자", patientBirth: "1948-03-12", date: TODAY })));
    expect(again.chartNo).toBe(kim.chartNo);
    expect(visitsAt(OS())[0].id).toBe(again.id);
  });

  it("외래 처방 → 교부번호 발급 → 약국 조제가 같은 번호로 이어진다", () => {
    const [amlo] = drugCatalog().filter((d) => d.name.startsWith("암로디핀"));
    const clinic = id("범어든든내과의원");
    const out = ok(createVisit({
      hospitalId: clinic, ...NEW, date: "2026-11-25", kind: "outpatient", paidBy: "card",
      picks: [{ code: "AA254" }, { code: amlo.code, qty: 1, days: 30 }],
    }));
    expect(out.rxNo).toMatch(/^20261125-제\d{5}호$/);
    expect(out).toMatchObject({ coveredSelf: 1500, kcd: "I10", dept: "내과" });
    expect(itemsOf(out.id).map((i) => i.code)).toEqual(["AA254"]);
    expect(drugsOf(out.id)).toMatchObject([{ name: amlo.name, dose: "1정", perDay: 1, days: 30 }]);
    expect(docTypesOf(out.id)).toEqual(["simple_receipt", "detail", "prescription", "visit_cert", "card_slip"]);
    expect(buildDoc(out.id, "prescription")!.truth).toMatchObject({ hospitalCode: clinic, kcd: "I10", rxNo: out.rxNo, totalAmount: null });

    // 약국 화면의 미리 채우기
    const picks = pharmacyPicksFor(out.rxNo!);
    expect(picks.map((p) => p.code)).toEqual([amlo.code, "PH010", "PH020", "PH104", "PH030"]);
    expect(pharmacyPicksFor("없는번호")).toEqual([]);

    const pharmacy = id("범어한마음약국");
    // 다른 사람이 들고 온 처방전은 안 된다
    expect(errorOf(createVisit({
      hospitalId: pharmacy, patientName: "남의약", patientBirth: "1960-01-01", date: "2026-11-25", kind: "pharmacy", paidBy: "card",
      picks, rxNo: out.rxNo!,
    }))).toContain("다른 환자");
    expect(errorOf(createVisit({ hospitalId: pharmacy, ...NEW, date: "2026-11-25", kind: "pharmacy", paidBy: "card", picks, rxNo: "20261125-제99999호" }))).toContain("찾지 못했어요");

    // 교부번호를 적지 않아도 그 환자의 최근 미조제 처방전을 찾아 잇는다
    const med = ok(createVisit({ hospitalId: pharmacy, ...NEW, date: "2026-11-26", kind: "pharmacy", paidBy: "cash", picks }));
    expect(med).toMatchObject({ kind: "pharmacy", dept: "약국", rxNo: out.rxNo, kcd: "I10", diagnosis: out.diagnosis, doctor: "여다은" });
    // 약품비 330×30 + 조제료 7,300 = 17,200원 → 65세 이상 12,000원 초과 30%
    expect(med.coveredSelf + med.coveredInsurer).toBe(17200);
    expect(med.coveredSelf).toBe(5100);
    expect(itemsOf(med.id).map((i) => i.category)).toEqual(["약품비", "조제기본료", "복약지도료", "조제료", "관리료"]);
    expect(itemsOf(med.id)[0]).toMatchObject({ unitPrice: 330, qty: 1, days: 30, total: 9900 });
    expect(drugsOf(med.id)).toMatchObject([{ name: amlo.name, perDay: 1, days: 30 }]);
    expect(visitsByRxNo(out.rxNo!).map((v) => v.id)).toEqual([out.id, med.id]);
    expect(docTypesOf(med.id)).toEqual(["pharmacy_receipt"]);
    expect(buildDoc(med.id, "pharmacy_receipt")!.truth).toMatchObject({ totalAmount: 17200, patientTotal: 5100 });

    // 한 처방전은 한 번만 조제한다
    expect(errorOf(createVisit({ hospitalId: pharmacy, ...NEW, date: "2026-11-26", kind: "pharmacy", paidBy: "cash", picks, rxNo: out.rxNo! }))).toContain("이미 조제");
  });

  it("약국: 조제료만 골라도 이어진 처방전대로 약품비가 들어간다. 처방전이 없으면 교부번호 없이 등록된다", () => {
    const clinic = id("내당내과의원");
    const [metformin] = drugCatalog().filter((d) => d.name.startsWith("메트포르민"));
    const who = { patientName: "약받는이", patientBirth: "1980-02-02" };
    const out = ok(createVisit({
      hospitalId: clinic, ...who, date: "2026-11-24", kind: "outpatient", paidBy: "card", kcd: "E11.9",
      picks: [{ code: "AA254" }, { code: "DA228" }, { code: metformin.code, qty: 2, days: 14 }],
    }));
    const med = ok(createVisit({
      hospitalId: id("내당약국"), ...who, date: "2026-11-24", kind: "pharmacy", paidBy: "card",
      picks: [{ code: "PH010" }, { code: "PH020" }, { code: "PH103" }, { code: "PH030" }],
    }));
    expect(med.rxNo).toBe(out.rxNo);
    expect(med.kcd).toBe("E11.9");
    expect(itemsOf(med.id).find((i) => i.category === "약품비")).toMatchObject({ name: metformin.name, qty: 2, days: 14, total: 2800 });
    // 65세 미만: 약국 30%
    expect(med.coveredSelf).toBe(Math.floor(((2800 + 6100) * 0.3) / 100) * 100);

    // 처방전 사용기간(3일)이 지난 뒤에는 잇지 않는다
    const out2 = ok(createVisit({
      hospitalId: clinic, ...who, date: "2026-11-10", kind: "outpatient", paidBy: "card",
      picks: [{ code: "AA254" }, { code: metformin.code, qty: 2, days: 7 }],
    }));
    const late = ok(createVisit({
      hospitalId: id("내당약국"), ...who, date: "2026-11-20", kind: "pharmacy", paidBy: "card",
      picks: [{ code: metformin.code, qty: 2, days: 7 }, { code: "PH010" }],
    }));
    expect(out2.rxNo).toBeTruthy();
    expect(late).toMatchObject({ rxNo: null, kcd: "", diagnosis: "" });
    expect(docTypesOf(late.id)).toEqual(["pharmacy_receipt", "card_slip"]);
  });

  it("입원: 입원료·식대는 일수를 비우면 입원 기간만큼, 본인부담 20%", () => {
    const dgu = id("달구벌대학교병원");
    const v = ok(createVisit({
      hospitalId: dgu, patientName: "입원환자", patientBirth: "1970-07-07", date: "2026-11-10", endDate: "2026-11-13",
      kind: "inpatient", paidBy: "card", dept: "정형외과", kcd: "S72.00",
      picks: [{ code: "AB300" }, { code: "AZ010", qty: 3 }, { code: "KK052", days: 3 }, { code: "ZB190", days: 2 }, { code: "ZC003" }],
    }));
    expect(v).toMatchObject({ kind: "inpatient", date: "2026-11-10", endDate: "2026-11-13", dept: "정형외과", doctor: "기현우", kcd: "S72.00" });
    expect(v.receiptNo.slice(0, 6)).toBe("202611");
    expect(v.chartNo).toMatch(/^\d{8}$/);
    const items = itemsOf(v.id);
    expect(items[0]).toMatchObject({ code: "AB300", days: 3, total: 204000 });
    expect(items[1]).toMatchObject({ code: "AZ010", qty: 3, days: 3, total: 43200 });
    const covered = 204000 + 43200 + 36900;
    expect(v.coveredSelf).toBe(covered * 0.2);
    expect(v.coveredInsurer).toBe(covered * 0.8);
    expect(v.noncovered).toBe(303000);
    expect(items.find((i) => i.code === "ZB190")).toMatchObject({ tag: "upper_room", noncovered: 300000 });
    expect(docTypesOf(v.id)).toEqual(["receipt", "detail", "admission_cert", "card_slip"]);
    expect(buildDoc(v.id, "admission_cert")!.truth).toMatchObject({ periodStart: "2026-11-10", periodEnd: "2026-11-13", kcd: "S72.00" });
    expect(errorOf(createVisit({
      hospitalId: dgu, patientName: "입원환자", patientBirth: "1970-07-07", date: "2026-11-10", endDate: "2026-11-13",
      kind: "inpatient", paidBy: "card", picks: [{ code: "AB300" }, { code: drugCatalog()[0].code }],
    }))).toContain("입원 투약");
  });

  it("진료과를 적지 않으면 고른 항목에 맞는 과로, 상병은 그 과의 대표 상병으로", () => {
    const city = id("대구시민종합병원");
    const checkup = ok(createVisit({
      hospitalId: city, patientName: "검진받음", patientBirth: "1965-03-03", date: "2026-11-18", kind: "outpatient", paidBy: "card",
      picks: [{ code: "ZK101" }, { code: "ZK130" }],
    }));
    expect(checkup).toMatchObject({ dept: "건강검진", kcd: "Z00.0", coveredSelf: 0, noncovered: 340000 });
    expect(itemsOf(checkup.id).every((i) => i.tag === "checkup")).toBe(true);
    expect(diagnosesFor(city).map((d) => d.kcd)).toEqual(expect.arrayContaining(["J18.9", "E03.9", "Z00.0"]));
    expect(diagnosesFor(id("내당약국"))).toEqual([]);
    expect(fullCatalog().length).toBeGreaterThan(100);
  });

  it("처음으로 되돌리면 등록한 수납은 사라진다", () => {
    expect(visitsOfPatient({ name: NEW.patientName, birth: NEW.patientBirth }).length).toBeGreaterThan(0);
    resetDemo();
    expect(visitsOfPatient({ name: NEW.patientName, birth: NEW.patientBirth })).toHaveLength(0);
    expect(patientsAt(OS()).some((p) => p.name === NEW.patientName)).toBe(false);
    // 되돌린 뒤 첫 등록의 id 는 시드 다음 번호
    const total = [...new Set(visitsAt(OS()).map((v) => v.hospitalId))].length;
    expect(total).toBe(1);
    const v = ok(createVisit(base()));
    expect(Number(v.id.slice(1))).toBeGreaterThan(250);
  });
});
