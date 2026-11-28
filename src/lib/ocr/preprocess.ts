/**
 * 전처리 — 휴대전화로 찍은 사진을 글자 인식이 읽기 좋은 모양으로 바꾼다.
 *
 * 순서(이 프로젝트의 OCR 실측에서 가장 좋았던 조합):
 *   EXIF 방향 → 빨강 채널 회색조(붉은 직인이 사라진다) → 기울기 추정(투영 프로파일)·보정 → 종이 영역 자르기
 *   → 글자 크기에 맞춰 확대/축소 → 블록 최대값 배경으로 조명 평탄화 → 긴 괘선 지우기(좌표는 칸 경계로 남긴다)
 *
 * 쓰지 않는 것(실측에서 해로웠다): 단순 2배 확대, sharpen, 고정 threshold, 큰 블러 배경 평탄화, Tesseract 의 rotateAuto.
 * 깨끗한 원본 이미지는 기울기 0·자르기 없음·배율 1 로 지나가 화소가 거의 그대로 남는다.
 */
import sharp, { type Sharp } from "sharp";

export interface Gray { data: Uint8Array; width: number; height: number }

/** 괘선 한 줄. 가로선이면 at = y, a~b = x 범위. 세로선이면 at = x, a~b = y 범위 */
export interface Seg { at: number; a: number; b: number }

export interface Prepared {
  /** 조명을 평탄화한 회색조 (괘선 포함) */
  flat: Gray;
  /** 괘선을 지운 회색조 — 글자 인식에 넣는 그림 */
  clean: Gray;
  width: number;
  height: number;
  /** 바로잡은 기울기(도). 양수면 원본이 시계 방향으로 기울어 있었다 */
  angle: number;
  hLines: Seg[];
  vLines: Seg[];
  /** 확대/축소하기 전 종이 영역의 너비(px) — 해상도가 모자란 사진을 가려내는 데 쓴다 */
  paperWidth: number;
  /** 종이 영역에 곱한 배율 */
  scale: number;
  /** 배율을 정할 때 잰 글자 높이(px, 확대 전). 재지 못했으면 0 */
  textHeight: number;
}

/** 한 변이 이보다 긴 사진은 먼저 줄인다 (1,200만 화소 사진을 그대로 돌리면 화소 루프가 느리다) */
const MAX_SIDE = 3200;
/**
 * 글자 인식에 넣을 때의 본문 숫자 높이(px). 이 프로젝트의 서류 서식은 2배 렌더에서 본문 글자가 24~26px,
 * 숫자 높이가 18~19px 이고 Tesseract 가 가장 잘 읽는 크기도 이 근처다.
 */
const TEXT_H_TARGET = 20;
/** 배율을 건드리지 않는 범위. 조금 크거나 작은 글자는 다시 그리지 않는 편이 낫다(보간으로 획이 흐려진다) */
const SCALE_KEEP: [number, number] = [0.8, 1.15];
const SCALE_LIMIT: [number, number] = [0.5, 3];
const MAX_WIDTH = 2800;

const rawOf = (g: Gray) => sharp(g.data, { raw: { width: g.width, height: g.height, channels: 1 } });

async function grayOf(s: Sharp): Promise<Gray> {
  // 1채널 입력에 blur·resize 를 걸면 3채널로 늘어날 때가 있어 마지막에 다시 1채널로 맞춘다
  const { data, info } = await s.toColourspace("b-w").raw().toBuffer({ resolveWithObject: true });
  if (info.channels === 1) return { data: new Uint8Array(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
  const out = new Uint8Array(info.width * info.height);
  for (let i = 0; i < out.length; i++) out[i] = data[i * info.channels];
  return { data: out, width: info.width, height: info.height };
}

export interface Loaded {
  gray: Gray;
  /** 화소의 채도(0~255). 흑백 이미지면 null. 나무 책상 같은 색 있는 배경과 종이를 가르는 데 쓴다 */
  sat: Gray | null;
}

/**
 * 이미지 파일 → 회색조와 채도.
 * 회색조는 빨강 채널을 쓴다: 검은 글자는 그대로이고 붉은 직인은 종이색에 가까워져 사라진다.
 */
export async function loadImage(image: Buffer): Promise<Loaded> {
  try {
    let s = sharp(image, { failOn: "none" }).rotate().flatten({ background: "#ffffff" });
    const meta = await sharp(image, { failOn: "none" }).metadata();
    if (!meta.width || !meta.height) throw new Error("크기를 알 수 없음");
    if (Math.max(meta.width, meta.height) > MAX_SIDE) s = s.resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside" });
    const { data, info } = await s.toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const n = info.width * info.height, C = info.channels;
    const out = new Uint8Array(n);
    if (C < 3) {
      for (let i = 0; i < n; i++) out[i] = data[i * C];
      return { gray: { data: out, width: info.width, height: info.height }, sat: null };
    }
    const sat = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const r = data[i * C], g = data[i * C + 1], b = data[i * C + 2];
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b, mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      // 어두운 화소는 색 잡음이 조금만 있어도 채도가 커지므로 분모에 아래 한계를 둔다
      sat[i] = ((mx - mn) * 255) / (mx > 64 ? mx : 64);
      // 뚜렷하게 붉은 화소(직인)는 종이색으로 민다. JPEG 은 색을 반 해상도로 저장해 빨강 채널만으로는 직인 테두리가 남는다
      out[i] = r - (g + b) / 2 > 0.3 * r + 15 ? 255 : r;
    }
    return { gray: { data: out, width: info.width, height: info.height }, sat: { data: sat, width: info.width, height: info.height } };
  } catch (e) {
    throw new Error(`이미지를 열 수 없습니다: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export async function loadGray(image: Buffer): Promise<Gray> {
  return (await loadImage(image)).gray;
}

/**
 * 투영 프로파일로 기울기(도)를 잰다. 반환값만큼 sharp.rotate(-각도) 하면 글줄이 수평이 된다.
 * 주변보다 어두운 화소(글자·괘선)만 뽑아 각도마다 행 히스토그램을 만들고, 인접 행의 차이 제곱합이 가장 큰 각도를 고른다
 * (글줄이 수평일 때 행 히스토그램이 가장 뾰족하다). 실측 오차: 평균 0.02도, 최대 0.1도.
 */
export async function estimateSkew(gray: Gray, maxDeg = 15): Promise<number> {
  const small = await grayOf(rawOf(gray).resize({ width: 600, withoutEnlargement: true }));
  const bg = await grayOf(rawOf(small).blur(12));
  const W = small.width, H = small.height;
  const xs: number[] = [], ys: number[] = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (small.data[i] < bg.data[i] * 0.82 - 6) { xs.push(x - W / 2); ys.push(y - H / 2); }
    }
  }
  const n = xs.length;
  if (n < 50) return 0;
  const R = Math.ceil(Math.hypot(W, H) / 2) + 2;
  const hist = new Float64Array(2 * R + 1);
  const scoreAt = (deg: number) => {
    const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
    hist.fill(0);
    for (let i = 0; i < n; i++) hist[Math.round(ys[i] * c - xs[i] * s) + R]++;
    let sc = 0;
    for (let i = 1; i < hist.length; i++) { const d = hist[i] - hist[i - 1]; sc += d * d; }
    return sc;
  };
  let best = 0, bs = -1;
  for (let d = -maxDeg; d <= maxDeg + 1e-9; d += 0.5) { const sc = scoreAt(d); if (sc > bs) { bs = sc; best = d; } }
  const c0 = best;
  for (let d = c0 - 0.4; d <= c0 + 0.4 + 1e-9; d += 0.1) { const sc = scoreAt(d); if (sc > bs) { bs = sc; best = d; } }
  // 깨끗한 원본(0도)이 미세한 점수 차이로 ±0.1 도로 읽혀 쓸데없이 돌려지지 않게, 0도가 사실상 같은 점수면 0 으로 둔다
  if (Math.abs(best) <= 0.2 && scoreAt(0) >= bs * 0.97) return 0;
  return Math.round(best * 10) / 10;
}

function otsu(d: Uint8Array): { th: number; lowMean: number; highMean: number; lowShare: number } {
  const hist = new Array<number>(256).fill(0);
  for (let i = 0; i < d.length; i++) hist[d[i]]++;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, max = -1, th = 128, lowMean = 0, highMean = 255, lowShare = 0;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = d.length - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) ** 2;
    if (v > max) { max = v; th = i; lowMean = mB; highMean = mF; lowShare = wB / d.length; }
  }
  return { th, lowMean, highMean, lowShare };
}

/**
 * 종이와 색 있는 배경을 가르는 채도 문턱. 채도가 두 무리로 뚜렷이 갈릴 때만 값을 준다
 * (종이 ≈ 0~15, 나무 책상 ≈ 90~130). 배경에 색이 없으면 null — 그때는 밝기로 가른다.
 * 기울기를 바로잡기 전의 그림에서 잰다(돌린 뒤의 귀퉁이 채움이 통계를 흐리지 않게).
 */
export async function saturationSplit(sat: Gray): Promise<number | null> {
  const ss = await grayOf(rawOf(sat).resize({ width: 300 }).blur(2));
  const o = otsu(ss.data);
  return o.highMean - o.lowMean > 40 && o.lowShare > 0.1 && o.lowShare < 0.995 ? o.th : null;
}

/**
 * 종이의 범위. 책상 배경을 잘라 낸다. 찾지 못하면 전체를 돌려준다.
 * 색 있는 배경(나무 책상)은 채도로 가른다 — 그림자 속의 종이는 밝은 책상보다 어두울 수 있어 밝기만으로는 틀린다.
 * 배경에 색이 없으면(흑백 사진, 회색 책상) 밝기(Otsu)로 가른다.
 * 기준은 '종이 화소가 가장 많은 행(열)의 절반': 종이가 사진의 절반보다 좁아도(가로로 긴 서류를 멀리서 찍은 사진) 잡힌다.
 */
export async function paperBox(
  gray: Gray, sat: Gray | null, satTh: number | null,
): Promise<{ left: number; top: number; width: number; height: number }> {
  const full = { left: 0, top: 0, width: gray.width, height: gray.height };
  const small = await grayOf(rawOf(gray).resize({ width: 300 }).blur(2));
  const W = small.width, H = small.height;
  const paper = new Uint8Array(W * H);
  let decided = false;
  if (sat && satTh !== null) {
    const ss = await grayOf(rawOf(sat).resize({ width: 300 }).blur(2));
    if (ss.width === W && ss.height === H) {
      for (let i = 0; i < paper.length; i++) paper[i] = ss.data[i] <= satTh ? 1 : 0;
      decided = true;
    }
  }
  if (!decided) {
    const o = otsu(small.data);
    for (let i = 0; i < paper.length; i++) paper[i] = small.data[i] > o.th ? 1 : 0;
  }
  const rows = new Array<number>(H).fill(0), cols = new Array<number>(W).fill(0);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (paper[y * W + x]) { rows[y]++; cols[x]++; }
  const span = (a: number[], lim: number): [number, number] => {
    let lo = 0, hi = a.length - 1;
    while (lo < hi && a[lo] < lim) lo++;
    while (hi > lo && a[hi] < lim) hi--;
    return [lo, hi];
  };
  const [y0, y1] = span(rows, Math.max(...rows) * 0.5), [x0, x1] = span(cols, Math.max(...cols) * 0.5);
  if (x0 === 0 && y0 === 0 && x1 === W - 1 && y1 === H - 1) return full;
  const k = gray.width / W;
  // 가장자리에 책상이 한두 화소 남지 않게 조금 안쪽으로 자른다
  const inset = Math.ceil(k);
  const left = Math.min(gray.width - 1, Math.max(0, Math.round(x0 * k) + (x0 > 0 ? inset : 0)));
  const top = Math.min(gray.height - 1, Math.max(0, Math.round(y0 * k) + (y0 > 0 ? inset : 0)));
  const right = Math.min(gray.width, Math.round((x1 + 1) * k) - (x1 < W - 1 ? inset : 0));
  const bottom = Math.min(gray.height, Math.round((y1 + 1) * k) - (y1 < H - 1 ? inset : 0));
  const box = { left, top, width: right - left, height: bottom - top };
  if (box.width < gray.width * 0.3 || box.height < gray.height * 0.3) return full;
  return box;
}

/**
 * 조명 평탄화. 24px 블록의 최대값(= 글자를 뺀 종이 밝기)으로 배경을 추정해 나눈 뒤, 배경 대비 0.45~0.86 을 0~255 로 편다.
 * 큰 블러로 배경을 추정하는 방식은 글줄이 배경 추정을 오염시켜 느리고 부정확했다.
 */
export async function flatten(gray: Gray, preBlur: number): Promise<Gray> {
  const src = preBlur > 0 ? await grayOf(rawOf(gray).blur(preBlur)) : gray;
  const W = src.width, H = src.height, d = src.data;
  const B = 24, bw = Math.ceil(W / B), bh = Math.ceil(H / B);
  const mx = new Uint8Array(bw * bh);
  for (let y = 0; y < H; y++) {
    const row = ((y / B) | 0) * bw;
    for (let x = 0; x < W; x++) {
      const k = row + ((x / B) | 0), v = d[y * W + x];
      if (v > mx[k]) mx[k] = v;
    }
  }
  const bg = await grayOf(
    sharp(mx, { raw: { width: bw, height: bh, channels: 1 } }).median(3).blur(1.2).resize({ width: W, height: H, fit: "fill", kernel: "cubic" }),
  );
  const out = new Uint8Array(W * H);
  const lo = 0.45, k = 255 / (0.86 - lo);
  for (let i = 0; i < out.length; i++) {
    const v = (d[i] / Math.max(bg.data[i], 1) - lo) * k;
    out[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return { data: out, width: W, height: H };
}

/**
 * 사진의 잡음 세기(밝은 종이 부분에서 이웃 화소와의 차이의 중앙값). 깨끗한 렌더 이미지는 0 에 가깝다.
 * 잡음이 없는 그림에는 평탄화 전 흐림을 걸지 않으려고 잰다.
 */
export function noiseOf(gray: Gray): number {
  const { data: d, width: W, height: H } = gray;
  const hist = new Uint32Array(256);
  let n = 0;
  const step = Math.max(1, Math.floor(Math.sqrt((W * H) / 200000)));
  for (let y = 1; y < H - 1; y += step) {
    for (let x = 1; x < W - 1; x += step) {
      const i = y * W + x, v = d[i];
      // 글자·괘선 가장자리는 빼고, 밝고 평평한 곳만 본다
      const m = (d[i - 1] + d[i + 1] + d[i - W] + d[i + W]) / 4;
      if (v < 100 || Math.abs(d[i - 1] - d[i + 1]) > 40 || Math.abs(d[i - W] - d[i + W]) > 40) continue;
      hist[Math.min(255, Math.round(Math.abs(v - m)))]++;
      n++;
    }
  }
  if (n < 100) return 0;
  let acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= n / 2) return i; }
  return 0;
}

export interface Blob { x0: number; y0: number; x1: number; y1: number }

/**
 * 어두운 화소의 연결 덩어리(글자 조각)의 범위를 모두 찾는다 (8방향 연결).
 * 행마다 어두운 구간을 찾고, 윗줄 구간과 닿으면 같은 덩어리로 묶는다(union-find).
 */
export function blobsOf(gray: Gray, th = 128): Blob[] {
  const { data: d, width: W, height: H } = gray;
  const parent: number[] = [], top: number[] = [], bottom: number[] = [], left: number[] = [], right: number[] = [];
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  let prev: [number, number, number][] = [];
  for (let y = 0; y < H; y++) {
    const cur: [number, number, number][] = [];
    let x = 0;
    const row = y * W;
    while (x < W) {
      if (d[row + x] >= th) { x++; continue; }
      const s = x;
      while (x < W && d[row + x] < th) x++;
      const e = x - 1;
      let id = -1;
      for (const [ps, pe, pid] of prev) {
        if (ps > e + 1) break;
        if (pe < s - 1) continue;
        const r = find(pid);
        if (id < 0) id = r;
        else if (r !== id) {
          parent[r] = id;
          if (top[r] < top[id]) top[id] = top[r];
          if (left[r] < left[id]) left[id] = left[r];
          if (right[r] > right[id]) right[id] = right[r];
        }
      }
      if (id < 0) { id = parent.length; parent.push(id); top.push(y); bottom.push(y); left.push(s); right.push(e); }
      bottom[id] = y;
      if (s < left[id]) left[id] = s;
      if (e > right[id]) right[id] = e;
      cur.push([s, e, id]);
    }
    prev = cur;
  }
  const out: Blob[] = [];
  for (let i = 0; i < parent.length; i++) {
    if (parent[i] === i) out.push({ x0: left[i], y0: top[i], x1: right[i] + 1, y1: bottom[i] + 1 });
  }
  return out;
}

/**
 * 글자 크기 재기: 글자 조각 높이의 80번째 백분위.
 * 숫자·한글 한 글자는 덩어리 하나의 높이가 곧 글자 높이라서, 위쪽 분위수가 본문 글자 높이에 가깝다.
 * 괘선과 붙은 큰 덩어리, 점·잡음 같은 작은 덩어리는 뺀다. 덩어리가 너무 적으면 0.
 */
export function textHeightOf(gray: Gray, th = 128): number {
  const hs: number[] = [];
  for (const b of blobsOf(gray, th)) {
    const h = b.y1 - b.y0, w = b.x1 - b.x0;
    if (h < 7 || h > 90 || w > h * 2.5 || w < 2) continue;
    hs.push(h);
  }
  if (hs.length < 30) return 0;
  hs.sort((a, b) => a - b);
  return hs[Math.floor(hs.length * 0.8)];
}

interface Run { at: number; a: number; b: number }

/** 잇닿은 구간들을 한 줄의 선으로 묶는다 (선 굵기와 미세한 기울기 때문에 여러 행·열에 걸친다) */
function mergeRuns(runs: Run[]): Seg[] {
  runs.sort((p, q) => p.at - q.at || p.a - q.a);
  const segs: { at0: number; at1: number; a: number; b: number }[] = [];
  let active: number[] = [];
  for (const r of runs) {
    active = active.filter((i) => r.at - segs[i].at1 <= 2);
    let hit = -1;
    for (const i of active) {
      const s = segs[i];
      if (r.a <= s.b + 8 && r.b >= s.a - 8) { hit = i; break; }
    }
    if (hit < 0) { segs.push({ at0: r.at, at1: r.at, a: r.a, b: r.b }); active.push(segs.length - 1); }
    else { const s = segs[hit]; s.at1 = r.at; if (r.a < s.a) s.a = r.a; if (r.b > s.b) s.b = r.b; }
  }
  const out = segs.map((s) => ({ at: (s.at0 + s.at1) / 2, a: s.a, b: s.b }));
  // 한 줄 위에 있는데 짧게 끊긴 선은 잇는다 (직인이 선을 덮었거나 사진에서 선이 흐려진 자리)
  out.sort((p, q) => p.at - q.at || p.a - q.a);
  const joined: Seg[] = [];
  for (const s of out) {
    const hit = joined.find((j) => Math.abs(j.at - s.at) <= 2.5 && s.a - j.b <= BRIDGE && s.a >= j.a);
    if (hit) { if (s.b > hit.b) hit.b = s.b; }
    else joined.push({ ...s });
  }
  return joined;
}

/** 같은 줄 위의 선 조각을 잇는 가장 넓은 틈(px) — 직인 지름쯤 */
const BRIDGE = 60;

/**
 * 긴 가로·세로 괘선을 찾아 지운다. 검은 실선 격자를 그대로 읽히면 표 전체가 사라지기 때문이다(실측).
 * 지운 선의 좌표는 칸(열·행) 경계가 된다.
 *
 * 선으로 보는 조건: 어두운 화소가 길게 이어지고(가로 120px, 세로 100px 이상), 그 굵기가 얇다(7px 이하).
 * 짧은 세로 칸막이(30px 이상)는 양 끝이 가로선에 닿아 있을 때만 선으로 본다 — 제목의 큰 대괄호 '[' 같은 글자를 지우지 않으려는 것.
 */
export function removeLines(flat: Gray): { clean: Gray; hLines: Seg[]; vLines: Seg[] } {
  const { data: d, width: W, height: H } = flat;
  const TH = 150, GAP = 2, MAX_THICK = 7;
  const MIN_H = 120, MIN_V = 100, MIN_V_SHORT = 30;
  const killH = new Uint8Array(W * H), killV = new Uint8Array(W * H);
  const hRuns: Run[] = [], vRuns: Run[] = [];
  const median = (a: number[]) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };

  const thinH = (y: number, x0: number, x1: number) => {
    const t: number[] = [];
    for (let k = 0; k < 11; k++) {
      const x = Math.round(x0 + ((x1 - x0) * (k + 0.5)) / 11);
      if (d[y * W + x] >= TH) continue;
      let up = 0, dn = 0;
      while (up < 12 && y - up - 1 >= 0 && d[(y - up - 1) * W + x] < TH) up++;
      while (dn < 12 && y + dn + 1 < H && d[(y + dn + 1) * W + x] < TH) dn++;
      t.push(up + dn + 1);
    }
    return t.length > 0 && median(t) <= MAX_THICK;
  };
  const thinV = (x: number, y0: number, y1: number) => {
    const t: number[] = [];
    for (let k = 0; k < 11; k++) {
      const y = Math.round(y0 + ((y1 - y0) * (k + 0.5)) / 11);
      if (d[y * W + x] >= TH) continue;
      let l = 0, r = 0;
      while (l < 12 && x - l - 1 >= 0 && d[y * W + x - l - 1] < TH) l++;
      while (r < 12 && x + r + 1 < W && d[y * W + x + r + 1] < TH) r++;
      t.push(l + r + 1);
    }
    return t.length > 0 && median(t) <= MAX_THICK;
  };

  for (let y = 0; y < H; y++) {
    let s = -1, last = -1;
    for (let x = 0; x <= W; x++) {
      const dark = x < W && d[y * W + x] < TH;
      if (dark) { if (s < 0) s = x; last = x; continue; }
      if (s < 0 || (x < W && x - last <= GAP)) continue;
      if (last - s + 1 >= MIN_H && thinH(y, s, last)) {
        for (let k = s; k <= last; k++) killH[y * W + k] = 1;
        hRuns.push({ at: y, a: s, b: last });
      }
      s = -1;
    }
  }
  const touchesH = (x: number, y: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= H) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx;
        if (xx >= 0 && xx < W && killH[yy * W + xx]) return true;
      }
    }
    return false;
  };
  for (let x = 0; x < W; x++) {
    let s = -1, last = -1;
    for (let y = 0; y <= H; y++) {
      const dark = y < H && d[y * W + x] < TH;
      if (dark) { if (s < 0) s = y; last = y; continue; }
      if (s < 0 || (y < H && y - last <= GAP)) continue;
      const len = last - s + 1;
      if ((len >= MIN_V || (len >= MIN_V_SHORT && touchesH(x, s) && touchesH(x, last))) && thinV(x, s, last)) {
        for (let k = s; k <= last; k++) killV[k * W + x] = 1;
        vRuns.push({ at: x, a: s, b: last });
      }
      s = -1;
    }
  }

  // 선과 그 양옆 2px(안티에일리어싱·흐림)을 희게. 아주 어두운 이웃은 선에 닿은 글자일 수 있어 남긴다
  const out = new Uint8Array(d);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!killH[i] && !killV[i]) continue;
      for (let dy = -2; dy <= 2; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          const j = yy * W + xx;
          if (killH[j] || killV[j] || d[j] > 80) out[j] = 255;
        }
      }
    }
  }
  return { clean: { data: out, width: W, height: H }, hLines: mergeRuns(hRuns), vLines: mergeRuns(vRuns) };
}

export async function toPng(g: Gray): Promise<Buffer> {
  return rawOf(g).png({ compressionLevel: 3 }).toBuffer();
}

/**
 * 회색조에서 한 영역을 잘라 PNG 로 (칸 하나만 읽을 때). 가장자리에 흰 여백을 둘러 글자가 테두리에 붙지 않게 한다.
 * scale 을 주면 그만큼 키운다(같은 칸을 다른 크기로 한 번 더 읽어 두 결과를 견줄 때).
 * 돌려주는 left/top 은 잘라 낸 그림의 (0,0) 이 원래 그림의 어디인지(여백 포함), k 는 배율.
 */
export async function cropPng(
  g: Gray, box: { x0: number; y0: number; x1: number; y1: number }, o: { pad?: number; scale?: number } = {},
): Promise<{ png: Buffer; left: number; top: number; k: number } | null> {
  const pad = o.pad ?? 12, k = o.scale ?? 1;
  const left = Math.max(0, Math.floor(box.x0)), top = Math.max(0, Math.floor(box.y0));
  const width = Math.min(g.width, Math.ceil(box.x1)) - left, height = Math.min(g.height, Math.ceil(box.y1)) - top;
  if (width < 3 || height < 3) return null;
  let s = rawOf(g).extract({ left, top, width, height });
  if (k !== 1) {
    // extract 와 resize 를 한 파이프라인에 두면 순서가 뒤바뀔 수 있어 한 번 끊는다
    const cut = await grayOf(s);
    s = rawOf(cut).resize({ width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), fit: "fill", kernel: "cubic" });
  }
  const png = await s
    .extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 255, g: 255, b: 255 } })
    .toColourspace("b-w")
    .png({ compressionLevel: 1 })
    .toBuffer();
  return { png, left: left - pad / k, top: top - pad / k, k };
}

/** 전처리 전체. 읽을 수 없는 파일이면 오류를 던진다 */
export async function preprocess(image: Buffer): Promise<Prepared> {
  const loaded = await loadImage(image);
  let gray = loaded.gray, sat = loaded.sat;

  const satTh = sat ? await saturationSplit(sat) : null;

  // ── 기울기 ──
  let angle = await estimateSkew(gray);
  if (Math.abs(angle) >= 0.15) {
    gray = await grayOf(rawOf(gray).rotate(-angle, { background: "#ffffff" }));
    // 돌리며 생긴 네 귀퉁이는 종이가 아니다 — 채도 그림에서는 '색 있는 배경'으로 채운다
    if (sat) sat = await grayOf(rawOf(sat).rotate(-angle, { background: "#ffffff" }));
  } else angle = 0;

  // ── 종이 영역 ──
  const box = await paperBox(gray, sat, satTh);
  if (box.width !== gray.width || box.height !== gray.height) gray = await grayOf(rawOf(gray).extract(box));
  const paperWidth = gray.width;

  // ── 글자 크기에 맞춘 배율 ──
  // 잡음이 있는 사진은 살짝 흐려 잡음을 누른 뒤 평탄화한다(실측: 흐림 1.0 이 가장 좋았다). 깨끗한 그림은 건드리지 않는다
  const noise = noiseOf(gray);
  const preBlur = noise >= 2 ? 1.0 : 0;
  let flat = await flatten(gray, preBlur);
  const textHeight = textHeightOf(flat);
  let scale = 1;
  if (textHeight > 0) {
    const want = TEXT_H_TARGET / textHeight;
    if (want < SCALE_KEEP[0] || want > SCALE_KEEP[1]) scale = Math.min(SCALE_LIMIT[1], Math.max(SCALE_LIMIT[0], want));
  }
  if (gray.width * scale > MAX_WIDTH) scale = MAX_WIDTH / gray.width;
  if (Math.abs(scale - 1) > 0.02) {
    gray = await grayOf(rawOf(gray).resize({ width: Math.round(gray.width * scale), kernel: "cubic" }));
    flat = await flatten(gray, preBlur);
  } else scale = 1;

  const { clean, hLines, vLines } = removeLines(flat);
  return { flat, clean, width: flat.width, height: flat.height, angle, hLines, vLines, paperWidth, scale, textHeight };
}
