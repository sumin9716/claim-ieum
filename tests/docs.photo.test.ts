/**
 * 사진 열화 시뮬레이션 테스트: 결정적인지, JPEG 인지, 단계가 오를수록 원본에서 멀어지는지.
 */
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { renderDoc, simulatePhoto } from "@/lib/docs";
import { fixtureDoc } from "@/lib/docs/fixtures";

const png = renderDoc(fixtureDoc("simple_receipt", { seed: 9, font: "gothic", stamp: true, dense: false }));

const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9;

/** 같은 크기의 회색조로 줄여 화소 차이의 평균을 낸다 (0~255). 기울기·여백·조명·흐림이 모두 차이로 잡힌다 */
async function distance(a: Buffer, b: Buffer): Promise<number> {
  const small = (x: Buffer) =>
    sharp(x).flatten({ background: "#ffffff" }).grayscale().resize(160, 200, { fit: "fill" }).raw().toBuffer();
  const [pa, pb] = await Promise.all([small(a), small(b)]);
  let sum = 0;
  for (let i = 0; i < pa.length; i++) sum += Math.abs(pa[i] - pb[i]);
  return sum / pa.length;
}

describe("simulatePhoto", () => {
  it("모든 단계가 JPEG 를 돌려준다", async () => {
    for (const level of [0, 1, 2, 3] as const) {
      const jpg = await simulatePhoto(png, level, 1);
      expect(isJpeg(jpg), `level ${level}`).toBe(true);
      const meta = await sharp(jpg).metadata();
      expect(meta.format).toBe("jpeg");
      expect(meta.width).toBeGreaterThan(600);
    }
  });

  it("같은 seed 는 같은 사진, 다른 seed 는 다른 사진", async () => {
    for (const level of [1, 2, 3] as const) {
      const a = await simulatePhoto(png, level, 42);
      const b = await simulatePhoto(png, level, 42);
      const c = await simulatePhoto(png, level, 43);
      expect(a.equals(b), `level ${level}`).toBe(true);
      expect(a.equals(c), `level ${level}`).toBe(false);
    }
    const zero = await simulatePhoto(png, 0, 1);
    expect(zero.equals(await simulatePhoto(png, 0, 99))).toBe(true);
  });

  it("level 0 은 크기를 바꾸지 않고, level 3 은 해상도가 낮아진다", async () => {
    const src = await sharp(png).metadata();
    const l0 = await sharp(await simulatePhoto(png, 0, 1)).metadata();
    expect(l0.width).toBe(src.width);
    expect(l0.height).toBe(src.height);
    const l2 = await sharp(await simulatePhoto(png, 2, 5)).metadata();
    const l3 = await sharp(await simulatePhoto(png, 3, 5)).metadata();
    // 2단계는 책상 여백만큼 커지고, 3단계는 여백이 더 넓어도 70% 로 줄어 원본보다 크지 않다
    expect(l2.width!).toBeGreaterThan(src.width!);
    expect(l3.width!).toBeLessThan(l2.width!);
  });

  it("단계가 오를수록 원본과의 차이가 커진다", async () => {
    const seeds = [1, 2, 3, 4];
    const mean: number[] = [];
    for (const level of [0, 1, 2, 3] as const) {
      let sum = 0;
      for (const seed of seeds) sum += await distance(png, await simulatePhoto(png, level, seed));
      mean.push(sum / seeds.length);
    }
    console.log(`[docs] 원본과의 평균 화소 차이 level 0~3: ${mean.map((d) => d.toFixed(1)).join(" / ")}`);
    // 재압축만 한 0단계는 원본과 거의 같다
    expect(mean[0]).toBeLessThan(5);
    expect(mean[1]).toBeGreaterThan(mean[0] + 5);
    expect(mean[2]).toBeGreaterThan(mean[1] + 5);
    expect(mean[3]).toBeGreaterThan(mean[2] + 5);
  });

  it("범위를 벗어난 단계는 오류를 낸다", async () => {
    await expect(simulatePhoto(png, 4 as unknown as 3, 1)).rejects.toThrow(/0~3/);
  });
});
