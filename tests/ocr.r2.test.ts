/**
 * 2차 수정(R2-4) — 판독 강화로 맞는 값까지 사람 확인으로 넘기던 오경보를 줄인 규칙의 단위 시험.
 *  - 이름 칸 변형 읽기의 판정(variantVerdict): 선명하게 한 변형이 다르면 하나로도, 이진화 변형은 문턱 셋 가운데 둘 이상이 다를 때만 '다름'
 *  - 기관 이름의 종별 꼬리 낱말(종합병원·○○과의원·약국)이 깨진 읽기는 다름으로 세지 않는다(orgTailOnly)
 * 실제 이미지로 읽는 시험은 tests/ocr.r2-image.test.ts.
 */
import { describe, expect, it } from "vitest";
import { orgTailOnly, parseOrgName } from "@/lib/ocr/extract-receipt";
import { BLOB_INK, inkiestGlyph, variantVerdict, type VariantRead } from "@/lib/ocr/fields";
import { parseName } from "@/lib/ocr/normalize";

const thr = (text: string, conf = 90): VariantRead => ({ op: "thr", text, conf });
const sharp = (text: string, conf = 90): VariantRead => ({ op: "sharp", text, conf });

describe("variantVerdict: 이름 칸 변형 읽기의 판정", () => {
  it("모든 변형이 같으면 same", () => {
    expect(variantVerdict([sharp("이 순 돌"), thr("이순돌"), thr("이순돌"), thr("이 순 돌")], "이순돌", parseName).result).toBe("same");
  });

  it("이진화 문턱 하나만 다르게 읽으면 흔들림으로 보고 same (평가 집합에서 맞는 이름을 넘기던 가장 큰 원인)", () => {
    expect(variantVerdict([sharp("이순돌"), thr("이순들", 93), thr("이순돌"), thr("이순돌")], "이순돌", parseName).result).toBe("same");
  });

  it("이진화 문턱 둘 이상이 다르게 읽으면 other (이순놀 → 이순돌 / 수성튼톤 → 수성론톤 이 이렇게 잡혔다)", () => {
    const v = variantVerdict([sharp("이순놀"), thr("이순돌", 73), thr("이순돌", 84), thr("이순놀")], "이순놀", parseName);
    expect(v).toEqual({ result: "other", alt: "이순돌" });
    const org = variantVerdict(
      [sharp("수 성 튼 톤 정 형 외 과 의원"), thr("수 성 론 톤 정 형 외 과 의원", 71), thr("수 성 론 톤 정 형 외 과 의원", 83), thr("수성톤톤정형외과의원", 48)],
      "수성튼톤정형외과의원", parseOrgName, undefined, orgTailOnly,
    );
    expect(org.result).toBe("other");
  });

  it("선명하게 한 변형은 하나만 달라도 other (가상한빚병원 → 가상한빛병원 이 이렇게 잡혔다)", () => {
    expect(variantVerdict([sharp("가 상 한 빛 병원", 92), thr("가상한빚병원"), thr("가상한빚병원"), thr("가상한빚병원")], "가상한빚병원", parseOrgName).result).toBe("other");
  });

  it("흐린 변형(확신도 70 미만)은 세지 않는다", () => {
    expect(variantVerdict([sharp("이순들", 60), thr("이순들", 50), thr("이순들", 69), thr("이순돌")], "이순돌", parseName).result).toBe("same");
  });

  it("값 모양이 아니어도 처음 값만큼의 한글에 글자가 더 붙은 것은 다름으로 센다 (서미 → '서미:' — 실제는 서미경)", () => {
    expect(variantVerdict([sharp("서미"), thr("서미:", 90), thr("서미;", 80), thr("서미")], "서미", parseName).result).toBe("other");
  });

  it("빈 읽기·null 은 건너뛴다", () => {
    expect(variantVerdict([null, thr(""), null, null], "이순돌", parseName).result).toBe("same");
  });
});

describe("orgTailOnly: 기관 이름의 종별 꼬리 낱말이 깨진 읽기", () => {
  it("꼬리(종합병원)만 다르고 다른 쪽 꼬리가 낱말이 아니면 true", () => {
    expect(orgTailOnly("대구시민종합병원", "대구시민총합병원")).toBe(true);
    expect(orgTailOnly("모의중앙종합병원", "모의중앙중합병원")).toBe(true);
  });

  it("고유한 앞부분이 다르면 false (가상한빛병원 ↔ 가상한빚병원, 내당약국 ↔ 내낭약국)", () => {
    expect(orgTailOnly("가상한빛병원", "가상한빚병원")).toBe(false);
    expect(orgTailOnly("내당약국", "내낭약국")).toBe(false);
    expect(orgTailOnly("수성튼튼정형외과의원", "수성론튼정형외과의원")).toBe(false);
  });

  it("다른 쪽 꼬리도 낱말이면(내과의원 ↔ 외과의원) 진짜 다른 기관일 수 있어 false", () => {
    expect(orgTailOnly("범어든든내과의원", "범어든든외과의원")).toBe(false);
  });

  it("길이가 다르거나 꼬리 낱말이 없으면 false", () => {
    expect(orgTailOnly("대구시민종합병원", "대구시민종합병")).toBe(false);
    expect(orgTailOnly("가상새별센터", "가상새벌센터")).toBe(false);
  });

  it("orgTailOnly 를 쓰면 꼬리만 흔들린 변형은 다름으로 세지 않는다", () => {
    const reads = [sharp("대 구 시 민 종 합 병원"), thr("대 구 시 민 총 합 병원", 81), thr("대 구 시 민 총 합 병원", 89), thr("대구시민종합병원")];
    expect(variantVerdict(reads, "대구시민종합병원", parseOrgName).result).toBe("other");
    expect(variantVerdict(reads, "대구시민종합병원", parseOrgName, undefined, orgTailOnly).result).toBe("same");
  });
});

describe("inkiestGlyph: 뭉개진 글자(획 사이가 메워진 덩어리)를 잰다", () => {
  /** w×h 흰 그림에 글자 칸 n 개를 그린다. draw(k, x, y) 가 참이면 검은 점 */
  function page(n: number, draw: (k: number, x: number, y: number) => boolean) {
    const cw = 20, h = 20, width = cw * n + 20, height = h + 20;
    const data = new Uint8Array(width * height).fill(255);
    for (let k = 0; k < n; k++) for (let y = 0; y < h; y++) for (let x = 0; x < cw; x++) if (draw(k, x, y)) data[(y + 10) * width + 10 + k * cw + x] = 0;
    return { g: { data, width, height }, box: { x0: 0, y0: 0, x1: width, y1: height } };
  }
  // 획이 있는 글자: 두께 2 의 테두리와 가운데 가로획만 (잉크 약 44%)
  const stroke = (x: number, y: number) => x < 2 || x > 17 || y < 2 || y > 17 || y === 9 || y === 10;

  it("획이 살아 있는 글자 셋은 문턱 아래", () => {
    const { g, box } = page(3, (_k, x, y) => stroke(x, y));
    const v = inkiestGlyph(g, box, 3);
    expect(v).toBeGreaterThan(0.2);
    expect(v).toBeLessThan(BLOB_INK);
  });

  it("마지막 글자 하나가 덩어리가 되면(거의 다 검다) 문턱 이상", () => {
    const { g, box } = page(3, (k, x, y) => (k === 2 ? !(x === 10 && y === 10) : stroke(x, y)));
    expect(inkiestGlyph(g, box, 3)).toBeGreaterThanOrEqual(BLOB_INK);
  });

  it("빈 자리·글자 수 0 은 0", () => {
    const { g, box } = page(3, () => false);
    expect(inkiestGlyph(g, box, 3)).toBe(0);
    expect(inkiestGlyph(g, box, 0)).toBe(0);
  });
});
