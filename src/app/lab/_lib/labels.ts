/**
 * 실험실 화면과 서버가 함께 쓰는 이름표 (서버 전용 코드를 끌어오지 않게 따로 둔다).
 */
import type { HospitalType, VisitKind } from "@/lib/types";

export type Level = 0 | 1 | 2 | 3;

export const LEVEL_LABEL: Record<Level, string> = {
  0: "깨끗한 이미지",
  1: "사진 1단계 (잘 찍음)",
  2: "사진 2단계 (흔한 사진)",
  3: "사진 3단계 (어둡고 급히 찍음)",
};

export const KIND_LABEL: Record<VisitKind, string> = { outpatient: "외래", inpatient: "입원", pharmacy: "약국" };

export const HOSPITAL_TYPE_LABEL: Record<HospitalType, string> = {
  clinic: "의원", hospital: "병원", general: "종합병원", tertiary: "상급종합병원", pharmacy: "약국",
};
