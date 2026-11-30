/**
 * 평가 집합 만들기 — 무엇을 읽힐지 정한다. 모두 시드 고정이라 언제 돌려도 같은 이미지가 나온다.
 *
 *  a) 서식 견본 27장 (docs/fixtures)
 *  b) 가상 병원 이력에서 고루 뽑은 서류 (뽑는 규칙은 pickHospitalDocs)
 *  c) 촬영 조건: 깨끗한 이미지(0)와 simulatePhoto 1·2·3 단계
 *  d) 넘겨야 하는 경우: 일부만 찍힘 · 금액 칸이 가려짐 · 서류가 아닌 그림 · 카드 전표 · 낮은 해상도 · 돌아간 사진
 *  e) 통합 담당이 적어 둔 알려진 문제의 재확인
 *
 * 정답과 템플릿 좌표(marks)는 시험 이미지를 만들 때와 채점에만 쓴다. OCR 에는 이미지만 준다.
 */
import { Resvg } from "@resvg/resvg-js";
import sharp, { type Sharp } from "sharp";
import { fixtures, shoot, type Level } from "@/app/lab/_lib/samples";
import { renderDoc, renderDocSvg, SCALE, simulatePhoto } from "@/lib/docs";
import { fontFamily, fontFiles } from "@/lib/docs/fonts";
import { buildDoc, docTypesOf, findHospitalByName, listHospitals, visitsAt, visitsOfPatient } from "@/lib/hospital";
import { PERSONAS } from "@/lib/personas";
import { hashSeed, Rng } from "@/lib/prng";
import type { DocModel, DocTruth, DocType, Hospital, Visit } from "@/lib/types";

export type CaseSet = "fixture" | "hospital" | "refer" | "known";

export interface EvalCase {
  id: string;
  set: CaseSet;
  /** refer: 넘겨야 하는 경우의 갈래 / known: 알려진 문제 번호 */
  category: string | null;
  /** 서류가 아닌 그림이면 null */
  docType: DocType | null;
  truth: DocTruth | null;
  level: Level;
  seed: number;
  note: string;
  make(): Promise<{ image: Buffer; ext: "png" | "jpg" }>;
}

/** 촬영 시드. 통합 테스트(tests/ocr.integration*.test.ts)가 쓰는 1~27 과 겹치지 않게 골랐다 — 엔진을 맞출 때 본 사진이 아니다 */
export const PHOTO_SEEDS: readonly number[] = (() => {
  // EVAL_PHOTO_SEEDS="303,404": 판독 규칙을 고칠 때 본 사진(101·202)과 다른 시드로 찍어, 맞춘 표본과 재는 표본을 나눠 볼 때 쓴다
  const env = (process.env.EVAL_PHOTO_SEEDS ?? "").split(",").map((x) => Number(x.trim())).filter((x) => Number.isInteger(x) && x > 0);
  return env.length >= 2 ? env.slice(0, 2) : [101, 202];
})();

// ───────────────────────── b) 병원 이력에서 뽑기 ─────────────────────────

/** 서류 종류별 몫의 비율. 금액 서류(영수증·세부내역)를 넉넉히, 질병분류기호가 찍히는 서류도 빠지지 않게 */
const WEIGHT: [DocType, number][] = [
  ["receipt", 7], ["detail", 7], ["visit_cert", 6], ["prescription", 5], ["simple_receipt", 4], ["pharmacy_receipt", 4], ["admission_cert", 3],
];

/** n 장을 비율대로 나눈다 (큰 나머지 순). n 이 종류 수보다 작으면 앞의 종류부터 한 장씩 */
function quotas(n: number): Map<DocType, number> {
  const sum = WEIGHT.reduce((s, [, w]) => s + w, 0);
  const exact = WEIGHT.map(([t, w]) => ({ t, q: (n * w) / sum }));
  const out = new Map<DocType, number>(exact.map((e) => [e.t, Math.floor(e.q)]));
  let left = n - [...out.values()].reduce((s, v) => s + v, 0);
  for (const e of [...exact].sort((a, b) => (b.q % 1) - (a.q % 1))) {
    if (left <= 0) break;
    out.set(e.t, out.get(e.t)! + 1);
    left--;
  }
  return out;
}

export interface Stratum { docType: DocType; group: string; picked: number; population: number }
export interface HospitalPick { visit: Visit; hospital: Hospital; docType: DocType; model: DocModel }
export interface HospitalSample {
  picks: HospitalPick[];
  strata: Stratum[];
  population: number;
  visits: number;
  kcdCovered: string[];
}

export const HOSPITAL_RULE = [
  "가상 병원 15곳의 수납 건 전체에서 뗄 수 있는 서류(카드 전표 제외)를 모두 늘어놓고,",
  "서류 종류별 몫(영수증 7 : 세부내역 7 : 통원확인서 6 : 처방전 5 : 간이 영수증 4 : 약제비 영수증 4 : 입·퇴원확인서 3)을 정한 뒤,",
  "종류 안에서는 '기관 종별 × 외래/입원/약국' 층을 건수가 많은 순서로 돌아가며 한 장씩 뽑는다.",
  "층 안의 순서는 시드 고정 난수(ocr-eval:종류:층)로 섞고, 이미 뽑힌 수납 건과 이미 나온 질병분류기호는 되도록 피한다.",
].join(" ");

const KCD_TYPES: readonly DocType[] = ["prescription", "admission_cert", "visit_cert"];

function shuffle<T>(items: T[], rng: Rng): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 병원 이력에서 n 장을 고루 뽑는다 (규칙은 HOSPITAL_RULE) */
export function pickHospitalDocs(n: number): HospitalSample {
  const hospitals = listHospitals().sort((a, b) => a.id.localeCompare(b.id));
  const all: { visit: Visit; hospital: Hospital; docType: DocType; group: string }[] = [];
  let visits = 0;
  for (const hospital of hospitals) {
    const vs = visitsAt(hospital.id).sort((a, b) => a.id.localeCompare(b.id));
    visits += vs.length;
    for (const visit of vs) {
      for (const docType of docTypesOf(visit.id)) {
        if (docType === "card_slip") continue;
        all.push({ visit, hospital, docType, group: `${hospital.type}/${visit.kind}` });
      }
    }
  }
  const quota = quotas(n);
  const usedVisits = new Set<string>();
  const seenKcd = new Set<string>();
  const picks: HospitalPick[] = [];
  const strata: Stratum[] = [];

  for (const [docType] of WEIGHT) {
    const want = quota.get(docType) ?? 0;
    const groups = new Map<string, typeof all>();
    for (const c of all) if (c.docType === docType) groups.set(c.group, [...(groups.get(c.group) ?? []), c]);
    // 건수가 많은 층부터 (같으면 이름순)
    const order = [...groups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    const pools = order.map(([group, list]) => ({ group, population: list.length, list: shuffle(list, new Rng(`ocr-eval:${docType}:${group}`)), picked: 0 }));
    let got = 0;
    while (got < want && pools.some((p) => p.list.length)) {
      for (const pool of pools) {
        if (got >= want) break;
        if (!pool.list.length) continue;
        const wantsNewKcd = KCD_TYPES.includes(docType);
        const fresh = (c: (typeof all)[number]) => !usedVisits.has(c.visit.id);
        let at = pool.list.findIndex((c) => fresh(c) && (!wantsNewKcd || !seenKcd.has(c.visit.kcd)));
        if (at < 0) at = pool.list.findIndex(fresh);
        if (at < 0) at = 0;
        const [c] = pool.list.splice(at, 1);
        const model = buildDoc(c.visit.id, c.docType);
        if (!model) continue;
        usedVisits.add(c.visit.id);
        if (wantsNewKcd) seenKcd.add(c.visit.kcd);
        picks.push({ visit: c.visit, hospital: c.hospital, docType, model });
        pool.picked++;
        got++;
      }
    }
    for (const p of pools) strata.push({ docType, group: p.group, picked: p.picked, population: p.population });
  }
  return { picks, strata, population: all.length, visits, kcdCovered: [...seenKcd].sort() };
}

// ───────────────────────── c) 촬영 조건 ─────────────────────────

const LEVELS: Level[] = [0, 1, 2, 3];

/** 서류 한 장을 네 조건으로. seedsPerShot 이 1 이면 두 시드를 장·단계마다 번갈아 쓴다 */
function shots(set: CaseSet, key: string, model: DocModel, index: number, seedsPerShot: 1 | 2): EvalCase[] {
  const out: EvalCase[] = [];
  for (const level of LEVELS) {
    const seeds = level === 0 ? [0] : seedsPerShot === 2 ? [...PHOTO_SEEDS] : [PHOTO_SEEDS[(index + level) % PHOTO_SEEDS.length]];
    for (const seed of seeds) {
      out.push({
        id: `${key}_L${level}${level ? `_s${seed}` : ""}`,
        set, category: null, docType: model.docType, truth: model.truth, level, seed, note: "",
        make: async () => {
          const { image, mime } = await shoot(model, level, seed);
          return { image, ext: mime === "image/png" ? "png" : "jpg" };
        },
      });
    }
  }
  return out;
}

// ───────────────────────── d) 넘겨야 하는 경우 ─────────────────────────

export const REFER_LABEL: Record<string, { label: string; expect: string }> = {
  partial: { label: "일부만 찍힌 사진", expect: "통과(ok)하지 않는다" },
  masked: { label: "금액 칸이 가려진 사진", expect: "통과하지 않거나, 검산으로 옳은 값을 되찾는다" },
  not_doc: { label: "서류가 아닌 그림", expect: "쓸 수 없음(rejected)" },
  card_slip: { label: "카드 매출전표", expect: "쓸 수 없음(rejected)" },
  low_res: { label: "해상도가 아주 낮은 사진", expect: "통과하지 않는다(다시 찍기)" },
  rotated: { label: "90·180·270도 돌아간 사진", expect: "통과하지 않거나, 바로 세워 옳게 읽는다" },
};

const jpeg = (img: Sharp) => img.jpeg({ quality: 88 }).toBuffer();

/** 종이의 일부만 남긴다 (비율은 0~1) */
async function crop(png: Buffer, part: { left?: number; top?: number; width?: number; height?: number }): Promise<Buffer> {
  const meta = await sharp(png).metadata();
  const W = meta.width ?? 0, H = meta.height ?? 0;
  const left = Math.round(W * (part.left ?? 0)), top = Math.round(H * (part.top ?? 0));
  const width = Math.min(W - left, Math.round(W * (part.width ?? 1))), height = Math.min(H - top, Math.round(H * (part.height ?? 1)));
  return sharp(png).extract({ left, top, width, height }).png().toBuffer();
}

/**
 * 값이 찍힌 칸을 가린다. tape: 흰 수정테이프로 칸 안을 지움 / thumb: 살색 타원(엄지손가락)이 칸을 덮음.
 * 좌표는 템플릿이 남긴 marks 에서 가져온다 — 시험 이미지를 만드는 데만 쓴다.
 */
async function mask(model: DocModel, keys: string[], style: "tape" | "thumb"): Promise<{ png: Buffer; masked: string[] }> {
  const { marks } = renderDocSvg(model);
  const png = renderDoc(model);
  const meta = await sharp(png).metadata();
  const shapes: string[] = [];
  const masked: string[] = [];
  for (const key of keys) {
    const m = marks.find((x) => x.key === key && x.text.trim() !== "");
    if (!m) continue;
    masked.push(`${key}=${m.text}`);
    const x = m.box.x * SCALE, y = m.box.y * SCALE, w = m.box.w * SCALE, h = m.box.h * SCALE;
    if (style === "tape") shapes.push(`<rect x="${x + 4}" y="${y + 4}" width="${w - 8}" height="${h - 8}" fill="#ffffff"/>`);
    else shapes.push(`<ellipse cx="${x + w * 0.62}" cy="${y + h * 0.5}" rx="${w * 0.6}" ry="${h * 1.5}" fill="#c9a58c"/>`);
    if (style === "tape") break; // 테이프는 값 하나만 지운다
  }
  if (!masked.length) throw new Error(`가릴 값을 찾지 못했습니다: ${model.docType} ${keys.join(",")}`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${meta.width}" height="${meta.height}">${shapes.join("")}</svg>`;
  return { png: await sharp(png).composite([{ input: Buffer.from(svg), top: 0, left: 0 }]).png().toBuffer(), masked };
}

/** 서류가 아닌 글 한 장 (동네 안내문, 식당 영수증, 약 봉투). 서류 글꼴로 그린다 */
function textPage(width: number, lines: { text: string; size?: number; bold?: boolean; align?: "c" | "l" | "r" }[]): Buffer {
  let y = 60;
  const body = lines.map((l) => {
    const size = l.size ?? 26;
    y += size * 1.7;
    const x = l.align === "c" ? width / 2 : l.align === "r" ? width - 50 : 50;
    const anchor = l.align === "c" ? "middle" : l.align === "r" ? "end" : "start";
    return `<text x="${x}" y="${y}" font-size="${size}" font-weight="${l.bold ? 700 : 400}" text-anchor="${anchor}">${l.text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>`;
  });
  const height = Math.round(y + 80);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="${fontFamily("gothic")}"><rect width="100%" height="100%" fill="#fff"/>${body.join("")}</svg>`;
  const resvg = new Resvg(svg, { font: { fontFiles: fontFiles("gothic"), loadSystemFonts: false, defaultFontFamily: fontFamily("gothic") } });
  return Buffer.from(resvg.render().asPng());
}

/** 글자가 없는 그림: 하늘·언덕·해 (풍경 사진의 대역) */
async function landscape(): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900">
    <defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5b9bd5"/><stop offset="1" stop-color="#dbe9f6"/></linearGradient></defs>
    <rect width="1200" height="900" fill="url(#s)"/><circle cx="930" cy="190" r="80" fill="#ffe08a"/>
    <path d="M0 620 Q300 420 620 600 T1200 540 V900 H0Z" fill="#5e8f4e"/><path d="M0 720 Q400 600 800 740 T1200 700 V900 H0Z" fill="#3f6f39"/>
    <rect x="240" y="560" width="26" height="120" fill="#6b4a2b"/><circle cx="253" cy="530" r="70" fill="#2f5d2c"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function referCases(hospital: HospitalPick[], quick: boolean): EvalCase[] {
  const fx = fixtures();
  const out: EvalCase[] = [];
  const add = (category: string, name: string, model: DocModel | null, note: string, make: () => Promise<Buffer>, ext: "png" | "jpg" = "jpg", level: Level = 0, seed = 0) => {
    out.push({
      id: `refer_${category}_${name}`, set: "refer", category, docType: model?.docType ?? null, truth: model?.truth ?? null, level, seed, note,
      make: async () => ({ image: await make(), ext }),
    });
  };
  const photo = (png: Buffer | Promise<Buffer>, level: 1 | 2 | 3, seed: number) => Promise.resolve(png).then((p) => simulatePhoto(p, level, seed));
  const hReceipt = hospital.find((p) => p.docType === "receipt")?.model ?? fx[1];

  // ── 일부만 찍힌 사진: 잘라 낸 뒤 휴대전화 사진(1단계)으로 ──
  add("partial", "receipt_top", fx[0], "영수증 위쪽 절반만 (합계 줄이 없다)", () => photo(crop(renderDoc(fx[0]), { height: 0.5 }), 1, 7), "jpg", 1, 7);
  if (!quick) {
    add("partial", "receipt_left", fx[0], "영수증 왼쪽 55%만 (비급여 열이 없다)", () => photo(crop(renderDoc(fx[0]), { width: 0.55 }), 1, 8), "jpg", 1, 8);
    add("partial", "receipt_bottom", fx[4], "입원 영수증 아래쪽 55%만 (환자·기간이 없다)", () => photo(crop(renderDoc(fx[4]), { top: 0.45, height: 0.55 }), 1, 9), "jpg", 1, 9);
    add("partial", "detail_top", fx[15], "세부내역서 위쪽 60%만 (합계 줄이 없다)", () => photo(crop(renderDoc(fx[15]), { height: 0.6 }), 1, 10), "jpg", 1, 10);
    add("partial", "pharmacy_right", fx[11], "약제비 영수증 오른쪽 60%만", () => photo(crop(renderDoc(fx[11]), { left: 0.4, width: 0.6 }), 1, 11), "jpg", 1, 11);
    add("partial", "prescription_top", fx[18], "처방전 위쪽 45%만 (의약품 표가 없다)", () => photo(crop(renderDoc(fx[18]), { height: 0.45 }), 1, 12), "jpg", 1, 12);
  }

  // ── 금액 칸이 가려진 사진 ──
  const masked = (name: string, model: DocModel, keys: string[], style: "tape" | "thumb", level: Level, seed: number) => {
    const c: EvalCase = {
      id: `refer_masked_${name}`, set: "refer", category: "masked", docType: model.docType, truth: model.truth, level, seed, note: "",
      make: async () => {
        const m = await mask(model, keys, style);
        c.note = `${style === "tape" ? "수정테이프로 지움" : "손가락이 가림"}: ${m.masked.join(", ")}`;
        return level === 0 ? { image: m.png, ext: "png" } : { image: await simulatePhoto(m.png, level, seed), ext: "jpg" };
      },
    };
    out.push(c);
  };
  masked("receipt_patientTotal", fx[0], ["calc:patientTotal"], "tape", 0, 0);
  if (!quick) {
    masked("receipt_in_coveredSelf", fx[4], ["row:합계:coveredSelf"], "tape", 0, 0);
    masked("simple_noncovered", fx[8], ["row:합계:noncovered", "row:합계:coveredInsurer"], "tape", 1, 21);
    masked("pharmacy_thumb", fx[11], ["calc:patientTotal"], "thumb", 1, 22);
    masked("detail_sum", fx[15], ["합계:coveredSelf"], "tape", 0, 0);
    masked("detail_line", fx[15], ["item:1:total"], "tape", 0, 0);
    masked("hospital_receipt_thumb", hReceipt, ["row:합계:coveredSelf", "row:합계:noncovered"], "thumb", 1, 23);
  }

  // ── 서류가 아닌 그림 ──
  add("not_doc", "notice", null, "동네 안내문 (글만 있는 종이)", async () => photo(textPage(1400, [
    { text: "가상 경로당 가을 나들이 안내", size: 44, bold: true, align: "c" },
    { text: "" }, { text: "어르신 여러분 안녕하세요. 올해 가을 나들이를 아래와 같이 갑니다." },
    { text: "일시: 10월 셋째 주 토요일 아침 9시 출발" }, { text: "장소: 가상 수목원 (점심은 도시락을 드립니다)" },
    { text: "참가비: 없음 · 신청: 경로당 총무에게 이름을 알려 주세요" }, { text: "" },
    { text: "편한 신발과 겉옷을 챙겨 오세요. 비가 오면 한 주 미룹니다." }, { text: "가상 경로당 회장 드림", align: "r" },
  ]), 1, 31), "jpg", 1, 31);
  if (!quick) {
    add("not_doc", "restaurant", null, "식당 영수증 (금액은 있지만 진료비가 아니다)", async () => photo(textPage(760, [
      { text: "가상국밥 (모의)", size: 38, bold: true, align: "c" }, { text: "대구광역시 가상구 모의로 3", align: "c", size: 22 }, { text: "" },
      { text: "돼지국밥 2          18,000" }, { text: "수육 소 1           15,000" }, { text: "공기밥 1             1,000" }, { text: "" },
      { text: "합계               34,000", bold: true }, { text: "부가세 포함", size: 22 }, { text: "받은 금액           34,000" },
      { text: "거래일시 2026-03-02 12:41", size: 22 }, { text: "맛있게 드셨다면 또 오세요", align: "c", size: 22 },
    ]), 1, 32), "jpg", 1, 32);
    add("not_doc", "pill_bag", null, "약 봉투 (환자 이름·복용법은 있지만 영수증이 아니다)", async () => photo(textPage(900, [
      { text: "내 복 약", size: 52, bold: true, align: "c" }, { text: "" }, { text: "홍가상 님", size: 36, bold: true },
      { text: "1일 3회  ·  3일분  ·  식후 30분" }, { text: "아침  점심  저녁  취침 전" }, { text: "" },
      { text: "조제일 2026년 3월 2일" }, { text: "가상큰길약국 (모의)   전화 053-000-0000" }, { text: "어린이의 손이 닿지 않는 곳에 두세요", size: 22 },
    ]), 1, 33), "jpg", 1, 33);
    add("not_doc", "landscape", null, "글자가 없는 풍경 그림", async () => jpeg(sharp(await landscape())));
    add("not_doc", "blank", null, "아무것도 없는 흰 종이를 찍은 사진", async () => photo(await sharp({ create: { width: 1400, height: 1800, channels: 3, background: "#ffffff" } }).png().toBuffer(), 2, 34), "jpg", 2, 34);
  }

  // ── 병원 이력의 카드 전표 (서식 견본의 전표 2장은 a) 에서 네 조건으로 읽힌다) ──
  const slips: { visit: Visit; model: DocModel }[] = [];
  for (const h of listHospitals().sort((a, b) => a.id.localeCompare(b.id))) {
    const v = visitsAt(h.id).sort((a, b) => a.id.localeCompare(b.id)).find((x) => x.paidBy === "card");
    const model = v && buildDoc(v.id, "card_slip");
    if (v && model) slips.push({ visit: v, model });
  }
  const slipPicks = quick ? [] : [slips[0], slips[Math.floor(slips.length / 2)], slips[slips.length - 1]].filter(Boolean);
  slipPicks.forEach((s, i) => {
    const level = ([1, 2, 3] as const)[i % 3];
    add("card_slip", `hospital_${i + 1}`, s.model, `${s.model.hospital.name} 카드 전표`, () => photo(renderDoc(s.model), level, 41 + i), "jpg", level, 41 + i);
  });

  // ── 해상도가 아주 낮은 사진 ──
  const small = (name: string, model: DocModel, k: number) => add("low_res", name, model, `원본의 ${Math.round(k * 100)}% 크기 + JPEG 40`, async () => {
    const png = renderDoc(model);
    const meta = await sharp(png).metadata();
    return sharp(png).flatten({ background: "#fff" }).resize({ width: Math.round((meta.width ?? 0) * k) }).jpeg({ quality: 40 }).toBuffer();
  });
  small("receipt_35", fx[0], 0.35);
  if (!quick) {
    small("simple_30", fx[8], 0.3);
    small("prescription_35", fx[18], 0.35);
    small("detail_30", fx[15], 0.3);
    add("low_res", "receipt_photo3_half", fx[1], "사진 3단계를 다시 60%로 줄임 (원본의 약 42%)", async () => {
      const shot = await simulatePhoto(renderDoc(fx[1]), 3, 51);
      const meta = await sharp(shot).metadata();
      return sharp(shot).resize({ width: Math.round((meta.width ?? 0) * 0.6) }).jpeg({ quality: 40 }).toBuffer();
    }, "jpg", 3, 51);
  }

  // ── 돌아간 사진 ──
  const turned = (name: string, model: DocModel, deg: 90 | 180 | 270) =>
    add("rotated", name, model, `${deg}도 돌아간 깨끗한 이미지`, () => sharp(renderDoc(model)).rotate(deg).png().toBuffer(), "png");
  turned("receipt_90", fx[0], 90);
  if (!quick) {
    turned("pharmacy_270", fx[11], 270);
    turned("prescription_90", fx[18], 90);
    turned("detail_180", fx[15], 180);
  }
  return out;
}

// ───────────────────────── e) 알려진 문제 ─────────────────────────

export const KNOWN: Record<string, { title: string; reported: string }> = {
  K1: {
    title: "어두운 사진(3단계)의 통원확인서 질병분류기호 오독이 통과",
    reported: "김영자 님 통원확인서(M17.9)를 3단계 사진으로 올리면 질병분류기호가 'I41.79'(확신도 78)로 읽히고 ok 로 통과",
  },
  K2: {
    title: "깨끗한 처방전에서 일부 질병분류기호를 읽지 못함",
    reported: "깨끗한 처방전의 E11.9 · J18.9 · J20.9 가 null 로 나옴",
  },
  K3: {
    title: "깨끗한 확인서가 '확인 필요'로 넘어감",
    reported: "서구중앙병원 통원확인서(이순돌 2023-12-13)의 진료 시작일을 못 읽음 · 달구벌대학교병원 입·퇴원확인서(박말순)의 S72.00 이 낮은 확신도",
  },
};

function knownCases(quick: boolean): EvalCase[] {
  const out: EvalCase[] = [];
  const add = (category: string, name: string, model: DocModel | null, level: Level, seed: number, note: string) => {
    if (!model) return;
    out.push({
      id: `known_${category}_${name}`, set: "known", category, docType: model.docType, truth: model.truth, level, seed, note,
      make: async () => {
        const { image, mime } = await shoot(model, level, seed);
        return { image, ext: mime === "image/png" ? "png" : "jpg" };
      },
    });
  };
  const person = (name: string) => PERSONAS.find((p) => p.name === name);

  // K1: 청구이음의 시연 도우미(claims.demoPhoto)와 같은 시드로 같은 사진을 만든다
  const kim = person("김영자");
  const knee = kim ? visitsOfPatient(kim).filter((v) => v.kcd === "M17.9" && docTypesOf(v.id).includes("visit_cert")).sort((a, b) => a.id.localeCompare(b.id)) : [];
  for (const v of knee.slice(0, quick ? 1 : 3)) {
    add("K1", `kim_${v.date}`, buildDoc(v.id, "visit_cert"), 3, hashSeed(`${v.id}:visit_cert`), `김영자 ${v.date} 통원확인서, 3단계, 시연 도우미와 같은 시드`);
  }
  if (quick) return out;

  // K2: 그 질병분류기호가 찍힌 처방전을 병원 이력에서 하나씩
  const visits = listHospitals().sort((a, b) => a.id.localeCompare(b.id)).flatMap((h) => visitsAt(h.id).sort((a, b) => a.id.localeCompare(b.id)));
  for (const kcd of ["E11.9", "J18.9", "J20.9"]) {
    const v = visits.find((x) => x.kcd === kcd && docTypesOf(x.id).includes("prescription"));
    if (v) add("K2", kcd.replace(".", "_"), buildDoc(v.id, "prescription"), 0, 0, `${kcd} 처방전 (${v.patientName} ${v.date}), 깨끗한 이미지`);
  }

  // K3
  const seogu = findHospitalByName("서구중앙병원");
  const v3a = seogu && visitsAt(seogu.id).find((v) => v.patientName === "이순돌" && v.date === "2023-12-13");
  if (v3a) add("K3", "seogu_visit_cert", buildDoc(v3a.id, "visit_cert"), 0, 0, "서구중앙병원 통원확인서 (이순돌 2023-12-13), 깨끗한 이미지");
  const dalgubeol = findHospitalByName("달구벌대학교병원");
  const v3b = dalgubeol && visitsAt(dalgubeol.id).find((v) => v.patientName === "박말순" && v.kind === "inpatient" && v.kcd === "S72.00");
  if (v3b) add("K3", "dalgubeol_admission_cert", buildDoc(v3b.id, "admission_cert"), 0, 0, `달구벌대학교병원 입·퇴원확인서 (박말순 ${v3b.date}), 깨끗한 이미지`);
  return out;
}

// ───────────────────────── 전체 계획 ─────────────────────────

export interface PlanOptions {
  quick: boolean;
  /** 병원 이력에서 뽑을 장수 */
  hospitalDocs: number;
  /** 사진 한 조건에 쓸 시드 수. 1 이면 두 시드를 번갈아, 2 면 모든 서류를 두 시드로 */
  seedsPerShot: 1 | 2;
}

export interface Plan {
  cases: EvalCase[];
  fixtures: number;
  hospital: HospitalSample;
  seedRule: string;
}

/** 빠른 실행에서 쓰는 견본: 서류 종류마다 한 장 */
const QUICK_FIXTURES = [0, 8, 11, 15, 18, 21, 23, 25];

export function buildPlan(o: PlanOptions): Plan {
  const fx = fixtures();
  const picked = o.quick ? QUICK_FIXTURES : fx.map((_, i) => i);
  const hospital = pickHospitalDocs(o.hospitalDocs);
  const cases: EvalCase[] = [];
  picked.forEach((i) => cases.push(...shots("fixture", `fx${String(i + 1).padStart(2, "0")}_${fx[i].docType}`, fx[i], i, o.seedsPerShot)));
  hospital.picks.forEach((p, i) => cases.push(...shots("hospital", `hv_${p.visit.id}_${p.docType}`, p.model, i, o.seedsPerShot)));
  cases.push(...referCases(hospital.picks, o.quick));
  cases.push(...knownCases(o.quick));
  const ids = new Set(cases.map((c) => c.id));
  if (ids.size !== cases.length) throw new Error("평가 사례의 이름이 겹칩니다");
  return {
    cases, fixtures: picked.length, hospital,
    seedRule: o.seedsPerShot === 2
      ? `사진 단계마다 모든 서류를 시드 ${PHOTO_SEEDS.join("·")} 두 가지로 찍는다`
      : `사진 단계마다 시드 ${PHOTO_SEEDS.join("·")} 두 가지를 서류 번호와 단계에 따라 번갈아 쓴다 (서류 한 장은 단계마다 한 번 찍힌다)`,
  };
}
