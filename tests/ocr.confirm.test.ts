/**
 * confirm() 의 판정 규칙 — '두 번 읽어 같을 때만 믿는다'. 칸 다시 읽기(rereadCell)를 흉내 내어 글자 인식 없이 확인한다.
 * (fidelity-4: 두 번 읽은 값이 다른데 다수결로 70~78 을 주어 통과시키던 것)
 */
import { describe, expect, it, vi } from "vitest";
import type { OcrLine } from "@/lib/types";

const queue: string[][] = [];
vi.mock("@/lib/ocr/read", () => ({
  SCALE_FIRST: 1.5, SCALE_AGAIN: 1, SCALE_THIRD: 1.25,
  rereadCell: async () => {
    const texts = queue.shift() ?? [];
    // "값@확신도" 로 단어 확신도를 정할 수 있다 (없으면 90)
    const lines: OcrLine[] = texts.map((raw) => {
      const [t, c] = raw.split("@");
      const confidence = c ? Number(c) : 90;
      return { text: t, confidence, bbox: { x0: 0, y0: 0, x1: 10, y1: 10 }, words: [{ text: t, confidence, bbox: { x0: 0, y0: 0, x1: 10, y1: 10 } }] };
    });
    return { lines, text: texts.join("\n"), confidence: 90 };
  },
}));

const { confirm, CROSS_AGREED } = await import("@/lib/ocr/fields");
const { MIN_FIELD_CONFIDENCE } = await import("@/lib/ocr");
const { parseKcd, parseReceiptNo } = await import("@/lib/ocr/normalize");

const cell = { box: { x0: 0, y0: 0, x1: 10, y1: 10 }, ink: { x0: 0, y0: 0, x1: 10, y1: 10 }, bounded: true, bands: [], id: 0, lines: [], text: "", unread: false };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ctx = { layout: { cells: [], charH: 20, width: 100, height: 100, hLines: [], vLines: [] }, clean: { data: new Uint8Array(1), width: 1, height: 1 }, charH: 20 } as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const found = (value: string) => ({ value, confidence: 92, bbox: null, raw: value, cell: cell as any, where: "next" as const, labelScore: 1 });

describe("confirm: 두 번 같을 때만 문턱 이상", () => {
  it("두 번째 읽기가 같으면 믿는다", async () => {
    queue.push(["202601-73752"]);
    const c = await confirm(ctx, found("202601-73752"), parseReceiptNo);
    expect(c.confidence).toBeGreaterThanOrEqual(MIN_FIELD_CONFIDENCE);
  });

  it("두 번째가 다르고 세 번째가 처음과 같아도(2 대 1) 문턱 아래 — 사람이 본다", async () => {
    queue.push(["202601-73758"], ["202601-73752"]);
    const c = await confirm(ctx, found("202601-73752"), parseReceiptNo);
    expect(c.value).toBe("202601-73752");
    expect(c.confidence).toBeLessThan(MIN_FIELD_CONFIDENCE);
  });

  it("두 번째·세 번째가 서로 같고 처음과 다르면 그 값을 고르되 문턱 아래", async () => {
    queue.push(["202601-73758"], ["202601-73758"]);
    const c = await confirm(ctx, found("202601-73752"), parseReceiptNo);
    expect(c.value).toBe("202601-73758");
    expect(c.alt).toBe("202601-73752");
    expect(c.confidence).toBeLessThan(MIN_FIELD_CONFIDENCE);
  });

  it("두 번째 읽기가 값을 내지 못했고(다른 값이 아니다) 세 번째가 처음과 같으면 두 번 같게 읽힌 것", async () => {
    queue.push([], ["202601-73752"]);
    const c = await confirm(ctx, found("202601-73752"), parseReceiptNo);
    expect(c.confidence).toBeGreaterThanOrEqual(MIN_FIELD_CONFIDENCE);
  });

  it("다시 읽은 두 번이 모두 비면 2배로 한 번 더 읽어, 처음과 같으면 두 번 같게 읽힌 것 (R2-4)", async () => {
    queue.push([], [], ["202601-73752"]);
    const c = await confirm(ctx, found("202601-73752"), parseReceiptNo);
    expect(c.confidence).toBeGreaterThanOrEqual(MIN_FIELD_CONFIDENCE);
  });

  it("2배에서 다른 값이 나오면 엇갈린 것 — 문턱 아래", async () => {
    queue.push([], [], ["202601-73758"]);
    const c = await confirm(ctx, found("202601-73752"), parseReceiptNo);
    expect(c.confidence).toBeLessThan(MIN_FIELD_CONFIDENCE);
  });

  it("다시 읽어도 값이 안 나오면 확인하지 못한 것 — 문턱 아래", async () => {
    queue.push([], []);
    const c = await confirm(ctx, found("202601-73752"), parseReceiptNo);
    expect(c.confidence).toBeLessThan(MIN_FIELD_CONFIDENCE);
  });
});

describe("confirm: 다른 모델(eng)로 같은 값이 나오면 두 모델이 맞춘 것 (R2-4)", () => {
  // 질병분류기호처럼 opts.cross 를 쓰는 칸. Tesseract 는 맞게 읽고도 단어 확신도를 16~52 로 내는 일이 있었다(K3 의 S72.00)
  const kcd = (value: string, confidence: number) => ({ ...found(value), confidence });

  it("두 번 같게 읽히고 eng 모델도 같은 값을 내면, 단어 확신도가 낮아도 CROSS_AGREED 이상", async () => {
    queue.push(["S72.00@16"], ["S72.00@52"]);
    const c = await confirm(ctx, kcd("S72.00", 52), parseKcd, undefined, { cross: "eng", needCross: true });
    expect(c.value).toBe("S72.00");
    expect(c.confidence).toBeGreaterThanOrEqual(CROSS_AGREED);
    expect(c.confidence).toBeGreaterThanOrEqual(MIN_FIELD_CONFIDENCE);
  });

  it("eng 모델이 다른 값을 내면 문턱 아래", async () => {
    queue.push(["J00"], ["I00"]);
    const c = await confirm(ctx, kcd("J00", 92), parseKcd, undefined, { cross: "eng", needCross: true });
    expect(c.confidence).toBeLessThan(MIN_FIELD_CONFIDENCE);
    expect(c.alt).toBe("I00");
  });

  it("eng 모델이 1.5배에서 아무 값도 못 내면 2배로 한 번 더 읽는다 — 그래도 없으면(needCross) 문턱 아래", async () => {
    queue.push(["J20.9"], [], []);
    const c = await confirm(ctx, kcd("J20.9", 86), parseKcd, undefined, { cross: "eng", needCross: true });
    expect(c.confidence).toBeLessThan(MIN_FIELD_CONFIDENCE);
  });

  it("2배에서 같은 값이 나오면 두 모델이 맞춘 것", async () => {
    queue.push(["J20.9"], [], ["J20.9"]);
    const c = await confirm(ctx, kcd("J20.9", 86), parseKcd, undefined, { cross: "eng", needCross: true });
    expect(c.confidence).toBeGreaterThanOrEqual(CROSS_AGREED);
  });

  it("같은 모델로 다시 읽은 두 번이 모두 값을 못 내면 unread 로 알린다(부른 쪽이 다른 모델로 확인해 볼 수 있게) — 확신도는 문턱 아래", async () => {
    queue.push([], []);
    const c = await confirm(ctx, kcd("M17.0", 72), parseKcd, undefined, { cross: "eng", needCross: true });
    expect(c.unread).toBe(true);
    expect(c.confidence).toBeLessThan(MIN_FIELD_CONFIDENCE);
  });
});
