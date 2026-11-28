/**
 * 휴대전화로 종이 서류를 찍은 사진 흉내 (JPEG).
 *
 * 실제 사진에서 OCR 을 어렵게 하는 것들을 단계별로 더한다: 기울기, 한쪽이 어두운 조명, 손·휴대전화 그림자,
 * 초점이 덜 맞은 흐림, 센서 노이즈, 책상이 함께 찍힌 여백, 낮은 해상도, JPEG 압축.
 * 순서도 실제를 따른다: 장면(기울기·여백·조명) → 렌즈(축소·흐림) → 센서(노이즈) → 저장(JPEG).
 * 난수는 모두 seed 에서 나오므로 같은 입력은 늘 같은 사진이 된다.
 */
import sharp from "sharp";
import { Rng } from "../prng";

interface Level {
  /** 기울기 범위(도). 방향은 seed 가 정한다 */
  rot: [number, number];
  /** 조명 그라데이션: 가장 어두운 쪽이 이만큼 어두워진다 (0~1) */
  light: number;
  /** 그림자 한가운데의 어두워지는 정도 (0~1) */
  shadow: number;
  /** 가우시안 흐림 시그마(px). 0 이면 없음 */
  blur: number;
  /** 노이즈 표준편차 (0~255 눈금) */
  noise: number;
  /** 책상 배경 여백: 종이 너비 대비 비율 */
  margin: number;
  /** 해상도 배율 */
  scale: number;
  jpeg: number;
}

/** 단계별 세기. 1: 잘 찍은 사진 / 2: 흔한 사진 / 3: 어두운 곳에서 급히 찍은 사진 */
const LEVELS: Record<1 | 2 | 3, Level> = {
  1: { rot: [1, 3], light: 0.1, shadow: 0, blur: 0, noise: 0, margin: 0, scale: 1, jpeg: 75 },
  2: { rot: [3, 6], light: 0.16, shadow: 0.1, blur: 0.6, noise: 6, margin: 0.05, scale: 1, jpeg: 60 },
  3: { rot: [6, 9], light: 0.26, shadow: 0.28, blur: 1.0, noise: 11, margin: 0.08, scale: 0.7, jpeg: 45 },
};

const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/**
 * 종이 서류를 휴대전화로 찍은 사진을 흉내 낸다 (JPEG).
 * level 0: 깨끗한 원본 그대로(재압축만) … 3: 기울기·흐림·노이즈·그림자·저해상도가 심함.
 * 같은 seed 는 늘 같은 사진을 만든다.
 */
export async function simulatePhoto(png: Buffer, level: 0 | 1 | 2 | 3, seed: number): Promise<Buffer> {
  const flat = sharp(png).flatten({ background: "#ffffff" });
  if (level === 0) return flat.jpeg({ quality: 90 }).toBuffer();
  const L = LEVELS[level];
  if (!L) throw new Error(`사진 열화 단계는 0~3 입니다: ${String(level)}`);

  const rng = new Rng(`photo:${level}:${seed}`);
  // 나무 책상 빛깔
  const red = rng.int(118, 150), green = red - rng.int(22, 34);
  const desk = { r: red, g: green, b: green - rng.int(20, 30) };
  const angle = (rng.chance(0.5) ? -1 : 1) * rng.float(L.rot[0], L.rot[1]);

  // ── 장면: 기울어진 종이와 책상 ──
  let scene = await flat.rotate(angle, { background: desk }).png().toBuffer();
  if (L.margin > 0) {
    const meta = await sharp(scene).metadata();
    const m = Math.round((meta.width ?? 0) * L.margin);
    scene = await sharp(scene)
      .extend({
        top: m + rng.int(0, m), bottom: m + rng.int(0, m), left: m + rng.int(0, m), right: m + rng.int(0, m),
        background: desk,
      })
      .png()
      .toBuffer();
  }

  // ── 조명: 한쪽 모서리로 갈수록 어두워지고, 아래쪽 어딘가에 손·휴대전화 그림자가 진다 ──
  const lit = await sharp(scene).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H, channels: C } = lit.info;
  const px = lit.data;
  const [dx, dy] = rng.pick([[1, 1], [-1, 1], [1, -1], [-1, -1]] as const);
  const cx = W * rng.float(0.25, 0.75), cy = H * rng.float(0.55, 0.9);
  const rx = W * 0.3, ry = H * 0.22;
  // 종이는 순백이 아니다: 살짝 누런 빛
  const tone = [0.97, 0.965, 0.94];
  for (let y = 0; y < H; y++) {
    const ty = dy > 0 ? y / H : 1 - y / H;
    for (let x = 0; x < W; x++) {
      const tx = dx > 0 ? x / W : 1 - x / W;
      let k = 1 - L.light * ((tx + ty) / 2);
      if (L.shadow > 0) {
        const ex = (x - cx) / rx, ey = (y - cy) / ry;
        const d = ex * ex + ey * ey;
        if (d < 9) k *= 1 - L.shadow * Math.exp(-d);
      }
      const i = (y * W + x) * C;
      px[i] = px[i] * k * tone[0];
      px[i + 1] = px[i + 1] * k * tone[1];
      px[i + 2] = px[i + 2] * k * tone[2];
    }
  }

  // ── 렌즈: 해상도와 초점 ──
  let lens = sharp(px, { raw: { width: W, height: H, channels: C } });
  if (L.scale !== 1) lens = lens.resize({ width: Math.round(W * L.scale), kernel: "cubic" });
  if (L.blur >= 0.3) lens = lens.blur(L.blur);
  const shot = await lens.raw().toBuffer({ resolveWithObject: true });

  // ── 센서 노이즈: 정규분포 표를 만들어 두고 빠른 난수로 뽑는다 (화소마다 Rng 를 부르면 느리다) ──
  if (L.noise > 0) {
    const table = new Float32Array(8192);
    for (let i = 0; i < table.length; i++) {
      const u = Math.max(rng.next(), 1e-9);
      table[i] = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng.next()) * L.noise;
    }
    let state = rng.int(1, 0x7fffffff);
    const d = shot.data;
    for (let i = 0; i < d.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      d[i] = clamp(d[i] + table[state >>> 19]);
    }
  }

  return sharp(shot.data, { raw: { width: shot.info.width, height: shot.info.height, channels: shot.info.channels } })
    .jpeg({ quality: L.jpeg, chromaSubsampling: "4:2:0" })
    .toBuffer();
}
