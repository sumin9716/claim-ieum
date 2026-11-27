/**
 * 가상 「진료비 계산서·영수증」 이미지 생성 — 병원 자체 시스템(모의)이 발급하는 서류.
 * 병원 기록(Visit)을 SVG 로 그린 뒤 PNG 로 굽는다. 청구이음은 이 이미지만 받아 OCR 로 읽는다.
 */
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import type { Hospital, Kind, Visit } from "./types";

export const KIND_LABEL: Record<Kind, string> = { outpatient: "외래", inpatient: "입원", pharmacy: "약국" };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const money = (n: number) => `${n.toLocaleString("ko-KR")} 원`;

export function receiptSvg(v: Visit, h: Hospital): string {
  const rows: [string, string][] = [
    ["요양기관명", h.name],
    ["요양기관기호", h.id],
    ["영수증번호", v.id],
    ["환자성명", v.patientName],
    ["생년월일", v.patientBirth],
    ["진료일", v.date],
    ["진료과목", h.dept],
    ["진료구분", KIND_LABEL[v.kind]],
    ["진료내용", v.diagnosis],
  ];
  const sums: [string, string][] = [
    ["급여 본인부담금", money(v.covered)],
    ["비급여", money(v.noncovered)],
    ["환자부담 총액", money(v.covered + v.noncovered)],
  ];
  const row = (y: number, [k, val]: [string, string], bold = false) =>
    `<text x="40" y="${y}" font-size="22">${esc(k)}</text>` +
    `<text x="660" y="${y}" font-size="22" text-anchor="end"${bold ? ' font-weight="700"' : ""}>${esc(val)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="700" font-family="Pretendard" fill="#111">
<rect width="700" height="700" fill="#fff"/>
<text x="350" y="56" font-size="30" font-weight="700" text-anchor="middle">진료비 계산서 · 영수증</text>
<line x1="40" y1="76" x2="660" y2="76" stroke="#111" stroke-width="2"/>
${rows.map((r, i) => row(116 + i * 36, r)).join("\n")}
<line x1="40" y1="430" x2="660" y2="430" stroke="#111"/>
${sums.map((r, i) => row(470 + i * 36, r, i === 2)).join("\n")}
<line x1="40" y1="570" x2="660" y2="570" stroke="#111"/>
<text x="40" y="610" font-size="18">위 금액을 정히 영수함. ${esc(h.name)} (직인생략)</text>
<text x="40" y="650" font-size="16" fill="#666">시연용 가상 서류 - 실제 영수증이 아닙니다</text>
</svg>`;
}

export function receiptPng(v: Visit, h: Hospital): Buffer {
  const dir = path.join(process.cwd(), "assets", "fonts");
  const resvg = new Resvg(receiptSvg(v, h), {
    font: {
      fontFiles: [path.join(dir, "Pretendard-Regular.ttf"), path.join(dir, "Pretendard-Bold.ttf")],
      loadSystemFonts: false,
      defaultFontFamily: "Pretendard",
    },
    fitTo: { mode: "zoom", value: 2 },
  });
  return Buffer.from(resvg.render().asPng());
}
