/**
 * 처방전 (환자보관용) — 의료법 시행규칙 별지 제9호서식을 따른 모의 서식.
 * 영수증에는 없는 요양기관기호와 질병분류기호가 여기에 찍힌다(실손 청구에서 진단을 확인하는 서류).
 * 주민등록번호는 생년월일 앞 6자리만 보이고 뒤는 가린다.
 */
import type { DocModel } from "../../types";
import { check, koDate, maskedRrn } from "../svg";
import { done, footer, pick, seal, sheetFor, stable, type Rendered } from "./common";

/** 처방 표의 최소 줄 수 — 실제 서식처럼 빈 줄이 남는다 */
const MIN_RX_ROWS = 6;

export function prescription(m: DocModel): Rendered {
  const W = 840, x0 = 34, w = W - 2 * x0;
  const s = sheetFor(m, W);
  const v = m.visit, h = m.hospital;
  let y = 24;

  s.put(x0, y, w - 140, 18, "■ 의료법 시행규칙 [별지 제9호서식] (모의)", { size: 12, pad: 0 });
  s.put(x0 + w - 140, y, 140, 18, "(환자보관용)", { size: 12, pad: 0, align: "r" });
  y += 26;
  s.put(x0, y, w, 38, "처 방 전", { size: 26, bold: true, align: "c", key: "title" });
  y += 48;

  // 보험 구분 · 요양기관기호
  const insurance = [check(true, "건강보험"), check(false, "의료급여"), check(false, "산업재해보험"), check(false, "자동차보험"), `${check(false, "기타")}( )`].join(" ");
  const ih = pick(m, 30, 27);
  s.cell(x0, y, 512, ih, insurance, { align: "c", pad: 3 });
  s.cell(x0 + 512, y, 120, ih, "요양기관기호", { align: "c" });
  s.cell(x0 + 632, y, 140, ih, h.id, { align: "c", wrap: false, key: "hospitalCode" });
  y += ih;

  // 발급 연월일 및 번호 · 의료기관
  const rh = pick(m, 28, 25);
  s.cell(x0, y, 110, 3 * rh, "발급 연월일\n및 번호", { align: "c" });
  s.put(x0 + 110, y, 232, 1.5 * rh, koDate(m.issuedAt), { align: "c", key: "issuedAt" });
  s.put(x0 + 110, y + 1.5 * rh, 232, 1.5 * rh - 4, `- 제 ${v.rxNo ?? ""} 호`, { align: "c", wrap: false, key: "rxNo" });
  s.rect(x0 + 110, y, 232, 3 * rh);
  s.cell(x0 + 342, y, 50, 3 * rh, "의료\n기관", { align: "c" });
  const org: [string, string, string?][] = [["명칭", h.name, "hospitalName"], ["전화번호", h.phone], ["팩스번호", ""]];
  org.forEach(([label, value, key], i) => {
    s.cell(x0 + 392, y + i * rh, 80, rh, label, { align: "c" });
    s.cell(x0 + 472, y + i * rh, 300, rh, value, { key });
  });
  y += 3 * rh;

  // 환자 · 질병분류기호 · 처방 의료인
  s.cell(x0, y, 50, 2 * rh, "환자", { align: "c" });
  s.cell(x0 + 50, y, 100, rh, "성명", { align: "c" });
  s.cell(x0 + 150, y, 192, rh, v.patientName, { align: "c", key: "patientName" });
  s.cell(x0 + 50, y + rh, 100, rh, "주민등록번호", { align: "c", pad: 3 });
  s.cell(x0 + 150, y + rh, 192, rh, maskedRrn(v.patientBirth), { align: "c", wrap: false, key: "rrn" });
  s.cell(x0 + 342, y, 100, rh, "질병분류기호", { align: "c", pad: 3 });
  s.cell(x0 + 442, y, 80, rh, v.kcd, { align: "c", wrap: false, key: "kcd" });
  s.cell(x0 + 522, y, 124, rh, "처방 의료인의 성명", { align: "c", pad: 3 });
  // 성명은 왼쪽에 쓰고 오른쪽은 서명 또는 날인 자리로 둔다
  s.cell(x0 + 646, y, 126, rh, v.doctor, { pad: 12, key: "doctor" });
  s.cell(x0 + 342, y + rh, 100, rh, "면허종류", { align: "c" });
  s.cell(x0 + 442, y + rh, 80, rh, "의사", { align: "c" });
  s.cell(x0 + 522, y + rh, 124, rh, "면허번호", { align: "c" });
  // 가상 면허번호 — 진료 기록에 없는 값이라 병원·진료에서 정해지는 꾸밈 숫자를 쓴다
  s.cell(x0 + 646, y + rh, 126, rh, `제 ${stable(m, "license", 10000, 99999)} 호`, { align: "c", wrap: false });
  seal(s, m, x0 + 646 + 98, y + rh / 2, 18);
  y += 2 * rh;
  s.cell(x0, y, w, rh, "* 환자가 요구하면 질병분류기호를 적지 않습니다.", { size: 12 });
  y += rh;

  // ── 처방 표 ──
  const cols: [string, number, "l" | "c"][] = [
    ["처방 의약품의 명칭", 322, "l"], ["1회 투약량", 100, "c"], ["1일 투여횟수", 100, "c"], ["총 투약일수", 100, "c"], ["용법", 150, "c"],
  ];
  const cx = [x0];
  for (const [, cw] of cols) cx.push(cx[cx.length - 1] + cw);
  cols.forEach(([label, cw], i) => s.cell(cx[i], y, cw, rh + 2, label, { align: "c" }));
  y += rh + 2;
  const blank = Math.max(1, MIN_RX_ROWS - m.drugs.length);
  m.drugs.forEach((d, i) => {
    const hgt = Math.max(rh, s.lay(d.name, cols[0][1]).height + 8, s.lay(d.usage, cols[4][1]).height + 8);
    const texts = [d.name, d.dose, String(d.perDay), String(d.days), d.usage];
    const keys = ["name", "dose", "perDay", "days", "usage"];
    texts.forEach((t, c) => s.cell(cx[c], y, cols[c][1], hgt, t, { align: cols[c][2], key: `drug:${i}:${keys[c]}` }));
    y += hgt;
  });
  for (let i = 0; i < blank; i++) {
    cols.forEach(([, cw], c) => s.cell(cx[c], y, cw, rh, i === 0 && c === 0 ? "- 이하 여백 -" : "", { align: "c" }));
    y += rh;
  }

  // ── 사용기간 ──
  const useDays = 7; // 모의 규칙: 사용기간은 병원마다 3~7일로 다르지만 표본은 7일로 둔다
  s.cell(x0, y, 110, rh + 2, "사용기간", { align: "c" });
  s.cell(x0 + 110, y, 232, rh + 2, `발급일부터 ( ${useDays} )일간`, { align: "c" });
  s.cell(x0 + 342, y, 430, rh + 2, "사용기간 내에 약국에 제출하여야 합니다.", { align: "c" });
  y += rh + 2;

  // ── 의약품 조제 명세 (약국이 채우는 칸이라 환자보관용에는 비어 있다) ──
  s.cell(x0, y, w, rh, "의약품 조제 명세", { align: "c" });
  y += rh;
  const fill: [string, string][][] = [
    [["조제기관의 명칭", ""], ["조제약사 성명", "(서명 또는 날인)"]],
    [["조제량(조제일수)", ""], ["조제연월일", ""]],
  ];
  for (const line of fill) {
    line.forEach(([label, value], i) => {
      s.cell(x0 + i * 386, y, 130, rh, label, { align: "c", pad: 3 });
      s.cell(x0 + i * 386 + 130, y, 256, rh, value, { align: "r", pad: 8 });
    });
    y += rh;
  }
  y += 22;
  return done(s, footer(s, y, x0, w));
}
