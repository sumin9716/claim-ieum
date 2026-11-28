/**
 * 작은 영수증 두 가지 — 서식의 뼈대가 같아 함께 그린다.
 *  - 간이 외래 진료비계산서·영수증 (별지 제12호서식): 병원급 이상을 뺀 요양기관의 외래용 간이계산서
 *  - 약제비 계산서·영수증 (별지 제10호서식): 약국
 * 둘 다 2024. 7. 18. 개정본의 행·칸 구성을 따른다(원문자 번호 ①~⑥ 과 산식은 조사에서 확인된 것).
 */
import type { DocModel } from "../../types";
import { amount, koDate } from "../svg";
import {
  done, field, footer, groupRows, isEmpty, moneyHead, paidSplit, patientOf, pick, seal, sheetFor, sumItems, totalOf,
  type Rendered, type Sums,
} from "./common";

export const SIMPLE_ROWS = [
  "진찰료", "주사료", "투약 및 조제료", "검사료", "처치 및 수술료", "제증명수수료", "65세 이상 등 정액", "기타",
] as const;
export const PHARMACY_ROWS = ["약품비", "조제기본료", "복약지도료", "조제료", "관리료"] as const;

/** 간이 영수증의 행. 서식에 없는 분류(영상진단료, 물리치료료 등)는 "기타"로 합친다 */
export function simpleRows(m: DocModel): { rows: [string, Sums][]; total: Sums } {
  const g = groupRows(m.items, SIMPLE_ROWS, "기타");
  return { rows: SIMPLE_ROWS.map((l) => [l, g.get(l)!]), total: sumItems(m.items) };
}

/** 약제비 영수증의 행. 다섯 행에 들지 않는 항목이 있을 때만 "기타" 행이 생긴다 */
export function pharmacyRows(m: DocModel): { rows: [string, Sums][]; total: Sums } {
  const g = groupRows(m.items, PHARMACY_ROWS, "기타");
  const labels: string[] = [...PHARMACY_ROWS];
  if (!isEmpty(g.get("기타")!)) labels.push("기타");
  return { rows: labels.map((l) => [l, g.get(l)!]), total: sumItems(m.items) };
}

/** 2024. 7. 18. 개정 표기는 그 뒤에 발급한 서류에만 붙인다 */
const revision = (m: DocModel) => (m.issuedAt >= "2024-07-18" ? " <개정 2024. 7. 18.>" : "");

export function simpleReceipt(m: DocModel): Rendered {
  const v = m.visit;
  return draw(m, {
    ref: `■ 국민건강보험 요양급여의 기준에 관한 규칙 [별지 제12호서식]${revision(m)} (모의)`,
    title: "간이 외래 진료비계산서·영수증",
    fields: [
      [130, "환자등록번호", v.chartNo, "chartNo"],
      [130, "환자 성명", v.patientName, "patientName"],
      [150, "진료일", v.date, "period"],
      [174, "영수증번호", v.receiptNo, "receiptNo"],
    ],
    ...simpleRows(m),
    totalLabel: "⑤ 진료비 총액\n(①+②+③+④)",
    note: "* 이 계산서·영수증에 대한 세부내용은 요양기관에 요구하여 제공받을 수 있습니다.",
  });
}

export function pharmacyReceipt(m: DocModel): Rendered {
  const v = m.visit;
  // 투약일수: 처방 의약품의 총 투약일수 가운데 가장 긴 것. 처방 정보가 없으면 조제 항목의 일수
  const days = Math.max(0, ...m.drugs.map((d) => d.days), ...m.items.map((i) => (i.days > 1 ? i.days : 0)));
  return draw(m, {
    ref: `■ 국민건강보험 요양급여의 기준에 관한 규칙 [별지 제10호서식]${revision(m)} (모의)`,
    title: "약제비 계산서·영수증",
    fields: [
      [174, "영수증번호(연월-일련번호)", v.receiptNo, "receiptNo"],
      [130, "환자 성명", v.patientName, "patientName"],
      [150, "조제일", v.date, "period"],
      [130, "투약일수", days ? `${days}일` : "", "rxDays"],
    ],
    ...pharmacyRows(m),
    totalLabel: "⑤ 약제비 총액\n(①+②+③+④)",
    note: "* 이 계산서·영수증에 대한 세부내용은 약국에 요구하여 제공받을 수 있습니다.",
  });
}

interface Spec {
  ref: string;
  title: string;
  fields: [number, string, string, string][];
  rows: [string, Sums][];
  total: Sums;
  totalLabel: string;
  note: string;
}

function draw(m: DocModel, spec: Spec): Rendered {
  const W = 640, x0 = 28, w = W - 2 * x0;
  const s = sheetFor(m, W);
  const h = m.hospital;
  let y = 22;

  const ref = s.put(x0, y, w, 40, spec.ref, { size: 12, pad: 0, top: true });
  y += (ref?.height ?? 16) + 12;
  s.put(x0, y, w, 32, spec.title, { size: 20, bold: true, align: "c", key: "title" });
  y += 44;

  const fh = pick(m, 46, 42);
  let x = x0;
  for (const [cw, label, value, key] of spec.fields) { field(s, x, y, cw, fh, label, value, key); x += cw; }
  y += fh;

  // ── 항목 표 ──
  const nameW = 144, colW = 110;
  const xs = [0, 1, 2, 3, 4].map((i) => x0 + nameW + i * colW);
  const hh = pick(m, 24, 22), rh = pick(m, 27, 23);
  s.cell(x0, y, nameW, 3 * hh, "항목", { align: "c" });
  moneyHead(s, xs, y, hh, { numbered: true, partial: "일부 본인부담", full: "전액\n본인부담" });
  y += 3 * hh;
  const keys = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered"] as const;
  const moneyRow = (label: string, sums: Sums, bold = false) => {
    s.cell(x0, y, nameW, rh, label, { align: bold ? "c" : "l", bold, pad: 6 });
    keys.forEach((k, i) => s.cell(xs[i], y, colW, rh, amount(sums[k]), { align: "r", wrap: false, bold, key: `row:${label}:${k}` }));
    y += rh;
  };
  for (const [label, sums] of spec.rows) moneyRow(label, sums);
  moneyRow("합계", spec.total, true);

  // ── 총액 ──
  const total = totalOf(spec.total), paid = patientOf(spec.total);
  const ch = pick(m, 42, 40);
  s.cell(x0, y, 176, ch, spec.totalLabel, { align: "c" });
  s.cell(x0 + 176, y, 116, ch, amount(total), { align: "r", wrap: false, key: "calc:totalAmount" });
  s.cell(x0 + 292, y, 176, ch, "⑥ 환자부담 총액\n(⑤-②)", { align: "c" });
  s.cell(x0 + 468, y, 116, ch, amount(paid), { align: "r", wrap: false, bold: true, key: "calc:patientTotal" });
  y += ch;
  const pay = paidSplit(m, paid);
  const ph = rh + 3;
  s.cell(x0, y, 144, ph, "납부한 금액", { align: "c" });
  s.cell(x0 + 144, y, 44, ph, "카드", { align: "c", pad: 3 });
  s.cell(x0 + 188, y, 96, ph, amount(pay.card), { align: "r", wrap: false, key: "pay:card" });
  s.cell(x0 + 284, y, 76, ph, "현금영수증", { align: "c", pad: 3 });
  s.cell(x0 + 360, y, 80, ph, "", { align: "r" });
  s.cell(x0 + 440, y, 44, ph, "현금", { align: "c", pad: 3 });
  s.cell(x0 + 484, y, 100, ph, amount(pay.cash), { align: "r", wrap: false, key: "pay:cash" });
  y += ph;

  // ── 요양기관 ──
  const bh = pick(m, 30, 27);
  s.cell(x0, y, 110, bh, "사업자등록번호", { align: "c", pad: 3 });
  s.cell(x0 + 110, y, 150, bh, h.bizNo, { align: "c", wrap: false, key: "bizNo" });
  s.cell(x0 + 260, y, 60, bh, "상호", { align: "c" });
  s.cell(x0 + 320, y, 264, bh, h.name, { align: "c", key: "hospitalName" });
  y += bh;
  const addr = s.lay(h.address, 474);
  const ah = Math.max(bh, addr.height + 10);
  s.cell(x0, y, 110, ah, "사업장 소재지", { align: "c", pad: 3 });
  s.cell(x0 + 110, y, 474, ah, h.address, { key: "address" });
  y += ah;
  const sh = bh + 6;
  s.cell(x0, y, 110, sh, "전화번호", { align: "c" });
  s.cell(x0 + 110, y, 150, sh, h.phone, { align: "c", wrap: false });
  s.cell(x0 + 260, y, 60, sh, "대표자", { align: "c" });
  s.cell(x0 + 320, y, 264, sh, `${h.ceo}  [인]`, { align: "c" });
  seal(s, m, x0 + 320 + 132 + s.measure(`${h.ceo} [인]`, s.body) / 2 + 14, y + sh / 2);
  y += sh;
  s.cell(x0, y, 110, bh, "발행일", { align: "c" });
  s.cell(x0 + 110, y, 474, bh, koDate(m.issuedAt), { align: "c", key: "issuedAt" });
  y += bh + 8;

  const note = s.put(x0, y, w, 60, spec.note, { size: 12, pad: 2, top: true });
  y += (note?.height ?? 16) + 14;
  return done(s, footer(s, y, x0, w));
}
