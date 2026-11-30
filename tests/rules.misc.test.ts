/**
 * 청구 기한 · 서류 요건 · 위험도 · 4세대 차등제 안내 · 세부 항목 꼬리표.
 */
import { describe, expect, it } from "vitest";
import {
  DIAGNOSIS_CHECK_DEPTS, LIMITATION_YEARS, PREMIUM_TIERS, RISK_HIGH, RISK_MEDIUM, URGENT_DAYS,
  daysLeft, deadlineOf, isExpired, isUrgent, missingDocs, needsExtraDoc, needsPaperDoc, premiumTier, requiredDocs,
  riskGrade, riskScore, tagAmounts, type RiskInput,
} from "@/lib/rules";
import { TRANSMITTABLE, type DocType } from "@/lib/types";

describe("청구 기한 (소멸시효 3년)", () => {
  it("통원·조제는 진료일의 3년 뒤 같은 날까지", () => {
    expect(LIMITATION_YEARS).toBe(3);
    expect(deadlineOf({ kind: "outpatient", date: "2023-05-01", endDate: "2023-05-01" })).toBe("2026-05-01");
    expect(deadlineOf({ kind: "pharmacy", date: "2023-12-31", endDate: "2023-12-31" })).toBe("2026-12-31");
  });

  it("윤일: 2024-02-29 진료 → 2027-02-28 (그 날이 없으면 그 달의 마지막 날)", () => {
    expect(deadlineOf({ kind: "outpatient", date: "2024-02-29", endDate: "2024-02-29" })).toBe("2027-02-28");
    // 윤년이 끼어도 '같은 날'이다 — 365×3일을 더하면 하루 모자란다
    expect(deadlineOf({ kind: "outpatient", date: "2023-03-01", endDate: "2023-03-01" })).toBe("2026-03-01");
    expect(daysLeft("2026-03-01", "2023-03-01")).toBe(1096);
    expect(deadlineOf({ kind: "outpatient", date: "2025-02-28", endDate: "2025-02-28" })).toBe("2028-02-28");
  });

  it("입원은 퇴원일부터 센다 (모의 규칙)", () => {
    expect(deadlineOf({ kind: "inpatient", date: "2023-11-20", endDate: "2023-12-02" })).toBe("2026-12-02");
    // 통원은 endDate 가 달라도 진료일 기준
    expect(deadlineOf({ kind: "outpatient", date: "2023-11-20", endDate: "2023-12-02" })).toBe("2026-11-20");
    // 퇴원일을 모르면 입원일
    expect(deadlineOf({ kind: "inpatient", date: "2023-11-20", endDate: null })).toBe("2026-11-20");
    expect(deadlineOf({ kind: "inpatient", date: "2023-11-20" })).toBe("2026-11-20");
  });

  it("남은 날: 기한 당일은 0, 지나면 음수", () => {
    expect(daysLeft("2026-12-02", "2026-11-27")).toBe(5);
    expect(daysLeft("2026-11-27", "2026-11-27")).toBe(0);
    expect(daysLeft("2026-11-26", "2026-11-27")).toBe(-1);
    expect(isExpired("2026-11-27", "2026-11-27")).toBe(false); // 마지막 날에도 청구할 수 있다
    expect(isExpired("2026-11-26", "2026-11-27")).toBe(true);
  });

  it("기한 임박: 남은 날이 90일 이하 (시연용 기준)", () => {
    expect(URGENT_DAYS).toBe(90);
    const today = "2026-11-27";
    expect(isUrgent("2027-02-25", today)).toBe(true); // 90일
    expect(isUrgent("2027-02-26", today)).toBe(false); // 91일
    expect(isUrgent(today, today)).toBe(true);
    expect(isUrgent("2026-11-26", today)).toBe(false); // 이미 지난 건은 임박이 아니라 만료
  });
});

describe("서류 요건 (requiredDocs)", () => {
  const out = (paid: number, noncovered: number | null = 0, dept: string | null = "내과") =>
    requiredDocs({ kind: "outpatient", paid, noncovered, dept });
  const ids = (r: ReturnType<typeof requiredDocs>) => r.required.map((d) => d.id);

  it("통원 3만원 이하: 영수증만 (경계 30,000)", () => {
    const r = out(30_000);
    expect(ids(r)).toEqual(["receipt"]);
    expect(r.required[0].anyOf).toEqual(["receipt", "simple_receipt"]);
    expect(r.required[0].why.length).toBeGreaterThan(0);
    expect(needsExtraDoc(r.required)).toBe(false);
    expect(needsPaperDoc(r.required)).toBe(false);
  });

  it("통원 3만원 초과~10만원 이하: + 처방전 (경계 30,001 / 100,000)", () => {
    for (const paid of [30_001, 100_000]) {
      const r = out(paid);
      expect(ids(r), String(paid)).toEqual(["receipt", "kcd"]);
      expect(r.required[1].anyOf).toContain("prescription");
      expect(needsExtraDoc(r.required)).toBe(true);
      // 처방전은 실손24 로 전송되므로 종이 서류가 꼭 필요한 것은 아니다
      expect(needsPaperDoc(r.required)).toBe(false);
    }
  });

  it("통원 10만원 초과: + 진단명 확인 서류(통원확인서) (경계 100,001)", () => {
    const r = out(100_001);
    expect(ids(r)).toEqual(["receipt", "kcd", "diagnosis"]);
    expect(r.required[2].anyOf).toEqual(["visit_cert"]);
    expect(r.required[2].paperOnly).toBe(true);
    expect(needsPaperDoc(r.required)).toBe(true);
    expect(r.notes.some((n) => n.includes("수수료"))).toBe(true);
  });

  it("비급여가 있으면 금액과 상관없이 세부내역서", () => {
    expect(ids(out(20_000, 5_000))).toEqual(["receipt", "detail"]);
    expect(ids(out(150_000, 80_000))).toEqual(["receipt", "kcd", "diagnosis", "detail"]);
    expect(ids(out(20_000, 0))).toEqual(["receipt"]);
    // 아직 급여·비급여를 모르면 요건에 넣지 않고 안내만 한다
    const unknown = out(20_000, null);
    expect(ids(unknown)).toEqual(["receipt"]);
    // 6차 A02: 서류 이름은 '진료비 세부내역서' 하나 (전: '진료비 세부산정내역' — 화면 곳곳의 '세부내역서'와 달랐다)
    expect(unknown.notes.some((n) => n.includes("진료비 세부내역서"))).toBe(true);
  });

  it("입원: 영수증 + 세부내역서 + 입·퇴원확인서", () => {
    const r = requiredDocs({ kind: "inpatient", paid: 1_200_000, noncovered: 300_000, dept: "정형외과" });
    expect(ids(r)).toEqual(["receipt", "detail", "admission"]);
    expect(r.required.map((d) => d.anyOf)).toEqual([["receipt"], ["detail"], ["admission_cert"]]);
    expect(r.required[2].paperOnly).toBe(true);
    expect(r.notes.some((n) => n.includes("진단서"))).toBe(true);
    // 50만원 이하는 입·퇴원확인서로 충분하다는 안내
    const small = requiredDocs({ kind: "inpatient", paid: 500_000, noncovered: 0, dept: "내과" });
    expect(ids(small)).toEqual(["receipt", "detail", "admission"]);
    expect(small.notes.some((n) => n.includes("50만원 이하"))).toBe(true);
  });

  it("약국: 약제비 영수증, 3만원을 넘으면 처방전도", () => {
    const small = requiredDocs({ kind: "pharmacy", paid: 12_000, noncovered: 0, dept: "약국" });
    expect(small.required.map((d) => d.anyOf)).toEqual([["pharmacy_receipt"]]);
    const big = requiredDocs({ kind: "pharmacy", paid: 30_001, noncovered: 0, dept: "약국" });
    expect(ids(big)).toEqual(["receipt", "kcd"]);
    expect(big.required[1].anyOf).toContain("prescription");
    expect(ids(requiredDocs({ kind: "pharmacy", paid: 30_000, noncovered: 0, dept: null }))).toEqual(["receipt"]);
  });

  it("산부인과·항문외과·비뇨기과(비뇨의학과)·피부과는 금액과 무관하게 진단명 서류를 더 요구할 수 있다고 알린다", () => {
    expect([...DIAGNOSIS_CHECK_DEPTS]).toEqual(expect.arrayContaining(["산부인과", "항문외과", "비뇨기과", "비뇨의학과", "피부과"]));
    for (const dept of ["산부인과", "항문외과", "비뇨기과", "비뇨의학과", "피부과"]) {
      const r = out(8_000, 0, dept);
      expect(ids(r), dept).toEqual(["receipt"]); // 요건은 그대로, 안내만 붙는다
      expect(r.notes.some((n) => n.includes(dept) && n.includes("병명")), dept).toBe(true);
    }
    expect(out(8_000, 0, "내과").notes.some((n) => n.includes("병명"))).toBe(false);
    expect(out(8_000, 0, null).notes).toEqual([]);
  });

  it("실손24 로 전송되지 않는 서류만 paperOnly 다", () => {
    for (const input of [
      { kind: "outpatient" as const, paid: 150_000, noncovered: 10_000, dept: "내과" },
      { kind: "inpatient" as const, paid: 900_000, noncovered: 0, dept: "외과" },
      { kind: "pharmacy" as const, paid: 50_000, noncovered: 0, dept: "약국" },
    ]) {
      for (const d of requiredDocs(input).required) {
        expect(d.paperOnly, d.id).toBe(!d.anyOf.some((t) => TRANSMITTABLE.includes(t)));
      }
    }
  });

  it("missingDocs: 요건마다 가진 서류 가운데 하나라도 맞으면 채워진 것", () => {
    const r = out(150_000, 20_000);
    expect(missingDocs(r, []).map((d) => d.id)).toEqual(["receipt", "kcd", "diagnosis", "detail"]);
    expect(missingDocs(r, ["simple_receipt"]).map((d) => d.id)).toEqual(["kcd", "diagnosis", "detail"]);
    expect(missingDocs(r, ["receipt", "prescription", "detail"]).map((d) => d.id)).toEqual(["diagnosis"]);
    // 통원확인서는 질병분류기호 확인과 진단명 확인을 함께 채운다
    expect(missingDocs(r.required, ["receipt", "visit_cert", "detail"])).toEqual([]);
    // 카드 전표나 알 수 없는 서류는 어느 요건도 채우지 못한다
    const have: (DocType | "unknown")[] = ["card_slip", "unknown"];
    expect(missingDocs(out(10_000), have).map((d) => d.id)).toEqual(["receipt"]);
    // 약국 영수증은 외래 영수증을 대신하지 못한다
    expect(missingDocs(out(10_000), ["pharmacy_receipt"]).map((d) => d.id)).toEqual(["receipt"]);
    expect(missingDocs(out(10_000), new Set<DocType>(["receipt"]))).toEqual([]);
  });
});

describe("위험도 (riskScore)", () => {
  const base: RiskInput = { daysLeft: 400, amount: 50_000, paperRoute: false, extraDocs: false, age: 60, hasFamily: true };

  it("손계산: 기한 20일(35) + 소액 2만원·종이·추가 서류·유료 서류·78세·가족 없음·청구 경험 없음(40) + 손실(4) = 79", () => {
    const r = riskScore({ daysLeft: 20, amount: 20_000, paperRoute: true, extraDocs: true, paidDoc: true, age: 78, hasFamily: false, everClaimed: false });
    expect(r.parts).toEqual({ deadline: 35, abandon: 40, loss: 4 });
    expect(r.score).toBe(79);
    expect(r.grade).toBe("high");
    expect(r.reasons[0]).toContain("20일");
    expect(r.reasons.length).toBeGreaterThanOrEqual(7);
  });

  it("손계산: 기한 넉넉(0) + 5만원(7) + 60세·가족 있음(0) + 손실(10) = 17 → 낮음", () => {
    const r = riskScore(base);
    expect(r.parts).toEqual({ deadline: 0, abandon: 7, loss: 10 });
    expect(r.score).toBe(17);
    expect(r.grade).toBe("low");
  });

  it("손계산: 기한 60일(28) + 40만원·종이·70세·가족 없음(10+3+4=17) + 손실(25) = 70 → 높음", () => {
    const r = riskScore({ daysLeft: 60, amount: 400_000, paperRoute: true, extraDocs: false, age: 70, hasFamily: false });
    expect(r.parts).toEqual({ deadline: 28, abandon: 17, loss: 25 });
    expect(r.score).toBe(70);
    expect(r.grade).toBe("high");
  });

  it("등급 경계: 70 이상 높음 / 40~69 보통 / 39 이하 낮음", () => {
    expect(RISK_HIGH).toBe(70);
    expect(RISK_MEDIUM).toBe(40);
    expect(riskGrade(100)).toBe("high");
    expect(riskGrade(70)).toBe("high");
    expect(riskGrade(69)).toBe("medium");
    expect(riskGrade(40)).toBe("medium");
    expect(riskGrade(39)).toBe("low");
    expect(riskGrade(0)).toBe("low");
  });

  it("기한 구간: 30일 이하 35 / 90일 이하 28 / 180일 이하 18 / 365일 이하 8 / 그 밖 0", () => {
    const d = (daysLeft: number) => riskScore({ ...base, daysLeft }).parts.deadline;
    expect([0, 30, 31, 90, 91, 180, 181, 365, 366, 1095].map(d)).toEqual([35, 35, 28, 28, 18, 18, 8, 8, 0, 0]);
    // 이미 지난 건이 넘어와도 점수가 범위를 벗어나지 않는다
    expect(d(-10)).toBe(35);
  });

  it("점수는 언제나 0~100 의 정수이고 사유 문장이 붙는다", () => {
    for (const daysLeft of [-5, 0, 15, 45, 120, 300, 800]) {
      for (const amount of [-100, 0, 9_990, 30_000, 99_990, 100_000, 299_990, 300_000, 5_000_000]) {
        for (const age of [40, 65, 74, 75, 90]) {
          for (const flags of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]) {
            const r = riskScore({
              daysLeft, amount, age, paperRoute: !!(flags & 1), extraDocs: !!(flags & 2), paidDoc: !!(flags & 4),
              hasFamily: !(flags & 8), everClaimed: flags & 1 ? false : undefined,
            });
            expect(Number.isInteger(r.score)).toBe(true);
            expect(r.score).toBeGreaterThanOrEqual(0);
            expect(r.score).toBeLessThanOrEqual(100);
            expect(r.score).toBe(r.parts.deadline + r.parts.abandon + r.parts.loss);
            expect(r.parts.deadline).toBeLessThanOrEqual(35);
            expect(r.parts.abandon).toBeLessThanOrEqual(40);
            expect(r.parts.loss).toBeLessThanOrEqual(25);
            expect(r.grade).toBe(riskGrade(r.score));
            expect(r.reasons.every((s) => s.length > 0)).toBe(true);
          }
        }
      }
    }
  });

  it("단조성: 기한이 가까울수록 점수가 줄지 않는다", () => {
    let prev = Infinity;
    for (let daysLeft = 0; daysLeft <= 1100; daysLeft++) {
      const s = riskScore({ ...base, daysLeft }).score;
      expect(s, String(daysLeft)).toBeLessThanOrEqual(prev);
      prev = s;
    }
  });

  it("단조성: 다른 조건이 같으면 받을 돈이 클수록 점수가 줄지 않는다 (소액 가점과 손실 크기가 반대로 움직여도)", () => {
    for (const extra of [{}, { paperRoute: true, extraDocs: true, paidDoc: true, age: 80, hasFamily: false, everClaimed: false }]) {
      let prev = -1;
      for (let amount = 0; amount <= 600_000; amount += 5_000) {
        const s = riskScore({ ...base, ...extra, amount }).score;
        expect(s, String(amount)).toBeGreaterThanOrEqual(prev);
        prev = s;
      }
    }
  });

  it("단조성: 걸림돌이 하나 늘면 점수가 줄지 않는다", () => {
    const s0 = riskScore(base).score;
    expect(riskScore({ ...base, paperRoute: true }).score).toBe(s0 + 10);
    expect(riskScore({ ...base, extraDocs: true }).score).toBe(s0 + 5);
    expect(riskScore({ ...base, paidDoc: true }).score).toBe(s0 + 3);
    expect(riskScore({ ...base, hasFamily: false }).score).toBe(s0 + 4);
    expect(riskScore({ ...base, age: 65 }).score).toBe(s0 + 3);
    expect(riskScore({ ...base, age: 75 }).score).toBe(s0 + 6);
    expect(riskScore({ ...base, everClaimed: false }).score).toBe(s0 + 2);
    expect(riskScore({ ...base, everClaimed: true }).score).toBe(s0);
  });

  it("사유는 점수가 큰 것부터 나온다", () => {
    const r = riskScore({ daysLeft: 10, amount: 500_000, paperRoute: true, extraDocs: false, age: 60, hasFamily: false });
    expect(r.reasons[0]).toContain("기한");
    expect(r.reasons[1]).toContain("30만원");
    expect(r.reasons[2]).toContain("종이 서류");
    expect(r.reasons[3]).toContain("가족");
  });
});

describe("4세대 비급여 보험료 차등제 안내 (premiumTier)", () => {
  it("구간: 0원 할인 / 100만 미만 그대로 / 100만 이상 100% / 150만 이상 200% / 300만 이상 300%", () => {
    const tier = (received: number) => premiumTier({ plan: "gen4", received }).after;
    expect(tier(0)).toMatchObject({ tier: 1, surchargePct: 0 });
    expect(tier(10)).toMatchObject({ tier: 2, surchargePct: 0 });
    expect(tier(999_990)).toMatchObject({ tier: 2, surchargePct: 0 });
    expect(tier(1_000_000)).toMatchObject({ tier: 3, surchargePct: 100 });
    expect(tier(1_499_990)).toMatchObject({ tier: 3, surchargePct: 100 });
    expect(tier(1_500_000)).toMatchObject({ tier: 4, surchargePct: 200 });
    expect(tier(2_999_990)).toMatchObject({ tier: 4, surchargePct: 200 });
    expect(tier(3_000_000)).toMatchObject({ tier: 5, surchargePct: 300 });
    expect(PREMIUM_TIERS.map((t) => t.tier)).toEqual([1, 2, 3, 4, 5]);
  });

  it("이번 청구로 100만원 구간을 넘으면 알린다", () => {
    const n = premiumTier({ plan: "gen4", received: 900_000, adding: 150_000 });
    expect(n).toMatchObject({ applies: true, crosses: true, total: 1_050_000, toNext: 450_000 });
    expect(n.before.tier).toBe(2);
    expect(n.after.tier).toBe(3);
    expect(n.message).toContain("100만원");
    expect(n.message).toContain("100%");
  });

  it("150만·300만원 구간도 넘을 때 알린다", () => {
    const a = premiumTier({ plan: "gen4", received: 1_400_000, adding: 200_000 });
    expect(a).toMatchObject({ crosses: true, toNext: 1_400_000 });
    expect(a.message).toContain("200%");
    const b = premiumTier({ plan: "gen4", received: 2_900_000, adding: 100_000 });
    expect(b).toMatchObject({ crosses: true, toNext: null });
    expect(b.after.tier).toBe(5);
    expect(b.message).toContain("300%");
  });

  it("구간을 넘지 않아도 가까우면(20만원 안) 미리 알린다", () => {
    const near = premiumTier({ plan: "gen4", received: 700_000, adding: 150_000 });
    expect(near).toMatchObject({ crosses: false, toNext: 150_000 });
    expect(near.message).toContain("가까워요");
    const far = premiumTier({ plan: "gen4", received: 300_000, adding: 100_000 });
    expect(far).toMatchObject({ crosses: false, message: null, toNext: 600_000 });
  });

  it("이미 할증 구간이면 그 사실을 알린다", () => {
    const n = premiumTier({ plan: "gen4", received: 1_200_000, adding: 50_000 });
    expect(n.crosses).toBe(false);
    expect(n.message).toContain("100%");
  });

  it("처음 받는 비급여 보험금이면 할인이 사라진다고 알린다", () => {
    const n = premiumTier({ plan: "gen4", received: 0, adding: 70_000 });
    expect(n.before.tier).toBe(1);
    expect(n.after.tier).toBe(2);
    expect(n.message).toContain("할인");
    expect(premiumTier({ plan: "gen4", received: 0 }).message).toBeNull();
  });

  it("4세대가 아니면 적용하지 않는다", () => {
    for (const plan of ["gen2a", "gen2b", "gen2c", "gen3", "senior", "simple"] as const) {
      const n = premiumTier({ plan, received: 2_000_000, adding: 2_000_000 });
      expect(n).toMatchObject({ applies: false, crosses: false, message: null });
    }
  });
});

describe("세부 항목 꼬리표 → 보상 제외·3대 비급여 금액 (tagAmounts)", () => {
  it("3대 비급여는 제외가 아니라 특약 계산으로 넘긴다 (비급여분만)", () => {
    const t = tagAmounts([
      { tag: "manual", noncovered: 80_000 }, { tag: "manual", noncovered: 70_000 },
      { tag: "injection", noncovered: 30_000 }, { tag: "mri", noncovered: 400_000, coveredSelf: 20_000 },
      { tag: null, noncovered: 15_000, coveredSelf: 5_000 },
    ]);
    expect(t).toMatchObject({ excluded: 0, manual: 150_000, injection: 30_000, mri: 400_000 });
    expect(t.reasons).toEqual([]);
  });

  it("영양제·미용·검진·예방접종·제증명료는 낸 돈 전부 제외", () => {
    const t = tagAmounts([
      { tag: "nutrition", noncovered: 50_000 }, { tag: "vaccine", noncovered: 40_000 },
      { tag: "certificate", noncovered: 3_000 }, { tag: "checkup", noncovered: 0, fullSelf: 25_000 },
      { tag: "cosmetic", noncovered: 120_000 },
    ]);
    expect(t.excluded).toBe(238_000);
    expect(t.reasons.map((r) => r.tag)).toEqual(["nutrition", "vaccine", "certificate", "checkup", "cosmetic"]);
    expect(t.reasons.every((r) => r.label.length > 0)).toBe(true);
  });

  it("치과·한방은 비급여만 제외 (급여 본인부담분은 보상)", () => {
    const t = tagAmounts([{ tag: "dental_noncovered", noncovered: 300_000, coveredSelf: 6_000 }, { tag: "oriental_noncovered", noncovered: 45_000 }]);
    expect(t.excluded).toBe(345_000);
  });

  it("상급병실료 차액: 절반만 보상, 하루 평균 10만원까지", () => {
    // 150,000 × 3일 = 450,000 → 절반 225,000 보상(하루 75,000) → 제외 225,000
    expect(tagAmounts([{ tag: "upper_room", noncovered: 450_000, days: 3 }]).excluded).toBe(225_000);
    // 300,000 × 2일 = 600,000 → 절반 300,000 이지만 하루 10만원 × 2일 = 200,000 까지 → 제외 400,000
    expect(tagAmounts([{ tag: "upper_room", noncovered: 600_000, days: 2 }]).excluded).toBe(400_000);
  });
});

describe("위험도 사유 문구 (fidelity-7)", () => {
  it("확인하지 못한 설문을 사실처럼 말하지 않는다 — 금액 구간 사유는 설계 가정으로만 말한다", () => {
    const base: RiskInput = { daysLeft: 400, amount: 0, paperRoute: false, extraDocs: false, age: 60, hasFamily: true };
    const texts = [20_000, 50_000, 150_000, 500_000].flatMap((amount) => riskScore({ ...base, amount }).reasons);
    expect(texts.some((t) => t.includes("포기하는 일이 많"))).toBe(false);
    expect(riskScore({ ...base, amount: 150_000 }).reasons).toContain("금액이 아주 크지는 않아 미루기 쉬워요.");
  });
});
