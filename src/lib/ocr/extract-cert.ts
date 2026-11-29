/**
 * 추가 서류 추출 — 입·퇴원확인서, 통원확인서(병원 자체 양식), 카드 매출전표.
 * 확인서는 법정 서식이 없어 병원마다 모양이 다르므로 라벨만으로 찾는다: 환자 성명, 환자등록번호, 병명, 질병분류기호, 진료과, 기간, 의료기관.
 * 카드 매출전표는 급여·비급여 구분이 없어 청구에 쓸 수 없는 서류다. 무엇인지 알려 줄 만큼만 읽는다: 가맹점명, 거래일, 결제금액.
 */
import type { DocType, OcrField } from "../types";
import { emptyField, moneyField, pick, pickMoney, confirm, toField, type Ctx } from "./fields";
import { idField, NAME_CHECK, newDraft, ORG_CHECK, parseDept, parseOrgName, periodCheck, type Draft } from "./extract-receipt";
import { kcdField } from "./extract-prescription";
import { hangul } from "./lexicon";
import { parseBizNo, parseDate, parseDigits, parseName } from "./normalize";

/** 병명: 한글이 두 자 이상인 한 줄. 띄어쓰기는 OCR 이 흔들리므로 한 칸으로 줄인다 */
function parseDiagnosis(text: string): string | null {
  const t = text.replace(/\s+/g, " ").trim();
  return hangul(t).length >= 2 && t.length <= 60 ? t : null;
}

/**
 * 병명의 낱말 → 그 병이 드는 KCD 장의 첫 글자. 한국표준질병·사인분류(KCD)의 장 구분은 공개된 체계다
 * (A·B 감염, E 내분비, F 정신, G 신경, H 눈·귀, I 순환, J 호흡, K 소화, M 근골격, N 비뇨생식, R 증상, S·T 손상, Z 보건 서비스).
 * 낱말은 이 서비스의 서식에 인쇄되는 병명에 나오는 것만 골랐다 — 모든 병명을 덮는 사전이 아니다(모의 규칙: 빠진 낱말이면 대조하지 않는다).
 * 한 낱말이 여러 장에 걸칠 수 있으면(치매 F/G, 두통 G/R, 어지럼 R/H(전정기관), 피로 R/G, 골절 S/T/M(골다공증성)) 모두 적는다 —
 * 맞는 기호를 '어긋남'으로 잡으면 쓸데없이 사람 확인으로 넘어가므로 넓게 잡았다(그만큼 이 대조로 잡지 못하는 오독도 있다).
 */
const DX_CHAPTER: [RegExp, string][] = [
  [/위장염|결장염/, "AK"], [/백선|사마귀/, "B"],
  [/당뇨|갑상선/, "E"], [/치매|알츠하이머/, "FG"], [/두통/, "GR"],
  [/백내장|결막염|눈물샘|안구/, "H"], [/고혈압/, "I"],
  [/폐렴|기관지염|비인두염|감기/, "J"], [/위염|치주염|우식/, "K"],
  [/관절증|요통|회전근개/, "M"], [/방광염|전립선/, "N"],
  [/어지럼/, "RH"], [/피로|병감/, "RG"], [/골절/, "STM"],
  [/예방접종|물리요법|건강검진|외모\s*개선/, "Z"],
];

/**
 * 질병분류기호의 첫 글자가 같은 서류에 찍힌 병명과 맞는가. 병명의 낱말이 가리키는 장이 없으면(대조할 수 없으면) null.
 * 확인서에는 병명과 기호가 함께 찍히므로, 기호 한 글자가 다르게 읽힌 것(M17.9 → I41.79)을 병명으로 잡을 수 있다.
 */
export function kcdMatchesDiagnosis(kcd: string | null, diagnosis: string | null): boolean | null {
  if (!kcd || !diagnosis) return null;
  const allowed = DX_CHAPTER.filter(([re]) => re.test(diagnosis)).map(([, ch]) => ch).join("");
  if (!allowed) return null;
  return allowed.includes(kcd[0]);
}

export async function extractCert(ctx: Ctx, docType: DocType): Promise<Draft> {
  const d = newDraft();
  const order = ["right", "inline", "next", "under"] as const;
  const admission = docType === "admission_cert";
  const date = (keys: Parameters<typeof idField>[1]) => idField(ctx, keys, parseDate, order);
  const [patientName, chartNo, dept, diagnosis, kcd, hospitalName, start, end] = await Promise.all([
    idField(ctx, ["patientName"], parseName, order, NAME_CHECK),
    idField(ctx, ["chartNo"], (t) => parseDigits(t, 5, 10), order),
    idField(ctx, ["dept"], parseDept, order),
    idField(ctx, ["diagnosis"], parseDiagnosis, order),
    kcdField(ctx, order),
    idField(ctx, ["hospitalName"], parseOrgName, order, ORG_CHECK),
    admission ? date(["admitDate"]) : date(["visitDate"]),
    admission ? date(["dischargeDate"]) : Promise.resolve(null),
  ]);
  d.fields.patientName = patientName;
  d.fields.chartNo = chartNo;
  d.fields.dept = dept;
  d.fields.diagnosis = diagnosis;
  d.fields.kcd = kcd;
  // 기호의 첫 글자가 병명과 어긋나면 기호를 믿지 않는다(사람이 본다). 병명이 흐리게 읽혔으면 대조하지 않는다
  const dx = diagnosis.confidence >= 60 ? kcdMatchesDiagnosis(kcd.value, diagnosis.value) : null;
  if (dx === false) {
    kcd.confidence = Math.min(kcd.confidence, 50);
    d.checks.push({ id: "kcd_dx", label: "질병분류기호 ↔ 병명", ok: false, detail: `질병분류기호 ${kcd.value} 의 첫 글자가 병명(${diagnosis.value})과 맞지 않아요` });
  } else if (dx === true) d.checks.push({ id: "kcd_dx", label: "질병분류기호 ↔ 병명", ok: true, detail: `${kcd.value} · ${diagnosis.value}` });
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
