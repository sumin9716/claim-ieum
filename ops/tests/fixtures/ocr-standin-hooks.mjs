/**
 * 시험 시나리오(scenario.mts) 전용 모듈 찾기 고리: 앱의 판독 모듈(src/lib/ocr/index.ts)을 대역(ocr-standin.mts)으로 바꾼다.
 * 앱의 시험(tests/fixa.v6.test.ts 등)이 vi.mock 으로 하는 것과 같은 대역 — 병원이 그린 서류 이미지의 지문 → 정답을 그대로 읽은 결과.
 * 판독(Tesseract)만 바꾸고 찾기·서류·청구서·저장은 앱의 함수 그대로 돈다.
 */
const STANDIN = new URL("./ocr-standin.mts", import.meta.url).href;

export async function resolve(specifier, context, next) {
  const r = await next(specifier, context);
  if (r.url.endsWith("/src/lib/ocr/index.ts") && context.parentURL !== STANDIN) return { ...r, url: STANDIN, shortCircuit: true };
  return r;
}
