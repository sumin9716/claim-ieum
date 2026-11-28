import { NextResponse } from "next/server";
import { createVisit } from "@/lib/hospital";
import { patientTotal } from "@/lib/types";
import { fail, guarded, readJson } from "../_lib/http";
import { parseVisitInput } from "../_lib/visit-input";

/** 수납 등록 (병원 창구, 가상): 카탈로그 항목으로 본인부담을 계산해 진료 기록을 만든다 */
export const POST = guarded(async (req: Request) => {
  const parsed = parseVisitInput(await readJson(req));
  if ("error" in parsed) return fail(parsed.error, parsed.status);
  const visit = createVisit(parsed.input);
  if ("error" in visit) return fail(visit.error);
  return NextResponse.json({
    id: visit.id, hospitalId: visit.hospitalId, receiptNo: visit.receiptNo, rxNo: visit.rxNo, patientTotal: patientTotal(visit),
  });
});
