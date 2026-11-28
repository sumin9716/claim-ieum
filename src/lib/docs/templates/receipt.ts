/**
 * [ ]외래 [ ]입원([ ]퇴원 [ ]중간) 진료비 계산서·영수증 — 국민건강보험 요양급여의 기준에 관한 규칙 별지 제6호서식을 따른 모의 서식.
 *
 * 외래와 입원은 서식이 같고 제목의 체크, 진료기간, 병실, 입원료·식대 행만 다르다.
 * formVersion "2020": 비급여가 선택진료료 / 선택진료료 이외 두 열 (2024-12-31 까지 발급분).
 * formVersion "2024": 비급여 한 열, 금액산정내용에 공단부담 총액, 선택항목에 제증명수수료·기타.
 * 법정 서식에는 진단명·질병분류기호·생년월일·요양기관기호 란이 없으므로 여기에도 찍지 않는다.
 */
import type { DocModel } from "../../types";
import { amount, check, koDate, type Sheet } from "../svg";
import {
  done, field, footer, groupRows, hospitalClassChecks, isEmpty, moneyHead, paidSplit, patientOf, pick, roomOf, seal,
  sheetFor, sumItems, totalOf, type Rendered, type Sums,
} from "./common";

export const RECEIPT_BASIC = [
  "진찰료", "입원료", "식대", "투약 및 조제료", "주사료", "마취료", "처치 및 수술료",
  "검사료", "영상진단료", "치료재료대", "재활 및 물리치료료",
] as const;
export const RECEIPT_OPTIONAL = ["CT 진단료", "MRI 진단료", "초음파 진단료", "보철·교정료"] as const;
/** 2024년 개정 서식에서 선택항목에 추가된 행 */
export const RECEIPT_OPTIONAL_2024 = ["제증명수수료", "기타"] as const;

/** 이 영수증의 항목 표에 찍히는 행과 칸 값 (합계 행 제외) */
export function receiptRows(m: DocModel): { basic: [string, Sums][]; optional: [string, Sums][]; total: Sums } {
  const all = [...RECEIPT_BASIC, ...RECEIPT_OPTIONAL, ...RECEIPT_OPTIONAL_2024];
  const g = groupRows(m.items, all, "기타");
  const optional: string[] = [...RECEIPT_OPTIONAL];
  for (const label of RECEIPT_OPTIONAL_2024) {
    // 옛 서식에는 이 두 행이 없다. 다만 선택항목은 요양기관이 추가할 수 있으므로(서식 주석) 금액이 있을 때만 행을 덧붙인다
    if (m.formVersion !== "2020" || !isEmpty(g.get(label)!)) optional.push(label);
  }
  return {
    basic: RECEIPT_BASIC.map((l) => [l, g.get(l)!]),
    optional: optional.map((l) => [l, g.get(l)!]),
    total: sumItems(m.items),
  };
}

interface CalcRow { label: string; value: string; units: number; key?: string; group?: string }

export function receipt(m: DocModel): Rendered {
  const old = m.formVersion === "2020";
  const W = 840, x0 = 30, w = W - 2 * x0;
  const s = sheetFor(m, W);
  const v = m.visit, h = m.hospital;
  const inpatient = v.kind === "inpatient";
  let y = 26;

  s.put(x0, y, w, 18, `■ 국민건강보험 요양급여의 기준에 관한 규칙 [별지 제6호서식] <개정 ${old ? "2020. 4. 3." : "2024. 7. 18."}> (모의)`, { size: 12, pad: 0 });
  y += 28;
  s.put(x0, y, w, 34, `${check(!inpatient, "외래")} ${check(inpatient, "입원")}(${check(inpatient, "퇴원")} ${check(false, "중간")}) 진료비 계산서·영수증`,
    { size: 21, bold: true, align: "c", key: "title" });
  y += 46;

  // ── 상단 식별란 ──
  const fh = pick(m, 46, 42);
  let x = x0;
  const top1: [number, string, string, string?][] = [
    [150, "환자등록번호", v.chartNo, "chartNo"],
    [150, "환자 성명", v.patientName, "patientName"],
    [290, "진료기간", `${v.date} 부터 ${v.endDate} 까지`, "period"],
    [190, "야간(공휴일)진료", `${check(false, "야간")} ${check(false, "공휴일")}`],
  ];
  for (const [cw, label, value, key] of top1) { field(s, x, y, cw, fh, label, value, key); x += cw; }
  y += fh;
  x = x0;
  const top2: [number, string, string, string?][] = [
    [150, "진료과목", v.dept, "dept"],
    [150, "질병군(DRG)번호", ""],
    [110, "병실", roomOf(m)],
    [130, "환자구분", "건강보험"],
    [240, "영수증번호(연월-일련번호)", v.receiptNo, "receiptNo"],
  ];
  for (const [cw, label, value, key] of top2) { field(s, x, y, cw, fh, label, value, key); x += cw; }
  y += fh;

  // ── 항목 표 + 금액산정내용 ──
  const groupW = 24;
  const nameW = old ? 124 : 128;
  const colW = old ? [86, 86, 86, 70, 86] : [92, 92, 92, 92];
  const xs = [x0 + groupW + nameW];
  for (const cw of colW) xs.push(xs[xs.length - 1] + cw);
  const calcX = xs[xs.length - 1];
  const calcW = x0 + w - calcX;
  const calcLabelW = old ? 122 : 150;
  const hh = pick(m, 24, 22), rh = pick(m, 26, 22.5);

  s.cell(x0, y, groupW + nameW, 3 * hh, "항목", { align: "c" });
  moneyHead(s, xs, y, hh, { numbered: true, partial: "일부 본인부담", full: "전액\n본인부담" });
  s.cell(calcX, y, calcW, 3 * hh, "금액산정내용", { align: "c" });
  y += 3 * hh;

  const rows = receiptRows(m);
  const tableTop = y;
  const moneyRow = (label: string, sums: Sums, bold = false) => {
    const vals = old
      ? [sums.coveredSelf, sums.coveredInsurer, sums.fullSelf, 0, sums.noncovered]
      : [sums.coveredSelf, sums.coveredInsurer, sums.fullSelf, sums.noncovered];
    const keys = old
      ? ["coveredSelf", "coveredInsurer", "fullSelf", "selective", "noncovered"]
      : ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered"];
    vals.forEach((n, i) => s.cell(xs[i], y, colW[i], rh, amount(n), { align: "r", wrap: false, bold, key: `row:${label}:${keys[i]}` }));
  };
  const section = (title: string, list: [string, Sums][]) => {
    s.vcell(x0, y, groupW, list.length * rh, title, { size: 12 });
    for (const [label, sums] of list) {
      s.cell(x0 + groupW, y, nameW, rh, label, { pad: 5 });
      moneyRow(label, sums);
      y += rh;
    }
  };
  section("기본항목", rows.basic);
  section("선택항목", rows.optional);
  s.cell(x0, y, groupW + nameW, rh, "합계", { align: "c", bold: true });
  moneyRow("합계", rows.total, true);
  y += rh;
  const tableBottom = y;

  const total = totalOf(rows.total), paid = patientOf(rows.total);
  const pay = paidSplit(m, paid);
  // 원문자 번호: 옛 서식(2018·2020 개정본)은 번호와 산식이 확인됐다. 2024 개정본은 ⑥ 진료비 총액·⑦ 공단부담 총액만
  // 확인돼(조사 파일) 나머지 칸에는 번호를 붙이지 않는다.
  const calc: CalcRow[] = old
    ? [
        { label: "⑥ 상한액 초과금", value: "", units: 1 },
        { label: "⑦ 진료비 총액\n(①+②+③+④+⑤)", value: amount(total), units: 2, key: "totalAmount" },
        { label: "⑧ 환자부담 총액\n(①-⑥)+③+④+⑤", value: amount(paid), units: 2, key: "patientTotal" },
        { label: "⑨ 이미 납부한 금액", value: "", units: 1 },
        { label: "⑩ 납부할 금액\n(⑧-⑨)", value: amount(paid), units: 2, key: "due" },
        { group: "⑪\n납부한\n금액", label: "카드", value: amount(pay.card), units: 1, key: "pay:card" },
        { group: "", label: "현금영수증", value: "", units: 1 },
        { group: "", label: "현금", value: amount(pay.cash), units: 1, key: "pay:cash" },
        { group: "", label: "합계", value: amount(paid), units: 1, key: "pay:sum" },
        { label: "납부하지 않은 금액\n(⑩-⑪)", value: "", units: 2 },
        { group: "현금\n영수증", label: "신분확인번호", value: "", units: 1 },
        { group: "", label: "현금승인번호", value: "", units: 1 },
      ]
    : [
        { label: "상한액 초과금", value: "", units: 1 },
        { label: "⑥ 진료비 총액\n(①+②+③+④)", value: amount(total), units: 2, key: "totalAmount" },
        { label: "⑦ 공단부담 총액", value: amount(rows.total.coveredInsurer), units: 2, key: "insurerTotal" },
        { label: "환자부담 총액", value: amount(paid), units: 2, key: "patientTotal" },
        { label: "이미 납부한 금액", value: "", units: 1 },
        { label: "납부할 금액", value: amount(paid), units: 2, key: "due" },
        { group: "납부한\n금액", label: "카드", value: amount(pay.card), units: 1, key: "pay:card" },
        { group: "", label: "현금영수증", value: "", units: 1 },
        { group: "", label: "현금", value: amount(pay.cash), units: 1, key: "pay:cash" },
        { group: "", label: "합계", value: amount(paid), units: 1, key: "pay:sum" },
        { label: "납부하지 않은 금액", value: "", units: 2 },
        { group: "현금\n영수증", label: "신분확인번호", value: "", units: 1 },
        { group: "", label: "현금승인번호", value: "", units: 1 },
      ];
  drawCalc(s, calc, calcX, tableTop, calcW, calcLabelW, rh, tableBottom);
  y = tableBottom;

  // ── 요양기관 ──
  const bh = pick(m, 30, 27);
  s.cell(x0, y, 150, bh, "요양기관 종류", { align: "c" });
  s.cell(x0 + 150, y, w - 150, bh, hospitalClassChecks(h.type), { align: "c", key: "hospitalClass" });
  y += bh;
  s.cell(x0, y, 110, bh, "사업자등록번호", { align: "c", pad: 3 });
  s.cell(x0 + 110, y, 150, bh, h.bizNo, { align: "c", wrap: false, key: "bizNo" });
  s.cell(x0 + 260, y, 60, bh, "상호", { align: "c" });
  s.cell(x0 + 320, y, 220, bh, h.name, { align: "c", key: "hospitalName" });
  s.cell(x0 + 540, y, 80, bh, "전화번호", { align: "c" });
  s.cell(x0 + 620, y, 160, bh, h.phone, { align: "c", wrap: false });
  y += bh;
  const ah = bh + 6;
  s.cell(x0, y, 110, ah, "사업장 소재지", { align: "c", pad: 3 });
  s.cell(x0 + 110, y, 430, ah, h.address, { key: "address" });
  s.cell(x0 + 540, y, 80, ah, "대표자", { align: "c" });
  s.cell(x0 + 620, y, 160, ah, `${h.ceo}  [인]`, { align: "c" });
  seal(s, m, x0 + 620 + 80 + s.measure(`${h.ceo} [인]`, s.body) / 2 + 14, y + ah / 2);
  y += ah;
  s.cell(x0, y, 110, bh, "발행일", { align: "c" });
  s.cell(x0 + 110, y, w - 110, bh, koDate(m.issuedAt), { align: "c", key: "issuedAt" });
  y += bh + 8;

  // ── 안내 (법정 서식 뒷부분의 일반사항 안내를 줄인 것) ──
  const notes = [
    "* 진료항목 중 선택항목은 요양기관의 특성에 따라 추가 또는 생략할 수 있으며, 야간(공휴일)진료 시 진료비가 가산될 수 있습니다.",
    "* 이 계산서·영수증에 대한 세부내용은 요양기관에 요구하여 제공받을 수 있습니다.",
  ];
  for (const n of notes) {
    const l = s.put(x0, y, w, 60, n, { size: 12, pad: 2, top: true });
    y += (l?.height ?? 16) + 4;
  }
  y += 10;
  return done(s, footer(s, y, x0, w));
}

/** 금액산정내용: 항목 표 오른쪽에 나란히 선다. 한 칸의 높이는 항목 행 높이의 units 배 */
function drawCalc(s: Sheet, rows: CalcRow[], x: number, top: number, w: number, labelW: number, rh: number, bottom: number): void {
  const groupW = 46;
  let y = top;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const hgt = row.units * rh;
    if (row.group !== undefined) {
      if (row.group) {
        // 묶음 라벨은 같은 묶음의 행들을 세로로 합친 칸
        let span = 1;
        while (rows[i + span]?.group === "") span++;
        s.cell(x, y, groupW, span * rh, row.group, { align: "c", pad: 2, size: 12 });
      }
      s.cell(x + groupW, y, labelW - groupW, hgt, row.label, { align: "c", pad: 3 });
    } else {
      s.cell(x, y, labelW, hgt, row.label, { align: "c", pad: 4 });
    }
    s.cell(x + labelW, y, w - labelW, hgt, row.value, { align: "r", wrap: false, bold: row.key === "patientTotal", key: row.key && (row.key.startsWith("pay:") ? row.key : `calc:${row.key}`) });
    y += hgt;
  }
  // 요양기관이 선택항목 행을 덧붙여 표가 길어지면 남는 자리는 빈칸으로 둔다
  if (bottom - y > 0.5) s.cell(x, y, w, bottom - y);
}
