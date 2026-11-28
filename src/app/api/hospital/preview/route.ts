import { NextResponse } from "next/server";
import { previewVisit } from "../_lib/dry-run";
import { fail, guarded, readJson } from "../_lib/http";
import { parseVisitInput } from "../_lib/visit-input";

/**
 * 본인부담 미리 계산: 등록하면 어떻게 되는지를 돌려준다. 아무것도 저장하지 않는다.
 * 규칙에 걸려 등록할 수 없는 입력은 오류가 아니라 "이대로는 안 된다"는 답이므로 200 과 { ok: false, error } 로 준다.
 */
export const POST = guarded(async (req: Request) => {
  const parsed = parseVisitInput(await readJson(req));
  if ("error" in parsed) return fail(parsed.error, parsed.status);
  const out = previewVisit(parsed.input);
  return NextResponse.json("error" in out ? { ok: false, error: out.error } : { ok: true, ...out });
});
