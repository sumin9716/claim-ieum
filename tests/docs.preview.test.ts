/**
 * 눈으로 확인할 미리보기 만들기 — 평소에는 건너뛴다.
 * DOCS_PREVIEW_DIR=/어떤/폴더 npx vitest run tests/docs.preview.test.ts
 * 표본 묶음(fixtureSet)의 PNG 와, 사진 열화 단계별 JPEG 를 그 폴더에 쓴다.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderDoc, simulatePhoto } from "@/lib/docs";
import { fixtureSet } from "@/lib/docs/fixtures";

const dir = process.env.DOCS_PREVIEW_DIR;

describe.skipIf(!dir)("서류 미리보기", () => {
  it("표본 묶음을 PNG 로 저장한다", () => {
    fs.mkdirSync(dir!, { recursive: true });
    const only = process.env.DOCS_PREVIEW_ONLY;
    fixtureSet().forEach((m, i) => {
      const name = `${String(i + 1).padStart(2, "0")}_${m.docType}${m.formVersion ? `_${m.formVersion}` : ""}_${m.visit.kind}_${m.style.font}${m.style.dense ? "_dense" : ""}`;
      if (only && !name.includes(only)) return;
      fs.writeFileSync(path.join(dir!, `${name}.png`), renderDoc(m));
    });
    expect(fs.readdirSync(dir!).length).toBeGreaterThan(0);
  });

  it.skipIf(!!process.env.DOCS_PREVIEW_ONLY)("사진 열화 단계별 JPEG 를 저장한다", async () => {
    const set = fixtureSet();
    const picks = [set[0], set[8], set[16]];
    for (const [n, m] of picks.entries()) {
      const png = renderDoc(m);
      for (const level of [0, 1, 2, 3] as const) {
        fs.writeFileSync(path.join(dir!, `photo_${m.docType}_L${level}.jpg`), await simulatePhoto(png, level, 7 + n));
      }
    }
  });
});
