/**
 * 서류 판독(OCR) 회귀 테스트 — 실제 Tesseract 로 이미지를 읽는 것. 검토에서 재현한 서류를 그대로 다시 그려 읽는다.
 *  - ocr-1: 영수증 합계 행의 본인부담금·비급여를 서로 바꿔 그린 서류(항목 행은 그대로) → 열 합과 맞지 않아 통과시키지 않는다
 *  - ux-6 : 깨끗한 세부내역서(이순돌 내당내과의원 2024-03-11)가 한 줄의 오독으로 '확인 필요'가 되던 것 → 줄의 식과 열의 합으로 바로잡는다
 * 서류를 바꿔 그리는 것은 시험 이미지를 만드는 데만 쓴다(정답·좌표를 판독에 주지 않는다).
 */
import { Resvg } from "@resvg/resvg-js";
import { afterAll, describe, expect, it } from "vitest";
import { renderDoc, renderDocSvg, SCALE, simulatePhoto } from "@/lib/docs";
import { fontFamily, fontFiles } from "@/lib/docs/fonts";
import { comma } from "@/lib/docs/svg";
import { fixtures, shoot } from "@/app/lab/_lib/samples";
import { buildDoc } from "@/lib/hospital";
import { assessDoc, readDocument, terminateOcr } from "@/lib/ocr";
import { hashSeed } from "@/lib/prng";
import type { DocModel } from "@/lib/types";

afterAll(() => terminateOcr());

/** 서류의 글자 하나(marks 의 key)를 다른 글로 바꿔 그린다 */
function tamper(model: DocModel, edits: { key: string; to: string }[]): Buffer {
  const { svg, marks } = renderDocSvg(model);
  let out = svg;
  for (const e of edits) {
    const m = marks.find((x) => x.key === e.key && x.text.trim() !== "");
    if (!m) throw new Error(`바꿀 글자를 찾지 못했습니다: ${e.key}`);
    let done = false;
    out = out.replace(/<text x="([\d.]+)" y="([\d.]+)"([^>]*)>([^<]*)<\/text>/g, (all, xs: string, ys: string, attrs: string, content: string) => {
      const x = Number(xs), y = Number(ys);
      if (done || content !== m.text || x < m.box.x - 2 || x > m.box.x + m.box.w + 2 || y < m.box.y - 2 || y > m.box.y + m.box.h + 2) return all;
      done = true;
      return `<text x="${xs}" y="${ys}"${attrs}>${e.to}</text>`;
    });
    if (!done) throw new Error(`바꿀 글자를 그림에서 찾지 못했습니다: ${e.key}`);
  }
  const font = model.style.font;
  const r = new Resvg(out, { font: { fontFiles: fontFiles(font), loadSystemFonts: false, defaultFontFamily: fontFamily(font) }, fitTo: { mode: "zoom", value: SCALE } });
  return Buffer.from(r.render().asPng());
}

describe("ocr-1 영수증: 합계 행과 항목 행의 열 합을 대조한다", () => {
  const model = buildDoc("v00122", "receipt");

  it("본인부담금·비급여를 서로 바꿔 그린 합계 행은 통과하지 않는다 (columns 실패)", async () => {
    expect(model?.formVersion).toBe("2024");
    const t = model!.truth;
    expect(t.coveredSelf).toBeGreaterThan(0);
    expect(t.noncovered).toBeGreaterThan(0);
    const png = tamper(model!, [
      { key: "row:합계:coveredSelf", to: comma(t.noncovered as number) },
      { key: "row:합계:noncovered", to: comma(t.coveredSelf as number) },
    ]);
    const p = await readDocument(png);
    expect(p.checks.find((c) => c.id === "columns")?.ok).toBe(false);
    expect(assessDoc(p).status).not.toBe("ok");
  }, 60000);

  it("바꾸지 않은 같은 서류는 그대로 통과한다", async () => {
    const p = await readDocument(renderDoc(model!));
    expect(p.checks.find((c) => c.id === "columns")).toBeUndefined();
    expect(assessDoc(p).status).toBe("ok");
    expect(p.fields.coveredSelf?.value).toBe(model!.truth.coveredSelf);
    expect(p.fields.noncovered?.value).toBe(model!.truth.noncovered);
  }, 60000);
});

describe("ux-6 세부내역서: 한 줄의 오독을 두 식으로 바로잡는다", () => {
  const model = buildDoc("v00032", "detail");

  it("이순돌 내당내과의원 2024-03-11 세부내역서(시연 도우미와 같은 0단계 JPEG)는 줄 하나의 오독을 바로잡고 통과한다", async () => {
    expect(model).not.toBeNull();
    // claims.demoPhoto(level 0) 이 만드는 것과 같은 그림 — 이 그림에서 당화혈색소 줄의 본인부담금 2,180 이 21,180 으로 읽혔다
    const img = await simulatePhoto(renderDoc(model!), 0, hashSeed("v00032:detail"));
    const p = await readDocument(img);
    const sum = p.checks.find((c) => c.id === "rows_sum");
    expect(sum?.ok, sum?.detail).toBe(true);
    expect(p.checks.find((c) => c.id === "row_split")?.ok).toBe(true);
    // 바로잡았다는 사실을 숨기지 않는다
    expect(p.checks.find((c) => c.id === "repair")?.detail).toContain("21,180원 → 2,180원");
    const a = assessDoc(p);
    expect(a.status, a.issues.join(" / ")).toBe("ok");
    // 줄마다의 금액이 정답과 같다
    const truth = model!.truth.rows ?? [];
    expect(p.rows.map((r) => r.coveredSelf)).toEqual(truth.map((r) => r.coveredSelf));
  }, 60000);

  it("두 줄이 틀리면 고치지 않고 review — 사유의 금액은 천 단위 쉼표와 '원'으로 쓴다", async () => {
    const rows = model!.truth.rows ?? [];
    const png = tamper(model!, [
      { key: "item:0:coveredSelf", to: comma((rows[0].coveredSelf as number) + 10000) },
      { key: "item:2:coveredSelf", to: comma((rows[2].coveredSelf as number) + 20000) },
    ]);
    const p = await readDocument(png);
    const sum = p.checks.find((c) => c.id === "rows_sum");
    expect(sum?.ok).toBe(false);
    expect(sum?.detail).toMatch(/본인부담금: 줄의 합 \d{1,3}(,\d{3})*원 ≠ 합계 \d{1,3}(,\d{3})*원/);
    expect(p.checks.find((c) => c.id === "repair")).toBeUndefined();
    expect(assessDoc(p).status).not.toBe("ok");
  }, 60000);
});

describe("ocr-8 진료기간: 끝 날짜를 잃은 하루짜리 기간을 통과시키지 않는다", () => {
  it("입원 세부내역서(견본 17번, 사진 2단계·시드 303)의 진료 종료일을 바르게 읽거나, 아니면 통과시키지 않는다", async () => {
    // 이 사진에서 '2026-02-24 부터 2026-' 만 읽혀 종료일이 시작일과 같은 채(확신도 96) 통과한 일이 있었다
    const model = fixtures()[16];
    expect(model.docType).toBe("detail");
    const shot = await shoot(model, 2, 303);
    const p = await readDocument(shot.image);
    const a = assessDoc(p);
    if (a.status === "ok") {
      expect(p.fields.periodStart?.value).toBe(model.truth.periodStart);
      expect(p.fields.periodEnd?.value).toBe(model.truth.periodEnd);
    } else expect(a.reviewFields).toEqual(expect.arrayContaining(["periodEnd"]));
    // 어느 쪽이든 '틀린 종료일 + 통과'는 없어야 한다
    expect(a.status === "ok" && p.fields.periodEnd?.value !== model.truth.periodEnd).toBe(false);
  }, 60000);
});
