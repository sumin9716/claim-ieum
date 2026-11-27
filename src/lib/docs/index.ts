/**
 * 서류 렌더링(가상 서류 이미지 만들기)의 공개 함수. 구현 전 뼈대.
 */
import type { DocModel } from "../types";

export { docTypesFor, makeDocModel, OLD_FORM_UNTIL } from "./model";

/** 서류 모델을 PNG 로 그린다 (법정 서식의 항목 구성을 따르되 '시연용 가상 서류' 표시를 넣는다) */
export function renderDoc(_model: DocModel): Buffer { throw new Error("docs 모듈 구현 전"); }

/**
 * 종이 서류를 휴대전화로 찍은 사진을 흉내 낸다 (JPEG).
 * level 0: 깨끗한 원본 그대로(재압축만) … 3: 기울기·흐림·노이즈·그림자·저해상도가 심함.
 * 같은 seed 는 늘 같은 사진을 만든다.
 */
export async function simulatePhoto(_png: Buffer, _level: 0 | 1 | 2 | 3, _seed: number): Promise<Buffer> {
  throw new Error("docs 모듈 구현 전");
}
