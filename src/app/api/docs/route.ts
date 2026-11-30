import { NextResponse } from "next/server";
import { startUpload, type UploadQueued } from "@/lib/claims";
import { AppError } from "@/lib/core";
import { handler } from "@/lib/http";

/** 화면에서 받는 사진 한 장의 한도 (본체의 한도 20MB 보다 좁게 잡는다 — 휴대전화 사진은 보통 2~8MB) */
const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = ["image/png", "image/jpeg", "image/webp"];
/** multipart 의 머리·경계 글자 몫 — 실험실 화면(api/lab/read)과 같은 여유 */
const FORM_SLACK = 64 * 1024;

/** 파일 머리의 표식으로 실제 형식을 본다 (확장자·Content-Type 은 믿지 않는다) */
function sniff(b: Buffer): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/**
 * 본문을 한도까지만 읽어 FormData 로 푼다. content-length 가 없거나 거짓이어도 한도를 넘게 받지 않는다.
 * 형식이 틀리면 null, 한도를 넘으면 413.
 */
async function readForm(req: Request): Promise<FormData | null> {
  if (!req.body) return null;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES + FORM_SLACK) {
      await reader.cancel().catch(() => {});
      throw new AppError("사진이 너무 커요. 10MB 이하로 올려 주세요.", 413);
    }
    chunks.push(value);
  }
  const headers = new Headers();
  const type = req.headers.get("content-type");
  if (type) headers.set("content-type", type);
  return new Response(Buffer.concat(chunks), { headers }).formData().catch(() => null);
}

/** 판독을 기다리지 않는 응답을 원하는가 — 'Prefer: respond-async'(RFC 7240) 또는 ?async=1 */
const wantsAsync = (req: Request) =>
  /(^|[,\s])respond-async\b/i.test(req.headers.get("prefer") ?? "") || new URL(req.url).searchParams.get("async") === "1";

/**
 * 서류 사진 한 장 올리기 (multipart/form-data).
 *   image   사진 파일 (PNG·JPEG·WebP, 10MB 이하)
 *   caseId  어느 진료 건의 서류인지 (없으면 서류에 적힌 병원·날짜로 맞는 건을 찾거나 새 건을 만든다)
 *   source  "photo"(기본, 종이를 찍은 사진) | "app"(병원 앱에서 받은 이미지)
 *   ticket  (선택) 화면이 만든 표 — 판독을 기다리는 동안 GET /api/docs/progress?ticket= 로 진행과 결과를 묻는다
 *
 * 응답 (6차 A05 · ENG-02):
 *   판독 전에 알 수 있는 것은 바로 — 400(사진 아님·크기) · 404(고른 건 없음) · 413(10MB 초과) · 429(한 사람이 이미 3장을 기다림, 모의 규칙)
 *     · 503(대기열이 가득 참) · 200 같은 사진('이미 올린 서류' — doc.status "rejected", 이미지는 저장하지 않음)
 *   요청 머리 'Prefer: respond-async'(또는 ?async=1)면 판독을 기다리지 않고 202 { ticket, docId, queued }(queued = 내 앞에 기다리던 장수).
 *     결과(아래 200 과 같은 모양)는 GET /api/docs/progress?ticket= 의 progress.result 로 온다.
 *   머리가 없으면 지금 화면과 같게 판독을 기다려 200 과 결과(UploadResult) — 화면이 202 를 쓰게 바뀔 때까지의 호환 길이다.
 * 남의 서류·같은 영수증·카드 전표·읽지 못한 사진처럼 판독해야 아는 것은 오류가 아니라 결과의 doc.status "rejected" 와 사유로 온다.
 */
export async function POST(req: Request) {
  // handler() 는 JSON 200 만 돌려주므로, 받은 올리기(202)는 handler 가 로그인·권한·오류를 처리한 뒤 따로 실어 보낸다 (docs/[id]/image 와 같은 방식)
  let accepted: UploadQueued | null = null;
  const res = await handler(async (ctx, r: Request) => {
    const out = await upload(ctx, r);
    if ("queued" in out) {
      accepted = out.queued;
      return { ok: true };
    }
    return out.result;
  })(req);
  const queued = accepted as UploadQueued | null;
  if (!res.ok || !queued) return res;
  const reply = NextResponse.json(queued, { status: 202 });
  reply.headers.set("Cache-Control", "private, no-store");
  return reply;
}

async function upload(ctx: Parameters<Parameters<typeof handler>[0]>[0], req: Request): Promise<{ queued: UploadQueued } | { result: unknown }> {
  // 본문을 읽기 전에 밝힌 크기부터 본다. formData() 는 본문을 통째로 메모리에 올리므로, 크기를 나중에 보면
  // 어차피 거절할 400MB 요청이 서버 메모리를 600MB 넘게 늘렸다 (v3 검토 access-6)
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES + FORM_SLACK) throw new AppError("사진이 너무 커요. 10MB 이하로 올려 주세요.", 413);
  // 크기를 밝히지 않은 요청(chunked)은 읽으면서 센다 — 한도를 넘는 순간 멈춘다
  const form = await readForm(req);
  if (!form) throw new AppError("사진을 올리는 형식이 올바르지 않아요.");
  const file = form.get("image");
  if (!(file instanceof File)) throw new AppError("올릴 사진을 골라 주세요.");
  if (file.size === 0) throw new AppError("빈 파일이에요. 사진을 다시 골라 주세요.");
  if (file.size > MAX_BYTES) throw new AppError("사진이 너무 커요. 10MB 이하로 올려 주세요.");
  const image = Buffer.from(await file.arrayBuffer());
  const type = sniff(image);
  if (!type || !TYPES.includes(type)) throw new AppError("사진 파일(JPG·PNG·WebP)만 올릴 수 있어요. PDF 는 화면을 찍어 올려 주세요.");

  const source = form.get("source") ?? "photo";
  if (source !== "photo" && source !== "app") throw new AppError("서류의 출처가 올바르지 않아요.");
  const caseId = form.get("caseId");
  if (caseId !== null && (typeof caseId !== "string" || !/^[\w-]{1,40}$/.test(caseId))) throw new AppError("진료 건 번호가 올바르지 않아요.");
  // 판독 대기 표 (v3 2차 검토 R2-16): 화면이 이 표로 /api/docs/progress 에 '차례를 기다려요'를 묻는다. 모양이 틀리면 본체가 쓰지 않는다
  const ticket = form.get("ticket");
  if (ticket !== null && (typeof ticket !== "string" || ticket.length > 64)) throw new AppError("진행 표가 올바르지 않아요.");
  const async = wantsAsync(req);
  const out = await startUpload(ctx, image, source, { ...(caseId ? { caseId } : {}), ...(ticket ? { ticket } : {}), ...(async ? { async } : {}) });
  if ("result" in out) return { result: out.result };
  // 호환 길: 판독을 기다려 결과를 준다
  if (!async) return { result: await out.wait() };
  return { queued: out.queued };
}
