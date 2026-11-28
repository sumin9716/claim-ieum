/**
 * 카드 매출전표 — 좁고 긴 영수증 종이. 급여·비급여 구분이 없어 실손 청구에는 쓸 수 없는 서류다
 * (보험사는 항목이 구분된 영수증만 받는다). OCR 이 이것을 영수증으로 착각하지 않는지 보는 용도.
 * 병원 수납 창구의 단말기 전표를 본떠 환자명을 함께 찍는다. 카드번호·승인번호는 꾸민 숫자다.
 */
import type { DocModel } from "../../types";
import { patientTotal } from "../../types";
import { comma, type Sheet } from "../svg";
import { DEMO_NOTE, done, sheetFor, stable, type Rendered } from "./common";

export function cardSlip(m: DocModel): Rendered {
  const W = 380, x0 = 22, w = W - 2 * x0;
  const s = sheetFor(m, W);
  const v = m.visit, h = m.hospital;
  const lh = m.style.dense ? 24 : 27;
  let y = 26;

  s.put(x0, y, w, 28, "신용카드 매출전표 (모의)", { size: 17, bold: true, align: "c", key: "title" });
  y += 32;
  s.put(x0, y, w, 20, "[고객용]", { align: "c" });
  y += 30;

  const rule = () => { s.line(x0, y, x0 + w, y, 1, "5 4"); y += 10; };
  const kv = (label: string, value: string, o: { key?: string; bold?: boolean; size?: number } = {}) => {
    y = row(s, x0, y, w, lh, label, value, o);
  };

  rule();
  kv("가맹점명", h.name, { key: "hospitalName" });
  kv("사업자번호", h.bizNo, { key: "bizNo" });
  kv("대표자", h.ceo);
  kv("전화번호", h.phone);
  kv("주소", h.address);
  rule();
  const two = (n: number) => String(n).padStart(2, "0");
  const time = `${two(stable(m, "hh", 9, 17))}:${two(stable(m, "mm", 0, 59))}:${two(stable(m, "ss", 0, 59))}`;
  kv("거래일시", `${m.issuedAt} ${time}`, { key: "paidAt" });
  kv("카드종류", "가상카드(신용)");
  kv("카드번호", `9999-99**-****-${String(stable(m, "card", 0, 9999)).padStart(4, "0")}`);
  kv("거래유형", "신용승인 / 일시불");
  kv("환자명", v.patientName, { key: "patientName" });
  rule();
  const paid = patientTotal(v);
  // 의료비는 부가가치세 면세라 면세금액 = 결제금액
  kv("면세금액", `${comma(paid)}원`);
  kv("부가세", "0원");
  y += 2;
  kv("결제금액", `${comma(paid)}원`, { key: "patientTotal", bold: true, size: 17 });
  y += 2;
  kv("승인번호", String(stable(m, "approval", 10000000, 99999999)), { key: "approvalNo" });
  rule();
  s.put(x0, y, w, 20, "이용해 주셔서 감사합니다.", { align: "c" });
  y += 30;
  const note = s.put(x0, y, w, 44, DEMO_NOTE, { align: "c", size: 12.5, color: "#333", top: true });
  y += (note?.height ?? 18) + 26;
  return done(s, y);
}

/** 라벨은 왼쪽, 값은 오른쪽. 값이 길면 여러 줄로 내려 쓴다 */
function row(s: Sheet, x0: number, y: number, w: number, lh: number, label: string, value: string, o: { key?: string; bold?: boolean; size?: number }): number {
  const labelW = 92;
  const l = s.lay(value, w - labelW, { pad: 0, bold: o.bold, size: o.size });
  const hgt = Math.max(lh, l.height + 6);
  s.put(x0, y, labelW, hgt, label, { pad: 0, bold: o.bold });
  s.put(x0 + labelW, y, w - labelW, hgt, value, { pad: 0, align: "r", bold: o.bold, size: o.size, key: o.key });
  return y + hgt;
}
