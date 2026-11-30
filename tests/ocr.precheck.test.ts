/**
 * 6차 A11 — 사진 품질 선판정(src/lib/ocr/precheck.ts). 판독 전에 사진의 밝기·선명도·크기만 본다.
 * 시험 사진은 가상 서류를 사진 흉내(docs/photo.ts)로 찍은 것이다. 시드 900+ 은 통합 테스트(1~27)·OCR 평가(101·202 …)와 겹치지 않는다.
 * 기준: 깨끗한 이미지·1단계 사진에 '다시 찍어 주세요' 0장(헛경보 0), 2단계 많아야 1장, 3단계(어두운 곳에서 급히 찍음) 대부분.
 */
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { renderDoc, simulatePhoto } from "@/lib/docs";
import { fixtureSet } from "@/lib/docs/fixtures";
import { isNameOnly, precheckPhoto } from "@/lib/ocr";

const ALL = fixtureSet();
/** 서류 종류가 고루 들어가게 고른 9장 (영수증·간이·약제비·세부내역·처방전·확인서) */
const PICK = [0, 2, 5, 9, 12, 14, 19, 22, 24];

describe("precheckPhoto — 판독 전 품질 선판정", () => {
  it("단계별 '다시 찍어 주세요' 수: 0·1단계 0장, 2단계 ≤1장, 3단계 ≥8/9", async () => {
    const tally: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
    for (const level of [0, 1, 2, 3] as const) {
      for (const i of PICK) {
        const png = renderDoc(ALL[i]);
        const img = level === 0 ? png : await simulatePhoto(png, level, 900 + i);
        const r = (await precheckPhoto(img))!;
        if (r.verdict === "retake") tally[level]++;
        if (level === 3 && r.verdict === "retake") expect(r.reasons).toContain("dark");
      }
    }
    console.log(`  선판정 '다시 찍어 주세요' — 0단계 ${tally[0]}/9 · 1단계 ${tally[1]}/9 · 2단계 ${tally[2]}/9 · 3단계 ${tally[3]}/9`);
    expect(tally[0]).toBe(0);
    expect(tally[1]).toBe(0);
    expect(tally[2]).toBeLessThanOrEqual(1);
    expect(tally[3]).toBeGreaterThanOrEqual(8);
  }, 120_000);

  it("원인별 안내 — 어두운 사진은 밝은 곳에서, 작게 찍힌 사진은 가까이에서", async () => {
    const dark = await sharp({ create: { width: 1400, height: 1800, channels: 3, background: "#6e6a60" } })
      .composite([{ input: Buffer.from('<svg width="1400" height="1800"><text x="100" y="300" font-size="60" fill="#000">진료비 영수증 12,300원</text></svg>'), left: 0, top: 0 }])
      .jpeg().toBuffer();
    const a = (await precheckPhoto(dark))!;
    expect(a.verdict).toBe("retake");
    expect(a.advice.join(" ")).toContain("밝은 곳");
    const small = await sharp(renderDoc(ALL[0])).resize({ width: 600 }).jpeg().toBuffer();
    const b = (await precheckPhoto(small))!;
    expect(b.reasons).toContain("small");
    expect(b.advice.join(" ")).toContain("가까이");
  });

  it("그림이 아니면 null (판독 쪽이 거부 사유를 말한다)", async () => {
    expect(await precheckPhoto(Buffer.from("not an image"))).toBeNull();
  });
});

describe("isNameOnly — 확인할 것이 환자 이름 하나뿐인가", () => {
  it("이름 하나만이면 true, 다른 칸이 섞이면 false", () => {
    expect(isNameOnly(["patientName"])).toBe(true);
    expect(isNameOnly(["patientName", "hospitalName"])).toBe(false);
    expect(isNameOnly([])).toBe(false);
  });
});
