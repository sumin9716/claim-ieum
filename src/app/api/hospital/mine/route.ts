import { handler } from "@/lib/http";
import { visitsOfPatient } from "@/lib/hospital";
import { knownReceipts } from "@/lib/ingest";

/**
 * 시연 편의: 실손24 에 연결되지 않은 병원이 환자에게 내준 영수증 가운데 아직 올리지 않은 것.
 * 실제로는 환자가 병원 앱에서 내려받거나 종이 영수증을 찍는 단계에 해당한다.
 */
export const GET = handler((ctx) => {
  const known = knownReceipts(ctx.subject.id);
  return visitsOfPatient(ctx.subject)
    .filter((v) => !v.hospitalLinked && !known.has(v.id))
    .map((v) => ({ id: v.id, hospital: v.hospitalName, date: v.date }));
});
