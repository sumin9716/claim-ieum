/**
 * 서류 모델 만들기 — 병원 기록에서 "이 서류에 무엇이 인쇄되는가"를 정한다.
 * 여기서 만든 truth 가 OCR 평가의 정답이 되므로, 서식에 실제로 인쇄하는 값만 채운다.
 * (법정 영수증에는 진단명·질병분류기호·요양기관기호 란이 없다. 그 값들은 처방전·확인서에만 있다.)
 */
import { hashSeed } from "../prng";
import type { DocModel, DocTruth, DocType, Hospital, RxDrug, Visit, VisitItem } from "../types";

/** 이 날짜까지 발급한 영수증은 옛 서식(비급여가 선택진료료/선택진료료 이외 두 열)을 쓴다 */
export const OLD_FORM_UNTIL = "2024-12-31";

/** 진료 한 건에서 뗄 수 있는 서류 */
export function docTypesFor(visit: Visit, hospital: Hospital): DocType[] {
  const out: DocType[] = [];
  if (visit.kind === "pharmacy") out.push("pharmacy_receipt");
  else if (visit.kind === "inpatient") out.push("receipt", "detail", "admission_cert");
  else {
    out.push(hospital.receiptForm === "simple" ? "simple_receipt" : "receipt", "detail");
    if (visit.rxNo) out.push("prescription");
    out.push("visit_cert");
  }
  if (visit.paidBy === "card") out.push("card_slip");
  return out;
}

const sum = (items: VisitItem[], key: "coveredSelf" | "coveredInsurer" | "fullSelf" | "noncovered" | "total") =>
  items.reduce((s, i) => s + i[key], 0);

export function makeDocModel(
  docType: DocType, hospital: Hospital, visit: Visit, items: VisitItem[], drugs: RxDrug[],
): DocModel {
  const isReceipt = docType === "receipt" || docType === "simple_receipt" || docType === "pharmacy_receipt";
  const money = isReceipt || docType === "detail";
  const coveredSelf = sum(items, "coveredSelf");
  const coveredInsurer = sum(items, "coveredInsurer");
  const fullSelf = sum(items, "fullSelf");
  const noncovered = sum(items, "noncovered");
  const paid = coveredSelf + fullSelf + noncovered;
  const cert = docType === "admission_cert" || docType === "visit_cert";

  const truth: DocTruth = {
    docType,
    hospitalName: hospital.name,
    hospitalCode: docType === "prescription" ? hospital.id : null,
    bizNo: isReceipt || docType === "card_slip" ? hospital.bizNo : null,
    receiptNo: isReceipt || docType === "detail" ? visit.receiptNo : null,
    patientName: visit.patientName,
    chartNo: docType === "receipt" || docType === "simple_receipt" || docType === "detail" || cert ? visit.chartNo : null,
    periodStart: visit.date,
    periodEnd: visit.endDate,
    kind: docType === "receipt" || docType === "simple_receipt" || docType === "pharmacy_receipt" || cert ? visit.kind : null,
    dept: docType === "receipt" || cert ? visit.dept : null,
    coveredSelf: money ? coveredSelf : null,
    coveredInsurer: money ? coveredInsurer : null,
    fullSelf: money ? fullSelf : null,
    noncovered: money ? noncovered : null,
    totalAmount: money ? coveredSelf + coveredInsurer + fullSelf + noncovered : null,
    patientTotal: money || docType === "card_slip" ? paid : null,
    kcd: docType === "prescription" || cert ? visit.kcd : null,
    diagnosis: cert ? visit.diagnosis : null,
    rxNo: docType === "prescription" ? visit.rxNo : null,
    rows: docType === "detail"
      ? items.map(({ date, category, code, name, total, coveredSelf, coveredInsurer, fullSelf, noncovered }) =>
          ({ date, category, code, name, total, coveredSelf, coveredInsurer, fullSelf, noncovered }))
      : null,
    drugs: docType === "prescription" ? drugs.map(({ name, perDay, days }) => ({ name, perDay, days })) : null,
  };

  // 병원마다 글꼴·직인·줄 간격이 다르다 — 같은 병원은 늘 같은 모습
  const h = hashSeed(hospital.id);
  return {
    docType,
    formVersion: docType === "receipt" ? (visit.endDate <= OLD_FORM_UNTIL ? "2020" : "2024") : null,
    hospital, visit, items, drugs,
    issuedAt: visit.endDate,
    style: { font: h % 3 === 0 ? "myeongjo" : "gothic", stamp: h % 2 === 0, dense: h % 5 === 0 },
    truth,
  };
}
