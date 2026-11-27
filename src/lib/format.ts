export const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;

export function koDate(iso: string): string {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${y}년 ${m}월 ${d}일`;
}

export function daysLeftText(days: number): string {
  if (days <= 0) return "오늘까지";
  if (days < 60) return `${days}일 남음`;
  if (days < 365) return `약 ${Math.round(days / 30)}달 남음`;
  return `약 ${Math.floor(days / 365)}년 ${Math.round((days % 365) / 30)}달 남음`;
}
