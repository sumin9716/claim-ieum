/**
 * 사진 품질 선판정 — 판독(2~3초) 전에 사진의 밝기·선명도·크기만 재서, 다시 찍는 편이 나은 사진이면 원인별 안내를 준다.
 * 판독을 막지는 않는다(안내만). 서버 안에서만 돈다(sharp).
 *
 * 6차 A11 (AI 검토 A7·조사 A4): 3단계 사진(어두운 곳에서 급히 찍음)은 자동 통과율이 54~66%라, 판독이 끝난 뒤에야 '흐려요'를 듣는다.
 * 재는 것 (회색조로 바꿔 너비 800px 로 줄인 그림):
 *   종이 밝기   밝은 쪽 5%의 밝기(95번째 백분위). 종이가 흰색까지 올라오지 않으면 '어두워요'
 *   선명도      라플라시안의 표준편차 ÷ 명암 폭(95-5 백분위) — 초점이 흐리면 작아진다
 *   크기        짧은 변의 화소 수 — 너무 작게 찍히면 글자가 작다
 *
 * ※ 모의 규칙 — 문턱(밝기 226, 선명도 0.2, 짧은 변 900px)은 이 프로젝트가 그린 가상 서류를 흉내 낸 사진(docs/photo.ts 단계 0~3,
 *   OCR 평가 시드와 겹치지 않는 시드)으로만 정했다. 실제 휴대전화 사진으로 다시 맞춰야 한다.
 */
import sharp from "sharp";

export type PrecheckReason = "dark" | "blurry" | "small";

export interface Precheck {
  /** ok: 그대로 읽어 보면 됨 / retake: 다시 찍는 편이 나음 (읽기는 막지 않는다) */
  verdict: "ok" | "retake";
  reasons: PrecheckReason[];
  /** 어르신에게 보여 줄 안내 — 원인별 한 문장씩 (ok 면 빈 배열) */
  advice: string[];
  metrics: { paperWhite: number; contrast: number; sharpness: number; shortSide: number };
}

/** 모의 규칙 — 선판정 문턱 */
export const PRECHECK_LIMITS = { paperWhite: 226, sharpness: 0.2, shortSide: 900 } as const;

const ADVICE: Record<PrecheckReason, string> = {
  dark: "사진이 어두워요. 불을 켜거나 창가처럼 밝은 곳에서 다시 찍어 주세요.",
  blurry: "사진이 흐려요. 휴대전화를 잠깐 멈추고 글자에 초점이 맞으면 찍어 주세요.",
  small: "글자가 작게 찍혔어요. 조금 더 가까이에서 종이가 화면에 꽉 차게 찍어 주세요.",
};

/** 사진 품질 선판정. 그림을 읽을 수 없으면 null (판독 쪽이 거부 사유를 말한다) */
export async function precheckPhoto(image: Buffer): Promise<Precheck | null> {
  let meta: { width?: number; height?: number };
  try {
    meta = await sharp(image).metadata();
  } catch {
    return null;
  }
  if (!meta.width || !meta.height) return null;
  // EXIF 방향은 크기에만 영향이 있다 (짧은 변은 같다)
  const shortSide = Math.min(meta.width, meta.height);
  const g = await sharp(image).rotate().greyscale().resize({ width: 800 }).raw().toBuffer({ resolveWithObject: true });
  const d = g.data, w = g.info.width, h = g.info.height;
  const hist = new Array<number>(256).fill(0);
  for (const v of d) hist[v]++;
  const at = (p: number) => {
    const n = d.length * p;
    let acc = 0;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= n) return i; }
    return 255;
  };
  const paperWhite = at(0.95);
  const contrast = Math.max(1, paperWhite - at(0.05));
  let sum = 0, sum2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const l = 4 * d[i] - d[i - 1] - d[i + 1] - d[i - w] - d[i + w];
      sum += l; sum2 += l * l; n++;
    }
  }
  const sharpness = n ? Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2)) / contrast : 0;

  const reasons: PrecheckReason[] = [];
  if (paperWhite < PRECHECK_LIMITS.paperWhite) reasons.push("dark");
  if (sharpness < PRECHECK_LIMITS.sharpness) reasons.push("blurry");
  if (shortSide < PRECHECK_LIMITS.shortSide) reasons.push("small");
  return {
    verdict: reasons.length ? "retake" : "ok",
    reasons,
    advice: reasons.map((r) => ADVICE[r]),
    metrics: { paperWhite, contrast, sharpness: Math.round(sharpness * 1000) / 1000, shortSide },
  };
}
