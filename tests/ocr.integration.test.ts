/**
 * 서류 판독 통합 테스트 — 실제 Tesseract 로 가상 서류를 읽어 정답(DocModel.truth)과 견준다.
 *
 * 자체 기준(업계 공개 벤치마크가 없어 직접 정했다):
 *   깨끗한 이미지: 분류 100%, 금액 항목 완전일치 ≥ 95%, 식별 항목(영수증번호·기간·환자 성명) ≥ 90%
 *   사진 1단계: 금액 ≥ 90% / 2단계: ≥ 75%
 *   가장 중요한 기준: 틀린 금액이 status "ok" 로 통과하는 서류 0장 (모든 단계)
 * 정답과 템플릿 좌표는 채점에만 쓴다. 느린 테스트라 열화 단계는 표본을 줄여 돌린다.
 */
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { renderDoc, renderDocSvg, SCALE, simulatePhoto } from "@/lib/docs";
import { fixtureDoc, fixtureSet } from "@/lib/docs/fixtures";
import { assessDoc, readDocument, terminateOcr } from "@/lib/ocr";
import { workerCount } from "@/lib/ocr/engine";
import type { DocModel, FieldKey, ParsedDoc } from "@/lib/types";

afterAll(() => terminateOcr());

const MONEY: FieldKey[] = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"];
const IDS: FieldKey[] = ["receiptNo", "periodStart", "periodEnd", "patientName"];
/** 띄어쓰기는 OCR 이 흔들리므로 빼고 견준다 */
const norm = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, "") : v);

interface Tally { n: number; cls: number; money: [number, number]; ids: [number, number]; wrongOk: string[]; status: Record<string, number>; ms: number }
const newTally = (): Tally => ({ n: 0, cls: 0, money: [0, 0], ids: [0, 0], wrongOk: [], status: {}, ms: 0 });
const pct = ([a, b]: [number, number]) => (b ? (100 * a) / b : 100);

function grade(m: DocModel, p: ParsedDoc, t: Tally, tag: string): void {
  const truth = m.truth as unknown as Record<string, unknown>;
  let moneyWrong = false;
  for (const k of MONEY) {
    if (truth[k] === null) continue;
    t.money[1]++;
    if (p.fields[k]?.value === truth[k]) t.money[0]++;
    else moneyWrong = true;
  }
  for (const k of IDS) {
    if (truth[k] === null) continue;
    // 카드 전표에는 진료 시작일이 아니라 결제일(= 종료일)만 찍힌다
    if (m.docType === "card_slip" && k === "periodStart") continue;
    t.ids[1]++;
    if (norm(p.fields[k]?.value ?? null) === norm(truth[k])) t.ids[0]++;
  }
  const a = assessDoc(p);
  t.n++;
  if (p.docType === m.docType) t.cls++;
  t.status[a.status] = (t.status[a.status] ?? 0) + 1;
  t.ms += p.ms;
  if (a.status === "ok" && moneyWrong) t.wrongOk.push(tag);
}

/** 서류를 두 장씩 나란히 읽는다 (워커 2개) */
async function evaluate(models: DocModel[], level: 0 | 1 | 2 | 3): Promise<{ total: Tally; byType: Record<string, Tally>; parsed: ParsedDoc[] }> {
  const total = newTally();
  const byType: Record<string, Tally> = {};
  const parsed: ParsedDoc[] = new Array(models.length);
  let next = 0;
  const run = async () => {
    while (next < models.length) {
      const i = next++;
      const m = models[i];
      const png = renderDoc(m);
      const p = await readDocument(level === 0 ? png : await simulatePhoto(png, level, i + 1));
      parsed[i] = p;
      const tag = `${m.docType}#${i}@L${level}`;
      grade(m, p, total, tag);
      grade(m, p, (byType[m.docType] ??= newTally()), tag);
    }
  };
  await Promise.all([run(), run()]);
  return { total, byType, parsed };
}

function report(level: number, r: { total: Tally; byType: Record<string, Tally> }): void {
  const row = (name: string, t: Tally) =>
    `  ${name.padEnd(18)} n=${String(t.n).padStart(2)} 분류 ${t.cls}/${t.n}  금액 ${pct(t.money).toFixed(1)}% (${t.money[0]}/${t.money[1]})  식별 ${pct(t.ids).toFixed(1)}% (${t.ids[0]}/${t.ids[1]})  판정 ${JSON.stringify(t.status)}  ${(t.ms / t.n).toFixed(0)}ms/장`;
  const lines = [`[OCR 평가] 단계 ${level}`, ...Object.keys(r.byType).sort().map((k) => row(k, r.byType[k])), row("전체", r.total)];
  console.log(lines.join("\n"));
}

const ALL = fixtureSet();
/** 열화 단계용 표본: 서류 종류·서식 판·글꼴이 고루 들어가게 고른 11장 */
const SAMPLE = [0, 2, 5, 7, 9, 12, 14, 15, 19, 22, 24].map((i) => ALL[i]);
const SMALL = [0, 2, 5, 9, 12, 14, 19, 24].map((i) => ALL[i]);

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

describe("readDocument — 휴대전화 사진", () => {
  it("1단계(잘 찍은 사진): 금액 ≥ 90%, 오인식 수용 0장", async () => {
    const r = await evaluate(SAMPLE, 1);
    report(1, r);
    expect(r.total.cls, "분류").toBeGreaterThanOrEqual(SAMPLE.length - 1);
    expect(pct(r.total.money)).toBeGreaterThanOrEqual(90);
    expect(r.total.wrongOk).toEqual([]);
    // 기울기를 바로잡았다 (1단계는 1~3도)
    for (const p of r.parsed) expect(Math.abs(p.angle)).toBeGreaterThanOrEqual(0.8);
  }, 180_000);

  it("2단계(흔한 사진): 금액 ≥ 75%, 오인식 수용 0장", async () => {
    const r = await evaluate(SAMPLE, 2);
    report(2, r);
    expect(pct(r.total.money)).toBeGreaterThanOrEqual(75);
    expect(r.total.wrongOk).toEqual([]);
  }, 180_000);

  it("3단계(어두운 곳에서 급히 찍은 사진): 오인식 수용 0장", async () => {
    const r = await evaluate(SMALL, 3);
    report(3, r);
    expect(r.total.wrongOk).toEqual([]);
    // 기준은 두지 않지만 무너지지는 않아야 한다
    expect(pct(r.total.money)).toBeGreaterThanOrEqual(50);
  }, 180_000);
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

describe("인식 워커", () => {
  it("여러 장이 한꺼번에 들어와도 같은 결과를 내고, 끈 뒤에는 다시 만들어 읽는다", async () => {
    const png = renderDoc(fixtureDoc("pharmacy_receipt", { seed: 12, font: "gothic", stamp: true, dense: false }));
    const [a, b, c] = await Promise.all([readDocument(png), readDocument(png), readDocument(png)]);
    const values = (p: ParsedDoc) => JSON.stringify(Object.entries(p.fields).map(([k, f]) => [k, f?.value]).sort());
    expect(values(b)).toBe(values(a));
    expect(values(c)).toBe(values(a));
    expect(workerCount()).toBeGreaterThanOrEqual(1);
    expect(workerCount()).toBeLessThanOrEqual(4);

    await terminateOcr();
    expect(workerCount()).toBe(0);
    const again = await readDocument(png);
    expect(values(again)).toBe(values(a));
    expect(workerCount()).toBeGreaterThanOrEqual(1);
    expect(again.ms).toBeGreaterThan(0);
    expect(again.lines.length).toBeGreaterThan(10);
    expect(again.width).toBeGreaterThan(1000);
  }, 120_000);

  it("워커가 죽어 응답하지 않으면 새 워커에서 다시 읽는다", async () => {
    const png = renderDoc(fixtureDoc("card_slip", { seed: 27, kind: "outpatient", font: "gothic" }));
    const before = await readDocument(png);
    // 죽은 워커 흉내: 답도 오류도 주지 않고 멈춰 있다 (실제로 죽은 워커가 이렇게 굴었다)
    const state = (globalThis as unknown as { __claimIeumOcrV3: { slots: Record<string, { worker: Promise<unknown> }[]> } }).__claimIeumOcrV3;
    const slot = state.slots["kor+eng"][0];
    const real = (await slot.worker) as { terminate: () => Promise<unknown> };
    slot.worker = Promise.resolve({ recognize: () => new Promise(() => {}), setParameters: async () => {}, terminate: () => real.terminate() });
    process.env.OCR_JOB_TIMEOUT_MS = "800";
    try {
      const after = await readDocument(png);
      expect(after.fields.patientTotal?.value).toBe(before.fields.patientTotal?.value);
      expect(after.fields.hospitalName?.value).toBe(before.fields.hospitalName?.value);
      expect(after.docType).toBe("card_slip");
      // 죽은 워커는 버려지고 산 워커만 남는다
      expect(state.slots["kor+eng"].includes(slot)).toBe(false);
    } finally {
      delete process.env.OCR_JOB_TIMEOUT_MS;
    }
  }, 60_000);
});
