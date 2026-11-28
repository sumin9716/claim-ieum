/**
 * 서류 렌더링 테스트: 모든 서류 종류가 그려지는지, 정답(truth)이 실제로 인쇄되는지,
 * 표의 칸 합이 합계와 맞는지, 글자가 칸을 넘치지 않는지.
 */
import { describe, expect, it } from "vitest";
import { DEMO_NOTE, SCALE, renderDoc, renderDocSvg, type Rendered } from "@/lib/docs";
import { fixtureDoc, fixtureHospital, fixtureSet, fixtureVisit } from "@/lib/docs/fixtures";
import { missingGlyphs, textWidth } from "@/lib/docs/fonts";
import { makeDocModel } from "@/lib/docs/model";
import { MIN_BODY, comma } from "@/lib/docs/svg";
import { receiptRows } from "@/lib/docs/templates/receipt";
import type { DocModel, DocType, VisitItem } from "@/lib/types";

const ALL_TYPES: DocType[] = [
  "receipt", "simple_receipt", "pharmacy_receipt", "detail", "prescription", "admission_cert", "visit_cert", "card_slip",
];
const MONEY_KEYS = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered"] as const;

const set = fixtureSet();
const label = (m: DocModel) =>
  `${m.docType}${m.formVersion ? ` ${m.formVersion}` : ""} ${m.visit.kind} ${m.style.font}${m.style.dense ? " dense" : ""}`;

/** PNG 머리에서 크기를 읽는다 */
function pngSize(png: Buffer): { width: number; height: number } {
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

/** 찍힌 글 전체. 줄바꿈된 글은 줄 단위(printed)로만 남으므로 나누기 전의 글(placed)도 함께 본다 */
const printedText = (r: Rendered) => [...r.placed.map((p) => p.text), ...r.printed].join("\n");
const mark = (r: Rendered, key: string) => r.marks.find((x) => x.key === key);
const num = (text: string | undefined) => (text ? Number(text.replace(/,/g, "")) : 0);

describe("표본 묶음", () => {
  it("24장 이상이고 서류 종류·서식 판·외래/입원·글꼴을 고루 담는다", () => {
    expect(set.length).toBeGreaterThanOrEqual(24);
    for (const t of ALL_TYPES) expect(set.some((m) => m.docType === t), t).toBe(true);
    for (const version of ["2020", "2024"] as const) {
      for (const kind of ["outpatient", "inpatient"] as const) {
        for (const font of ["gothic", "myeongjo"] as const) {
          expect(
            set.some((m) => m.docType === "receipt" && m.formVersion === version && m.visit.kind === kind && m.style.font === font),
            `receipt ${version} ${kind} ${font}`,
          ).toBe(true);
        }
      }
    }
    for (const t of ALL_TYPES.filter((x) => x !== "card_slip")) {
      expect(set.some((m) => m.docType === t && m.style.font === "myeongjo"), `${t} 명조`).toBe(true);
    }
  });

  it("금액 자릿수와 항목 수가 다양하다", () => {
    const totals = set.map((m) => m.truth.totalAmount).filter((n): n is number => n !== null);
    const digits = new Set(totals.map((n) => String(n).length));
    expect(Math.min(...digits)).toBeLessThanOrEqual(5);
    expect(Math.max(...digits)).toBeGreaterThanOrEqual(8);
    const counts = set.filter((m) => m.docType === "detail").map((m) => m.items.length);
    expect(Math.min(...counts)).toBeLessThanOrEqual(3);
    expect(Math.max(...counts)).toBeGreaterThanOrEqual(25);
  });

  it("같은 입력은 늘 같은 표본을 만든다", () => {
    expect(fixtureSet()).toEqual(set);
    expect(fixtureDoc("receipt", { seed: 3 })).toEqual(fixtureDoc("receipt", { seed: 3 }));
    expect(fixtureDoc("receipt", { seed: 3 }).visit.receiptNo).not.toBe(fixtureDoc("receipt", { seed: 4 }).visit.receiptNo);
  });

  it("세부 항목의 금액이 서로 맞는다 (총액 = 금액×횟수×일수 = 네 부담의 합)", () => {
    for (const m of set) {
      for (const it of m.items) {
        expect(it.total).toBe(it.unitPrice * it.qty * it.days);
        expect(it.coveredSelf + it.coveredInsurer + it.fullSelf + it.noncovered).toBe(it.total);
      }
      const v = m.visit;
      expect(v.coveredSelf).toBe(m.items.reduce((s, i) => s + i.coveredSelf, 0));
      expect(v.noncovered).toBe(m.items.reduce((s, i) => s + i.noncovered, 0));
      if (m.truth.totalAmount !== null) {
        expect(m.truth.totalAmount).toBe(m.items.reduce((s, i) => s + i.total, 0));
      }
    }
  });

  it("서식 판은 진료일로 정해지고, 정액 표본은 본인부담이 1,500원이다", () => {
    expect(fixtureDoc("receipt", { formVersion: "2020" }).formVersion).toBe("2020");
    expect(fixtureDoc("receipt", { formVersion: "2024" }).formVersion).toBe("2024");
    expect(fixtureDoc("receipt").formVersion).toBe("2024");
    const flat = fixtureDoc("simple_receipt", { seed: 11, seniorFlat: true });
    expect(flat.truth.coveredSelf).toBe(1500);
    expect(flat.truth.totalAmount).toBeLessThanOrEqual(15000);
    expect(fixtureHospital("pharmacy").type).toBe("pharmacy");
    expect(fixtureDoc("prescription", { seed: 5 }).drugs.length).toBeGreaterThan(0);
  });
});

describe("renderDoc", () => {
  const times: number[] = [];

  it.each(set.map((m, i) => [i + 1, label(m), m] as const))("%i. %s — PNG 로 그려지고 크기가 맞다", (_i, _label, m) => {
    const svg = renderDocSvg(m);
    const t0 = performance.now();
    const png = renderDoc(m);
    times.push(performance.now() - t0);
    const size = pngSize(png);
    expect(size.width).toBe(svg.width * SCALE);
    expect(size.height).toBe(svg.height * SCALE);
    // 카드 전표는 좁고 긴 영수증 종이, 세부산정내역은 가로로 넓은 종이, 나머지는 세로 문서
    const expectedWidth = { card_slip: 760, detail: 2240, simple_receipt: 1280, pharmacy_receipt: 1280 }[m.docType as string] ?? 1680;
    expect(size.width).toBe(expectedWidth);
    expect(size.height).toBeGreaterThan(800);
    expect(size.height).toBeLessThan(4200);
    if (m.docType === "card_slip") expect(size.height).toBeGreaterThan(size.width);
    // 빈 그림이 아니다
    expect(png.length).toBeGreaterThan(20_000);
  });

  it("렌더 시간(장당)을 잰다", () => {
    expect(times.length).toBe(set.length);
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    const max = Math.max(...times);
    console.log(`[docs] renderDoc ${times.length}장: 평균 ${avg.toFixed(0)}ms, 최대 ${max.toFixed(0)}ms`);
    expect(avg).toBeLessThan(3000);
  });

  it("모든 서류에 (모의) 표시와 가상 서류 문구가 있다", () => {
    for (const m of set) {
      const text = printedText(renderDocSvg(m));
      expect(text, label(m)).toContain("(모의)");
      expect(text, label(m)).toContain(DEMO_NOTE);
      expect(text.includes("가상직인"), label(m)).toBe(m.style.stamp && m.docType !== "card_slip");
    }
  });

  it("본문 글자는 2배 렌더에서 24px 이상이고 글꼴에 없는 글자가 없다", () => {
    for (const m of set) {
      const r = renderDocSvg(m);
      expect(r.minSize * SCALE, label(m)).toBeGreaterThanOrEqual(24);
      expect(r.minSize, label(m)).toBeGreaterThanOrEqual(MIN_BODY);
      expect(missingGlyphs(printedText(r), m.style.font), label(m)).toEqual([]);
    }
  });

  it("칸 안의 글이 칸을 넘치지 않는다 (너비·높이)", () => {
    for (const m of set) {
      const r = renderDocSvg(m);
      expect(r.placed.length).toBeGreaterThan(5);
      for (const p of r.placed) {
        for (const line of p.lines) {
          const w = textWidth(line, p.size, m.style.font, p.bold);
          expect(w, `${label(m)} · "${line}" (${p.size})`).toBeLessThanOrEqual(p.box.w - 2 * p.pad + 0.01);
        }
        expect(p.lines.length * p.size * 1.28, `${label(m)} · "${p.text}"`).toBeLessThanOrEqual(p.box.h);
      }
    }
  });

  it("금액 칸은 오른쪽 정렬이고 천 단위 쉼표를 찍는다", () => {
    const m = set.find((x) => x.docType === "receipt" && x.visit.kind === "inpatient")!;
    const { svg } = renderDocSvg(m);
    const total = comma(m.truth.totalAmount!);
    expect(total).toMatch(/^\d{1,3}(,\d{3})+$/);
    expect(svg).toMatch(new RegExp(`text-anchor="end">${total}</text>`));
  });
});

describe("정답(truth)이 인쇄돼 있다", () => {
  it.each(set.map((m, i) => [i + 1, label(m), m] as const))("%i. %s", (_i, _label, m) => {
    const r = renderDocSvg(m);
    const text = printedText(r);
    const t = m.truth;
    expect(text).toContain(t.hospitalName);
    expect(text).toContain(t.patientName);
    if (t.receiptNo) expect(text).toContain(t.receiptNo);
    if (t.chartNo) expect(text).toContain(t.chartNo);
    if (t.bizNo) expect(text).toContain(t.bizNo);
    if (t.hospitalCode) expect(text).toContain(t.hospitalCode);
    if (t.dept) expect(text).toContain(t.dept);
    if (t.rxNo) expect(text).toContain(t.rxNo);
    if (t.kcd) expect(text).toContain(t.kcd);
    if (t.diagnosis) expect(text).toContain(t.diagnosis);
    // 금액은 쉼표를 찍은 모양으로
    for (const k of [...MONEY_KEYS, "totalAmount"] as const) {
      const n = t[k];
      if (n) expect(r.svg, `${k} ${n}`).toContain(`>${comma(n)}</text>`);
    }
    if (t.patientTotal && m.docType !== "detail") expect(text).toContain(comma(t.patientTotal));
    // 날짜: 영수증류는 2026-11-03, 확인서는 2026년 11월 3일 표기
    const ko = (iso: string) => { const [y, mo, d] = iso.split("-").map(Number); return `${y}년 ${mo}월 ${d}일`; };
    if (m.docType === "admission_cert" || m.docType === "visit_cert") {
      expect(text).toContain(ko(t.periodStart));
      expect(text).toContain(ko(t.periodEnd));
    } else if (m.docType === "prescription" || m.docType === "card_slip") {
      expect(text.includes(t.periodEnd) || text.includes(ko(t.periodEnd))).toBe(true);
    } else {
      expect(text).toContain(t.periodStart);
      expect(text).toContain(t.periodEnd);
    }
    for (const row of t.rows ?? []) {
      expect(text).toContain(row.name);
      expect(text).toContain(row.code);
      expect(text).toContain(comma(row.total));
    }
    for (const d of t.drugs ?? []) expect(text).toContain(d.name);
  });

  it("영수증에는 질병분류기호·병명·요양기관기호·생년월일이 없고, 처방전에는 질병분류기호와 요양기관기호가 있다", () => {
    for (const m of set) {
      const text = printedText(renderDocSvg(m));
      const birth6 = `${m.visit.patientBirth.slice(2, 4)}${m.visit.patientBirth.slice(5, 7)}${m.visit.patientBirth.slice(8, 10)}`;
      if (["receipt", "simple_receipt", "pharmacy_receipt", "detail", "card_slip"].includes(m.docType)) {
        expect(text, label(m)).not.toContain(m.visit.kcd);
        expect(text, label(m)).not.toContain(m.visit.diagnosis);
        expect(text, label(m)).not.toContain(m.hospital.id);
        expect(text, label(m)).not.toContain(m.visit.patientBirth);
        expect(text, label(m)).not.toContain(birth6);
        expect(text, label(m)).not.toContain("질병분류기호");
      }
      if (m.docType === "prescription") {
        expect(text).toContain("질병분류기호");
        expect(text).toContain(m.visit.kcd);
        expect(text).toContain("요양기관기호");
        expect(text).toContain(m.hospital.id);
        // 주민등록번호는 앞 6자리만 보이고 뒤는 가린다
        expect(text).toContain(`${birth6}-*******`);
        expect(text).not.toContain(m.visit.patientBirth);
      }
      if (m.docType === "admission_cert" || m.docType === "visit_cert") {
        expect(text).toContain(m.visit.kcd);
        expect(text).toContain(m.visit.diagnosis);
        expect(text).not.toContain(m.visit.receiptNo);
      }
    }
  });

  it("카드 전표에는 급여·비급여 구분이 없다", () => {
    for (const m of set.filter((x) => x.docType === "card_slip")) {
      const text = printedText(renderDocSvg(m));
      for (const word of ["급여", "본인부담", "공단부담", "영수증번호", "환자등록번호"]) expect(text).not.toContain(word);
      expect(text).toContain("승인번호");
      expect(text).toContain("가맹점명");
      expect(text).toContain(`${comma(m.truth.patientTotal!)}원`);
    }
  });
});

describe("항목 표", () => {
  const tables = set.filter((m) => ["receipt", "simple_receipt", "pharmacy_receipt"].includes(m.docType));

  it.each(tables.map((m, i) => [i + 1, label(m), m] as const))("%i. %s — 칸의 합 = 합계 행 = 정답, 0원 칸은 빈칸", (_i, _label, m) => {
    const r = renderDocSvg(m);
    const cells = r.marks.filter((x) => x.key.startsWith("row:"));
    expect(cells.length).toBeGreaterThan(8);
    for (const k of MONEY_KEYS) {
      const column = cells.filter((x) => x.key.endsWith(`:${k}`));
      const body = column.filter((x) => !x.key.startsWith("row:합계:"));
      const total = column.find((x) => x.key.startsWith("row:합계:"))!;
      expect(body.reduce((s, x) => s + num(x.text), 0), k).toBe(num(total.text));
      expect(num(total.text), k).toBe(m.truth[k]);
    }
    // 0 인 칸에는 아무것도 찍지 않는다
    for (const c of cells) expect(c.text, c.key).toMatch(/^$|^[1-9]\d{0,2}(,\d{3})*$/);
    expect(cells.some((c) => c.text === "")).toBe(true);
    expect(r.svg).not.toContain(">0</text>");
    // 금액산정내용
    expect(num(mark(r, "calc:totalAmount")?.text)).toBe(m.truth.totalAmount);
    expect(num(mark(r, "calc:patientTotal")?.text)).toBe(m.truth.patientTotal);
    const paid = num(mark(r, "pay:card")?.text) + num(mark(r, "pay:cash")?.text);
    expect(paid).toBe(m.truth.patientTotal);
    expect(mark(r, m.visit.paidBy === "card" ? "pay:cash" : "pay:card")?.text).toBe("");
  });

  it("각 칸은 그 분류에 속한 세부 항목의 합이다", () => {
    for (const m of set.filter((x) => x.docType === "receipt")) {
      const r = renderDocSvg(m);
      const rows = receiptRows(m);
      for (const [name, sums] of [...rows.basic, ...rows.optional]) {
        const mine = m.items.filter((i) => i.category === name);
        for (const k of MONEY_KEYS) {
          expect(sums[k], `${name} ${k}`).toBe(mine.reduce((s, i) => s + i[k], 0));
          expect(num(mark(r, `row:${name}:${k}`)?.text), `${name} ${k}`).toBe(sums[k]);
        }
      }
    }
  });

  it("옛 서식(2020)은 비급여가 두 열이고 선택진료료 열은 늘 빈칸, 새 서식(2024)은 한 열에 공단부담 총액이 있다", () => {
    for (const m of set.filter((x) => x.docType === "receipt")) {
      const r = renderDocSvg(m);
      const text = printedText(r);
      const selective = r.marks.filter((x) => x.key.endsWith(":selective"));
      if (m.formVersion === "2020") {
        expect(text).toContain("선택진료료");
        expect(text).toContain("이외");
        expect(text).toContain("개정 2020. 4. 3.");
        expect(text).not.toContain("공단부담 총액");
        expect(selective.length).toBeGreaterThan(10);
        expect(selective.every((x) => x.text === "")).toBe(true);
      } else {
        expect(text).not.toContain("선택진료료");
        expect(text).toContain("개정 2024. 7. 18.");
        expect(text).toContain("공단부담 총액");
        expect(text).toContain("제증명수수료");
        expect(text).toContain("기타");
        expect(selective.length).toBe(0);
        expect(num(mark(r, "calc:insurerTotal")?.text)).toBe(m.truth.coveredInsurer);
      }
    }
  });

  it("제목의 체크가 외래/입원을 가리키고 요양기관 종류가 하나만 체크된다", () => {
    for (const m of set.filter((x) => x.docType === "receipt")) {
      const r = renderDocSvg(m);
      const title = mark(r, "title")!.text;
      if (m.visit.kind === "inpatient") expect(title).toContain("[ ]외래 [√]입원([√]퇴원 [ ]중간)");
      else expect(title).toContain("[√]외래 [ ]입원([ ]퇴원 [ ]중간)");
      const cls = mark(r, "hospitalClass")!.text;
      expect(cls.match(/\[√\]/g)?.length).toBe(1);
      const checked = { clinic: "[√]의원급·보건기관", hospital: "[√]병원급", general: "[√]종합병원", tertiary: "[√]상급종합병원" }[m.hospital.type as string];
      expect(cls).toContain(checked);
    }
  });

  it("옛 서식에 없는 분류(제증명수수료·기타)에 금액이 있으면 선택항목 행을 덧붙여 합계를 맞춘다", () => {
    const fx = fixtureVisit("outpatient", { seed: 2, formVersion: "2020", hospitalType: "hospital", items: 2 });
    const extra = (seq: number, category: VisitItem["category"], name: string, price: number): VisitItem => ({
      visitId: fx.visit.id, seq, date: fx.visit.date, category, code: `ZZ${seq}`, name,
      unitPrice: price, qty: 1, days: 1, total: price, coveredSelf: 0, coveredInsurer: 0, fullSelf: 0, noncovered: price, tag: null,
    });
    const base = fx.items.filter((i) => i.category !== "제증명수수료" && i.category !== "기타");
    const plain = makeDocModel("receipt", fx.hospital, fx.visit, base, []);
    expect(plain.formVersion).toBe("2020");
    expect(receiptRows(plain).optional.map(([l]) => l)).toEqual(["CT 진단료", "MRI 진단료", "초음파 진단료", "보철·교정료"]);
    const withCert = makeDocModel("receipt", fx.hospital, fx.visit, [...base, extra(90, "제증명수수료", "진단서", 20000), extra(91, "약품비", "서식에 없는 분류", 7000)], []);
    const rows = receiptRows(withCert).optional.map(([l]) => l);
    expect(rows).toContain("제증명수수료");
    expect(rows).toContain("기타");
    const r = renderDocSvg(withCert);
    expect(num(mark(r, "row:제증명수수료:noncovered")?.text)).toBe(20000);
    expect(num(mark(r, "row:기타:noncovered")?.text)).toBe(7000);
    expect(num(mark(r, "row:합계:noncovered")?.text)).toBe(withCert.truth.noncovered);
    expect(() => renderDoc(withCert)).not.toThrow();
  });

  it("간이 영수증은 서식에 없는 분류를 기타로 합친다", () => {
    const m = set.find((x) => x.docType === "simple_receipt" && x.items.some((i) => !["진찰료", "주사료", "투약 및 조제료", "검사료", "처치 및 수술료", "제증명수수료", "기타"].includes(i.category)));
    expect(m, "서식에 없는 분류가 든 간이 영수증 표본").toBeDefined();
    const r = renderDocSvg(m!);
    const listed = ["진찰료", "주사료", "투약 및 조제료", "검사료", "처치 및 수술료", "제증명수수료"];
    const other = m!.items.filter((i) => !listed.includes(i.category));
    for (const k of MONEY_KEYS) {
      expect(num(mark(r, `row:기타:${k}`)?.text)).toBe(other.reduce((s, i) => s + i[k], 0));
      expect(mark(r, `row:65세 이상 등 정액:${k}`)?.text).toBe("");
    }
  });

  it("약제비 영수증에는 투약일수가 찍힌다", () => {
    for (const m of set.filter((x) => x.docType === "pharmacy_receipt")) {
      const r = renderDocSvg(m);
      expect(mark(r, "rxDays")?.text).toBe(`${Math.max(...m.drugs.map((d) => d.days))}일`);
      expect(printedText(r)).toContain("약제비 총액");
    }
  });
});

describe("세부산정내역", () => {
  it("줄마다 총액 = 금액×횟수×일수 로 찍히고, 계·합계가 정답과 같다", () => {
    for (const m of set.filter((x) => x.docType === "detail")) {
      const r = renderDocSvg(m);
      m.items.forEach((it, i) => {
        expect(num(mark(r, `item:${i}:unitPrice`)?.text) * num(mark(r, `item:${i}:qty`)?.text) * num(mark(r, `item:${i}:days`)?.text))
          .toBe(num(mark(r, `item:${i}:total`)?.text));
        expect(mark(r, `item:${i}:name`)?.text).toBe(it.name);
        for (const k of MONEY_KEYS) expect(mark(r, `item:${i}:${k}`)?.text).toBe(it[k] ? comma(it[k]) : "");
      });
      for (const row of ["계", "합계"]) {
        expect(num(mark(r, `${row}:total`)?.text)).toBe(m.truth.totalAmount);
        for (const k of MONEY_KEYS) expect(num(mark(r, `${row}:${k}`)?.text)).toBe(m.truth[k]);
      }
    }
  });

  it("줄이 많으면 종이가 아래로 늘어난다 (한 장 유지)", () => {
    const short = renderDocSvg(fixtureDoc("detail", { seed: 15, kind: "outpatient", items: 2, dense: false }));
    const long = renderDocSvg(fixtureDoc("detail", { seed: 17, kind: "inpatient", items: 40, stayDays: 9, dense: false }));
    expect(long.marks.filter((x) => x.key.endsWith(":name")).length).toBeGreaterThanOrEqual(25);
    expect(long.height).toBeGreaterThan(short.height + 25 * 20);
    expect(long.width).toBe(short.width);
  });

  it("명칭이 길면 그 줄만 높아지고 글자는 잘리지 않는다", () => {
    const fx = fixtureVisit("outpatient", { seed: 16, hospitalType: "general", items: 3 });
    const longName = "경피적 척추성형술 및 신경차단술을 동반한 복합 통증 치료(시술 부위 2곳, 영상 유도 포함)";
    fx.items[1] = { ...fx.items[1], name: longName };
    for (const font of ["gothic", "myeongjo"] as const) {
      const m = { ...makeDocModel("detail", fx.hospital, fx.visit, fx.items, fx.drugs) };
      m.style = { ...m.style, font };
      const r = renderDocSvg(m);
      const normal = mark(r, "item:0:name")!, tall = mark(r, "item:1:name")!;
      expect(tall.box.h).toBeGreaterThan(normal.box.h * 1.5);
      const placed = r.placed.find((p) => p.text === longName)!;
      expect(placed.lines.length).toBeGreaterThanOrEqual(2);
      expect(placed.lines.join("").replace(/\s/g, "")).toBe(longName.replace(/\s/g, ""));
      expect(placed.size).toBeGreaterThanOrEqual(MIN_BODY);
      expect(() => renderDoc(m)).not.toThrow();
    }
  });
});

describe("처방전", () => {
  it("처방 표에 의약품·투여횟수·투약일수가 찍힌다", () => {
    for (const m of set.filter((x) => x.docType === "prescription")) {
      const r = renderDocSvg(m);
      expect(m.drugs.length).toBeGreaterThan(0);
      m.drugs.forEach((d, i) => {
        expect(mark(r, `drug:${i}:name`)?.text).toBe(d.name);
        expect(mark(r, `drug:${i}:perDay`)?.text).toBe(String(d.perDay));
        expect(mark(r, `drug:${i}:days`)?.text).toBe(String(d.days));
      });
      const text = printedText(r);
      for (const word of ["처방 의약품의 명칭", "1회 투약량", "1일 투여횟수", "총 투약일수", "용법", "사용기간", "(환자보관용)"]) {
        expect(text).toContain(word);
      }
    }
  });
});

describe("글꼴에 없는 글자", () => {
  it("그릴 수 없는 글자가 있으면 조용히 넘기지 않고 오류를 낸다", () => {
    const m = fixtureDoc("receipt", { seed: 1 });
    const broken = { ...m, visit: { ...m.visit, patientName: "김\u{1F600}영" } };
    expect(() => renderDoc(broken)).toThrow(/글꼴에 없는 글자/);
  });
});
