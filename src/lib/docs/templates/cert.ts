/**
 * 입·퇴원확인서 / 통원확인서 — 법정 서식이 없어 병원마다 자체 양식을 쓴다. 여기서는 흔한 구성을 따른 모의 양식.
 * 실손24 로 전송되지 않아 가입자가 사진으로 첨부하는 서류이고, 영수증에 없는 병명·질병분류기호가 찍힌다.
 * 날짜는 병원 증명서에 흔한 "2026년 11월 3일" 표기를 쓴다(영수증의 2026-11-03 표기와 다르다).
 */
import { daysBetween } from "../../dates";
import type { DocModel } from "../../types";
import { koDate, maskedRrn } from "../svg";
import { done, footer, pick, seal, sheetFor, stable, type Rendered } from "./common";

export function certificate(m: DocModel): Rendered {
  const admission = m.docType === "admission_cert";
  const W = 840, x0 = 60, w = W - 2 * x0;
  const s = sheetFor(m, W);
  const v = m.visit, h = m.hospital;
  let y = 34;

  s.put(x0, y, 360, 18, "(모의) 병원 자체 서식", { size: 12, pad: 0 });
  s.put(x0 + 360, y, w - 360, 18, `발급번호: 제 ${m.issuedAt.slice(0, 4)}-${String(stable(m, "certNo", 1, 99999)).padStart(5, "0")} 호`, { size: 12, pad: 0, align: "r" });
  y += 44;
  s.put(x0, y, w, 44, admission ? "입·퇴원확인서" : "통원확인서", { size: 28, bold: true, align: "c", key: "title" });
  y += 74;

  const rh = pick(m, 40, 35);
  const L = 130, V = 230;
  const pair = (label: string, value: string, key: string | undefined, col: 0 | 1) => {
    const x = x0 + col * (L + V);
    s.cell(x, y, L, rh, label, { align: "c" });
    s.cell(x + L, y, V, rh, value, { align: "c", key });
  };
  const wide = (label: string, value: string, key?: string) => {
    s.cell(x0, y, L, rh, label, { align: "c" });
    s.cell(x0 + L, y, w - L, rh, value, { pad: 12, key });
    y += rh;
  };
  pair("환자 성명", v.patientName, "patientName", 0);
  pair("환자등록번호", v.chartNo, "chartNo", 1);
  y += rh;
  pair("주민등록번호", maskedRrn(v.patientBirth), "rrn", 0);
  pair("진료과", v.dept, "dept", 1);
  y += rh;
  wide("병명", v.diagnosis, "diagnosis");
  wide("질병분류기호", v.kcd, "kcd");
  if (admission) {
    pair("입원일", koDate(v.date), "periodStart", 0);
    pair("퇴원일", koDate(v.endDate), "periodEnd", 1);
    y += rh;
    pair("입원일수", `${daysBetween(v.date, v.endDate) + 1}일`, undefined, 0);
    pair("용도", "보험회사 제출용", undefined, 1);
    y += rh;
  } else {
    pair("통원일", koDate(v.date), "periodStart", 0);
    pair("통원일수", "1일", undefined, 1);
    y += rh;
    wide("용도", "보험회사 제출용");
  }
  y += 46;

  s.put(x0, y, w, 26, `위 환자는 위와 같이 본원에서 ${admission ? "입원" : "통원"} 치료를 받았음을 확인합니다.`, { size: 15, align: "c" });
  y += 62;
  s.put(x0, y, w, 24, `발급일: ${koDate(m.issuedAt)}`, { size: 14, align: "c", key: "issuedAt" });
  y += 60;

  // 의료기관 — 오른쪽에 몰아 쓰고 대표자 옆에 직인
  const bx = x0 + 300, bw = w - 300, lh = 28;
  const lines: [string, string, string?][] = [
    ["의료기관", h.name, "hospitalName"], ["주소", h.address], ["전화번호", h.phone], ["대표자", `${h.ceo}  (인)`],
  ];
  for (const [label, value, key] of lines) {
    const l = s.lay(value, bw - 90, { pad: 2 });
    const hgt = Math.max(lh, l.height + 6);
    // 직인이 위 줄의 전화번호를 덮지 않게 대표자 줄은 조금 띄운다
    if (label === "대표자") y += 18;
    s.put(bx, y, 90, hgt, label, { pad: 2 });
    s.put(bx + 90, y, bw - 90, hgt, value, { pad: 2, key });
    if (label === "대표자") seal(s, m, bx + 90 + s.measure(value, s.body) + 12, y + hgt / 2, 24);
    y += hgt;
  }
  y += 70;
  return done(s, footer(s, y, x0, w));
}
