/**
 * 서류 판독 통합 테스트 — 깨끗한 이미지(27장)와 틀린 값을 통과시키지 않기
 * 실제 Tesseract 로 가상 서류를 읽어 정답(DocModel.truth)과 견준다. 기준과 공용 도구는 tests/ocr.integration.shared.ts.
 * (6차 A11: 한 파일이던 것을 사진 단계별로 나눴다 — 테스트 수는 그대로)
 */
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { renderDoc, renderDocSvg, SCALE } from "@/lib/docs";
import { fixtureDoc } from "@/lib/docs/fixtures";
import { assessDoc, readDocument, terminateOcr } from "@/lib/ocr";
import type { FieldKey, ParsedDoc } from "@/lib/types";
import { ALL, evaluate, MONEY, pct, report } from "./ocr.integration.shared";

afterAll(() => terminateOcr());


describe("readDocument — 깨끗한 이미지 (27장)", () => {
  it("분류 100%, 금액 ≥ 95%, 식별 ≥ 90%, 틀린 금액이 ok 로 통과 0장", async () => {
    const r = await evaluate(ALL, 0);
    report(0, r);
    expect(r.total.cls, "분류").toBe(ALL.length);
    expect(pct(r.total.money), "금액 완전일치율").toBeGreaterThanOrEqual(95);
    expect(pct(r.total.ids), "식별 항목 일치율").toBeGreaterThanOrEqual(90);
    expect(r.total.wrongOk, "틀린 금액이 ok 로 통과한 서류").toEqual([]);

    // ── 서류 종류별로 읽어야 하는 것 ──
    ALL.forEach((m, i) => {
      const p = r.parsed[i], t = m.truth, tag = `${m.docType}#${i}`;
      expect(p.angle, tag).toBe(0);
      expect(p.confidence, tag).toBeGreaterThanOrEqual(75);
      expect(p.typeConfidence, tag).toBeGreaterThanOrEqual(60);
      // 외래·입원·약국
      if (t.kind) expect(p.kind, `${tag} 진료 구분`).toBe(t.kind);
      if (m.docType === "card_slip") {
        // 청구에 쓸 수 없는 서류로 걸러진다
        const a = assessDoc(p);
        expect(a.status, tag).toBe("rejected");
        expect(a.issues[0]).toContain("카드 전표");
        expect(p.fields.patientTotal?.value, tag).toBe(t.patientTotal);
      }
      if (m.docType === "detail") {
        expect(p.rows.length, `${tag} 줄 수`).toBe(t.rows!.length);
        // 줄의 금액: 다섯 칸이 모두 맞는 줄이 95% 이상
        const good = t.rows!.filter((want, j) => {
          const got = p.rows[j];
          return got && got.total === want.total && got.coveredSelf === want.coveredSelf && got.coveredInsurer === want.coveredInsurer &&
            got.fullSelf === want.fullSelf && got.noncovered === want.noncovered;
        }).length;
        expect(good / t.rows!.length, `${tag} 줄 금액`).toBeGreaterThanOrEqual(0.95);
        const dates = t.rows!.filter((want, j) => p.rows[j]?.date === want.date).length;
        expect(dates / t.rows!.length, `${tag} 줄 일자`).toBeGreaterThanOrEqual(0.9);
      }
      if (m.docType === "prescription") {
        expect(p.fields.hospitalCode?.value, `${tag} 요양기관기호`).toBe(t.hospitalCode);
        expect(p.fields.rxNo?.value, `${tag} 교부번호`).toBe(t.rxNo);
        expect(p.drugs.length, `${tag} 의약품 수`).toBe(t.drugs!.length);
        t.drugs!.forEach((want, j) => {
          expect(p.drugs[j].perDay, `${tag} 1일 투여횟수`).toBe(want.perDay);
          expect(p.drugs[j].days, `${tag} 총 투약일수`).toBe(want.days);
        });
      }
    });

    // 금액 서류는 깨끗한 이미지에서 대부분 사람 손 없이 통과해야 한다
    const moneyDocs = ALL.map((m, i) => ({ m, p: r.parsed[i] })).filter((x) => x.m.truth.totalAmount !== null);
    const ok = moneyDocs.filter((x) => assessDoc(x.p).status === "ok").length;
    expect(ok / moneyDocs.length, "금액 서류 자동 통과율").toBeGreaterThanOrEqual(0.8);
    // 검산은 모두 통과
    for (const { m, p } of moneyDocs) {
      expect(p.checks.find((c) => c.id === "sum_total")?.ok, `${m.docType} sum_total`).toBe(true);
      if (m.docType !== "detail") expect(p.checks.find((c) => c.id === "sum_patient")?.ok, `${m.docType} sum_patient`).toBe(true);
    }
  }, 240_000);
});

describe("readDocument — 틀린 값을 통과시키지 않기", () => {
  const model = fixtureDoc("receipt", { seed: 1, kind: "outpatient", formVersion: "2024", font: "gothic", stamp: true, hospitalType: "hospital", items: 5 });

  /** 찍힌 값 하나를 흰 칠로 지운다 (정답 좌표는 시험 이미지를 만드는 데만 쓴다) */
  async function erase(key: string): Promise<Buffer> {
    const mark = renderDocSvg(model).marks.find((k) => k.key === key);
    if (!mark) throw new Error(`표시가 없습니다: ${key}`);
    const b = mark.box;
    const patch = await sharp({
      create: { width: Math.round((b.w - 6) * SCALE), height: Math.round((b.h - 6) * SCALE), channels: 3, background: "#ffffff" },
    }).png().toBuffer();
    return sharp(renderDoc(model)).composite([{ input: patch, left: Math.round((b.x + 3) * SCALE), top: Math.round((b.y + 3) * SCALE) }]).png().toBuffer();
  }
  const wrongMoney = (p: ParsedDoc) => MONEY.filter((k) => p.fields[k]?.value !== (model.truth as unknown as Record<string, unknown>)[k]);

  it("환자부담 총액이 지워진 영수증: 다른 금액에서 계산해 채우고(derived) 그 사실을 남긴다", async () => {
    const p = await readDocument(await erase("calc:patientTotal"));
    const f = p.fields.patientTotal!;
    expect(f.value).toBe(model.truth.patientTotal);
    expect(f.origin).toBe("derived");
    expect(p.checks.some((c) => c.id === "note" && c.detail.includes("환자부담 총액"))).toBe(true);
    expect(wrongMoney(p)).toEqual([]);
  }, 60_000);

  it("합계 행의 금액이 지워진 영수증: 틀린 금액으로 ok 가 되지 않는다", async () => {
    for (const key of ["row:합계:coveredSelf", "row:합계:noncovered", "calc:totalAmount"]) {
      const p = await readDocument(await erase(key));
      const a = assessDoc(p);
      // 통과했다면 금액이 모두 맞아야 하고, 아니면 사람이 보도록 넘겨야 한다
      if (a.status === "ok") expect(wrongMoney(p), key).toEqual([]);
      else expect(a.issues.length, key).toBeGreaterThan(0);
      // 지워진 값은 OCR 로 읽었다고 하지 않는다
      const field = key.startsWith("calc:") ? "totalAmount" : (key.split(":")[2] as FieldKey);
      if (p.fields[field]?.value !== null) expect(p.fields[field]?.origin === "ocr" && (p.fields[field]?.confidence ?? 0) > 90, key).toBe(false);
    }
  }, 120_000);

  it("서류가 아닌 그림과 서류의 일부만 찍힌 그림은 통과하지 못한다", async () => {
    const blank = await sharp({ create: { width: 900, height: 1200, channels: 3, background: "#f4f1e8" } }).jpeg().toBuffer();
    const a = await readDocument(blank);
    expect(a.docType).toBe("unknown");
    expect(assessDoc(a).status).toBe("rejected");
    expect(Object.keys(a.fields)).toHaveLength(0);

    // 영수증의 아래쪽 3분의 1(요양기관 정보와 안내문)만 찍힌 사진
    const png = renderDoc(model);
    const meta = await sharp(png).metadata();
    const part = await sharp(png).extract({ left: 0, top: Math.round(meta.height! * 0.72), width: meta.width!, height: Math.round(meta.height! * 0.28) }).png().toBuffer();
    const b = await readDocument(part);
    expect(assessDoc(b).status).not.toBe("ok");
  }, 60_000);
});
