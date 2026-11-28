/**
 * 서류 글꼴 — 파일 위치와 글자 너비 재기.
 *
 * resvg 는 글자를 그려 주기만 하고 "이 글이 칸에 들어가는가"는 알려 주지 않는다.
 * 그래서 TTF 의 cmap(글자→글리프)·hmtx(글리프 너비) 표를 직접 읽어 글 너비를 계산한다.
 * 이 너비로 칸을 넘치는 글을 줄이거나 줄바꿈하고, 글꼴에 없는 글자(□ 로 찍힐 글자)를 미리 잡아낸다.
 */
import fs from "node:fs";
import path from "node:path";

export type FontKey = "gothic" | "myeongjo";

interface FontSpec {
  /** SVG font-family 에 쓰는 이름 (TTF name 표의 family 와 같아야 resvg 가 찾는다) */
  family: string;
  regular: string;
  bold: string;
}

/** gothic 은 Pretendard, myeongjo 는 나눔명조. 둘 다 OFL 이고 assets/fonts/README.md 에 출처를 적었다 */
const SPECS: Record<FontKey, FontSpec> = {
  gothic: { family: "Pretendard", regular: "Pretendard-Regular.ttf", bold: "Pretendard-Bold.ttf" },
  myeongjo: { family: "NanumMyeongjo", regular: "NanumMyeongjo-Regular.ttf", bold: "NanumMyeongjo-Bold.ttf" },
};

/** 글꼴 폴더. Next 서버와 vitest 모두 프로젝트 루트에서 돌기 때문에 cwd 기준으로 찾는다 (v2 와 같은 방식) */
export function fontDir(): string {
  return process.env.DOC_FONT_DIR ?? path.join(process.cwd(), "assets", "fonts");
}

export function fontFamily(key: FontKey): string {
  return SPECS[key].family;
}

/** 이 글꼴의 보통·굵게 파일 */
function ownFiles(key: FontKey): [string, string] {
  const dir = fontDir();
  return [path.join(dir, SPECS[key].regular), path.join(dir, SPECS[key].bold)];
}

/**
 * resvg 에 넘길 글꼴 파일. 장당 렌더가 느려지지 않게 그 서류가 쓰는 글꼴만 넘긴다.
 * 나눔명조에는 원문자(①②…)가 없어서, 명조 서류에는 Pretendard 를 대신 쓸 글꼴로 함께 넘긴다
 * (resvg 는 없는 글자를 함께 읽은 다른 글꼴에서 찾아 그린다).
 */
export function fontFiles(key: FontKey): string[] {
  return key === "gothic" ? ownFiles("gothic") : [...ownFiles(key), ...ownFiles("gothic")];
}

interface Metrics {
  unitsPerEm: number;
  /** 유니코드(BMP) → 글리프 번호. 없는 글자는 0 */
  glyphOf: Uint16Array;
  advance: Uint16Array;
}

const cache = new Map<string, Metrics>();

/** TTF 에서 글자 너비 계산에 필요한 표만 읽는다 (head·hhea·hmtx·cmap format 4) */
function loadMetrics(file: string): Metrics {
  const hit = cache.get(file);
  if (hit) return hit;
  if (!fs.existsSync(file)) throw new Error(`서류 글꼴 파일이 없습니다: ${file}`);
  const b = fs.readFileSync(file);
  const tables = new Map<string, number>();
  const count = b.readUInt16BE(4);
  for (let i = 0; i < count; i++) {
    const o = 12 + i * 16;
    tables.set(b.toString("latin1", o, o + 4), b.readUInt32BE(o + 8));
  }
  const need = (tag: string) => {
    const off = tables.get(tag);
    if (off === undefined) throw new Error(`글꼴에 ${tag} 표가 없습니다: ${file}`);
    return off;
  };
  const unitsPerEm = b.readUInt16BE(need("head") + 18);
  const hMetrics = b.readUInt16BE(need("hhea") + 34);
  const hmtx = need("hmtx");
  const advance = new Uint16Array(65536);
  const widthOfGlyph = (gid: number) => b.readUInt16BE(hmtx + Math.min(gid, hMetrics - 1) * 4);

  // cmap: 유니코드 BMP 용 format 4 하위 표를 찾는다 (한글·숫자·기호는 모두 BMP 안에 있다)
  const cmap = need("cmap");
  const subCount = b.readUInt16BE(cmap + 2);
  let sub = -1;
  for (let i = 0; i < subCount; i++) {
    const off = cmap + b.readUInt32BE(cmap + 8 + i * 8);
    if (b.readUInt16BE(off) === 4) { sub = off; break; }
  }
  if (sub < 0) throw new Error(`글꼴에 cmap format 4 표가 없습니다: ${file}`);
  const segX2 = b.readUInt16BE(sub + 6);
  const endAt = sub + 14;
  const startAt = endAt + segX2 + 2;
  const deltaAt = startAt + segX2;
  const rangeAt = deltaAt + segX2;
  const glyphOf = new Uint16Array(65536);
  for (let s = 0; s < segX2; s += 2) {
    const end = b.readUInt16BE(endAt + s);
    const start = b.readUInt16BE(startAt + s);
    const delta = b.readUInt16BE(deltaAt + s);
    const range = b.readUInt16BE(rangeAt + s);
    for (let c = start; c <= end && c < 0xffff; c++) {
      let gid: number;
      if (range === 0) gid = (c + delta) & 0xffff;
      else {
        const at = rangeAt + s + range + (c - start) * 2;
        gid = b.readUInt16BE(at);
        if (gid !== 0) gid = (gid + delta) & 0xffff;
      }
      glyphOf[c] = gid;
      if (gid !== 0) advance[c] = widthOfGlyph(gid);
    }
  }
  const m: Metrics = { unitsPerEm, glyphOf, advance };
  cache.set(file, m);
  return m;
}

function metrics(key: FontKey, bold: boolean): Metrics {
  const [regular, boldFile] = ownFiles(key);
  return loadMetrics(bold ? boldFile : regular);
}

/** 이 글꼴이 직접 가진 글자인가 (없으면 대신 쓸 글꼴로 그린다) */
export function hasGlyph(ch: string, key: FontKey): boolean {
  const c = ch.codePointAt(0)!;
  return c <= 0xffff && metrics(key, false).glyphOf[c] !== 0;
}

/** 글꼴에 없는 글자를 대신 그릴 글꼴 */
export const FALLBACK: FontKey = "gothic";

/** 글 너비(SVG 단위). 커닝은 치지 않는다 — 숫자·한글에는 영향이 거의 없다 */
export function textWidth(text: string, size: number, key: FontKey, bold = false): number {
  const m = metrics(key, bold);
  const fb = key === "gothic" ? m : metrics("gothic", bold);
  let em = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (m.glyphOf[c] !== 0) em += m.advance[c] / m.unitsPerEm;
    else if (fb.glyphOf[c] !== 0) em += fb.advance[c] / fb.unitsPerEm;
    // 어느 글꼴에도 없는 글자는 넉넉하게 전각으로 잡는다 (missingGlyphs 검사에서 걸러진다)
    else em += 1;
  }
  return em * size;
}

/** 이 글꼴(보통·굵게 어느 쪽이든)에도, 대신 쓸 글꼴에도 없어 □ 로 찍힐 글자들 */
export function missingGlyphs(text: string, key: FontKey): string[] {
  const out = new Set<string>();
  for (const bold of [false, true]) {
    const m = metrics(key, bold);
    const fb = metrics("gothic", bold);
    for (const ch of text) {
      const c = ch.codePointAt(0)!;
      if (c === 0x20 || c === 0x0a) continue;
      if (c > 0xffff || (m.glyphOf[c] === 0 && fb.glyphOf[c] === 0)) out.add(ch);
    }
  }
  return [...out];
}
