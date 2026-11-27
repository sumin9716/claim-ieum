/**
 * 모의 실손24(실손보험 청구 전산화) 제공자.
 *
 * 실제 실손24와 연동하지 않습니다. 요양기관이 보유한 진료비 내역 조회와
 * 청구 서류 전자 전송, 접수 후 심사 진행을 흉내 내는 대역(stub)입니다.
 * 실제 연동 시 이 파일의 세 함수만 교체하면 됩니다.
 */
import { addDays } from "./rules";
import type { ClaimStatus, Treatment } from "./types";

type Rec = Omit<Treatment, "id" | "userId" | "date"> & { key: string; daysAgo: number };

const RECORDS: Record<string, Rec[]> = {
  u_kim: [
    { key: "k1", daysAgo: 1050, hospital: "수성튼튼정형외과의원", hospitalType: "clinic", kind: "outpatient", dept: "정형외과", diagnosis: "무릎 관절염 주사·물리치료", covered: 18400, noncovered: 85000, linked: 1 },
    { key: "k2", daysAgo: 700, hospital: "수성튼튼정형외과의원", hospitalType: "clinic", kind: "outpatient", dept: "정형외과", diagnosis: "허리 통증 물리치료", covered: 16200, noncovered: 30000, linked: 1 },
    { key: "k3", daysAgo: 400, hospital: "범어속편한내과의원", hospitalType: "clinic", kind: "outpatient", dept: "내과", diagnosis: "고혈압 정기 진료", covered: 9800, noncovered: 0, linked: 1 },
    { key: "k4", daysAgo: 210, hospital: "달구벌대학교병원", hospitalType: "tertiary", kind: "inpatient", dept: "안과", diagnosis: "백내장 수술(입원 1일)", covered: 312000, noncovered: 540000, linked: 1 },
    { key: "k5", daysAgo: 208, hospital: "대학로온누리약국", hospitalType: "pharmacy", kind: "pharmacy", dept: "약국", diagnosis: "수술 후 안약·먹는 약", covered: 21300, noncovered: 0, linked: 1 },
    { key: "k6", daysAgo: 95, hospital: "미소가득치과의원", hospitalType: "clinic", kind: "outpatient", dept: "치과", diagnosis: "잇몸 치료", covered: 14200, noncovered: 0, linked: 1 },
    { key: "k7", daysAgo: 30, hospital: "밝은눈안과의원", hospitalType: "clinic", kind: "outpatient", dept: "안과", diagnosis: "백내장 수술 후 검사", covered: 15600, noncovered: 22000, linked: 0 },
  ],
  u_lee: [
    { key: "l1", daysAgo: 1080, hospital: "서구중앙병원", hospitalType: "hospital", kind: "outpatient", dept: "신경과", diagnosis: "어지럼증 뇌 MRI 검사", covered: 42000, noncovered: 380000, linked: 1 },
    { key: "l2", daysAgo: 520, hospital: "대구시민종합병원", hospitalType: "hospital", kind: "inpatient", dept: "호흡기내과", diagnosis: "폐렴 입원 치료(6일)", covered: 480000, noncovered: 260000, linked: 1 },
    { key: "l3", daysAgo: 150, hospital: "평리비뇨의학과의원", hospitalType: "clinic", kind: "outpatient", dept: "비뇨의학과", diagnosis: "전립선 초음파 검사", covered: 24000, noncovered: 65000, linked: 0 },
    { key: "l4", daysAgo: 60, hospital: "내당내과의원", hospitalType: "clinic", kind: "outpatient", dept: "내과", diagnosis: "당뇨 정기 진료", covered: 11000, noncovered: 0, linked: 1 },
  ],
};

/** 요양기관 진료비 내역 조회 (모의) */
export function fetchTreatments(userId: string, today: string): Treatment[] {
  return (RECORDS[userId] ?? []).map(({ key, daysAgo, ...r }) => ({
    ...r,
    id: `t_${userId.slice(2)}_${key}`,
    userId,
    date: addDays(today, -daysAgo),
  }));
}

/** 청구 서류 전자 전송 → 접수번호 발급 (모의) */
export function submitToInsurer(at: Date, seq: number): string {
  const ymd = at.toISOString().slice(0, 10).replaceAll("-", "");
  return `S24-${ymd}-${String(seq).padStart(5, "0")}`;
}

/** 시연용 심사 진행: 접수 → 20초 뒤 심사 중 → 60초 뒤 지급 완료 */
export const REVIEW_AFTER_SEC = 20;
export const PAID_AFTER_SEC = 60;

export function claimStatus(submittedAt: string, now: Date): ClaimStatus {
  const sec = (now.getTime() - Date.parse(submittedAt)) / 1000;
  if (sec >= PAID_AFTER_SEC) return "paid";
  if (sec >= REVIEW_AFTER_SEC) return "reviewing";
  return "received";
}
