/**
 * 서류 판독(OCR)의 공개 함수. 구현 전 뼈대.
 * 이미지 한 장 → 전처리 → 글자 인식 → 서류 분류 → 항목·표 추출 → 검산 → ParsedDoc
 */
import type { ParsedDoc } from "../types";

export async function readDocument(_image: Buffer): Promise<ParsedDoc> { throw new Error("ocr 모듈 구현 전"); }

/** 인식 워커를 끈다 (테스트·스크립트 종료 시) */
export async function terminateOcr(): Promise<void> {}
