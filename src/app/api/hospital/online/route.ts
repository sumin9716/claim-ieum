import { NextResponse } from "next/server";
import { getHospital, setOnline } from "@/lib/hospital";
import { fail, guarded, readJson } from "../_lib/http";

/** 병원 전산의 응답 스위치 (시연용): 끄면 운영시간 외·점검 중처럼 실손24 조회·전송에 응답하지 않는다 */
export const POST = guarded(async (req: Request) => {
  const b = await readJson(req);
  if (!b) return fail("요청 형식이 올바르지 않아요.");
  const hospitalId = typeof b.hospitalId === "string" ? b.hospitalId : "";
  if (!getHospital(hospitalId)) return fail("병원을 찾지 못했어요.", 404);
  if (typeof b.online !== "boolean") return fail("응답 여부는 true(지금 응답함)나 false(운영시간 외)로 보내 주세요.");
  setOnline(hospitalId, b.online);
  return NextResponse.json({ ok: true, hospital: getHospital(hospitalId) });
});
