import { NextResponse } from "next/server";
import sharp from "sharp";
import { docDetail, docImage } from "@/lib/claims";
import { AppError } from "@/lib/core";
import { handler } from "@/lib/http";
// 판독 좌표계의 그림은 ocr 의 공개 함수 preprocessForView 로 만든다.
// 읽은 칸의 위치(bbox)는 기울기를 바로잡고 종이만 잘라 낸 뒤의 좌표라, 원본 사진 위에는 정확히 그릴 수 없다.
import { preprocessForView as preprocess } from "@/lib/ocr";

type P = { params: Promise<{ id: string }> };

/** 내려보낼 그림. handler() 가 JSON 만 돌려주므로, 로그인·권한·오류 처리는 handler 에 맡기고 그림은 따로 실어 보낸다 */
interface Out { data: Buffer; mime: string }

/** '읽은 그림'은 만드는 데 0.3~1초가 걸려 최근 몇 장만 기억해 둔다 (서류 지문이 같을 때만 다시 쓴다) */
const READ_CACHE_MAX = 6;
const readCache = new Map<string, Out>();

async function readView(docId: string, sha: string, image: Buffer, want: { width: number; height: number } | null): Promise<Out> {
  const key = `${docId}:${sha}`;
  const hit = readCache.get(key);
  if (hit) return hit;
  let prep: Awaited<ReturnType<typeof preprocess>>;
  try {
    prep = await preprocess(image);
  } catch (e) {
    // 전처리가 안 되는 그림(너무 작거나 깨진 사진)은 서버 오류(500)가 아니라 '이 서류는 그릴 수 없음'이다
    console.error("읽은 그림 만들기 실패", docId, e);
    throw new AppError("이 서류는 읽은 그림을 만들 수 없어요. 원본 사진으로 봐 주세요.", 409);
  }
  // 판독 뒤에 전처리 방식이 달라졌다면 좌표가 맞지 않는다 — 틀린 자리에 네모를 그리느니 그리지 않는다
  if (want && (prep.width !== want.width || prep.height !== want.height)) {
    throw new AppError("읽은 위치를 표시할 수 없는 서류예요.", 409);
  }
  const data = await sharp(prep.flat.data, { raw: { width: prep.flat.width, height: prep.flat.height, channels: 1 } })
    .resize({ width: 1600, withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toBuffer();
  const out = { data, mime: "image/jpeg" };
  readCache.set(key, out);
  if (readCache.size > READ_CACHE_MAX) readCache.delete(readCache.keys().next().value as string);
  return out;
}

/**
 * 보관된 서류 이미지 — 지금 보고 있는 사람(subject)의 서류만. 남의 서류·없는 서류는 404.
 *   (기본)      올린 사진 (위치·기기 정보(EXIF)는 올릴 때 지웠다 — claims.uploadDoc)
 *   ?w=320      너비를 줄인 미리보기 (80~1600)
 *   ?view=read  AI 가 읽은 그림: 기울기를 바로잡고 종이만 잘라 낸 것. 읽은 칸의 좌표가 이 그림 기준이다
 */
export async function GET(req: Request, p: P) {
  let out: Out | null = null;
  const res = await handler(async (ctx, r: Request, { params }: P) => {
    const { id } = await params;
    const url = new URL(r.url);
    const { image, mime } = docImage(ctx, id);
    if (url.searchParams.get("view") === "read") {
      const detail = docDetail(ctx, id);
      out = await readView(detail.id, detail.sha256, image, detail.parsed ? { width: detail.parsed.width, height: detail.parsed.height } : null);
      return { ok: true };
    }
    const w = url.searchParams.get("w");
    if (w !== null) {
      const width = Number(w);
      if (!Number.isInteger(width) || width < 80 || width > 1600) throw new AppError("그림 너비가 올바르지 않아요.");
      out = {
        data: await sharp(image, { failOn: "none" }).rotate().resize({ width, withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer(),
        mime: "image/jpeg",
      };
      return { ok: true };
    }
    out = { data: image, mime };
    return { ok: true };
  })(req, p);
  const done = out as Out | null;
  if (!res.ok || !done) return res;
  return new NextResponse(new Uint8Array(done.data), {
    headers: {
      "Content-Type": done.mime,
      // 개인 서류다: 공용 캐시에도 브라우저 디스크에도 남기지 않는다
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
