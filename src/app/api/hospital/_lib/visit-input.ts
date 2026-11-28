/**
 * 수납 등록·미리 계산 요청의 본문을 hospital.createVisit 의 입력으로 바꾼다.
 * 여기서는 모양만 본다(무슨 값이 어느 칸에 왔는가). 날짜·항목·금액의 업무 규칙은 createVisit 이 확인하고 사유를 돌려준다.
 */
import { getUser } from "@/lib/core";
import { getHospital, type NewVisitInput } from "@/lib/hospital";

export type Parsed = { input: NewVisitInput } | { error: string; status: number };

const bad = (error: string, status = 400): Parsed => ({ error, status });
const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export function parseVisitInput(b: Record<string, unknown> | null): Parsed {
  if (!b) return bad("요청 형식이 올바르지 않아요.");
  const hospitalId = text(b.hospitalId);
  if (!hospitalId || !getHospital(hospitalId)) return bad("병원을 찾지 못했어요.", 404);

  // 환자는 시연용 가상 인물(어르신) 가운데에서만 고른다 — 병원 창구의 환자 조회 대역
  const patient = getUser(text(b.patientId));
  if (!patient || patient.role !== "senior") return bad("환자는 시연용 가상 인물(어르신) 가운데에서 골라 주세요.");

  const date = text(b.date);
  if (!date) return bad("진료일을 넣어 주세요.");
  const kind = text(b.kind);
  if (kind !== "outpatient" && kind !== "inpatient" && kind !== "pharmacy") return bad("진료 구분을 골라 주세요.");
  const paidBy = text(b.paidBy);
  if (paidBy !== "card" && paidBy !== "cash") return bad("결제 수단을 골라 주세요.");

  if (!Array.isArray(b.picks)) return bad("진료 항목을 하나 이상 골라 주세요.");
  const picks: NewVisitInput["picks"] = [];
  for (const raw of b.picks as unknown[]) {
    const p = raw as { code?: unknown; qty?: unknown; days?: unknown } | null;
    const code = text(p?.code);
    if (!code) return bad("항목 코드가 빠진 줄이 있어요.");
    for (const key of ["qty", "days"] as const) {
      const v = p?.[key];
      if (v !== undefined && v !== null && typeof v !== "number") return bad(`횟수와 일수는 숫자로 넣어 주세요. (${code})`);
    }
    picks.push({ code, qty: (p?.qty as number | null | undefined) ?? undefined, days: (p?.days as number | null | undefined) ?? undefined });
  }

  return {
    input: {
      hospitalId, patientName: patient.name, patientBirth: patient.birth, date,
      // 입원이 아니면 퇴원일 칸이 화면에 없다 — 남아 있던 값은 버린다
      endDate: kind === "inpatient" ? text(b.endDate) : undefined,
      kind, paidBy, picks,
      dept: text(b.dept), kcd: text(b.kcd), rxNo: text(b.rxNo),
    },
  };
}
