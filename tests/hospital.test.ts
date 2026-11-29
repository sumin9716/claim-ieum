import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { addDays, addYears, ageOn, daysBetween } from "@/lib/dates";
import { resetDemo, today } from "@/lib/db";
import {
  buildDoc, catalogFor, copayRuleOf, deptsOf, docTypesOf, drugsOf, findHospitalByName, getHospital, getVisit, hospitalSummaries,
  itemsOf, listHospitals, patientsAt, seededClaimedVisits, setLinkStatus, setOnline, visitsAt, visitsByRxNo, visitsOfPatient,
} from "@/lib/hospital";
import { synthesize } from "@/lib/hospital/synth";
import { PERSONAS } from "@/lib/personas";
import { patientTotal, type Visit, type VisitItem } from "@/lib/types";

const TODAY = "2026-11-27";
const who = (id: string) => {
  const p = PERSONAS.find((x) => x.id === id)!;
  return { name: p.name, birth: p.birth };
};
const KIM = who("u_kim"), LEE = who("u_lee"), JUNG = who("u_jung"), HAN = who("u_han"), PARK = who("u_parkms");
const SENIORS = [KIM, LEE, JUNG, HAN, PARK];

const allVisits = (): Visit[] => listHospitals().flatMap((h) => visitsAt(h.id));
const at = (p: { name: string; birth: string }, hospitalName: string) => {
  const h = findHospitalByName(hospitalName)!;
  return visitsOfPatient(p).filter((v) => v.hospitalId === h.id);
};
/** 청구 기한(진료일 — 입원은 퇴원일 — 의 3년 뒤 같은 날)까지 남은 날 */
const daysLeft = (v: Visit) => daysBetween(today(), addYears(v.endDate, 3));
const tagged = (v: Visit, tag: VisitItem["tag"]) => itemsOf(v.id).filter((i) => i.tag === tag);
const ago = (v: Visit) => daysBetween(v.date, today());

describe("가상 병원", () => {
  it("오늘은 고정되어 있다", () => expect(today()).toBe(TODAY));

  it("정해진 병원 15곳: 종별·연계 상태·연계일·자체 앱·영수증 서식", () => {
    const hs = listHospitals();
    expect(hs).toHaveLength(15);
    for (const h of hs) {
      expect(h.id).toMatch(/^37\d{6}$/);
      expect(h.bizNo).toMatch(/^\d{3}-\d{2}-\d{5}$/);
      expect(h.online).toBe(1);
      expect(h.linkedSince === null).toBe(h.linkStatus !== "linked");
      // 실제 업체명을 쓰지 않는다
      expect(h.emrVendor).toMatch(/A사|B사|C사|D사|자체 개발|청구프로그램 [PQ]/);
    }
    expect(new Set(hs.map((h) => h.id)).size).toBe(15);
    const row = (name: string) => {
      const h = findHospitalByName(name)!;
      return [h.type, h.dept, h.linkStatus, h.linkedSince, h.hasApp, h.receiptForm];
    };
    expect(row("달구벌대학교병원")).toEqual(["tertiary", "안과", "linked", "2024-10-25", 1, "standard"]);
    expect(row("대구시민종합병원")).toEqual(["general", "호흡기내과", "linked", "2024-10-25", 1, "standard"]);
    expect(row("서구중앙병원")).toEqual(["hospital", "신경과", "linked", "2024-10-25", 1, "standard"]);
    expect(row("칠곡효사랑병원")).toEqual(["hospital", "내과", "unlinked", null, 0, "standard"]);
    expect(row("수성튼튼정형외과의원")).toEqual(["clinic", "정형외과", "linked", "2025-11-10", 1, "standard"]);
    expect(row("범어든든내과의원")).toEqual(["clinic", "내과", "linked", "2026-02-01", 0, "simple"]);
    expect(row("내당내과의원")).toEqual(["clinic", "내과", "linked", "2025-10-25", 0, "simple"]);
    expect(row("미소가득치과의원")).toEqual(["clinic", "치과", "in_progress", null, 0, "standard"]);
    expect(row("수성맑은빛안과의원")).toEqual(["clinic", "안과", "unlinked", null, 0, "simple"]);
    expect(row("평리비뇨의학과의원")).toEqual(["clinic", "비뇨의학과", "unlinked", null, 0, "standard"]);
    expect(row("달서바른재활의학과의원")).toEqual(["clinic", "재활의학과", "unlinked", null, 1, "standard"]);
    expect(row("동성로맑은피부과의원")).toEqual(["clinic", "피부과", "unlinked", null, 0, "simple"]);
    expect(row("대학로새봄약국").slice(0, 5)).toEqual(["pharmacy", "약국", "linked", "2025-10-25", 0]);
    expect(row("내당약국").slice(0, 5)).toEqual(["pharmacy", "약국", "linked", "2025-12-01", 0]);
    expect(row("범어한마음약국").slice(0, 5)).toEqual(["pharmacy", "약국", "unlinked", null, 0]);
  });

  it("상호로 찾기는 공백을 무시한다", () => {
    expect(findHospitalByName("수성튼튼 정형외과의원")?.id).toBe(findHospitalByName("수성튼튼정형외과의원")!.id);
    expect(findHospitalByName("없는병원")).toBeUndefined();
    expect(findHospitalByName("")).toBeUndefined();
    expect(getHospital(null)).toBeUndefined();
    expect(getHospital("00000000")).toBeUndefined();
  });

  it("진료과와 카탈로그", () => {
    const dgu = findHospitalByName("달구벌대학교병원")!;
    expect(deptsOf(dgu.id)[0]).toBe("안과");
    expect(catalogFor(dgu.id, "inpatient").map((i) => i.code)).toEqual(expect.arrayContaining(["AB300", "SA511", "NA601"]));
    expect(catalogFor(dgu.id, "outpatient").map((i) => i.code)).not.toContain("AA154");
    const pharm = findHospitalByName("내당약국")!;
    expect(catalogFor(pharm.id).every((i) => i.depts.includes("약국"))).toBe(true);
    expect(catalogFor("00000000")).toEqual([]);
    // 시드된 모든 줄은 그 병원 카탈로그(또는 의약품)에 있는 항목이다
    for (const h of listHospitals()) {
      const codes = new Set(catalogFor(h.id).map((i) => i.code));
      for (const v of visitsAt(h.id)) {
        for (const i of itemsOf(v.id)) if (i.category !== "약품비") expect(codes.has(i.code), `${h.name} ${i.code}`).toBe(true);
      }
    }
  });
});

describe("불변식", () => {
  it("세부 항목 합 = 진료 합계, 줄마다 네 금액 합 = 총액 = 단가×횟수×일수", () => {
    const visits = allVisits();
    expect(visits.length).toBeGreaterThan(250);
    for (const v of visits) {
      const items = itemsOf(v.id);
      expect(items.length, v.id).toBeGreaterThan(0);
      items.forEach((i, k) => {
        expect(i.seq).toBe(k + 1);
        expect(i.total, `${v.id}#${i.seq}`).toBe(i.unitPrice * i.qty * i.days);
        expect(i.coveredSelf + i.coveredInsurer + i.fullSelf + i.noncovered, `${v.id}#${i.seq}`).toBe(i.total);
        for (const n of [i.coveredSelf, i.coveredInsurer, i.fullSelf, i.noncovered]) {
          expect(n).toBeGreaterThanOrEqual(0);
          expect(n % 10).toBe(0);
        }
        expect(i.date >= v.date && i.date <= v.endDate, `${v.id}#${i.seq} 일자`).toBe(true);
      });
      for (const k of ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered"] as const) {
        expect(items.reduce((s, i) => s + i[k], 0), `${v.id} ${k}`).toBe(v[k]);
      }
      expect(patientTotal(v)).toBeGreaterThan(0);
    }
  });

  it("날짜·종류·번호 형식", () => {
    const rxSeen = new Map<string, Visit[]>();
    for (const h of listHospitals()) {
      const visits = visitsAt(h.id);
      expect(new Set(visits.map((v) => v.receiptNo)).size, `${h.name} 영수증번호`).toBe(visits.length);
      // 최근 것부터
      for (let i = 1; i < visits.length; i++) expect(visits[i - 1].date >= visits[i].date).toBe(true);
      const chartOf = new Map<string, string>();
      for (const v of visits) {
        expect(v.receiptNo).toMatch(/^\d{6}-\d{5}$/);
        expect(v.receiptNo.slice(0, 6)).toBe(v.endDate.slice(0, 7).replace("-", ""));
        expect(v.date <= v.endDate && v.endDate <= TODAY).toBe(true);
        expect(v.kind === "pharmacy").toBe(h.type === "pharmacy");
        if (v.kind === "inpatient") {
          expect(v.endDate > v.date).toBe(true);
          expect(h.type).not.toBe("clinic");
        } else expect(v.endDate).toBe(v.date);
        expect(v.kcd).toMatch(/^[A-Z]\d{2}(\.\d{1,2})?$/);
        expect(v.diagnosis.length).toBeGreaterThan(1);
        expect(v.doctor).toMatch(/^[가-힣]{2,4}$/);
        expect(["card", "cash"]).toContain(v.paidBy);
        // 환자등록번호는 병원 안에서 환자마다 하나
        const key = `${v.patientName}|${v.patientBirth}`;
        expect(chartOf.get(key) ?? v.chartNo).toBe(v.chartNo);
        chartOf.set(key, v.chartNo);
        if (v.rxNo) {
          expect(v.rxNo).toMatch(/^\d{8}-제\d{5}호$/);
          expect(v.rxNo.slice(0, 8)).toBe(v.date.replace(/-/g, ""));
          rxSeen.set(v.rxNo, [...(rxSeen.get(v.rxNo) ?? []), v]);
          expect(drugsOf(v.id).length).toBeGreaterThan(0);
        } else expect(drugsOf(v.id)).toHaveLength(0);
      }
      expect(new Set(chartOf.values()).size).toBe(chartOf.size);
      expect(patientsAt(h.id)).toHaveLength(chartOf.size);
    }
    // 교부번호 하나에는 처방한 외래 1건과 (있으면) 약국 1건만 묶인다
    for (const [rxNo, vs] of rxSeen) {
      expect(vs.filter((v) => v.kind === "outpatient"), rxNo).toHaveLength(1);
      expect(vs.filter((v) => v.kind === "pharmacy").length, rxNo).toBeLessThanOrEqual(1);
      expect(new Set(vs.map((v) => `${v.patientName}|${v.patientBirth}|${v.date}|${v.kcd}`)).size).toBe(1);
    }
    // 약국 수납에는 언제나 처방전이 있다
    for (const v of allVisits()) if (v.kind === "pharmacy") expect(rxSeen.get(v.rxNo ?? "")?.length, v.id).toBe(2);
  });

  it("Visit 에는 시드 전용 열이 실리지 않는다", () => {
    const v = allVisits()[0];
    expect(v).not.toHaveProperty("seedClaimed");
    expect(getVisit(v.id)).toEqual(v);
    expect(getVisit("없는id")).toBeUndefined();
    expect(Object.keys(v).sort()).toEqual([
      "chartNo", "coveredInsurer", "coveredSelf", "date", "dept", "diagnosis", "doctor", "endDate", "fullSelf", "hospitalId", "id",
      "kcd", "kind", "noncovered", "paidBy", "patientBirth", "patientName", "receiptNo", "rxNo",
    ]);
  });

  it("65세 이상 정액제: 의원 총진료비 15,000원 이하 → 1,500원, 약국 총약제비 10,000원 이하 → 1,000원", () => {
    let clinic = 0, pharmacy = 0;
    for (const h of listHospitals()) {
      for (const v of visitsAt(h.id)) {
        const covered = v.coveredSelf + v.coveredInsurer;
        if (ageOn(v.patientBirth, v.date) < 65 || covered === 0) continue;
        if (h.type === "clinic" && covered <= 15000) {
          expect(v.coveredSelf, v.id).toBe(1500);
          expect(copayRuleOf(v.id)).toContain("정액 1,500원");
          clinic++;
        }
        if (h.type === "pharmacy" && covered <= 10000) {
          expect(v.coveredSelf, v.id).toBe(1000);
          pharmacy++;
        }
      }
    }
    expect(clinic).toBeGreaterThan(20);
    expect(pharmacy).toBeGreaterThan(10);
  });
});

describe("이야기 닻", () => {
  it("김영자 K1: 시행 전 의원 진료, 기한 30~60일, 도수치료 80,000원, 카드, 미청구, 병원 앱 있음", () => {
    const os = findHospitalByName("수성튼튼정형외과의원")!;
    const k1 = at(KIM, os.name).filter((v) => daysLeft(v) >= 30 && daysLeft(v) <= 60 && tagged(v, "manual").length > 0);
    expect(k1).toHaveLength(1);
    const v = k1[0];
    expect(ago(v)).toBe(1050);
    expect(v.date).toBe("2024-01-12");
    expect(v.date < "2024-10-25").toBe(true);
    expect(daysLeft(v)).toBe(46);
    expect(tagged(v, "manual")).toMatchObject([{ noncovered: 80000, total: 80000, category: "재활 및 물리치료료" }]);
    expect(v).toMatchObject({ kind: "outpatient", paidBy: "card", kcd: "M17.9", noncovered: 80000, coveredSelf: 17200 });
    expect(itemsOf(v.id).map((i) => i.category)).toEqual(expect.arrayContaining(["진찰료", "주사료", "재활 및 물리치료료"]));
    expect(os.hasApp).toBe(1);
    expect(seededClaimedVisits(KIM).map((x) => x.id)).not.toContain(v.id);
    // 처방전과 같은 날 약국 조제가 한 쌍
    expect(visitsByRxNo(v.rxNo!).map((x) => x.kind)).toEqual(["outpatient", "pharmacy"]);
  });

  it("김영자 K2: 예전에 이미 청구한 것으로 심어 둔 진료", () => {
    const claimed = seededClaimedVisits(KIM);
    expect(claimed.length).toBeGreaterThanOrEqual(1);
    const k2 = claimed.find((v) => ago(v) === 700)!;
    expect(k2).toMatchObject({ hospitalId: findHospitalByName("수성튼튼정형외과의원")!.id, kcd: "M54.5" });
    expect(itemsOf(k2.id).some((i) => i.category === "재활 및 물리치료료")).toBe(true);
    for (const v of claimed) expect(visitsOfPatient(KIM).some((x) => x.id === v.id)).toBe(true);
    // 가입하지 않은 사람은 심어 둔 청구가 없다
    expect(seededClaimedVisits({ name: "권도윤", birth: "1985-04-02" })).toEqual([]);
  });

  it("김영자 K3·K3b: 백내장 입원 1박과 경과 외래 + 같은 교부번호의 약국 조제", () => {
    const dgu = at(KIM, "달구벌대학교병원");
    const k3 = dgu.find((v) => v.kind === "inpatient")!;
    expect([ago(k3), daysBetween(k3.endDate, TODAY)]).toEqual([211, 210]);
    const cats = itemsOf(k3.id).map((i) => i.category);
    expect(cats).toEqual(expect.arrayContaining(["입원료", "처치 및 수술료", "검사료", "식대", "치료재료대"]));
    const lens = itemsOf(k3.id).find((i) => i.category === "치료재료대" && i.noncovered > 0)!;
    expect(lens.name).toContain("인공수정체");
    expect(lens.noncovered).toBeGreaterThanOrEqual(100000);
    expect(lens.noncovered).toBeLessThan(1000000);
    expect(k3.fullSelf).toBeGreaterThan(0);
    expect(k3.paidBy).toBe("card");
    expect(docTypesOf(k3.id)).toEqual(["receipt", "detail", "admission_cert", "card_slip"]);

    const k3b = dgu.find((v) => ago(v) === 203)!;
    expect(k3b.rxNo).toBeTruthy();
    const pair = visitsByRxNo(k3b.rxNo!);
    expect(pair).toHaveLength(2);
    expect(pair[1]).toMatchObject({ kind: "pharmacy", date: k3b.date, hospitalId: findHospitalByName("대학로새봄약국")!.id, kcd: k3b.kcd });
    expect(drugsOf(pair[1].id).map((d) => d.name)).toEqual(drugsOf(k3b.id).map((d) => d.name));
    expect(itemsOf(pair[1].id).map((i) => i.category)).toEqual(expect.arrayContaining(["약품비", "조제기본료", "복약지도료", "조제료", "관리료"]));
  });

  it("김영자 K5: 현금 결제 · 미연계 · 자체 앱 없음 · 비급여 검사", () => {
    const eye = findHospitalByName("수성맑은빛안과의원")!;
    const vs = at(KIM, eye.name);
    expect(vs).toHaveLength(1);
    expect(vs[0]).toMatchObject({ paidBy: "cash", kind: "outpatient" });
    expect(ago(vs[0])).toBe(30);
    expect(itemsOf(vs[0].id).some((i) => i.category === "검사료" && i.noncovered > 0)).toBe(true);
    expect([eye.linkStatus, eye.hasApp, eye.receiptForm]).toEqual(["unlinked", 0, "simple"]);
    expect(docTypesOf(vs[0].id)).toEqual(["simple_receipt", "detail", "visit_cert"]);
    // 김영자의 현금 결제는 이 한 건뿐 — 나머지는 카드 내역으로 찾을 수 있다
    expect(visitsOfPatient(KIM).filter((v) => v.paidBy === "cash")).toHaveLength(1);
  });

  it("김영자 K6~K10: 정액제 소액 다건, 영양주사, 예방접종, 잇몸 치료, 감기", () => {
    const beom = at(KIM, "범어든든내과의원");
    const htn = beom.filter((v) => v.kcd === "I10");
    expect(htn.length).toBeGreaterThanOrEqual(12);
    expect(htn.filter((v) => patientTotal(v) === 1500).length).toBeGreaterThanOrEqual(9);
    const meds = at(KIM, "범어한마음약국").filter((v) => v.kcd === "I10");
    expect(meds).toHaveLength(htn.length);
    for (const m of meds) expect(patientTotal(m)).toBe(1000);
    // 약 석 달 간격
    const gaps = htn.slice(1).map((v, i) => daysBetween(v.date, htn[i].date));
    for (const g of gaps) expect(g > 75 && g < 105).toBe(true);

    const k7 = beom.find((v) => tagged(v, "nutrition").length > 0)!;
    expect(tagged(k7, "nutrition")[0].noncovered).toBe(50000);
    expect(Math.abs(ago(k7) - 120)).toBeLessThanOrEqual(3);
    const k8 = beom.find((v) => tagged(v, "vaccine").length > 0)!;
    expect(Math.abs(ago(k8) - 400)).toBeLessThanOrEqual(3);
    expect(k8.coveredSelf).toBe(0);

    const dental = at(KIM, "미소가득치과의원");
    expect(dental.map(ago).sort((a, b) => a - b)).toEqual([88, 95]);
    expect(dental.some((v) => tagged(v, "dental_noncovered").length > 0)).toBe(true);
    expect(beom.some((v) => v.kcd === "J00" && v.rxNo)).toBe(true);
  });

  it("이순돌 L1: 기한 10~25일, 비급여 MRI 380,000원, 카드, 시행 전 병원 진료", () => {
    const seogu = findHospitalByName("서구중앙병원")!;
    const l1 = at(LEE, seogu.name).filter((v) => tagged(v, "mri").length > 0);
    expect(l1).toHaveLength(1);
    const v = l1[0];
    expect(v.date).toBe("2023-12-13");
    expect(daysLeft(v)).toBe(16);
    expect(daysLeft(v) >= 10 && daysLeft(v) <= 25).toBe(true);
    expect(tagged(v, "mri")).toMatchObject([{ noncovered: 380000, category: "MRI 진단료" }]);
    expect(v).toMatchObject({ paidBy: "card", kcd: "R42", coveredSelf: 32500, noncovered: 380000 });
    expect(v.date < "2024-10-25").toBe(true);
    expect(seogu.hasApp).toBe(1);
    expect(seededClaimedVisits(LEE).map((x) => x.id)).not.toContain(v.id);
  });

  it("이순돌 L2~L5: 폐렴 입원 6박, 전립선 초음파, 연계일 전후의 당뇨 진료, 건강검진", () => {
    const l2 = at(LEE, "대구시민종합병원").find((v) => v.kind === "inpatient")!;
    expect([ago(l2), daysBetween(l2.endDate, TODAY)]).toEqual([526, 520]);
    expect(l2).toMatchObject({ paidBy: "card", kcd: "J18.9" });
    expect(itemsOf(l2.id).find((i) => i.category === "입원료")).toMatchObject({ days: 6 });
    // 2차 검토 R2-9: 시연 핵심 건이라 보상 제외 항목(입·퇴원확인서 발급 수수료 포함)을 넣지 않는다 — 확정액이 어림 범위 안에 들게.
    // 예전 기대(확인서 발급 수수료 1줄)는 그 3,000원이 보상 제외라 확정액을 어림 아래로 끌어내렸다
    expect(tagged(l2, "certificate")).toHaveLength(0);
    expect(itemsOf(l2.id).filter((i) => i.tag != null && !["manual", "injection", "mri"].includes(i.tag))).toEqual([]);

    const l3 = at(LEE, "평리비뇨의학과의원").find((v) => ago(v) === 150)!;
    expect(itemsOf(l3.id).find((i) => i.category === "초음파 진단료")).toMatchObject({ noncovered: 65000 });
    expect(l3.paidBy).toBe("card");

    const dm = at(LEE, "내당내과의원");
    expect(dm.length).toBeGreaterThanOrEqual(12);
    expect(dm.some((v) => v.date < "2025-10-25")).toBe(true);
    expect(dm.some((v) => v.date >= "2025-10-25")).toBe(true);
    for (const v of dm) expect(itemsOf(v.id).some((i) => i.category === "검사료")).toBe(true);
    const gaps = dm.slice(1).map((v, i) => daysBetween(v.date, dm[i].date));
    for (const g of gaps) expect(g > 40 && g < 75).toBe(true);
    const meds = at(LEE, "내당약국").filter((v) => v.kcd === "E11.9");
    expect(meds).toHaveLength(dm.length);
    // 약국 연계일(2025-12-01)과 의원 연계일 사이에 낀 조제도 있다
    expect(meds.some((v) => v.date >= "2025-10-25" && v.date < "2025-12-01")).toBe(true);

    const l5 = at(LEE, "칠곡효사랑병원")[0];
    expect(Math.abs(ago(l5) - 300)).toBeLessThanOrEqual(3);
    expect(tagged(l5, "checkup").length).toBeGreaterThan(0);
    expect(l5.coveredSelf + l5.coveredInsurer).toBe(0);
  });

  it("정만복: 도수치료 12회, 체외충격파 3회, 영양주사 2회, 비급여 주사 3회, MRI 1회, 고혈압", () => {
    const os = at(JUNG, "수성튼튼정형외과의원");
    const manual = os.filter((v) => tagged(v, "manual").length > 0 && ago(v) >= 160 && ago(v) <= 300);
    expect(manual).toHaveLength(12);
    for (const v of manual) {
      const amount = tagged(v, "manual")[0].noncovered;
      expect(amount >= 70000 && amount <= 90000).toBe(true);
    }
    expect(new Set(manual.map((v) => v.noncovered)).size).toBeGreaterThan(1);
    expect(os.filter((v) => tagged(v, "injection").length > 0)).toHaveLength(3);
    expect(at(JUNG, "달서바른재활의학과의원").filter((v) => tagged(v, "manual").some((i) => i.name.includes("체외충격파")))).toHaveLength(3);
    expect(at(JUNG, "범어든든내과의원").filter((v) => tagged(v, "nutrition").length > 0)).toHaveLength(2);
    expect(at(JUNG, "서구중앙병원").filter((v) => tagged(v, "mri").length > 0)).toHaveLength(1);
    expect(at(JUNG, "범어든든내과의원").filter((v) => v.kcd === "I10").length).toBeGreaterThanOrEqual(10);
    // 일부는 이미 청구했다
    const claimed = seededClaimedVisits(JUNG);
    expect(claimed.length).toBeGreaterThan(0);
    expect(claimed.length).toBeLessThan(manual.length);
  });

  it("한옥분: 갑상선 3회+약국, 미용 2회, 검진, 접종, 무릎 4회, 감기 2회", () => {
    const city = at(HAN, "대구시민종합병원");
    const thyroid = city.filter((v) => v.kcd === "E03.9");
    expect(thyroid).toHaveLength(3);
    expect(thyroid.some((v) => itemsOf(v.id).some((i) => i.category === "초음파 진단료" && i.noncovered > 0))).toBe(true);
    expect(at(HAN, "대학로새봄약국")).toHaveLength(3);
    expect(city.filter((v) => tagged(v, "checkup").length > 0)).toHaveLength(1);
    const skin = at(HAN, "동성로맑은피부과의원");
    expect(skin).toHaveLength(2);
    for (const v of skin) expect(itemsOf(v.id).every((i) => i.tag === "cosmetic")).toBe(true);
    const beom = at(HAN, "범어든든내과의원");
    expect(beom.filter((v) => tagged(v, "vaccine").length > 0)).toHaveLength(1);
    const colds = beom.filter((v) => v.kcd === "J00" && ago(v) < 1096);
    expect(colds).toHaveLength(2);
    for (const c of colds) expect(visitsByRxNo(c.rxNo!).map((v) => v.kind)).toEqual(["outpatient", "pharmacy"]);
    const knee = at(HAN, "수성튼튼정형외과의원").filter((v) => ago(v) < 1096);
    expect(knee).toHaveLength(4);
    expect(knee.some((v) => tagged(v, "manual").length > 0)).toBe(true);
  });

  it("박말순: 대퇴골 골절 14박(고액), 재활 외래 3회, 치매 분기 진료 + 약국, 고혈압", () => {
    const dgu = at(PARK, "달구벌대학교병원");
    const hip = dgu.find((v) => v.kind === "inpatient")!;
    expect([ago(hip), daysBetween(hip.endDate, TODAY)]).toEqual([250, 236]);
    expect(hip.kcd).toBe("S72.00");
    expect(patientTotal(hip)).toBeGreaterThan(1000000);
    expect(itemsOf(hip.id).find((i) => i.category === "입원료")).toMatchObject({ days: 14 });
    expect(dgu.filter((v) => v.kind === "outpatient" && v.dept === "재활의학과")).toHaveLength(3);
    const dementia = at(PARK, "서구중앙병원").filter((v) => v.kcd === "F00.1");
    expect(dementia.length).toBeGreaterThanOrEqual(12);
    const gaps = dementia.slice(1).map((v, i) => daysBetween(v.date, dementia[i].date));
    for (const g of gaps) expect(g > 75 && g < 105).toBe(true);
    expect(at(PARK, "내당약국").filter((v) => v.kcd === "F00.1")).toHaveLength(dementia.length);
    expect(at(PARK, "내당내과의원").filter((v) => v.kcd === "I10").length).toBeGreaterThanOrEqual(10);
  });

  it("인물마다 3년이 지나 기한을 놓친 진료가 1건 이상 있고, 모두 65세 이상이다", () => {
    for (const p of SENIORS) {
      const vs = visitsOfPatient(p);
      const expired = vs.filter((v) => daysLeft(v) < 0);
      expect(expired.length, p.name).toBeGreaterThanOrEqual(1);
      expect(expired.length, p.name).toBeLessThanOrEqual(3);
      for (const v of vs) expect(ageOn(v.patientBirth, v.date)).toBeGreaterThanOrEqual(65);
      // 최근 것부터
      for (let i = 1; i < vs.length; i++) expect(vs[i - 1].date >= vs[i].date).toBe(true);
    }
  });

  it("가입하지 않은 다른 환자가 병원마다 3건 이상 있다", () => {
    const names = new Set(PERSONAS.map((p) => p.name));
    for (const h of listHospitals()) {
      const others = visitsAt(h.id).filter((v) => !names.has(v.patientName));
      expect(others.length, h.name).toBeGreaterThanOrEqual(3);
      expect(others.length, h.name).toBeLessThanOrEqual(8);
    }
    const summary = hospitalSummaries();
    expect(summary).toHaveLength(15);
    for (const s of summary) {
      expect(s.visits).toBe(visitsAt(s.hospital.id).length);
      expect(s.patients).toBeGreaterThanOrEqual(2);
      expect(s.patientTotal).toBe(visitsAt(s.hospital.id).reduce((t, v) => t + patientTotal(v), 0));
    }
    // 상급병실료 차액 같은 드문 항목도 누군가에게는 있다
    expect(allVisits().some((v) => tagged(v, "upper_room").length > 0)).toBe(true);
  });
});

describe("서류 모델 (buildDoc)", () => {
  const k1 = () => at(KIM, "수성튼튼정형외과의원").find((v) => ago(v) === 1050)!;

  it("표준 서식 의원 외래: 영수증·세부내역·처방전·통원확인서·카드전표", () => {
    const v = k1();
    expect(docTypesOf(v.id)).toEqual(["receipt", "detail", "prescription", "visit_cert", "card_slip"]);
    expect(buildDoc(v.id, "simple_receipt")).toBeNull();
    expect(buildDoc(v.id, "pharmacy_receipt")).toBeNull();
    expect(buildDoc(v.id, "admission_cert")).toBeNull();
    expect(buildDoc("없는id", "receipt")).toBeNull();

    const receipt = buildDoc(v.id, "receipt")!;
    // 2024-12-31 이전 발급분은 옛 서식
    expect(receipt.formVersion).toBe("2020");
    expect(receipt.truth).toMatchObject({
      docType: "receipt", hospitalName: "수성튼튼정형외과의원", hospitalCode: null, receiptNo: v.receiptNo, patientName: "김영자",
      chartNo: v.chartNo, periodStart: "2024-01-12", periodEnd: "2024-01-12", kind: "outpatient", dept: "정형외과",
      coveredSelf: 17200, coveredInsurer: 40400, fullSelf: 0, noncovered: 80000, totalAmount: 137600, patientTotal: 97200,
      kcd: null, diagnosis: null, rxNo: null, rows: null, drugs: null,
    });

    const detail = buildDoc(v.id, "detail")!;
    expect(detail.truth.rows).toHaveLength(7);
    expect(detail.truth.rows!.reduce((s, r) => s + r.total, 0)).toBe(137600);
    expect(detail.items).toEqual(itemsOf(v.id));

    // 처방전에는 요양기관기호와 질병분류기호가 있고 금액은 없다
    const rx = buildDoc(v.id, "prescription")!;
    expect(rx.truth).toMatchObject({
      hospitalCode: findHospitalByName("수성튼튼정형외과의원")!.id, kcd: "M17.9", rxNo: v.rxNo, bizNo: null, receiptNo: null,
      coveredSelf: null, coveredInsurer: null, fullSelf: null, noncovered: null, totalAmount: null, patientTotal: null, rows: null,
    });
    expect(rx.truth.drugs).toEqual([
      { name: "아세클로페낙정100mg", perDay: 2, days: 14 },
      { name: "레바미피드정100mg", perDay: 2, days: 14 },
    ]);
    expect(rx.formVersion).toBeNull();

    const cert = buildDoc(v.id, "visit_cert")!;
    expect(cert.truth).toMatchObject({ kcd: "M17.9", diagnosis: "상세불명의 무릎관절증", totalAmount: null });
    expect(buildDoc(v.id, "card_slip")!.truth).toMatchObject({ patientTotal: 97200, totalAmount: null });
  });

  it("간이 서식 의원 · 현금: 간이 영수증이 나오고 카드전표는 없다", () => {
    const v = at(KIM, "수성맑은빛안과의원")[0];
    expect(buildDoc(v.id, "receipt")).toBeNull();
    expect(buildDoc(v.id, "card_slip")).toBeNull();
    expect(buildDoc(v.id, "prescription")).toBeNull();
    const simple = buildDoc(v.id, "simple_receipt")!;
    expect(simple.formVersion).toBeNull();
    expect(simple.truth).toMatchObject({ docType: "simple_receipt", dept: null, kcd: null, patientTotal: patientTotal(v) });
  });

  it("입원: 새 서식 영수증·세부내역·입퇴원확인서, 처방전은 없다", () => {
    const v = at(PARK, "달구벌대학교병원").find((x) => x.kind === "inpatient")!;
    expect(docTypesOf(v.id)).toEqual(["receipt", "detail", "admission_cert", "card_slip"]);
    const receipt = buildDoc(v.id, "receipt")!;
    expect(receipt.formVersion).toBe("2024");
    expect(receipt.truth).toMatchObject({ kind: "inpatient", periodStart: v.date, periodEnd: v.endDate, dept: "정형외과" });
    expect(receipt.truth.patientTotal).toBe(patientTotal(v));
    expect(buildDoc(v.id, "admission_cert")!.truth).toMatchObject({ kcd: "S72.00", diagnosis: "대퇴골 경부의 골절, 폐쇄성" });
    expect(buildDoc(v.id, "prescription")).toBeNull();
    expect(buildDoc(v.id, "visit_cert")).toBeNull();
  });

  it("약국: 약제비 영수증만 (카드면 전표도)", () => {
    const v = at(KIM, "대학로새봄약국")[0];
    expect(docTypesOf(v.id)).toEqual(["pharmacy_receipt", "card_slip"]);
    const doc = buildDoc(v.id, "pharmacy_receipt")!;
    expect(doc.truth).toMatchObject({ docType: "pharmacy_receipt", kind: "pharmacy", chartNo: null, hospitalCode: null, kcd: null, rxNo: null });
    expect(doc.truth.totalAmount).toBe(v.coveredSelf + v.coveredInsurer + v.fullSelf + v.noncovered);
    expect(doc.drugs.length).toBeGreaterThan(0);
    expect(buildDoc(v.id, "detail")).toBeNull();
  });

  it("모든 진료의 모든 서류에서 truth 의 검산식이 맞는다", () => {
    for (const v of allVisits()) {
      for (const t of docTypesOf(v.id)) {
        const m = buildDoc(v.id, t)!;
        expect(m.visit.id).toBe(v.id);
        const tr = m.truth;
        if (tr.totalAmount !== null) {
          expect(tr.totalAmount).toBe(tr.coveredSelf! + tr.coveredInsurer! + tr.fullSelf! + tr.noncovered!);
          expect(tr.patientTotal).toBe(tr.coveredSelf! + tr.fullSelf! + tr.noncovered!);
        }
        if (tr.rows) expect(tr.rows.reduce((s, r) => s + r.total, 0)).toBe(tr.totalAmount);
      }
    }
  });
});

describe("시연용 스위치", () => {
  it("연계 상태: 새로 연계하면 오늘이 연계일, 끊었다 다시 이으면 예전 연계일로 돌아온다", () => {
    const eye = findHospitalByName("수성맑은빛안과의원")!;
    setLinkStatus(eye.id, "in_progress");
    expect(getHospital(eye.id)).toMatchObject({ linkStatus: "in_progress", linkedSince: null });
    setLinkStatus(eye.id, "linked");
    expect(getHospital(eye.id)).toMatchObject({ linkStatus: "linked", linkedSince: TODAY });

    const dgu = findHospitalByName("달구벌대학교병원")!;
    setLinkStatus(dgu.id, "unlinked");
    expect(getHospital(dgu.id)).toMatchObject({ linkStatus: "unlinked", linkedSince: null });
    expect(listHospitals().find((h) => h.id === dgu.id)!.linkedSince).toBeNull();
    setLinkStatus(dgu.id, "linked");
    expect(getHospital(dgu.id)).toMatchObject({ linkStatus: "linked", linkedSince: "2024-10-25" });

    const uro = findHospitalByName("평리비뇨의학과의원")!;
    setLinkStatus(uro.id, "linked", "2026-03-02");
    expect(getHospital(uro.id)!.linkedSince).toBe("2026-03-02");
    expect(() => setLinkStatus(uro.id, "이상한값" as never)).toThrow();
  });

  it("운영 스위치", () => {
    const seogu = findHospitalByName("서구중앙병원")!;
    setOnline(seogu.id, false);
    expect(getHospital(seogu.id)!.online).toBe(0);
    setOnline(seogu.id, true);
    expect(getHospital(seogu.id)!.online).toBe(1);
  });
});

describe("결정성", () => {
  const snapshot = () => JSON.stringify({
    hospitals: listHospitals(),
    visits: allVisits().sort((a, b) => a.id.localeCompare(b.id)).map((v) => ({ v, items: itemsOf(v.id), drugs: drugsOf(v.id) })),
    claimed: SENIORS.map((p) => seededClaimedVisits(p).map((v) => v.id)),
    patients: listHospitals().map((h) => patientsAt(h.id)),
  });

  it("같은 오늘이면 생성 결과가 같다", () => {
    expect(synthesize(TODAY)).toEqual(synthesize(TODAY));
    // 오늘이 하루 밀리면 날짜도 함께 밀린다
    const shifted = synthesize("2026-11-28").visits.find((x) => x.anchor === "K1")!;
    expect(shifted.visit.date).toBe("2024-01-13");
  });

  it("오늘이 언제든 생성이 깨지지 않는다 (닻 날짜가 겹치지 않고, 번호가 유일하고, 합이 맞는다)", () => {
    // 시연은 실제 날짜로 돌기 때문에 요일·윤년이 달라져도 버텨야 한다
    for (let k = 0; k < 120; k++) {
      const day = addDays("2026-11-01", k * 5);
      const d = synthesize(day);
      expect(new Set(d.visits.map((x) => x.visit.id)).size).toBe(d.visits.length);
      expect(new Set(d.visits.map((x) => `${x.visit.hospitalId}|${x.visit.receiptNo}`)).size, day).toBe(d.visits.length);
      const anchor = (name: string) => d.visits.find((x) => x.anchor === name)!.visit;
      expect(daysBetween(anchor("K1").date, day)).toBe(1050);
      expect(daysBetween(anchor("L1").date, day)).toBe(1080);
      expect(daysBetween(anchor("K5").date, day)).toBe(30);
      expect(anchor("K3bp").rxNo).toBe(anchor("K3b").rxNo);
      for (const x of d.visits) {
        expect(x.visit.endDate <= day, `${day} ${x.visit.id}`).toBe(true);
        expect(x.items.reduce((s, i) => s + i.total, 0)).toBe(x.visit.coveredSelf + x.visit.coveredInsurer + x.visit.fullSelf + x.visit.noncovered);
      }
    }
  });

  it("resetDemo() 를 두 번 해도 진료 id·금액이 같다 (스위치도 처음으로)", () => {
    resetDemo();
    const first = snapshot();
    setOnline(findHospitalByName("서구중앙병원")!.id, false);
    resetDemo();
    const second = snapshot();
    expect(second).toBe(first);
    expect(JSON.parse(second).visits.length).toBeGreaterThan(250);
    expect(getHospital(findHospitalByName("수성맑은빛안과의원")!.id)!.linkStatus).toBe("unlinked");
  });

  it("인물별 진료 수와 총액 (보고용 표)", () => {
    const rows = PERSONAS.filter((p) => p.role === "senior").map((p) => {
      const vs = visitsOfPatient(p);
      const sum = (f: (v: Visit) => number) => vs.reduce((s, v) => s + f(v), 0);
      const live = vs.filter((v) => daysLeft(v) >= 0);
      return {
        인물: p.name,
        진료수: vs.length,
        외래: vs.filter((v) => v.kind === "outpatient").length,
        입원: vs.filter((v) => v.kind === "inpatient").length,
        약국: vs.filter((v) => v.kind === "pharmacy").length,
        환자부담총액: sum(patientTotal),
        급여본인부담: sum((v) => v.coveredSelf),
        전액본인: sum((v) => v.fullSelf),
        비급여: sum((v) => v.noncovered),
        현금: vs.filter((v) => v.paidBy === "cash").length,
        기한지남: vs.length - live.length,
        이미청구: seededClaimedVisits(p).length,
        "3년내환자부담": live.reduce((s, v) => s + patientTotal(v), 0),
      };
    });
    // HOSP_REPORT=파일경로 로 돌리면 표를 JSON 으로 남긴다 (보고서 작성용)
    if (process.env.HOSP_REPORT) {
      const lines = allVisits().map((v) => itemsOf(v.id).length);
      writeFileSync(process.env.HOSP_REPORT, JSON.stringify({
        rows, visits: lines.length, itemLines: lines.reduce((s, n) => s + n, 0), maxLines: Math.max(...lines),
      }, null, 1));
    }
    for (const r of rows) expect(r.진료수).toBeGreaterThan(15);
  });
});
