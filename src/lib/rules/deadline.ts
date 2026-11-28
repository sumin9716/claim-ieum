/**
 * 청구 기한 — 보험금 청구권 소멸시효 3년(상법 제662조, 우체국보험도 「우체국예금·보험에 관한 법률」로 준용).
 *
 * 진료일마다 건별로 센다. '진료일의 3년 뒤 같은 날'까지 청구할 수 있다고 본다
 * (예: 2023-05-01 진료 → 2026-05-01 까지). v2 는 365×3일을 더해 윤년이 끼면 하루 짧았다.
 * 입원은 퇴원일부터 센다 — 실제로는 진료일마다 따로 볼 여지가 있어 이것은 모의 규칙이다.
 */
import { addYears, daysBetween } from "../dates";
import type { VisitKind } from "../types";

export const LIMITATION_YEARS = 3;

/**
 * 남은 날이 이 일수 이하면 '기한 임박'. 제도에서 온 값이 아니라 시연용으로 정한 기준이다.
 */
export const URGENT_DAYS = 90;

/** 청구할 수 있는 마지막 날 */
export function deadlineOf(c: { kind: VisitKind; date: string; endDate?: string | null }): string {
  const from = c.kind === "inpatient" ? (c.endDate || c.date) : c.date;
  return addYears(from, LIMITATION_YEARS);
}

/** 오늘부터 기한까지 남은 날. 0 이면 오늘이 마지막 날, 음수면 기한이 지났다 */
export function daysLeft(deadline: string, today: string): number {
  return daysBetween(today, deadline);
}

/** 기한이 지나 청구할 수 없다 (SkipReason "expired") */
export const isExpired = (deadline: string, today: string) => daysLeft(deadline, today) < 0;

/** 기한이 남아 있고 URGENT_DAYS 이하로 가깝다 */
export function isUrgent(deadline: string, today: string): boolean {
  const d = daysLeft(deadline, today);
  return d >= 0 && d <= URGENT_DAYS;
}
