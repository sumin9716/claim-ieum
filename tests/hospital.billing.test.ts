import { describe, expect, it } from "vitest";
import { allocate, bill, coveredCopay, type BillContext } from "@/lib/hospital/billing";
import { CATALOG, DEPTS, DIAGNOSES, DRUGS, catalogItem, catalogOf, dispensingFeeCodes, drugAsItem } from "@/lib/hospital/catalog";
import { issueChartNo, issueReceiptNo, issueRxNo } from "@/lib/hospital/numbering";
import type { FeeCategory, HospitalType } from "@/lib/types";

const ctx = (hospitalType: HospitalType, kind: BillContext["kind"], age: number): BillContext => ({ hospitalType, kind, age });
const line = (code: string, qty = 1, days = 1) => ({ item: catalogItem(code)!, date: "2026-11-02", qty, days });

describe("수가 카탈로그 (가상)", () => {
  it("코드는 겹치지 않고 단가는 10원 단위다", () => {
    const codes = [...CATALOG.map((i) => i.code), ...DRUGS.map((d) => d.code)];
    expect(new Set(codes).size).toBe(codes.length);
    for (const i of [...CATALOG, ...DRUGS]) {
      expect(i.unitPrice, i.code).toBeGreaterThan(0);
      expect(i.unitPrice % 10, i.code).toBe(0);
    }
  });

  it("법정 영수증의 항목 분류와 정해진 진료과를 모두 다룬다", () => {
    const need: FeeCategory[] = [
      "진찰료", "입원료", "식대", "투약 및 조제료", "주사료", "마취료", "처치 및 수술료", "검사료", "영상진단료", "치료재료대",
      "재활 및 물리치료료", "CT 진단료", "MRI 진단료", "초음파 진단료", "보철·교정료", "제증명수수료",
      "조제기본료", "복약지도료", "조제료", "관리료",
    ];
    const have = new Set(CATALOG.map((i) => i.category));
    for (const c of need) expect(have.has(c), c).toBe(true);
    expect(drugAsItem(DRUGS[0]).category).toBe("약품비");

    for (const dept of ["내과", "정형외과", "안과", "치과", "비뇨의학과", "신경과", "호흡기내과", "재활의학과", "피부과", "약국", "건강검진"]) {
      expect(DEPTS as readonly string[]).toContain(dept);
      expect(CATALOG.some((i) => i.depts.includes(dept)), dept).toBe(true);
    }
    for (const dx of DIAGNOSES) expect(DEPTS as readonly string[]).toContain(dx.dept);
  });

  it("급여 구분과 꼬리표: 비급여가 아닌 항목에는 보상 제외 꼬리표가 없다", () => {
    for (const i of CATALOG) if (i.tag) expect(i.coverage, i.code).toBe("noncovered");
    expect(catalogItem("ZR122")).toMatchObject({ unitPrice: 80000, tag: "manual", coverage: "noncovered" });
    expect(catalogItem("ZM401")).toMatchObject({ unitPrice: 380000, tag: "mri", category: "MRI 진단료" });
    expect(catalogItem("ZU301")).toMatchObject({ unitPrice: 65000, tag: null, category: "초음파 진단료" });
    expect(catalogItem("ZN101")).toMatchObject({ unitPrice: 50000, tag: "nutrition" });
    expect(CATALOG.some((i) => i.coverage === "full_self")).toBe(true);
    for (const tag of ["manual", "injection", "mri", "nutrition", "cosmetic", "checkup", "vaccine", "dental_noncovered", "certificate", "upper_room"]) {
      expect(CATALOG.some((i) => i.tag === tag), tag).toBe(true);
    }
  });

  it("종별·진료과·진료 종류로 걸러진다", () => {
    const clinic = catalogOf("clinic", ["내과"], "outpatient").map((i) => i.code);
    expect(clinic).toContain("AA154");
    expect(clinic).not.toContain("AA157");
    expect(clinic).not.toContain("ZR122");
    expect(catalogOf("clinic", ["내과"], "inpatient").some((i) => i.category === "입원료")).toBe(false);
    expect(catalogOf("tertiary", ["정형외과"], "inpatient").map((i) => i.code)).toEqual(expect.arrayContaining(["AB300", "NA601", "TA610"]));
    expect(catalogOf("clinic", ["치과"], "outpatient").filter((i) => i.category === "진찰료").map((i) => i.code)).toEqual(["UA010", "UA020"]);
    expect(catalogOf("pharmacy", ["약국"]).every((i) => i.kinds.includes("pharmacy"))).toBe(true);
    expect(dispensingFeeCodes(3)).toEqual(["PH010", "PH020", "PH101", "PH030"]);
    expect(dispensingFeeCodes(90)).toContain("PH106");
  });
});

describe("본인부담 계산 (모의 규칙)", () => {
  it("외래 종별 30·40·50·60%, 입원 20%, 약국 30%", () => {
    expect(coveredCopay(ctx("clinic", "outpatient", 40), 50000).amount).toBe(15000);
    expect(coveredCopay(ctx("hospital", "outpatient", 80), 50000).amount).toBe(20000);
    expect(coveredCopay(ctx("general", "outpatient", 80), 50000).amount).toBe(25000);
    expect(coveredCopay(ctx("tertiary", "outpatient", 80), 50000).amount).toBe(30000);
    expect(coveredCopay(ctx("tertiary", "inpatient", 80), 965300).amount).toBe(193060);
    expect(coveredCopay(ctx("pharmacy", "pharmacy", 40), 20000).amount).toBe(6000);
    // 외래는 100원 미만을 버린다
    expect(coveredCopay(ctx("clinic", "outpatient", 40), 18200).amount).toBe(5400);
    expect(coveredCopay(ctx("clinic", "outpatient", 40), 0).amount).toBe(0);
  });

  it("65세 이상 의원 외래 정액 구간", () => {
    const senior = ctx("clinic", "outpatient", 65);
    expect(coveredCopay(senior, 13000)).toMatchObject({ amount: 1500 });
    expect(coveredCopay(senior, 15000).amount).toBe(1500);
    expect(coveredCopay(senior, 15010).amount).toBe(1500); // 10%, 100원 미만 버림
    expect(coveredCopay(senior, 18200).amount).toBe(1800);
    expect(coveredCopay(senior, 20000).amount).toBe(2000);
    expect(coveredCopay(senior, 21800).amount).toBe(4300);
    expect(coveredCopay(senior, 25000).amount).toBe(5000);
    expect(coveredCopay(senior, 25010).amount).toBe(7500);
    // 64세는 정률, 병원급은 나이와 상관없이 정률
    expect(coveredCopay(ctx("clinic", "outpatient", 64), 13000).amount).toBe(3900);
    expect(coveredCopay(ctx("hospital", "outpatient", 80), 12700).amount).toBe(5000);
    // 총진료비가 정액보다 작으면 그만큼만
    expect(coveredCopay(senior, 1100).amount).toBe(1100);
  });

  it("65세 이상 약국 정액 구간", () => {
    const senior = ctx("pharmacy", "pharmacy", 78);
    expect(coveredCopay(senior, 9800).amount).toBe(1000);
    expect(coveredCopay(senior, 10000).amount).toBe(1000);
    expect(coveredCopay(senior, 11600).amount).toBe(2300);
    expect(coveredCopay(senior, 12000).amount).toBe(2400);
    expect(coveredCopay(senior, 38600).amount).toBe(11500);
    expect(coveredCopay(ctx("pharmacy", "pharmacy", 30), 9800).amount).toBe(2900);
  });

  it("방문 단위 금액을 줄에 나눠도 합이 정확하다", () => {
    expect(allocate(1500, [13000])).toEqual([1500]);
    const shares = allocate(1500, [4300, 2100, 6600]);
    expect(shares.reduce((s, x) => s + x, 0)).toBe(1500);
    for (const x of shares) expect(x % 10).toBe(0);
    expect(allocate(0, [100, 200])).toEqual([0, 0]);
    // 나눌 금액이 총액보다 크면 총액까지만
    expect(allocate(5000, [1000, 2000])).toEqual([1000, 2000]);
    // 끝수가 한 줄의 여유를 넘어도 다음 줄로 넘어간다
    const tight = allocate(290, [100, 100, 100]);
    expect(tight.reduce((s, x) => s + x, 0)).toBe(290);
    tight.forEach((x) => expect(x).toBeLessThanOrEqual(100));
  });

  it("줄마다 네 금액의 합 = 총액 = 단가×횟수×일수", () => {
    const cases: [BillContext, ReturnType<typeof line>[]][] = [
      [ctx("clinic", "outpatient", 78), [line("AA154"), line("GA410"), line("KK090"), line("KK091"), line("MM015"), line("MM070"), line("ZR122")]],
      [ctx("clinic", "outpatient", 78), [line("AA254")]],
      [ctx("clinic", "outpatient", 82), [line("AA254"), line("DA228"), line("DA261"), line("FA901")]],
      [ctx("tertiary", "inpatient", 85), [line("AB300", 1, 14), line("AZ010", 3, 14), line("NA601"), line("TA610"), line("FA910"), line("ZT611"), line("DA001", 4)]],
      [ctx("pharmacy", "pharmacy", 78), [{ item: drugAsItem(DRUGS[0]), date: "2026-11-02", qty: 1, days: 90 }, ...dispensingFeeCodes(90).map((c) => line(c))]],
      [ctx("clinic", "outpatient", 69), [line("ZA900"), line("ZS201")]],
    ];
    for (const [c, lines] of cases) {
      const b = bill(c, lines);
      for (const i of b.items) {
        expect(i.total).toBe(i.unitPrice * i.qty * i.days);
        expect(i.coveredSelf + i.coveredInsurer + i.fullSelf + i.noncovered).toBe(i.total);
        for (const k of [i.coveredSelf, i.coveredInsurer, i.fullSelf, i.noncovered]) {
          expect(k).toBeGreaterThanOrEqual(0);
          expect(k % 10).toBe(0);
        }
      }
      expect(b.items.reduce((s, i) => s + i.total, 0)).toBe(b.total);
      expect(b.coveredSelf + b.coveredInsurer + b.fullSelf + b.noncovered).toBe(b.total);
      expect(b.patientTotal).toBe(b.coveredSelf + b.fullSelf + b.noncovered);
    }
  });

  it("닻 금액: K1 도수치료 외래와 정액제 소액 건", () => {
    const k1 = bill(ctx("clinic", "outpatient", 75), ["AA154", "GA410", "KK090", "KK091", "MM015", "MM070", "ZR122"].map((c) => line(c)));
    expect(k1).toMatchObject({ coveredSelf: 17200, noncovered: 80000, patientTotal: 97200, rule: "의원 외래 30%" });
    expect(k1.items.at(-1)).toMatchObject({ tag: "manual", noncovered: 80000, coveredSelf: 0, coveredInsurer: 0 });

    const visit = bill(ctx("clinic", "outpatient", 78), [line("AA254")]);
    expect(visit).toMatchObject({ coveredSelf: 1500, coveredInsurer: 11500, patientTotal: 1500 });
    const drug = bill(ctx("pharmacy", "pharmacy", 78), [{ item: drugAsItem(DRUGS[0]), date: "2026-11-02", qty: 1, days: 90 }, ...dispensingFeeCodes(90).map((c) => line(c))]);
    expect(drug.total).toBe(9800);
    expect(drug.coveredSelf).toBe(1000);

    // 급여 전액본인부담은 본인부담 계산에 끼지 않고 그대로 환자 몫
    const full = bill(ctx("clinic", "outpatient", 82), [line("AA254"), line("FA901")]);
    expect(full).toMatchObject({ coveredSelf: 1500, fullSelf: 18600, patientTotal: 20100 });
  });
});

describe("번호 발급", () => {
  it("영수증번호는 연월-일련번호, 이미 쓴 번호는 건너뛴다", () => {
    const used = new Set<string>();
    const a = issueReceiptNo("37300015", "clinic", "2026-11-02", (x) => used.has(x));
    used.add(a);
    const b = issueReceiptNo("37300015", "clinic", "2026-11-02", (x) => used.has(x));
    expect(a).toMatch(/^202611-\d{5}$/);
    expect(b).toMatch(/^202611-\d{5}$/);
    expect(b).not.toBe(a);
    // 같은 달이면 뒤 날짜의 번호가 더 크다
    const later = issueReceiptNo("37300015", "clinic", "2026-11-20", () => false);
    expect(Number(later.slice(7))).toBeGreaterThan(Number(a.slice(7)));
  });

  it("교부번호와 환자등록번호", () => {
    expect(issueRxNo("37300015", "clinic", "2026-05-08", () => false)).toMatch(/^20260508-제\d{5}호$/);
    const chart = issueChartNo("37100011", "tertiary", "김영자", "1948-03-12", () => false);
    expect(chart).toMatch(/^\d{8}$/);
    expect(issueChartNo("37100011", "tertiary", "김영자", "1948-03-12", () => false)).toBe(chart);
    expect(issueChartNo("37100011", "tertiary", "김영자", "1948-03-12", (x) => x === chart)).not.toBe(chart);
    expect(issueChartNo("37300015", "clinic", "김영자", "1948-03-12", () => false)).toMatch(/^\d{6}$/);
  });
});
