/**
 * 추가 서류 추출 — 입·퇴원확인서, 통원확인서(병원 자체 양식), 카드 매출전표.
 * 확인서는 법정 서식이 없어 병원마다 모양이 다르므로 라벨만으로 찾는다: 환자 성명, 환자등록번호, 병명, 질병분류기호, 진료과, 기간, 의료기관.
 * 카드 매출전표는 급여·비급여 구분이 없어 청구에 쓸 수 없는 서류다. 무엇인지 알려 줄 만큼만 읽는다: 가맹점명, 거래일, 결제금액.
 */
import type { DocType, OcrField } from "../types";
import { emptyField, moneyField, pick, pickMoney, confirm, toField, type Ctx } from "./fields";
import { idField, newDraft, parseDept, parseOrgName, periodCheck, type Draft } from "./extract-receipt";
import { hangul } from "./lexicon";
import { parseBizNo, parseDate, parseDigits, parseKcd, parseName } from "./normalize";

/** 병명: 한글이 두 자 이상인 한 줄. 띄어쓰기는 OCR 이 흔들리므로 한 칸으로 줄인다 */
function parseDiagnosis(text: string): string | null {
  const t = text.replace(/\s+/g, " ").trim();
  return hangul(t).length >= 2 && t.length <= 60 ? t : null;
}

export async function extractCert(ctx: Ctx, docType: DocType): Promise<Draft> {
  const d = newDraft();
  const order = ["right", "inline", "next", "under"] as const;
  const admission = docType === "admission_cert";
  const date = (keys: Parameters<typeof idField>[1]) => idField(ctx, keys, parseDate, order);
  const [patientName, chartNo, dept, diagnosis, kcd, hospitalName, start, end] = await Promise.all([
    idField(ctx, ["patientName"], parseName, order),
    idField(ctx, ["chartNo"], (t) => parseDigits(t, 5, 10), order),
    idField(ctx, ["dept"], parseDept, order),
    idField(ctx, ["diagnosis"], parseDiagnosis, order),
    idField(ctx, ["kcd"], parseKcd, order),
    idField(ctx, ["hospitalName"], parseOrgName, order),
    admission ? date(["admitDate"]) : date(["visitDate"]),
    admission ? date(["dischargeDate"]) : Promise.resolve(null),
  ]);
  d.fields.patientName = patientName;
  d.fields.chartNo = chartNo;
  d.fields.dept = dept;
  d.fields.diagnosis = diagnosis;
  d.fields.kcd = kcd;
  d.fields.hospitalName = hospitalName;
  d.fields.periodStart = start;
  d.fields.periodEnd = end ?? ({ ...start } as OcrField<string>);
  d.kind = admission ? "inpatient" : "outpatient";
  const pc = periodCheck(start.value, (end ?? start).value);
  if (pc) d.checks.push(pc);
  return d;
}

export async function extractSlip(ctx: Ctx): Promise<Draft> {
  const d = newDraft();
  const order = ["right", "inline", "next", "under"] as const;
  const [hospitalName, bizNo, patientName, pay, taxFree] = await Promise.all([
    idField(ctx, ["hospitalName"], parseOrgName, order),
    idField(ctx, ["bizNo"], parseBizNo, order),
    idField(ctx, ["patientName"], parseName, order),
    pickMoney(ctx, ["payAmount"]),
    pickMoney(ctx, ["taxFree"]),
  ]);
  d.fields.hospitalName = hospitalName;
  d.fields.bizNo = bizNo;
  d.fields.patientName = patientName;
  // 거래일시 "2026-03-30 14:37:57" 에서 날짜만
  const paidAt = pick(ctx, ["paidAt"], parseDate, order);
  if (paidAt) {
    const c = await confirm(ctx, paidAt, parseDate);
    const f = { ...toField(paidAt), value: c.value, confidence: c.confidence };
    d.fields.periodStart = f;
    d.fields.periodEnd = { ...f };
  } else {
    d.fields.periodStart = emptyField<string>();
    d.fields.periodEnd = emptyField<string>();
  }
  const total = moneyField(pay);
  // 의료비는 면세라 면세금액 = 결제금액. 두 칸이 같으면 서로 확인해 준다
  if (pay.value !== null && taxFree.value !== null) {
    const same = pay.value === taxFree.value;
    d.checks.push({
      id: "slip_amount", label: "결제금액 = 면세금액", ok: same,
      detail: same ? `${pay.value}원` : `결제금액 ${pay.value}원 ≠ 면세금액 ${taxFree.value}원`,
    });
    total.confidence = same ? Math.max(total.confidence, 90) : Math.min(total.confidence, 55);
  }
  d.fields.patientTotal = total;
  return d;
}
