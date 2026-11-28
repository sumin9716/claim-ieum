/**
 * 진료비 세부산정내역 — 「진료비 세부산정내역 서식 등에 관한 기준」(보건복지부고시 제2018-21호) 별지 서식을 따른 모의 서식.
 * 가로로 긴 표 한 장이다. 줄이 많으면 종이를 아래로 늘려 한 장에 담는다(실손24 전자서류와 병원 앱 이미지를 가정).
 * 총액 = 금액 × 횟수 × 일수, 항목별로 합치면 영수증의 행이 된다.
 */
import type { DocModel } from "../../types";
import { amount, comma, koDate } from "../svg";
import { done, field, footer, moneyHead, pick, roomOf, seal, sheetFor, sumItems, totalOf, type Rendered } from "./common";

export function detail(m: DocModel): Rendered {
  const W = 1120, x0 = 30, w = W - 2 * x0;
  const s = sheetFor(m, W);
  const v = m.visit, h = m.hospital;
  let y = 24;

  s.put(x0, y, w, 18, "■ 진료비 세부산정내역 서식 등에 관한 기준 [별지] (모의)", { size: 12, pad: 0 });
  y += 26;
  s.put(x0, y, w, 34, "진료비 세부산정내역", { size: 22, bold: true, align: "c", key: "title" });
  y += 46;

  const fh = pick(m, 46, 42);
  let x = x0;
  const top: [number, string, string, string?][] = [
    [150, "환자등록번호", v.chartNo, "chartNo"],
    [150, "환자성명", v.patientName, "patientName"],
    [300, "진료기간", `${v.date} 부터 ${v.endDate} 까지`, "period"],
    [130, "병실", roomOf(m)],
    [130, "환자구분", "건강보험"],
    [200, "비고", `영수증번호 ${v.receiptNo}`, "receiptNo"],
  ];
  for (const [cw, label, value, key] of top) { field(s, x, y, cw, fh, label, value, key); x += cw; }
  y += fh + 10;

  // ── 표 ──
  const cols: [string, number, "l" | "c" | "r"][] = [
    ["항목", 114, "l"], ["일자", 80, "c"], ["코드", 72, "c"], ["명칭", 214, "l"],
    ["금액", 84, "r"], ["횟수", 38, "c"], ["일수", 38, "c"], ["총액", 90, "r"],
  ];
  const moneyW = [84, 84, 80, 82];
  const cx = [x0];
  for (const [, cw] of cols) cx.push(cx[cx.length - 1] + cw);
  const xs = [cx[cx.length - 1]];
  for (const cw of moneyW) xs.push(xs[xs.length - 1] + cw);
  const hh = pick(m, 23, 21), rh = pick(m, 25, 21.5);

  cols.forEach(([label, cw], i) => s.cell(cx[i], y, cw, 3 * hh, label, { align: "c", size: Math.min(12.5, s.body) }));
  moneyHead(s, xs, y, hh, { numbered: false, partial: "일부본인부담", full: "전액\n본인부담" });
  y += 3 * hh;

  m.items.forEach((it, i) => {
    // 명칭이나 항목이 길면 그 줄만 높아진다
    const need = Math.max(s.lay(it.name, cols[3][1]).height, s.lay(it.category, cols[0][1]).height) + 7;
    const hgt = Math.max(rh, need);
    const texts = [it.category, it.date, it.code, it.name, comma(it.unitPrice), String(it.qty), String(it.days), comma(it.total)];
    const keys = ["category", "date", "code", "name", "unitPrice", "qty", "days", "total"];
    texts.forEach((t, c) =>
      s.cell(cx[c], y, cols[c][1], hgt, t, { align: cols[c][2], wrap: c === 0 || c === 3, pad: c === 5 || c === 6 ? 2 : 5, key: `item:${i}:${keys[c]}` }));
    const money = [it.coveredSelf, it.coveredInsurer, it.fullSelf, it.noncovered];
    const mkeys = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered"];
    money.forEach((n, c) => s.cell(xs[c], y, moneyW[c], hgt, amount(n), { align: "r", wrap: false, key: `item:${i}:${mkeys[c]}` }));
    y += hgt;
  });

  // ── 계 · 합계 (끝수처리·조정금액이 없는 모의 서류라 두 줄의 값이 같다) ──
  const sums = sumItems(m.items);
  const total = totalOf(sums);
  for (const label of ["계", "합계"]) {
    const labelW = cx[7] - x0;
    s.cell(x0, y, labelW, rh + 2, label, { align: "c", bold: true });
    s.cell(cx[7], y, cols[7][1], rh + 2, amount(total), { align: "r", wrap: false, bold: true, key: `${label}:total` });
    [sums.coveredSelf, sums.coveredInsurer, sums.fullSelf, sums.noncovered].forEach((n, c) =>
      s.cell(xs[c], y, moneyW[c], rh + 2, amount(n), {
        align: "r", wrap: false, bold: true, key: `${label}:${["coveredSelf", "coveredInsurer", "fullSelf", "noncovered"][c]}`,
      }));
    y += rh + 2;
  }
  y += 16;

  // ── 발급 ──
  // 오른쪽 끝은 직인 자리로 비워 둔다
  const right = w - 56;
  s.put(x0, y, 520, 22, `신청인: ${v.patientName} (환자와의 관계: 본인)`, { pad: 2 });
  s.put(x0 + 520, y, right - 520, 22, `발급일: ${koDate(m.issuedAt)}`, { align: "r", pad: 2, key: "issuedAt" });
  y += 34;
  s.put(x0, y, 520, 22, "* 진료비 세부산정내역은 최초 1부를 무료로 발급합니다.", { size: 12, pad: 2 });
  s.put(x0 + 420, y, right - 420 - 170, 22, `요양기관 명칭: ${h.name}`, { align: "r", pad: 2, key: "hospitalName" });
  s.put(x0 + right - 170, y, 170, 22, `대표자: ${h.ceo} [인]`, { align: "r", pad: 2 });
  seal(s, m, x0 + right + 20, y + 11);
  y += 22 + 34;
  return done(s, footer(s, y, x0, w));
}
