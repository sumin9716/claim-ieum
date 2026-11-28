/**
 * 전처리 테스트 (글자 인식 없이): 깨끗한 원본은 그대로 지나가는지, 기울기·종이 영역·글자 크기를 바로 재는지,
 * 괘선을 지우고 좌표를 남기는지, 붉은 직인과 EXIF 방향을 처리하는지.
 */
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { renderDoc, simulatePhoto } from "@/lib/docs";
import { fixtureDoc } from "@/lib/docs/fixtures";
import { blobsOf, estimateSkew, loadGray, loadImage, preprocess, removeLines, textHeightOf } from "@/lib/ocr/preprocess";

const model = fixtureDoc("simple_receipt", { seed: 9, font: "gothic", stamp: true, dense: false });
const png = renderDoc(model);

describe("전처리", () => {
  it("깨끗한 원본은 돌리지도 자르지도 키우지도 않는다", async () => {
    const meta = await sharp(png).metadata();
    const p = await preprocess(png);
    expect(p.angle).toBe(0);
    expect(p.scale).toBe(1);
    expect([p.width, p.height]).toEqual([meta.width, meta.height]);
    expect(p.paperWidth).toBe(meta.width);
    // 본문 숫자 높이는 2배 렌더에서 19px 안팎
    expect(p.textHeight).toBeGreaterThanOrEqual(17);
    expect(p.textHeight).toBeLessThanOrEqual(23);
  });

  it("괘선을 찾아 지우고 좌표를 남긴다 — 글자는 남는다", async () => {
    const p = await preprocess(png);
    expect(p.hLines.length).toBeGreaterThanOrEqual(15);
    expect(p.vLines.length).toBeGreaterThanOrEqual(10);
    // 가장 긴 가로선은 표의 너비(640 - 2×28 단위의 2배)쯤 된다
    const longest = Math.max(...p.hLines.map((l) => l.b - l.a));
    expect(longest).toBeGreaterThan(1100);
    expect(longest).toBeLessThan(1200);
    // 선이 있던 자리는 희어졌다
    const h = p.hLines.reduce((a, b) => (b.b - b.a > a.b - a.a ? b : a));
    const x = Math.round((h.a + h.b) / 2), y = Math.round(h.at);
    expect(p.flat.data[y * p.width + x]).toBeLessThan(100);
    expect(p.clean.data[y * p.width + x]).toBe(255);
    // 지운 뒤에도 글자 조각은 충분히 남아 있다
    const dark = (d: Uint8Array) => d.reduce((n, v) => n + (v < 128 ? 1 : 0), 0);
    expect(dark(p.clean.data)).toBeGreaterThan(dark(p.flat.data) * 0.4);
    expect(blobsOf(p.clean).length).toBeGreaterThan(200);
  });

  it("제목의 큰 대괄호 같은 글자는 선으로 보지 않는다", async () => {
    const receipt = renderDoc(fixtureDoc("receipt", { seed: 1, kind: "outpatient", formVersion: "2024", font: "gothic", hospitalType: "hospital", items: 5 }));
    const p = await preprocess(receipt);
    // 표는 y ≈ 200 부터다. 그 위(제목 줄)에는 세로선이 없어야 한다
    expect(p.vLines.filter((l) => l.b < 190)).toHaveLength(0);
  });

  it("기울기를 0.2도 안으로 잰다", async () => {
    for (const deg of [4, -2.5, 7.5]) {
      const rotated = await sharp(png).rotate(deg, { background: "#ffffff" }).png().toBuffer();
      const est = await estimateSkew(await loadGray(rotated));
      expect(Math.abs(est - deg), `${deg}도`).toBeLessThanOrEqual(0.2);
    }
    expect(await estimateSkew(await loadGray(png))).toBe(0);
  });

  it("사진에서 기울기를 바로잡고 책상을 잘라 종이만 남긴다", async () => {
    const meta = await sharp(png).metadata();
    for (const level of [1, 2, 3] as const) {
      const photo = await simulatePhoto(png, level, 7);
      const p = await preprocess(photo);
      expect(Math.abs(p.angle), `level ${level}`).toBeGreaterThan(0.9);
      // 종이 너비: 원본 너비 × 그 단계의 해상도 배율(3단계는 0.7)에서 3% 안
      const want = (meta.width ?? 0) * (level === 3 ? 0.7 : 1);
      expect(Math.abs(p.paperWidth - want) / want, `level ${level} 종이 너비 ${p.paperWidth}`).toBeLessThan(0.03);
      // 작게 찍힌 사진은 글자 크기에 맞춰 키운다
      if (level === 3) expect(p.scale).toBeGreaterThan(1.15);
      // 괘선이 다시 수평·수직이 됐다
      expect(p.hLines.length, `level ${level}`).toBeGreaterThanOrEqual(15);
      expect(p.vLines.length, `level ${level}`).toBeGreaterThanOrEqual(10);
    }
  });

  it("붉은 직인은 종이색으로 밀리고 검은 글자는 남는다", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#fff"/>
      <circle cx="50" cy="50" r="30" fill="none" stroke="#c8102e" stroke-width="8"/><rect x="120" y="30" width="40" height="40" fill="#111"/></svg>`;
    const img = await sharp(Buffer.from(svg)).png().toBuffer();
    const { gray, sat } = await loadImage(img);
    expect(gray.data[50 * 200 + 20]).toBe(255); // 직인 테두리 (x=20)
    expect(gray.data[50 * 200 + 140]).toBeLessThan(40); // 검은 네모
    expect(gray.data[5 * 200 + 5]).toBe(255);
    expect(sat).not.toBeNull();
    expect(sat!.data[50 * 200 + 20]).toBeGreaterThan(150);
  });

  it("EXIF 방향을 따라 세운다", async () => {
    const meta = await sharp(png).metadata();
    // 옆으로 눕혀 저장하고 '시계 방향 90도로 돌려 보라'는 표시(orientation 6)를 붙인 사진
    const sideways = await sharp(png).rotate(-90).withMetadata({ orientation: 6 }).jpeg({ quality: 90 }).toBuffer();
    const raw = await sharp(sideways).metadata();
    expect(raw.width).toBe(meta.height);
    const gray = await loadGray(sideways);
    expect([gray.width, gray.height]).toEqual([meta.width, meta.height]);
  });

  it("흑백 이미지와 투명 배경도 읽는다", async () => {
    const grey = await sharp(png).grayscale().png().toBuffer();
    const a = await loadImage(grey);
    expect(a.gray.width).toBeGreaterThan(1000);
    const alpha = await sharp({ create: { width: 60, height: 40, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const b = await loadGray(alpha);
    // 투명한 곳은 흰 종이로 본다
    expect(b.data[0]).toBe(255);
  });

  it("글자 높이: 조각이 너무 적으면 0", () => {
    const blank = { data: new Uint8Array(100 * 100).fill(255), width: 100, height: 100 };
    expect(textHeightOf(blank)).toBe(0);
    expect(removeLines(blank).hLines).toHaveLength(0);
  });

  it("이미지가 아니면 사유와 함께 실패한다", async () => {
    await expect(preprocess(Buffer.from("이것은 이미지가 아닙니다"))).rejects.toThrow("이미지를 열 수 없습니다");
  });
});
