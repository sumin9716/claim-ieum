import { NextResponse } from "next/server";
import sharp, { type Metadata } from "sharp";
import { align, gradeDoc, GRADE_LABEL, norm, type DocGrade, type GradeKey } from "@/app/lab/_lib/grade";
import type { LabDrug, LabField, LabReadResult, LabRow } from "@/app/lab/_lib/read-types";
import { shoot } from "@/app/lab/_lib/samples";
import { assessDoc, readDocument } from "@/lib/ocr";
// 전처리 뒤 그림은 ocr/index.ts 가 내보내지 않아 모듈 안의 공개 함수를 직접 쓴다 (읽기 전용 — 판독 결과에는 영향이 없다)
import { preprocess, toPng } from "@/lib/ocr/preprocess";
import { DOC_LABEL, type DocTruth, type FieldKey, type ParsedDoc } from "@/lib/types";
import { Busy, fail, guarded, withGate } from "../_lib/http";
import { pickSource } from "../_lib/source";

export const dynamic = "force-dynamic";

/** 올리는 이미지의 한도 (실험실 전용 — 휴대전화 사진은 보통 2~8MB) */
const MAX_UPLOAD = 10 * 1024 * 1024;
/** 화소 수 한도: 압축을 풀면 터무니없이 커지는 그림을 막는다 (1억 화소) */
const MAX_PIXELS = 100_000_000;

/** 화면에 보여 주는 차례 */
const ORDER: FieldKey[] = [
  "patientName", "periodStart", "periodEnd", "hospitalName", "bizNo", "hospitalCode", "receiptNo", "rxNo", "kcd", "diagnosis", "dept", "chartNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal",
];
const MONEY = new Set<string>(["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"]);
const EXTRA = new Set<string>(["chartNo", "dept", "diagnosis"]);

function fieldsOf(parsed: ParsedDoc, grade: DocGrade | null, review: FieldKey[]): LabField[] {
  const graded = new Map(grade?.fields.map((f) => [f.key, f]));
  const out: LabField[] = [];
  for (const key of ORDER) {
    const f = parsed.fields[key];
    const g = graded.get(key);
    if (!f && !g) continue;
    out.push({
      key, label: GRADE_LABEL[key], value: f?.value ?? null, raw: f?.raw ?? null, confidence: f ? f.confidence : null, origin: f?.origin ?? null,
      bbox: f?.bbox ?? null, group: MONEY.has(key) ? "money" : EXTRA.has(key) ? "extra" : "id",
      truth: g ? g.truth : null, outcome: g ? g.outcome : null, review: review.includes(key),
    });
  }
  // 진료 구분은 OcrField 가 아니라 ParsedDoc.kind 로 나온다
  const kind = graded.get("kind");
  if (parsed.kind || kind) {
    out.push({
      key: "kind", label: GRADE_LABEL.kind, value: parsed.kind, raw: null, confidence: null, origin: null, bbox: null, group: "id",
      truth: kind ? kind.truth : null, outcome: kind ? kind.outcome : null, review: false,
    });
  }
  return out;
}

const ROW_MONEY = ["total", "coveredSelf", "coveredInsurer", "fullSelf", "noncovered"] as const;

function rowsOf(parsed: ParsedDoc, truth: DocTruth | null): { rows: LabRow[]; missed: number } {
  const t = truth?.rows ?? null;
  if (!t) return { rows: parsed.rows.map((r) => ({ ...r, money: null, nameOk: null, dateOk: null })), missed: 0 };
  const same = (i: number, j: number) => ROW_MONEY.every((k) => parsed.rows[j][k] === t[i][k]);
  const pair = align(t.length, parsed.rows.length, same);
  const back = new Map<number, number>();
  pair.forEach((j, i) => { if (j >= 0) back.set(j, i); });
  const rows = parsed.rows.map((r, j): LabRow => {
    const i = back.get(j);
    if (i === undefined) return { ...r, money: "extra", nameOk: null, dateOk: null };
    return { ...r, money: same(i, j) ? "match" : "wrong", nameOk: norm(r.name) === norm(t[i].name), dateOk: r.date === t[i].date };
  });
  return { rows, missed: pair.filter((j) => j < 0).length };
}

function drugsOf(parsed: ParsedDoc, truth: DocTruth | null): LabDrug[] {
  const t = truth?.drugs ?? null;
  if (!t) return parsed.drugs.map((d) => ({ ...d, numbers: null, nameOk: null }));
  const same = (i: number, j: number) => parsed.drugs[j].perDay === t[i].perDay && parsed.drugs[j].days === t[i].days;
  const pair = align(t.length, parsed.drugs.length, same);
  const back = new Map<number, number>();
  pair.forEach((j, i) => { if (j >= 0) back.set(j, i); });
  return parsed.drugs.map((d, j): LabDrug => {
    const i = back.get(j);
    if (i === undefined) return { ...d, numbers: "extra", nameOk: null };
    return { ...d, numbers: same(i, j) ? "match" : "wrong", nameOk: norm(d.name) === norm(t[i].name) };
  });
}

interface Input { image: Buffer; mime: string; truth: DocTruth | null; source: LabReadResult["source"] }

async function inputOf(req: Request): Promise<Input | { error: string; status: number }> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    let body: Record<string, unknown>;
    try {
      const j: unknown = await req.json();
      if (!j || typeof j !== "object" || Array.isArray(j)) return { error: "요청 본문을 읽지 못했어요.", status: 400 };
      body = j as Record<string, unknown>;
    } catch {
      return { error: "요청 본문을 읽지 못했어요.", status: 400 };
    }
    const picked = pickSource((name) => body[name]);
    if ("error" in picked) return picked;
    const shot = await shoot(picked.model, picked.level, picked.seed);
    return { image: shot.image, mime: shot.mime, truth: picked.model.truth, source: { kind: picked.kind, label: picked.label, level: picked.level, seed: picked.seed } };
  }

  // 이미지 올리기: 본문 크기를 먼저 보고(헤더), 받은 뒤 한 번 더 본다
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_UPLOAD + 64 * 1024) return { error: "이미지가 너무 커요. 10MB 이하의 사진을 올려 주세요.", status: 413 };
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return { error: "올린 파일을 읽지 못했어요.", status: 400 };
  }
  const file = form.get("image");
  if (!(file instanceof File) || file.size === 0) return { error: "이미지 파일을 골라 주세요.", status: 400 };
  if (file.size > MAX_UPLOAD) return { error: "이미지가 너무 커요. 10MB 이하의 사진을 올려 주세요.", status: 413 };
  // 메모리에서만 다루고 어디에도 저장하지 않는다
  const image = Buffer.from(await file.arrayBuffer());
  return { image, mime: file.type || "image/*", truth: null, source: { kind: "upload", label: `올린 이미지 (${file.name.slice(0, 60)})`, level: 0, seed: 0 } };
}

/**
 * 서류 읽기 (실험실): 견본 지정(JSON) 또는 이미지 올리기(multipart, 필드 이름 image, 10MB 이하)
 *   → 판독 결과(ParsedDoc) + 판정(assessDoc) + 정답 비교(견본일 때) + 전처리 뒤 그림.
 * 올린 이미지는 저장하지 않는다. 한꺼번에 둘씩만 읽고, 줄이 길면 429 로 돌려보낸다.
 */
export const POST = guarded(async (req: Request) => {
  const t0 = Date.now();
  const input = await inputOf(req);
  if ("error" in input) return fail(input.error, input.status);

  let meta: Metadata;
  try {
    meta = await sharp(input.image, { limitInputPixels: MAX_PIXELS }).metadata();
  } catch {
    return fail("이미지 파일이 아니거나 읽을 수 없는 형식이에요. PNG·JPEG·WebP 사진을 올려 주세요.", 415);
  }
  if (!meta.width || !meta.height) return fail("이미지 크기를 알 수 없어요.", 415);
  if (meta.width * meta.height > MAX_PIXELS) return fail("이미지가 너무 커요(화소 수). 더 작은 사진을 올려 주세요.", 413);

  let result: LabReadResult;
  try {
    result = await withGate(async () => {
      let parsed: ParsedDoc;
      try {
        parsed = await readDocument(input.image);
      } catch (e) {
        throw new Unreadable(e instanceof Error ? e.message : String(e));
      }
      const assessment = assessDoc(parsed);
      const grade = input.truth ? gradeDoc(input.truth, parsed) : null;

      // 읽은 자리를 그릴 바탕: 전처리 뒤 그림(기울기 보정·종이 자르기·배율 조정). bbox 는 이 그림의 좌표다
      let prep: LabReadResult["prep"] = null;
      try {
        const p = await preprocess(input.image);
        const jpeg = await sharp(await toPng(p.flat)).jpeg({ quality: 72 }).toBuffer();
        // 같은 그림을 두 번 전처리하므로 크기가 같아야 한다. 다르면 좌표가 맞지 않으니 그림을 싣지 않는다
        if (p.width === parsed.width && p.height === parsed.height) {
          prep = { image: `data:image/jpeg;base64,${jpeg.toString("base64")}`, textHeight: p.textHeight, scale: p.scale, paperWidth: p.paperWidth };
        }
      } catch (e) {
        console.error("전처리 그림을 만들지 못했습니다", e);
      }

      const { rows, missed } = rowsOf(parsed, input.truth);
      const count = (group: "money" | "id"): [number, number] => {
        const list = grade?.fields.filter((f) => f.group === group) ?? [];
        return [list.filter((f) => f.outcome === "match").length, list.length];
      };
      const wrongKeys: GradeKey[] = grade ? [...grade.moneyBad, ...grade.idWrong] : [];
      const out: LabReadResult = {
        source: input.source,
        docType: parsed.docType,
        docLabel: parsed.docType === "unknown" ? "알 수 없음" : DOC_LABEL[parsed.docType],
        typeConfidence: parsed.typeConfidence,
        kind: parsed.kind,
        pageConfidence: parsed.confidence,
        width: parsed.width, height: parsed.height, angle: parsed.angle,
        ms: parsed.ms, totalMs: 0,
        original: { width: meta.width!, height: meta.height!, bytes: input.image.length, mime: input.mime },
        prep,
        fields: fieldsOf(parsed, grade, assessment.reviewFields),
        rows, drugs: drugsOf(parsed, input.truth),
        checks: parsed.checks,
        assessment,
        lines: parsed.lines.map((l) => ({ text: l.text, confidence: Math.round(l.confidence), bbox: l.bbox })),
        compare: grade && input.truth ? {
          truthType: input.truth.docType, truthLabel: DOC_LABEL[input.truth.docType], typeOk: grade.typeOk,
          money: count("money"), ids: count("id"), rows: grade.rows, drugs: grade.drugs, missedRows: missed,
          wrongAccept: assessment.status === "ok" && (wrongKeys.length > 0 || !grade.typeOk || !grade.linesOk),
          wrongKeys: wrongKeys.map((k) => GRADE_LABEL[k]),
        } : null,
      };
      return out;
    });
  } catch (e) {
    if (e instanceof Busy) return fail("지금 읽고 있는 서류가 많아요. 잠시 뒤 다시 눌러 주세요.", 429);
    if (e instanceof Unreadable) return fail(`이미지를 읽지 못했어요: ${e.message}`, 422);
    throw e;
  }
  result.totalMs = Date.now() - t0;
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
});

class Unreadable extends Error {}
