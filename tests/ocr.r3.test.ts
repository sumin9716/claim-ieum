/**
 * 3차 수정(R3-7) — 기관 이름 칸에만 더 읽는 변형(ORG_EXTRA_VARIANTS)의 판정 단위 시험.
 *  - 1.5배 한 쌍(선명하게·이진화)이 **둘 다** 다르게 읽을 때만 '다름' — 하나만 다르면 흔들림(깨끗한 견본의 '빛' → '빚' 오경보)
 *  - 1.75배 받침 확인 변형은 받침 하나만 다른 값(빛 ↔ 빚)일 때만 '다름'
 *  - 2차 규칙(2배 선명하게 하나, 2배 이진화 둘 이상)은 그대로
 *  - 환자 성명 확인(NAME_CHECK)에는 한 쌍을 쓰지 않고, 기관 이름 확인(ORG_CHECK)에만 쓴다
 * 실제 이미지로 읽는 시험은 tests/ocr.r3-image.test.ts.
 */
import { describe, expect, it } from "vitest";
import { NAME_CHECK, ORG_CHECK, orgTailOnly, parseOrgName } from "@/lib/ocr/extract-receipt";
import { jongOnlyDiff, variantVerdict, type VariantRead } from "@/lib/ocr/fields";

const thr = (text: string, conf = 90): VariantRead => ({ op: "thr", text, conf });
const sharp = (text: string, conf = 90): VariantRead => ({ op: "sharp", text, conf });
const pairSharp = (text: string, conf = 90): VariantRead => ({ op: "sharp", text, conf, role: "pair" });
const pairThr = (text: string, conf = 90): VariantRead => ({ op: "thr", text, conf, role: "pair" });
const jongSharp = (text: string, conf = 90): VariantRead => ({ op: "sharp", text, conf, role: "jong" });

const WRONG = "가상한빚병원";
/** 시드 303 사진에서 실제로 나온 읽기 (2배 넷은 모두 '빚', 1.5배 둘은 '빛') */
const s303 = [
  sharp("가 상 한 빚 병원", 92), thr("가 상 한 빚 병원", 78), thr("가 상 한 빚 병원", 83), thr("가 상 한 빚 병원", 85),
];

describe("variantVerdict: 1.5배 한 쌍", () => {
  it("2배 변형 넷이 모두 같게 틀려도 1.5배 한 쌍이 둘 다 '빛'으로 읽으면 other (견본 1번 영수증 2단계·시드 303)", () => {
    const v = variantVerdict([...s303, pairSharp("가 상 한 빛 병원", 78), pairThr("가 상 한 빛 병원", 91)], WRONG, parseOrgName, undefined, orgTailOnly);
    expect(v.result).toBe("other");
    expect(v.alt?.replace(/\s+/g, "")).toBe("가상한빛병원");
  });

  it("한 쌍이 없으면(환자 성명·2차 규칙) 같은 읽기는 same — 2차 규칙만으로는 이 오독을 못 잡던 것", () => {
    expect(variantVerdict(s303, WRONG, parseOrgName, undefined, orgTailOnly).result).toBe("same");
  });

  it("한 쌍 가운데 하나만 다르면 same (깨끗한 견본의 맞는 '빛'을 1.5배 선명하게 하나가 '빚'으로 읽던 오경보)", () => {
    const ok = "가상한빛병원";
    const base = [sharp("가 상 한 빛 병원"), thr("가 상 한 빛 병원"), thr("가 상 한 빛 병원"), thr("가 상 한 빛 병원")];
    expect(variantVerdict([...base, pairSharp("가 상 한 빚 병원", 88), pairThr("가 상 한 빛 병원")], ok, parseOrgName, undefined, orgTailOnly).result).toBe("same");
    expect(variantVerdict([...base, pairSharp("가 상 한 빛 병원"), pairThr("가 상 한 빚 병원", 88)], ok, parseOrgName, undefined, orgTailOnly).result).toBe("same");
  });

  it("한 쌍 가운데 하나가 흐리거나(70 미만) 비면 세지 않는다", () => {
    expect(variantVerdict([...s303, pairSharp("가 상 한 빛 병원", 65), pairThr("가 상 한 빛 병원", 91)], WRONG, parseOrgName).result).toBe("same");
    expect(variantVerdict([...s303, null, pairThr("가 상 한 빛 병원", 91)], WRONG, parseOrgName).result).toBe("same");
  });

  it("한 쌍의 차이도 종별 꼬리 낱말이 깨진 것(종합병원 → 총합병원)이면 세지 않는다", () => {
    const v = "대구시민종합병원";
    const base = [sharp(v), thr(v), thr(v), thr(v)];
    expect(variantVerdict([...base, pairSharp("대구시민총합병원"), pairThr("대구시민총합병원")], v, parseOrgName, undefined, orgTailOnly).result).toBe("same");
  });

  it("한 쌍의 읽기는 2차 규칙의 '선명하게 하나'·'이진화 둘'로 세지 않는다 (1.5배 선명하게 하나로 넘기던 1차 규칙으로 돌아가지 않는다)", () => {
    const ok = "가상한빛병원";
    const base = [sharp("가 상 한 빛 병원"), thr("가 상 한 빛 병원"), thr("가 상 한 빚 병원", 88), thr("가 상 한 빛 병원")];
    // 2배 이진화 하나 + 1.5배 이진화 하나 = '이진화 둘'이 아니다
    expect(variantVerdict([...base, pairSharp("가 상 한 빛 병원"), pairThr("가 상 한 빚 병원", 88)], ok, parseOrgName).result).toBe("same");
  });
});

describe("variantVerdict: 1.75배 받침 확인", () => {
  const base = [sharp("가 상 한 빚 병원", 92), thr("가 상 한 빚 병원", 92), thr("가 상 한 빚 병원", 41), thr("가 상 한 빚 병원", 83)];
  it("받침 하나만 다른 값(빚 → 빛)을 읽으면 하나로도 other (견본 7번 영수증 2단계·시드 707 — 다른 변형은 모두 '빚')", () => {
    const v = variantVerdict([...base, pairSharp("가 상 한 빚 병원", 92), pairThr("가 상 한 빛 병원", 37), jongSharp("가 상 한 빛 병원", 75)], WRONG, parseOrgName, undefined, orgTailOnly);
    expect(v.result).toBe("other");
  });

  it("받침이 아닌 차이(튼 → 톤, 동 → 통)는 세지 않는다 — 그런 흔들림은 2배 변형이 맡는다", () => {
    const v = "수성튼튼정형외과의원";
    const ok = [sharp(v), thr(v), thr(v), thr(v)];
    expect(variantVerdict([...ok, jongSharp("수성튼톤정형외과의원")], v, parseOrgName, undefined, orgTailOnly).result).toBe("same");
    expect(variantVerdict([...ok, jongSharp("수성튼튼정형외과의원 대표")], v, parseOrgName, undefined, orgTailOnly).result).toBe("same");
  });

  it("흐린 받침 확인 읽기(70 미만)는 세지 않는다", () => {
    expect(variantVerdict([...base, jongSharp("가 상 한 빛 병원", 69)], WRONG, parseOrgName).result).toBe("same");
  });
});

describe("jongOnlyDiff", () => {
  it("한 음절의 받침만 다르면 true", () => {
    expect(jongOnlyDiff("가상한빛병원", "가상한빚병원")).toBe(true);
    expect(jongOnlyDiff("가 상 한 빛 병원", "가상한빚병원")).toBe(true);
    expect(jongOnlyDiff("빛", "비")).toBe(true); // 받침 있음 ↔ 없음
  });

  it("초성·중성이 다르거나, 두 음절 이상 다르거나, 같거나, 길이가 다르면 false", () => {
    expect(jongOnlyDiff("수성튼튼", "수성튼톤")).toBe(false); // 중성
    expect(jongOnlyDiff("동성로", "통성로")).toBe(false); // 초성
    expect(jongOnlyDiff("빛빛", "빚빚")).toBe(false);
    expect(jongOnlyDiff("가상한빛병원", "가상한빛병원")).toBe(false);
    expect(jongOnlyDiff("가상한빛병원", "가상한빛병")).toBe(false);
    expect(jongOnlyDiff("A1", "A2")).toBe(false);
  });
});

describe("어디에 쓰는가", () => {
  it("기관 이름 확인(ORG_CHECK)만 더 읽는 변형을 쓴다 — 환자 성명(NAME_CHECK)은 2차 그대로", () => {
    expect(ORG_CHECK.orgExtra).toBe(true);
    expect(ORG_CHECK.minor).toBe(orgTailOnly);
    expect(NAME_CHECK.orgExtra).toBeUndefined();
    expect(NAME_CHECK).toEqual({ variants: true, blob: true });
  });
});
