import { NextResponse } from "next/server";
import { today } from "@/lib/db";
import { getHospital, setLinkStatus } from "@/lib/hospital";
import { fail, guarded, readJson } from "../_lib/http";

/** 달력에 있는 날짜인가 (2026-02-30, 2026-13-01 은 아니다) */
function isDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/**
 * 실손24 연계 상태 바꾸기 (시연용 스위치): 미연계 → 연계 절차 중 → 연계 완료.
 * 연계 완료로 바꿀 때 linkedSince 를 주면 그 날을 연계일로 삼는다. 비우면 예전에 연계했던 날, 없으면 오늘.
 */
export const POST = guarded(async (req: Request) => {
  const b = await readJson(req);
  if (!b) return fail("요청 형식이 올바르지 않아요.");
  const hospitalId = typeof b.hospitalId === "string" ? b.hospitalId : "";
  if (!getHospital(hospitalId)) return fail("병원을 찾지 못했어요.", 404);
  const status = b.status;
  if (status !== "linked" && status !== "in_progress" && status !== "unlinked") return fail("연계 상태는 미연계·연계 절차 중·연계 완료 가운데 하나여야 해요.");

  let linkedSince: string | undefined;
  if (b.linkedSince !== undefined && b.linkedSince !== null && b.linkedSince !== "") {
    if (status !== "linked") return fail("연계일은 연계 완료로 바꿀 때만 정할 수 있어요.");
    if (typeof b.linkedSince !== "string" || !isDate(b.linkedSince)) return fail("연계일을 YYYY-MM-DD 로 정확히 적어 주세요.");
    if (b.linkedSince > today()) return fail("앞날을 연계일로 정할 수 없어요.");
    if (b.linkedSince < "2024-01-01") return fail("연계일이 너무 일러요. 실손24 전산 청구는 2024-10-25 에 시작됐어요.");
    linkedSince = b.linkedSince;
  }
  setLinkStatus(hospitalId, status, linkedSince);
  return NextResponse.json({ ok: true, hospital: getHospital(hospitalId) });
});
