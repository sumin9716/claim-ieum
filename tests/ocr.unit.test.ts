/**
 * 서류 판독(OCR) 단위 테스트 — 글자 인식 없이 확인할 수 있는 것:
 * 라벨 사전(자모 유사도), 금액·날짜·번호 정규화, 검산과 교정, 칸 나누기와 열 귀속, 판정(assessDoc).
 */
import { describe, expect, it } from "vitest";
import type { BBox, OcrLine, ParsedDoc } from "@/lib/types";
import { assessDoc } from "@/lib/ocr";
import { classify, containsScore } from "@/lib/ocr/classify";
import { drugName } from "@/lib/ocr/extract-prescription";
import { findLabelCells, findLabels, pick, type Ctx } from "@/lib/ocr/fields";
import { cellsIn, findRegions, isJunk, joinWords, type Cell, type Layout } from "@/lib/ocr/layout";
import { jamo, lev, matchLabel, matchLabelPrefix, similarity, snap, DEPTS } from "@/lib/ocr/lexicon";
import {
  parseBizNo, parseCount, parseDate, parseDates, parseDigits, parseKcd, parseMoney, parseName, parsePeriod,
  parseReceiptNo, parseRxNo,
} from "@/lib/ocr/normalize";
import type { Blob, Seg } from "@/lib/ocr/preprocess";
import { areaOf, bandOf, findColumns, inferColumns } from "@/lib/ocr/table";
import { confusable, verifyMoney, type MoneyIn, type MoneyKey } from "@/lib/ocr/verify";

// ───────────────────────── 라벨 사전 ─────────────────────────

describe("자모 유사도", () => {
  it("한글을 초성·중성·종성으로 푼다", () => {
    expect(jamo("총액")).toBe("ㅊㅗㅇㅇㅐㄱ");
    expect(jamo("A1가")).toBe("A1ㄱㅏ");
  });

  it("편집거리", () => {
    expect(lev("", "abc")).toBe(3);
    expect(lev("kitten", "sitting")).toBe(3);
    expect(lev("같다", "같다")).toBe(0);
  });

  it("받침 하나가 틀린 말은 가깝고, 다른 말은 멀다", () => {
    expect(similarity("환자부담총액", "환자부담종액")).toBeGreaterThan(0.9);
    expect(similarity("영수증번호", "영수중번호")).toBeGreaterThan(0.9);
    expect(similarity("환자부담총액", "공단부담총액")).toBeLessThan(0.74);
    expect(similarity("", "총액")).toBe(0);
  });
});

describe("라벨 찾기", () => {
  it("동의어·띄어쓰기·가운뎃점·괄호·원문자 차이를 무시한다", () => {
    expect(matchLabel("환자부담 총액")?.key).toBe("patientTotal");
    expect(matchLabel("환자부담총액")?.key).toBe("patientTotal");
    expect(matchLabel("본인부담 총액")?.key).toBe("patientTotal");
    expect(matchLabel("⑥ 환자부담 총액 (⑤-②)")?.key).toBe("patientTotal");
    expect(matchLabel("진료비 총액")?.key).toBe("totalAmount");
    expect(matchLabel("약제비 총액")?.key).toBe("totalAmount");
    expect(matchLabel("① 본인부담금")?.key).toBe("colCoveredSelf");
    expect(matchLabel("환자부담금")?.key).toBe("colCoveredSelf");
    expect(matchLabel("영수증번호(연월-일련번호)")?.key).toBe("receiptNo");
    expect(matchLabel("환자 성명")?.key).toBe("patientName");
    expect(matchLabel("환자성명")?.key).toBe("patientName");
  });

  it("원문자가 라틴 문자·기호로 읽혀 앞에 붙어도 찾는다", () => {
    expect(matchLabel("OQ 본인부담금")?.key).toBe("colCoveredSelf");
    expect(matchLabel("@ 전액 본인부담")?.key).toBe("colFullSelf");
    expect(matchLabel("© 공단부담금")?.key).toBe("colCoveredInsurer");
  });

  it("받침·모음 하나 오독은 받아들인다", () => {
    expect(matchLabel("환자부담 종액")?.key).toBe("patientTotal");
    expect(matchLabel("영수중번호")?.key).toBe("receiptNo");
    expect(matchLabel("사업자동록번호")?.key).toBe("bizNo");
    expect(matchLabel("질병분류기흐")?.key).toBe("kcd");
  });

  it("헷갈리는 이웃 라벨은 걸러 낸다", () => {
    // '일부 본인부담'은 묶음 머리이지 본인부담금 열이 아니다
    expect(matchLabel("일부 본인부담")).toBeNull();
    expect(matchLabel("이미 납부한 금액")).toBeNull();
    expect(matchLabel("납부한 금액")).toBeNull();
    expect(matchLabel("납부할 금액")?.key).toBe("due");
    expect(matchLabel("공단부담 총액")?.key).toBe("insurerTotal");
    expect(matchLabel("입원일수")).toBeNull();
    expect(matchLabel("주민등록번호")).toBeNull();
    expect(matchLabel("처방 의료인의 성명")).toBeNull();
    // 전혀 다른 말
    expect(matchLabel("대구광역시 가상구")).toBeNull();
    expect(matchLabel("12,330")).toBeNull();
  });

  it("선택진료료와 선택진료료 이외를 가른다 (옛 서식의 비급여 두 열)", () => {
    expect(matchLabel("④ 선택 진료료")?.key).toBe("colSelective");
    expect(matchLabel("⑤ 선택진료료 이외")?.key).toBe("colNonSelective");
  });

  it("among 을 주면 그 라벨일 때만 돌려준다", () => {
    expect(matchLabel("합계", ["rowTotal"])?.key).toBe("rowTotal");
    expect(matchLabel("계", ["rowTotal", "rowSubtotal"])?.key).toBe("rowSubtotal");
    expect(matchLabel("합계", ["rowSubtotal"])).toBeNull();
    expect(matchLabel("현금", ["rowTotal"])).toBeNull();
  });

  it("줄 앞머리의 라벨과 그 뒤의 값을 가른다", () => {
    const a = matchLabelPrefix("발급일: 2026년 1월 4일", ["issuedAt"]);
    expect(a?.key).toBe("issuedAt");
    expect("발급일: 2026년 1월 4일".slice(a!.end)).toBe(": 2026년 1월 4일");
    const b = matchLabelPrefix("영수증번 호 202601-73752", ["receiptNo"]);
    expect("영수증번 호 202601-73752".slice(b!.end).trim()).toBe("202601-73752");
    const c = matchLabelPrefix("영수증번호202512-78025", ["receiptNo"]);
    expect("영수증번호202512-78025".slice(c!.end)).toBe("202512-78025");
    const d = matchLabelPrefix("요양기관 명칭: 모의중앙종합병원", ["hospitalName"]);
    expect("요양기관 명칭: 모의중앙종합병원".slice(d!.end)).toBe(": 모의중앙종합병원");
  });

  it("더 긴 다른 말의 앞부분이면 라벨로 보지 않는다", () => {
    expect(matchLabelPrefix("입원일수 6일", ["admitDate"])).toBeNull();
    expect(matchLabelPrefix("입원일 2026년 3월 1일", ["admitDate"])?.key).toBe("admitDate");
    expect(matchLabelPrefix("납부한 금액", ["due"])).toBeNull();
    expect(matchLabelPrefix("처방 의료인의 성명", ["patientName"])).toBeNull();
    expect(matchLabelPrefix("성명", ["patientName"])?.key).toBe("patientName");
  });

  it("사전의 낱말로 바로잡기 (진료과목)", () => {
    expect(snap("정헝외과", DEPTS)?.word).toBe("정형외과");
    expect(snap("내과", DEPTS)?.word).toBe("내과");
    expect(snap("가나다라", DEPTS)).toBeNull();
  });
});

// ───────────────────────── 정규화 ─────────────────────────

describe("금액 정규화", () => {
  it("쉼표·마침표·공백이 섞인 천 단위 구분을 정리한다", () => {
    expect(parseMoney("15,800")?.value).toBe(15800);
    expect(parseMoney("15.800")?.value).toBe(15800);
    expect(parseMoney("15 800")?.value).toBe(15800);
    expect(parseMoney("15800")?.value).toBe(15800);
    expect(parseMoney("1,234,560원")?.value).toBe(1234560);
    expect(parseMoney("129,360 원")?.value).toBe(129360);
    expect(parseMoney("0원")?.value).toBe(0);
    expect(parseMoney("7040")).toMatchObject({ value: 7040, clean: true });
  });

  it("'원' 이 8 로 읽혀 붙은 것을 금액에 넣지 않는다", () => {
    // 공백 뒤 한 자리 숫자
    expect(parseMoney("15,800 8")).toMatchObject({ value: 15800, clean: false });
    // 쉼표 뒤 묶음이 네 자리
    expect(parseMoney("15,8008")).toMatchObject({ value: 15800, clean: false });
  });

  it("쉼표가 빠져 묶음이 길어진 것은 받되 온전한 모양이 아니라고 표시한다", () => {
    expect(parseMoney("1542,790")).toMatchObject({ value: 1542790, clean: false });
    expect(parseMoney("1,542790")).toMatchObject({ value: 1542790, clean: false });
  });

  it("자리가 맞지 않거나 글자가 섞이면 금액이 아니다", () => {
    expect(parseMoney("12,34")).toBeNull();
    expect(parseMoney("1,23,456")).toBeNull();
    expect(parseMoney("(①+②+③+④)")).toBeNull();
    expect(parseMoney("(0+2+0+4)")).toBeNull();
    expect(parseMoney("wasomis")).toBeNull();
    expect(parseMoney("lo")).toBeNull();
    expect(parseMoney("SO")).toBeNull();
    expect(parseMoney("")).toBeNull();
    expect(parseMoney("2026-01-04")).toBeNull();
  });

  it("숫자 사이의 O·l 은 숫자로 본다 (진짜 숫자가 둘 이상일 때만)", () => {
    expect(parseMoney("1O,5OO")?.value).toBe(10500);
    expect(parseMoney("l2,300")?.value).toBe(12300);
  });
});

describe("날짜 정규화", () => {
  it("여러 표기를 YYYY-MM-DD 로", () => {
    expect(parseDate("2026-11-03")).toBe("2026-11-03");
    expect(parseDate("2026.11.03")).toBe("2026-11-03");
    expect(parseDate("2026. 11. 3.")).toBe("2026-11-03");
    expect(parseDate("2026년 11월 3일")).toBe("2026-11-03");
    expect(parseDate("2026년11월 3일")).toBe("2026-11-03");
    expect(parseDate("20261103")).toBe("2026-11-03");
    expect(parseDate("2026-03-30 14:37:57")).toBe("2026-03-30");
    // 날짜와 시각이 붙어 읽힌 것
    expect(parseDate("2026-09-2117:29:53")).toBe("2026-09-21");
  });

  it("달력에 없는 날짜와 날짜가 아닌 것은 버린다", () => {
    expect(parseDate("2026-13-01")).toBeNull();
    expect(parseDate("2026-02-30")).toBeNull();
    expect(parseDate("2025년 9월 일")).toBeNull();
    expect(parseDate("999-99-14795")).toBeNull();
    expect(parseDate("202509-51103")).toBeNull();
  });

  it("기간 '부터 ~ 까지'", () => {
    expect(parsePeriod("2025-11-11 부터 2025-11-14 까지")).toEqual(["2025-11-11", "2025-11-14"]);
    expect(parsePeriod("2026-04-09")).toEqual(["2026-04-09", "2026-04-09"]);
    expect(parsePeriod("건강보험")).toBeNull();
    expect(parseDates("2025.1.2 ~ 2025.1.9")).toEqual(["2025-01-02", "2025-01-09"]);
  });
});

describe("번호·이름 정규화", () => {
  it("영수증번호 연월-일련번호", () => {
    expect(parseReceiptNo("202509-51103")).toBe("202509-51103");
    expect(parseReceiptNo("202509 - 51103")).toBe("202509-51103");
    expect(parseReceiptNo("영수증번호 202601-73752")).toBe("202601-73752");
    expect(parseReceiptNo("2022609-00925")).toBeNull();
    expect(parseReceiptNo("(연월-일련번호)")).toBeNull();
  });

  it("사업자등록번호·요양기관기호·환자등록번호", () => {
    expect(parseBizNo("999-99-14795")).toBe("999-99-14795");
    expect(parseBizNo("999 99 14795")).toBe("999-99-14795");
    expect(parseBizNo("999-99-1479")).toBeNull();
    expect(parseDigits("99110042", 8)).toBe("99110042");
    expect(parseDigits("9911OO42", 8)).toBe("99110042");
    expect(parseDigits("9911004", 8)).toBeNull();
    expect(parseDigits("89705477", 5, 10)).toBe("89705477");
  });

  it("처방전 교부번호: 서식의 '제 … 호' 와 번호 안의 '제…호' 를 가른다", () => {
    expect(parseRxNo("- 제 20260407-00426 호")).toBe("20260407-00426");
    expect(parseRxNo("제 20260407-00426 호")).toBe("20260407-00426");
    expect(parseRxNo("A] 20260407-00426 호")).toBe("20260407-00426");
    // 병원 시스템이 번호 자체를 "20260104-제00012호" 로 매긴 경우 → "제 20260104-제00012호 호"
    expect(parseRxNo("- 제 20260104-제00012호 호")).toBe("20260104-제00012호");
    expect(parseRxNo("제 2026년 호")).toBeNull();
    expect(parseRxNo("20261301-00012")).toBeNull();
  });

  it("질병분류기호", () => {
    expect(parseKcd("I10")).toBe("I10");
    expect(parseKcd("M17.0")).toBe("M17.0");
    expect(parseKcd("S72.00")).toBe("S72.00");
    expect(parseKcd("$72.00")).toBe("S72.00");
    expect(parseKcd("JOO")).toBe("J00");
    expect(parseKcd("H25,1")).toBe("H25.1");
    expect(parseKcd("MI17.0")).toBeNull();
    expect(parseKcd("00")).toBeNull();
    expect(parseKcd("요통")).toBeNull();
  });

  it("이름과 횟수", () => {
    expect(parseName("이 순 돌")).toBe("이순돌");
    expect(parseName("홍*동")).toBeNull();
    expect(parseName("가")).toBeNull();
    expect(parseCount("3")).toBe(3);
    expect(parseCount("30일")).toBe(30);
    expect(parseCount("1정")).toBe(1);
    expect(parseCount("식후")).toBeNull();
  });

  it("의약품 이름: 띄어쓰기와 mg 오독을 다듬는다", () => {
    expect(drugName("레 바 미 피 드정10008")).toBe("레바미피드정 100mg");
    expect(drugName("메트포르민염산염 서 방정50008")).toBe("메트포르민염산염서방정 500mg");
    expect(drugName("암로디핀베실산염정 5mg")).toBe("암로디핀베실산염정 5mg");
  });
});

// ───────────────────────── 검산·교정 ─────────────────────────

const money = (v: Partial<Record<MoneyKey, number | null>>, raw: Partial<Record<MoneyKey, string>> = {}, alts: Partial<Record<MoneyKey, number[]>> = {}) => {
  const keys: MoneyKey[] = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"];
  return Object.fromEntries(keys.map((k): [MoneyKey, MoneyIn] => {
    const value = v[k] === undefined ? 0 : v[k];
    return [k, { value, raw: raw[k] ?? (value === null ? null : String(value)), confidence: 80, origin: "ocr", alts: alts[k] }];
  })) as Record<MoneyKey, MoneyIn>;
};
const OPTS = { hasPatientTotal: true, allowRepair: true };
const check = (r: ReturnType<typeof verifyMoney>, id: string) => r.checks.find((c) => c.id === id);

describe("혼동 가능한 숫자 차이", () => {
  it("한두 자리의 혼동 쌍(0↔8, 1↔7, 3↔8, 5↔6, 6↔8)만 인정한다", () => {
    expect(confusable("39930", "39938")).toBe(true); // 0↔8
    expect(confusable("17000", "11000")).toBe(true); // 7↔1
    expect(confusable("3500", "8600")).toBe(true); // 3↔8, 5↔6
    expect(confusable("12355", "12366")).toBe(true); // 5↔6 두 자리
    expect(confusable("1200", "1900")).toBe(false); // 2↔9 는 혼동 쌍이 아니다
    expect(confusable("1000", "8888")).toBe(false); // 세 자리 이상 다름
    expect(confusable("5000", "5000")).toBe(false);
  });

  it("한 자리가 빠지거나 덧붙은 것", () => {
    expect(confusable("1542", "11542")).toBe(true); // 같은 숫자가 겹쳐 하나로 읽힘
    expect(confusable("158008", "15800")).toBe(true); // '원' → 8
    expect(confusable("15,800", "158000")).toBe(true);
    expect(confusable("1500", "150000")).toBe(false);
  });
});

describe("금액 검산", () => {
  const good = { coveredSelf: 39930, coveredInsurer: 26660, fullSelf: 0, noncovered: 475000, totalAmount: 541590, patientTotal: 514930 };

  it("두 식이 맞으면 통과하고 확신도를 올린다", () => {
    const r = verifyMoney(money(good), OPTS);
    expect(check(r, "sum_total")?.ok).toBe(true);
    expect(check(r, "sum_patient")?.ok).toBe(true);
    expect(r.fields.coveredSelf).toMatchObject({ value: 39930, origin: "ocr" });
    expect(r.fields.coveredSelf.confidence).toBeGreaterThanOrEqual(88);
    expect(r.fields.totalAmount.confidence).toBeGreaterThanOrEqual(88);
  });

  it("혼동 가능한 오독 하나는 바로잡고 확신도를 낮춘다 (repaired, 70)", () => {
    // 본인부담금 39,930 → 39,938 로 읽힘 (0↔8)
    const r = verifyMoney(money({ ...good, coveredSelf: 39938 }), OPTS);
    expect(r.fields.coveredSelf).toMatchObject({ value: 39930, origin: "repaired", confidence: 70 });
    expect(check(r, "sum_total")?.ok).toBe(true);
    expect(check(r, "sum_patient")?.ok).toBe(true);
    expect(check(r, "repair")?.detail).toContain("본인부담금");
  });

  it("진료비 총액의 '원 → 8' 덧붙음을 바로잡는다", () => {
    const r = verifyMoney(money({ ...good, totalAmount: 5415908 }, { totalAmount: "541,5908" }), OPTS);
    expect(r.fields.totalAmount).toMatchObject({ value: 541590, origin: "repaired" });
  });

  it("환자부담 총액만 어긋나면 그 항목을 후보로 본다", () => {
    const r = verifyMoney(money({ ...good, patientTotal: 574930 }), OPTS); // 1↔7
    expect(r.fields.patientTotal).toMatchObject({ value: 514930, origin: "repaired" });
    expect(r.fields.coveredSelf.origin).toBe("ocr");
  });

  it("글자 혼동으로 설명되지 않는 불일치는 고치지 않고 실패로 둔다", () => {
    const r = verifyMoney(money({ ...good, coveredSelf: 12345 }), OPTS);
    expect(r.fields.coveredSelf).toMatchObject({ value: 12345, origin: "ocr" });
    expect(check(r, "sum_total")?.ok).toBe(false);
    expect(check(r, "sum_patient")?.ok).toBe(false);
    expect(check(r, "repair")).toBeUndefined();
    // 검산에 걸린 금액은 60 미만
    for (const k of ["coveredSelf", "coveredInsurer", "noncovered", "totalAmount", "patientTotal"] as const) {
      expect(r.fields[k].confidence, k).toBeLessThan(60);
    }
  });

  it("고칠 후보가 여럿이면 고치지 않는다", () => {
    // 공단부담금 3,000 → 8,000 이어도 맞고, 총액 18,000 → 13,000 이어도 맞는다 (둘 다 3↔8). 어느 쪽인지 알 수 없다
    const r = verifyMoney(money({ coveredSelf: 10000, coveredInsurer: 3000, fullSelf: 0, noncovered: 0, totalAmount: 18000, patientTotal: 10000 }), OPTS);
    expect(check(r, "sum_total")?.ok).toBe(false);
    expect(r.fields.coveredInsurer.origin).toBe("ocr");
    expect(r.fields.totalAmount.origin).toBe("ocr");
    expect(r.checks.some((c) => c.detail.includes("여럿"))).toBe(true);
  });

  it("낮은 품질에서는 고치지 않는다", () => {
    const r = verifyMoney(money({ ...good, coveredSelf: 39938 }), { ...OPTS, allowRepair: false });
    expect(r.fields.coveredSelf).toMatchObject({ value: 39938, origin: "ocr" });
    expect(check(r, "sum_total")?.ok).toBe(false);
  });

  it("다른 근거로 확인된 항목은 교정 후보에서 뺀다", () => {
    // 공단부담금이 '공단부담 총액' 칸과 같다고 확인됐으면 틀린 것은 진료비 총액이다
    const v = { coveredSelf: 10000, coveredInsurer: 3000, fullSelf: 0, noncovered: 0, totalAmount: 18000, patientTotal: 10000 };
    const r = verifyMoney(money(v), { ...OPTS, anchored: { coveredInsurer: true } });
    expect(r.fields.totalAmount).toMatchObject({ value: 13000, origin: "repaired" });
    expect(r.fields.coveredInsurer).toMatchObject({ value: 3000, origin: "ocr" });
  });

  it("달리 읽힌 값(다시 읽기)으로 식이 맞는 조합이 하나면 그 값을 쓴다", () => {
    const r = verifyMoney(money({ ...good, noncovered: 415000 }, {}, { noncovered: [475000] }), OPTS);
    expect(r.fields.noncovered).toMatchObject({ value: 475000, origin: "ocr" });
    expect(r.fields.noncovered.confidence).toBeGreaterThanOrEqual(60);
    expect(check(r, "sum_total")?.ok).toBe(true);
  });

  it("읽지 못한 항목 하나는 식으로 채운다 (derived)", () => {
    const a = verifyMoney(money({ ...good, patientTotal: null }), OPTS);
    expect(a.fields.patientTotal).toMatchObject({ value: 514930, origin: "derived" });
    expect(check(a, "sum_patient")?.ok).toBe(true);
    // 공단부담금은 확인해 줄 다른 식이 없다 → 60 미만으로 두어 사람이 본다
    const b = verifyMoney(money({ ...good, coveredInsurer: null }), OPTS);
    expect(b.fields.coveredInsurer).toMatchObject({ value: 26660, origin: "derived" });
    expect(b.fields.coveredInsurer.confidence).toBeLessThan(60);
    // 본인부담금은 두 식이 같은 값을 가리켜야 채운다
    const c = verifyMoney(money({ ...good, coveredSelf: null }), OPTS);
    expect(c.fields.coveredSelf).toMatchObject({ value: 39930, origin: "derived" });
  });

  it("읽지 못한 항목이 둘 이상이면 채우지 않는다", () => {
    const r = verifyMoney(money({ ...good, coveredSelf: null, totalAmount: null }), OPTS);
    expect(r.fields.coveredSelf.value).toBeNull();
    expect(r.fields.totalAmount.value).toBeNull();
    expect(check(r, "sum_total")?.ok).toBe(false);
    expect(r.fields.coveredSelf.confidence).toBe(0);
  });

  it("빈칸(0원)은 그대로 0 이고 검산에 들어간다", () => {
    const input = money({ coveredSelf: 1500, coveredInsurer: 12570, fullSelf: 0, noncovered: 0, totalAmount: 14070, patientTotal: 1500 });
    input.fullSelf = { value: 0, raw: "", confidence: 95, origin: "derived" };
    input.noncovered = { value: 0, raw: "", confidence: 95, origin: "derived" };
    const r = verifyMoney(input, OPTS);
    expect(r.fields.fullSelf).toMatchObject({ value: 0, origin: "derived" });
    expect(check(r, "sum_total")?.ok).toBe(true);
  });

  it("세부산정내역: 환자부담 총액은 세 금액의 합으로 계산한다", () => {
    const r = verifyMoney(money({ ...good, patientTotal: null }), { hasPatientTotal: false, allowRepair: true });
    expect(r.fields.patientTotal).toMatchObject({ value: 514930, origin: "derived" });
    expect(check(r, "sum_patient")).toBeUndefined();
    expect(check(r, "sum_total")?.ok).toBe(true);
  });
});

// ───────────────────────── 배치: 칸과 열 귀속 ─────────────────────────

const blob = (x0: number, y0: number, w = 60, h = 20): Blob => ({ x0, y0, x1: x0 + w, y1: y0 + h });
const line = (text: string, b: BBox, confidence = 92): OcrLine => ({ text, confidence, bbox: b, words: [{ text, confidence, bbox: b }] });

/** 격자: 세로선 x = 0,200,300,400,500,600 / 가로선 y = 0,50,100,150 (머리 1줄 + 본문 2줄) */
const V: Seg[] = [0, 200, 300, 400, 500, 600].map((at) => ({ at, a: 0, b: 150 }));
const H: Seg[] = [0, 50, 100, 150].map((at) => ({ at, a: 0, b: 600 }));

describe("칸 나누기", () => {
  it("괘선에 둘러싸인 글자 조각을 한 칸으로 묶고, 빈칸은 만들지 않는다", () => {
    const blobs = [blob(20, 15), blob(90, 15), blob(520, 115, 50), blob(700, 15, 80)];
    const regions = findRegions(blobs, H, V, 20);
    const bounded = regions.filter((r) => r.bounded);
    expect(bounded).toHaveLength(2);
    expect(bounded[0].box).toEqual({ x0: 0, y0: 0, x1: 200, y1: 50 });
    expect(bounded[1].box).toEqual({ x0: 500, y0: 100, x1: 600, y1: 150 });
    // 격자 밖의 글은 글자 범위가 곧 칸이다
    const free = regions.filter((r) => !r.bounded);
    expect(free).toHaveLength(1);
    expect(free[0].box).toEqual({ x0: 700, y0: 15, x1: 780, y1: 35 });
  });

  it("격자 밖의 글: 가까운 조각은 잇고 넓은 틈(라벨 … 값)에서는 끊는다", () => {
    const blobs = [blob(700, 200, 18), blob(722, 200, 18), blob(744, 200, 18), blob(1000, 200, 18), blob(1022, 200, 18)];
    const regions = findRegions(blobs, [], [], 20);
    expect(regions).toHaveLength(2);
    expect(regions[0].box.x1).toBe(762);
    expect(regions[1].box.x0).toBe(1000);
  });

  it("한 칸의 두 줄은 띠 둘로 나눈다", () => {
    const blobs = [blob(20, 8, 100, 16), blob(30, 30, 80, 16)];
    const [r] = findRegions(blobs, H, V, 20);
    expect(r.bands).toHaveLength(2);
    expect(r.bands[0].y1).toBeLessThanOrEqual(r.bands[1].y0);
  });

  it("점 하나짜리 잡음과 테두리에 붙은 선 부스러기는 버린다", () => {
    const blobs = [blob(50, 20, 2, 2), blob(1, 10, 3, 30), blob(250, 20, 3, 3)];
    expect(findRegions(blobs, H, V, 20)).toHaveLength(0);
  });

  it("기호뿐인 단어와 확신도 낮은 한 글자 영문은 찌꺼기다", () => {
    const w = (text: string, confidence = 90) => ({ text, confidence, bbox: { x0: 0, y0: 0, x1: 10, y1: 10 } });
    expect(isJunk(w("|"))).toBe(true);
    expect(isJunk(w("ㅣ"))).toBe(true);
    expect(isJunk(w("—"))).toBe(true);
    expect(isJunk(w("i", 40))).toBe(true);
    expect(isJunk(w("1", 40))).toBe(false);
    expect(isJunk(w("가"))).toBe(false);
    expect(isJunk(w("("))).toBe(false);
  });

  it("한 글자씩 끊긴 한글은 붙이고 낱말 사이는 띄운다", () => {
    const w = (text: string, x0: number, x1: number) => ({ text, confidence: 90, bbox: { x0, y0: 0, x1, y1: 22 } });
    expect(joinWords([w("계", 0, 20), w("산", 22, 42), w("서", 44, 64)])).toBe("계산서");
    expect(joinWords([w("진료비", 0, 60), w("총액", 70, 110)])).toBe("진료비 총액");
  });
});

/** 글자를 이미 읽은 칸으로 배치를 만든다 (OCR 없이 추출 규칙만 시험) */
function layoutOf(specs: [string, BBox, boolean?][]): Ctx {
  const cells: Cell[] = specs.map(([text, box, bounded = true], id) => {
    const ink = bounded ? { x0: box.x0 + 20, y0: box.y0 + 14, x1: box.x1 - 10, y1: box.y1 - 14 } : box;
    return { id, box, bounded, ink, bands: [ink], lines: text.split("\n").map((t) => line(t, ink)), text, unread: false };
  });
  const layout: Layout = { cells, charH: 22, width: 1000, height: 1000, hLines: H, vLines: V };
  return { layout, clean: { data: new Uint8Array(0), width: 0, height: 0 }, charH: 22 };
}
const cellBox = (col: number, row: number): BBox => ({ x0: V[col].at, x1: V[col + 1].at, y0: H[row].at, y1: H[row + 1].at });

describe("열 귀속 (빈칸 많은 표)", () => {
  // 머리: 항목 | 본인부담금 | 공단부담금 | 전액본인부담 | 비급여.  합계 행: 본인부담금과 비급여만 값이 있다
  const ctx = layoutOf([
    ["항목", cellBox(0, 0)], ["① 본인부담금", cellBox(1, 0)], ["② 공단부담금", cellBox(2, 0)], ["③ 전액\n본인부담", cellBox(3, 0)], ["④ 비급여", cellBox(4, 0)],
    ["진찰료", cellBox(0, 1)], ["5,280", cellBox(1, 1)],
    ["합계", cellBox(0, 2)], ["5,280", cellBox(1, 2)], ["70,000", cellBox(4, 2)],
  ]);

  it("값은 '몇 번째 숫자'가 아니라 '어느 머리 칸 아래'인가로 열이 정해진다", () => {
    const cols = findColumns(ctx, ["colCoveredSelf", "colCoveredInsurer", "colFullSelf", "colNoncovered"]);
    expect(cols.map((c) => c.key)).toEqual(["colCoveredSelf", "colCoveredInsurer", "colFullSelf", "colNoncovered"]);
    const total = findLabelCells(ctx, ["rowTotal"])[0].cell;
    const row = bandOf(ctx, total);
    const at = (k: string) => cellsIn(ctx.layout, areaOf(cols.find((c) => c.key === k)!, row)).map((c) => c.text);
    expect(at("colCoveredSelf")).toEqual(["5,280"]);
    // 두 번째로 나온 숫자 70,000 은 공단부담금이 아니라 비급여다
    expect(at("colCoveredInsurer")).toEqual([]);
    expect(at("colFullSelf")).toEqual([]);
    expect(at("colNoncovered")).toEqual(["70,000"]);
  });

  it("머리 글자 하나를 못 읽어도 열 순서로 채운다 — 수가 맞을 때만", () => {
    const broken = layoutOf([
      ["항목", cellBox(0, 0)], ["① 본인부담금", cellBox(1, 0)], ["ZlgtE", cellBox(2, 0)], ["③ 전액\n본인부담", cellBox(3, 0)], ["④ 비급여", cellBox(4, 0)],
      ["합계", cellBox(0, 2)], ["5,280", cellBox(1, 2)], ["9,000", cellBox(2, 2)],
    ]);
    const order = ["colCoveredSelf", "colCoveredInsurer", "colFullSelf", "colNoncovered"] as const;
    const found = findColumns(broken, order);
    expect(found.map((c) => c.key)).toEqual(["colCoveredSelf", "colFullSelf", "colNoncovered"]);
    const cols = inferColumns(broken, found, order);
    const insurer = cols.find((c) => c.key === "colCoveredInsurer");
    expect(insurer).toBeDefined();
    expect([insurer!.x0, insurer!.x1]).toEqual([300, 400]);
  });

  it("괘선이 없으면 머리 글자의 위치로 열 범위를 어림하고, 그렇다고 표시한다", () => {
    const free = layoutOf([
      ["본인부담금", { x0: 210, y0: 10, x1: 290, y1: 32 }, false], ["공단부담금", { x0: 310, y0: 10, x1: 390, y1: 32 }, false],
      ["비급여", { x0: 520, y0: 10, x1: 580, y1: 32 }, false],
    ]);
    const cols = findColumns(free, ["colCoveredSelf", "colCoveredInsurer", "colNoncovered"]);
    expect(cols.every((c) => !c.gridded)).toBe(true);
    expect(cols[0].x1).toBeCloseTo(300, 0);
    expect(cols[1].x0).toBeCloseTo(300, 0);
  });
});

describe("라벨로 값 찾기", () => {
  it("라벨 아래 줄 → 오른쪽 칸 → 같은 줄 순으로, 모양이 맞는 첫 값을 고른다", () => {
    const ctx = layoutOf([
      ["환자 성명\n이순돌", cellBox(0, 0)],
      ["영수증번호(연월-일련번호)\n202509-51103", cellBox(1, 0)],
      ["⑥ 진료비 총액\n(①+②+③+④)", cellBox(0, 1)], ["123,850", cellBox(1, 1)],
      ["발급일: 2026년 1월 4일", { x0: 700, y0: 300, x1: 950, y1: 322 }, false],
    ]);
    expect(pick(ctx, ["patientName"], parseName, ["next", "right", "inline"])?.value).toBe("이순돌");
    expect(pick(ctx, ["receiptNo"], parseReceiptNo, ["next", "inline", "right"])?.value).toBe("202509-51103");
    // 라벨 칸의 둘째 줄 "(①+②+③+④)" 는 금액 모양이 아니라서 건너뛰고 오른쪽 칸을 읽는다
    const total = pick(ctx, ["totalAmount"], (t) => parseMoney(t)?.value ?? null, ["next", "right", "inline"]);
    expect(total?.value).toBe(123850);
    expect(total?.where).toBe("right");
    expect(pick(ctx, ["issuedAt"], parseDate, ["next", "right", "inline"])?.value).toBe("2026-01-04");
  });

  it("값 자리에 걸린 다른 라벨은 값이 아니다", () => {
    const ctx = layoutOf([["환자 성명", cellBox(0, 0)], ["환자등록번호", cellBox(1, 0)], ["진료과", cellBox(0, 1)]]);
    expect(pick(ctx, ["patientName"], parseName, ["next", "right", "under", "inline"])).toBeNull();
  });

  it("라벨 일치도가 낮으면 값의 확신도도 깎인다", () => {
    const exact = layoutOf([["상호", cellBox(0, 0)], ["가상한빛병원", cellBox(1, 0)]]);
    const fuzzy = layoutOf([["사업자동록번흐", cellBox(0, 0)], ["999-99-14795", cellBox(1, 0)]]);
    const a = pick(exact, ["hospitalName"], (t) => t, ["right"])!;
    const b = pick(fuzzy, ["bizNo"], parseBizNo, ["right"])!;
    expect(a.confidence).toBe(92);
    expect(b.confidence).toBeLessThan(92);
    expect(findLabels(fuzzy, ["bizNo"])[0].score).toBeLessThan(1);
  });
});

// ───────────────────────── 분류 ─────────────────────────

describe("서류 분류", () => {
  it("낱말이 조금 틀리게 들어 있어도 찾는다", () => {
    expect(containsScore("[√]외래 [ ]입원 진료비 계산서·영수증", "진료비계산서영수증")).toBe(1);
    expect(containsScore("간이 외래 진 료비 계 산 서 영수중", "간이외래진료비계산서영수증")).toBeGreaterThan(0.9);
    expect(containsScore("대구광역시 가상구", "처방전")).toBeLessThan(0.6);
  });

  it("제목과 특징 라벨로 종류를 정하고, 아무것도 아니면 unknown", () => {
    const title = (text: string): [string, BBox, boolean] => [text, { x0: 300, y0: 60, x1: 700, y1: 100 }, false];
    const slip = layoutOf([title("신용카드 매출전표 (모의)"), ["가맹점명", cellBox(0, 0)], ["승인번호", cellBox(0, 1)], ["결제금액", cellBox(0, 2)], ["카드번호", cellBox(1, 0)], ["거래일시", cellBox(1, 1)]]);
    expect(classify(slip.layout).docType).toBe("card_slip");
    const rx = layoutOf([title("처 방 전"), ["요양기관기호", cellBox(0, 0)], ["질병분류기호", cellBox(0, 1)], ["처방 의약품의 명칭", cellBox(0, 2)], ["총 투약일수", cellBox(1, 2)], ["용법", cellBox(2, 2)]]);
    expect(classify(rx.layout).docType).toBe("prescription");
    const memo = layoutOf([title("가을 운동회 안내"), ["일시", cellBox(0, 0)], ["장소", cellBox(0, 1)], ["준비물", cellBox(0, 2)]]);
    const c = classify(memo.layout);
    expect(c.docType).toBe("unknown");
    expect(c.confidence).toBeLessThanOrEqual(100);
  });
});

// ───────────────────────── 판정 ─────────────────────────

function parsed(over: Partial<ParsedDoc> = {}): ParsedDoc {
  const f = <T extends string | number>(value: T, confidence = 92) => ({ value, confidence, bbox: null, raw: String(value), origin: "ocr" as const });
  return {
    docType: "receipt", typeConfidence: 100, kind: "outpatient",
    fields: {
      patientName: f("이순돌"), periodStart: f("2025-09-20"), periodEnd: f("2025-09-20"), receiptNo: f("202509-51103"),
      hospitalName: f("가상한빛병원"), coveredSelf: f(12330), coveredInsurer: f(18520), fullSelf: f(0, 95), noncovered: f(93000),
      totalAmount: f(123850), patientTotal: f(105330),
    },
    rows: [], drugs: [],
    checks: [
      { id: "quality", label: "사진 품질", ok: true, detail: "" },
      { id: "sum_total", label: "", ok: true, detail: "" },
      { id: "sum_patient", label: "", ok: true, detail: "" },
    ],
    confidence: 91, width: 1680, height: 1900, angle: 0, lines: [], ms: 1,
    ...over,
  };
}

describe("assessDoc", () => {
  it("필수 항목이 있고 검산이 맞고 확신도가 충분하면 ok", () => {
    expect(assessDoc(parsed())).toEqual({ status: "ok", issues: [], reviewFields: [] });
  });

  it("검산이 어긋나면 review — 쉬운 말로 사유를 낸다", () => {
    const p = parsed();
    p.checks[1].ok = false;
    const a = assessDoc(p);
    expect(a.status).toBe("review");
    expect(a.issues).toContain("금액 합계가 맞지 않아요");
    expect(a.reviewFields).toEqual(expect.arrayContaining(["coveredSelf", "totalAmount", "patientTotal"]));
  });

  it("확신도 60 미만인 항목은 사람이 확인한다", () => {
    const p = parsed();
    p.fields.receiptNo!.confidence = 50;
    const a = assessDoc(p);
    expect(a.status).toBe("review");
    expect(a.reviewFields).toEqual(["receiptNo"]);
    expect(a.issues[0]).toContain("영수증번호");
  });

  it("청구 판단에 쓰지 않는 항목(병명·진료과목)은 확신도가 낮아도 판정을 막지 않는다", () => {
    const p = parsed({ docType: "visit_cert" });
    p.fields.kcd = { value: "M17.0", confidence: 92, bbox: null, raw: "M17.0", origin: "ocr" };
    p.fields.diagnosis = { value: "양쪽 원발성 무릎관절증", confidence: 40, bbox: null, raw: null, origin: "ocr" };
    expect(assessDoc(p).status).toBe("ok");
    // 질병분류기호는 필수라 낮으면 걸린다
    p.fields.kcd.confidence = 40;
    expect(assessDoc(p)).toMatchObject({ status: "review", reviewFields: ["kcd"] });
  });

  it("필수 항목을 읽지 못하면 review, 금액을 거의 못 읽었으면 rejected", () => {
    const one = parsed();
    one.fields.patientName = { value: null, confidence: 0, bbox: null, raw: null, origin: "ocr" };
    expect(assessDoc(one)).toMatchObject({ status: "review", reviewFields: ["patientName"] });
    const many = parsed();
    for (const k of ["coveredSelf", "coveredInsurer", "noncovered", "totalAmount", "patientTotal"] as const) delete many.fields[k];
    expect(assessDoc(many).status).toBe("rejected");
  });

  it("카드 전표와 알 수 없는 서류는 청구에 쓸 수 없다", () => {
    const slip = assessDoc(parsed({ docType: "card_slip" }));
    expect(slip.status).toBe("rejected");
    expect(slip.issues[0]).toContain("카드 전표");
    expect(assessDoc(parsed({ docType: "unknown", typeConfidence: 0 })).status).toBe("rejected");
  });

  it("사진 품질이 낮으면 통과시키지 않고, 검산까지 어긋나면 다시 찍게 한다", () => {
    const low = parsed();
    low.checks[0].ok = false;
    const a = assessDoc(low);
    expect(a.status).toBe("review");
    expect(a.issues[0]).toContain("다시 찍어");
    low.checks[1].ok = false;
    expect(assessDoc(low).status).toBe("rejected");
  });

  it("세부내역 줄의 합이 다르면 review", () => {
    const p = parsed({ docType: "detail" });
    p.checks.push({ id: "rows_sum", label: "", ok: false, detail: "" });
    const a = assessDoc(p);
    expect(a.status).toBe("review");
    expect(a.issues).toContain("세부내역 줄의 합이 합계와 달라요");
  });

  it("안내용 검산(교정 내역 등)은 판정을 막지 않는다", () => {
    const p = parsed();
    p.checks.push({ id: "repair", label: "", ok: true, detail: "" }, { id: "kind_mark", label: "", ok: true, detail: "" });
    expect(assessDoc(p).status).toBe("ok");
  });
});
