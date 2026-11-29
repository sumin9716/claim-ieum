/**
 * 서류 판독(OCR) 회귀 테스트 — 검토에서 찾은 '틀린 값이 통과(ok)하는 길'을 하나씩 막아 둔 것.
 * 글자 인식 없이 확인할 수 있는 것만 여기에 둔다(이미지를 읽는 회귀 테스트는 ocr.regress-image.test.ts).
 */
import { describe, expect, it } from "vitest";
import { assessDoc } from "@/lib/ocr";
import { parseOrgName } from "@/lib/ocr/extract-receipt";
import { kcdMatchesDiagnosis } from "@/lib/ocr/extract-cert";
import { isLooseKcd, parseKcd, parsePeriod } from "@/lib/ocr/normalize";
import { verifyMoney, type MoneyIn, type MoneyKey } from "@/lib/ocr/verify";
import type { ParsedDoc } from "@/lib/types";

describe("ocr-10 질병분류기호: 숫자만 읽힌 것에서 영문자를 지어내지 않는다", () => {
  it("영문자 없이 숫자만 읽힌 '14179' 는 기호가 아니다 (I41.79 로 만들지 않는다)", () => {
    expect(parseKcd("14179")).toBeNull();
    expect(parseKcd("110")).toBeNull();
    expect(parseKcd("611.9")).toBeNull();
    expect(parseKcd("0.00")).toBeNull();
  });

  it("마침표 없이 숫자 넷이 이어지면 어디서 끊을지 몰라 받지 않는다", () => {
    expect(parseKcd("I4179")).toBeNull();
    expect(parseKcd("S7200")).toBeNull();
  });

  it("바른 모양은 그대로 받는다", () => {
    expect(parseKcd("M17.9")).toBe("M17.9");
    expect(parseKcd("S72.00")).toBe("S72.00");
    expect(parseKcd("I10")).toBe("I10");
    expect(parseKcd("E11.9")).toBe("E11.9");
    expect(parseKcd("H25,1")).toBe("H25.1");
    expect(parseKcd("$72.00")).toBe("S72.00");
    // 마침표가 빠진 소수 한 자리는 받되 '의심스러운 모양'으로 알린다
    expect(parseKcd("M179")).toBe("M17.9");
    expect(isLooseKcd("M179")).toBe(true);
  });

  it("숫자 자리의 영문(O·I·S)·첫 글자 '$'·소문자는 받되 의심스러운 모양으로 본다", () => {
    expect(parseKcd("JOO")).toBe("J00");
    expect(isLooseKcd("JOO")).toBe(true);
    expect(isLooseKcd("$72.00")).toBe(true);
    expect(isLooseKcd("m17.9")).toBe(true);
    expect(isLooseKcd("M17.9")).toBe(false);
    expect(isLooseKcd("S72.00")).toBe(false);
    expect(isLooseKcd("I10")).toBe(false);
  });
});

describe("질병분류기호와 병명 대조 (KCD 장의 첫 글자)", () => {
  it("병명의 낱말이 가리키는 장과 기호의 첫 글자가 어긋나면 false", () => {
    // 김영자 K1: 무릎관절증(M 장)인데 I41.79 로 읽힘
    expect(kcdMatchesDiagnosis("I41.79", "상세불명의 무릎관절증")).toBe(false);
    expect(kcdMatchesDiagnosis("B42", "어지럼증 및 어지럼")).toBe(false);
    expect(kcdMatchesDiagnosis("I00", "급성 비인두염[감기]")).toBe(false);
  });

  it("맞으면 true, 병명으로 판단할 수 없으면 null", () => {
    expect(kcdMatchesDiagnosis("M17.9", "상세불명의 무릎관절증")).toBe(true);
    expect(kcdMatchesDiagnosis("R42", "어지럼증 및 어지럼")).toBe(true);
    expect(kcdMatchesDiagnosis("J00", "급성 비인두염[감기]")).toBe(true);
    expect(kcdMatchesDiagnosis("S72.00", "대퇴골 경부의 골절, 폐쇄성")).toBe(true);
    expect(kcdMatchesDiagnosis("Q99", "알 수 없는 낱말")).toBeNull();
    expect(kcdMatchesDiagnosis("M17.9", null)).toBeNull();
  });
});

describe("ocr-8 진료기간: 달력에 없는 끝 날짜를 조용히 버리지 않는다", () => {
  it("날짜 모양이 둘인데 하나가 달력에 없으면 null (하루짜리 기간을 만들지 않는다)", () => {
    expect(parsePeriod("2026-03-22 부터 2026-13-28 까지")).toBeNull();
    expect(parsePeriod("2026-03-22 부터 2026-83-28 까지")).toBeNull();
    expect(parsePeriod("2026-03-22 부터 2026-02-30 까지")).toBeNull();
  });

  it("끝 날짜가 다음 줄로 넘어가 앞부분만 남은 줄은 기간이 아니다 (두 줄을 이은 후보로 넘어간다)", () => {
    // 다른 사진 시드(303)의 입원 세부내역서에서 '2026-02-24 부터 2026-' 만 읽혀 하루짜리 기간으로 통과한 일이 있었다
    expect(parsePeriod("2026-02-24 부터 2026-")).toBeNull();
    expect(parsePeriod("2026-02-24 부터")).toBeNull();
    expect(parsePeriod("2026-02-24 부터 2026- 03-23 까지")).toEqual(["2026-02-24", "2026-03-23"]);
  });

  it("날짜가 하나뿐이면 그날 하루, 둘 다 맞으면 그대로", () => {
    expect(parsePeriod("20261103")).toEqual(["2026-11-03", "2026-11-03"]);
    expect(parsePeriod("2026년 11월 20일")).toEqual(["2026-11-20", "2026-11-20"]);
    expect(parsePeriod("2020-11-20")).toEqual(["2020-11-20", "2020-11-20"]);
    expect(parsePeriod("2026-03-22")).toEqual(["2026-03-22", "2026-03-22"]);
    expect(parsePeriod("2026-03-22 부터 2026-03-28 까지")).toEqual(["2026-03-22", "2026-03-28"]);
  });
});

describe("ocr-11 기관 이름: 앞에 붙은 라벨 조각·쌍점을 뗀다", () => {
  it("라벨 조각과 쌍점을 떼고 이름만 남긴다", () => {
    expect(parseOrgName("정:평리비뇨의학과의원")).toBe("평리비뇨의학과의원");
    expect(parseOrgName("명칭:수성튼튼정형외과의원")).toBe("수성튼튼정형외과의원");
    expect(parseOrgName(": 가상한빛병원")).toBe("가상한빛병원");
    expect(parseOrgName("가상한빛병원")).toBe("가상한빛병원");
    expect(parseOrgName("가상한빛병원 대표자 홍길동")).toBe("가상한빛병원");
  });
});

// ───────────────────────── 금액 ─────────────────────────

const money = (v: Partial<Record<MoneyKey, number | null>>, conf: Partial<Record<MoneyKey, number>> = {}): Record<MoneyKey, MoneyIn> => {
  const keys: MoneyKey[] = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"];
  return Object.fromEntries(keys.map((k): [MoneyKey, MoneyIn] => {
    const value = v[k] === undefined ? 0 : (v[k] as number | null);
    return [k, { value, raw: value === null ? null : String(value), confidence: conf[k] ?? 90, origin: "ocr" }];
  })) as Record<MoneyKey, MoneyIn>;
};

describe("ocr-7 하나를 역산해 채우면 남은 금액의 오독을 가린다", () => {
  // 정답: 본인부담금 17,200 / 비급여 80,000. 비급여 칸이 숫자로 읽히지 않고(null), 본인부담금이 47,200 으로 두 번 같게 오독됐다
  const input = () => money({ coveredSelf: 47200, coveredInsurer: 40000, fullSelf: 0, noncovered: null, totalAmount: 137200, patientTotal: 97200 });

  it("나머지 금액을 따로 확인하지 못했으면 채운 값과 그 식에 묶인 금액을 모두 60 미만으로", () => {
    const r = verifyMoney(input(), { hasPatientTotal: true, allowRepair: true });
    expect(r.fields.noncovered).toMatchObject({ value: 50000, origin: "derived" });
    expect(r.fields.noncovered.confidence).toBeLessThan(60);
    expect(r.fields.coveredSelf.confidence).toBeLessThan(60);
    expect(r.fields.fullSelf.confidence).toBeLessThan(60);
  });

  it("나머지 두 금액이 열 합 등으로 확인됐으면 75 로 채운다", () => {
    const r = verifyMoney(input(), { hasPatientTotal: true, allowRepair: true, anchored: { coveredSelf: true, fullSelf: true } });
    expect(r.fields.noncovered).toMatchObject({ value: 50000, origin: "derived", confidence: 75 });
    expect(r.fields.coveredSelf.confidence).toBeGreaterThanOrEqual(60);
  });
});

// ───────────────────────── 판정 ─────────────────────────

function prescription(drugs: ParsedDoc["drugs"]): ParsedDoc {
  const f = <T extends string | number>(value: T) => ({ value, confidence: 92, bbox: null, raw: String(value), origin: "ocr" as const });
  return {
    docType: "prescription", typeConfidence: 100, kind: null,
    fields: { patientName: f("윤태식"), hospitalCode: f("99010058"), rxNo: f("20251118-00890"), periodStart: f("2025-11-18"), periodEnd: f("2025-11-18"), kcd: f("R42") },
    rows: [], drugs,
    checks: [
      { id: "quality", label: "사진 품질", ok: true, detail: "" },
      ...(drugs.length ? [] : [{ id: "drugs", label: "처방 의약품", ok: false, detail: "처방 의약품 표를 읽지 못했어요" }]),
    ],
    confidence: 90, width: 1000, height: 1400, angle: 0, lines: [], ms: 1,
  };
}

describe("처방전에 의약품 줄이 없으면 통과시키지 않는다 (위쪽만 찍힌 사진)", () => {
  it("의약품 0줄이면 review", () => {
    const a = assessDoc(prescription([]));
    expect(a.status).toBe("review");
    expect(a.issues.join(" ")).toContain("처방 의약품");
  });

  it("의약품이 있으면 ok", () => {
    expect(assessDoc(prescription([{ name: "아세트아미노펜정 500mg", perDay: 3, days: 5 }])).status).toBe("ok");
  });
});
