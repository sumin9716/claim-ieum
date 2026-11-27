import { NextResponse } from "next/server";
import { getHospital, setLinked } from "@/lib/hospital";

/** 병원 자체 앱(모의): 실손24 연계 켜기·끄기 */
export async function POST(req: Request) {
  const { hospitalId, linked } = (await req.json().catch(() => ({}))) as { hospitalId?: string; linked?: boolean };
  if (!getHospital(hospitalId)) return NextResponse.json({ error: "없는 병원이에요." }, { status: 404 });
  setLinked(hospitalId!, Boolean(linked));
  return NextResponse.json({ ok: true });
}
