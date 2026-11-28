/**
 * 병원이 붙이는 번호들: 영수증번호 · 환자등록번호 · 처방전 교부번호.
 * 난수 대신 해시로 시작값을 정해 같은 입력이면 늘 같은 번호가 나오고, 이미 쓴 번호면 다음 번호로 넘어간다.
 */
import { hashSeed } from "../prng";
import type { HospitalType } from "../types";

/** 하루에 떼는 영수증 수의 어림값 — 종별에 따라 일련번호가 커지는 속도가 다르다 */
const PER_DAY: Record<HospitalType, number> = { clinic: 80, pharmacy: 120, hospital: 300, general: 1200, tertiary: 3000 };
/** 환자등록번호 자릿수 */
const CHART_DIGITS: Record<HospitalType, number> = { clinic: 6, pharmacy: 5, hospital: 7, general: 8, tertiary: 8 };

const pad = (n: number, width: number) => String(n).padStart(width, "0");

/**
 * 영수증번호 "YYYYMM-일련번호" (법정 서식의 표기: 연월-일련번호).
 * 일련번호는 그 달 안에서 날짜가 지날수록 커진다. taken 은 같은 병원에서 이미 쓴 번호인지 알려 준다.
 */
export function issueReceiptNo(hospitalId: string, type: HospitalType, date: string, taken: (receiptNo: string) => boolean): string {
  const month = date.slice(0, 7).replace("-", "");
  const day = Number(date.slice(8, 10));
  let n = (day - 1) * PER_DAY[type] + 1 + (hashSeed(`${hospitalId}|${date}|receipt`) % (PER_DAY[type] - 20));
  while (taken(`${month}-${pad(n, 5)}`)) n++;
  return `${month}-${pad(n, 5)}`;
}

/** 처방전 교부번호 "YYYYMMDD-제00000호". 약국이 같은 번호로 외래 진료와 짝을 찾으므로 전체에서 겹치지 않게 한다 */
export function issueRxNo(hospitalId: string, type: HospitalType, date: string, taken: (rxNo: string) => boolean): string {
  const ymd = date.replace(/-/g, "");
  let n = 1 + (hashSeed(`${hospitalId}|${date}|rx`) % Math.floor(PER_DAY[type] / 2));
  while (taken(`${ymd}-제${pad(n, 5)}호`)) n++;
  return `${ymd}-제${pad(n, 5)}호`;
}

/** 환자등록번호. 한 병원 안에서 환자마다 하나로 고정된다 */
export function issueChartNo(hospitalId: string, type: HospitalType, name: string, birth: string, taken: (chartNo: string) => boolean): string {
  const digits = CHART_DIGITS[type];
  const span = 9 * 10 ** (digits - 1);
  let n = 10 ** (digits - 1) + (hashSeed(`${hospitalId}|${name}|${birth}|chart`) % span);
  while (taken(String(n))) n = n + 1 >= 10 ** digits ? 10 ** (digits - 1) : n + 1;
  return String(n);
}

/** 진료 기록 id "v00001" */
export const visitIdOf = (n: number) => `v${pad(n, 5)}`;
