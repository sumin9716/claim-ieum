/**
 * 서류 렌더링(가상 서류 이미지 만들기)의 공개 함수.
 *
 * 병원 기록에서 만든 DocModel 을 SVG 로 그린 뒤 PNG 로 굽는다(resvg). 청구이음은 이 이미지만 받아 OCR 로 읽는다.
 * 서식의 항목 구성은 법정 서식을 따르되, 머리에 "(모의)"를 적고 아래에 가상 서류임을 밝힌다.
 */
import { Resvg, renderAsync, type ResvgRenderOptions } from "@resvg/resvg-js";
import type { DocModel, DocType } from "../types";
import { fontFamily, fontFiles, missingGlyphs } from "./fonts";
import { SCALE } from "./svg";
import { certificate } from "./templates/cert";
import type { Rendered } from "./templates/common";
import { detail } from "./templates/detail";
import { prescription } from "./templates/prescription";
import { receipt } from "./templates/receipt";
import { cardSlip } from "./templates/slip";
import { pharmacyReceipt, simpleReceipt } from "./templates/small";

export { docTypesFor, makeDocModel, OLD_FORM_UNTIL } from "./model";
export { simulatePhoto } from "./photo";
export { DEMO_NOTE, type Rendered } from "./templates/common";
export { SCALE, type Mark, type Placed } from "./svg";

const TEMPLATES: Record<DocType, (m: DocModel) => Rendered> = {
  receipt,
  simple_receipt: simpleReceipt,
  pharmacy_receipt: pharmacyReceipt,
  detail,
  prescription,
  admission_cert: certificate,
  visit_cert: certificate,
  card_slip: cardSlip,
};

/**
 * 서류 모델을 SVG 로 그린다. marks 는 "어느 값이 어디에 찍혔는가"(SVG 단위 좌표, PNG 는 SCALE 배)로,
 * 테스트와 OCR 평가가 쓴다.
 */
export function renderDocSvg(model: DocModel): Rendered {
  const template = TEMPLATES[model.docType];
  if (!template) throw new Error(`그릴 수 없는 서류 종류입니다: ${model.docType}`);
  const out = template(model);
  // 글꼴에 없는 글자는 □ 로 찍혀 OCR 도 사람도 읽을 수 없다 — 조용히 넘기지 않는다
  const missing = missingGlyphs(out.printed.join(""), model.style.font);
  if (missing.length) throw new Error(`서류 글꼴에 없는 글자가 있습니다: ${missing.join(" ")}`);
  return out;
}

/**
 * 방금 그린 서류를 잠깐 기억해 둔다. 같은 모델은 늘 같은 SVG 가 되므로 SVG 를 열쇠로 쓴다.
 * resvg 는 글자 하나에 0.3ms 쯤 걸려(40줄 세부내역은 1초 남짓) 같은 서류를 화면마다 다시 그리면 느리다.
 */
const CACHE_MAX = 24;
const cache = new Map<string, Buffer>();

const optionsOf = (model: DocModel): ResvgRenderOptions => ({
  font: {
    fontFiles: fontFiles(model.style.font),
    // 시스템 글꼴을 읽지 않아야 어디서 돌려도 같은 그림이 나온다
    loadSystemFonts: false,
    defaultFontFamily: fontFamily(model.style.font),
  },
  fitTo: { mode: "zoom", value: SCALE },
});

/** 기억해 둔 그림. 최근에 쓴 것을 뒤로 보내고, 받은 쪽이 고쳐도 기억해 둔 그림이 바뀌지 않게 사본을 준다 */
function cached(svg: string): Buffer | null {
  const hit = cache.get(svg);
  if (!hit) return null;
  cache.delete(svg);
  cache.set(svg, hit);
  return Buffer.from(hit);
}
function remember(svg: string, png: Buffer): Buffer {
  cache.set(svg, png);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return Buffer.from(png);
}

/** 서류 모델을 PNG 로 그린다 (법정 서식의 항목 구성을 따르되 '시연용 가상 서류' 표시를 넣는다) */
export function renderDoc(model: DocModel): Buffer {
  const { svg } = renderDocSvg(model);
  return cached(svg) ?? remember(svg, Buffer.from(new Resvg(svg, optionsOf(model)).render().asPng()));
}

/**
 * renderDoc 과 같은 그림을 Node 의 작업 스레드에서 굽는다(resvg renderAsync).
 * 한 장에 0.3초 남짓 걸리는 굽기 동안 서버가 다른 요청을 받을 수 있게 하려고 쓴다 — 실손24 전송처럼
 * 여러 장을 한꺼번에 만드는 곳에서 동기로 그리면 그동안 모든 사람의 요청이 멈췄다 (v3 검토 flow-8).
 */
export async function renderDocAsync(model: DocModel): Promise<Buffer> {
  const { svg } = renderDocSvg(model);
  const hit = cached(svg);
  if (hit) return hit;
  const png = Buffer.from((await renderAsync(svg, optionsOf(model))).asPng());
  return remember(svg, png);
}
