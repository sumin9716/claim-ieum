/**
 * 서류 이미지 보관 계층 (STACK-SPEC §6 · B04). 드라이버 둘:
 *   db (기본)  지금 그대로 — 이미지 바이트를 ci_docs.image 열에 둔다
 *   s3         BLOB_STORE=s3 — 이미지는 S3 비공개 버킷에(서버 쪽 암호화 요청), ci_docs.image 열에는 짧은 가리킴만 둔다
 *
 * ci_docs.image 열의 값 = '이미지 바이트' 또는 '가리킴'(ASCII `ci-blob:s3:<객체 키>`). 표 구조를 바꾸지 않으므로
 *   - 길이 0 = 이미지 없음 (지운·거부·중복·읽는 중) — hasDocImage 의 뜻이 두 드라이버에서 같다
 *   - db 로 쌓인 옛 이미지는 s3 로 바꾼 뒤에도 그대로 읽힌다(열에 바이트가 있으면 그것을 쓴다)
 *   - 가리킴은 PNG(\x89PNG)·JPEG(\xFF\xD8)·WebP(RIFF)·GIF 등 이미지 머리와 겹치지 않는다
 * 객체 키 = `<S3_PREFIX><userId>/<docId>` — docId 는 무작위(doc_ + 14자리 16진). 키는 화면·응답에 나가지 않는다:
 * 읽기는 지금처럼 앱의 이미지 API(/api/docs/[id]/image)가 로그인·대신 보기 권한을 확인한 뒤 내려 준다(공개 주소·미리 서명한 주소 없음).
 *
 * 동기/비동기: 이미지를 쓰고 읽는 곳은 비동기(올리기·화면 이미지·검토 읽기 — 주 스레드를 멈추지 않는다)로 부르고,
 * 동기 API 를 지켜야 하는 곳(동기 docImage — 시험과 옛 호출부)만 작업 스레드를 Atomics.wait 로 기다린다(s3.ts).
 * 시연 되돌리기(resetDemo)의 객체 비우기는 기다리지 않는다 — 뒤에서 돌고, 실패는 기록과 /api/health 의 blob.cleanup 으로 알린다(검증 VDB-3).
 * 시간 제한: 요청 하나 15초, 이미지 쓰기 10초 (s3.ts WAIT_MS·PUT_WAIT_MS — 작업 스레드도 그때 요청을 그만둔다).
 * 지우기는 DB 쪽(열 비우기·행 지우기)을 먼저 하고, 객체는 그 동기 실행이 끝난 뒤(트랜잭션이 끝난 뒤) 지운다 — 그때도 아직 그 행이
 * 같은 가리킴을 갖고 있으면(트랜잭션이 되돌려짐) 지우지 않는다. 놓친 객체는 고아 정리(sweepOrphans · npm run blob:sweep)가 줍는다.
 */
import { BlobError, PUT_WAIT_MS, S3Bridge, type S3Config, type S3Item } from "./s3";

export { BlobError } from "./s3";
export type BlobDriver = "db" | "s3";

/** BLOB_STORE: db(기본) | s3. 다른 값은 설정 오류로 본다 */
export function blobDriver(): BlobDriver {
  const v = (process.env.BLOB_STORE ?? "").trim().toLowerCase();
  if (!v || v === "db") return "db";
  if (v === "s3") return "s3";
  throw new BlobError(`BLOB_STORE 는 db 또는 s3 여야 해요 (지금: ${v})`, "CONFIG");
}

/** S3 설정 (S3_BUCKET 필수, S3_PREFIX 기본 docs/, AWS_REGION, S3_ENDPOINT — 있으면 경로 방식) */
export function s3Config(): S3Config {
  const bucket = process.env.S3_BUCKET?.trim();
  if (!bucket) throw new BlobError("BLOB_STORE=s3 에는 S3_BUCKET 이 필요해요", "CONFIG");
  let prefix = (process.env.S3_PREFIX ?? "docs/").trim().replace(/^\/+/, "");
  // 버킷 전체를 비우지 않게 빈 접두사는 받지 않는다(resetDemo 가 접두사 아래를 비운다)
  if (!prefix) throw new BlobError("S3_PREFIX 가 비어 있어요 — 예: docs/", "CONFIG");
  if (!prefix.endsWith("/")) prefix += "/";
  return {
    bucket, prefix,
    region: process.env.AWS_REGION?.trim() || process.env.AWS_DEFAULT_REGION?.trim() || "ap-northeast-2",
    endpoint: process.env.S3_ENDPOINT?.trim() || null,
  };
}

// ───────────────────────── 가리킴 ─────────────────────────

const REF_HEAD = "ci-blob:s3:";
const REF_HEAD_BYTES = Buffer.from(REF_HEAD, "ascii");
/** 가리킴의 최대 길이 — 이보다 긴 열 값은 이미지 바이트다 (지울 때 가리킴만 읽으려고 길이로 거른다) */
export const MAX_REF_BYTES = 512;

export function isBlobRef(col: Uint8Array | null | undefined): boolean {
  if (!col || col.byteLength <= REF_HEAD_BYTES.length || col.byteLength > MAX_REF_BYTES) return false;
  for (let i = 0; i < REF_HEAD_BYTES.length; i++) if (col[i] !== REF_HEAD_BYTES[i]) return false;
  return true;
}

export const refOf = (key: string): Uint8Array => new Uint8Array(Buffer.from(REF_HEAD + key, "utf8"));

export function keyOfRef(col: Uint8Array | null | undefined): string | null {
  if (!isBlobRef(col)) return null;
  return Buffer.from(col!.buffer, col!.byteOffset, col!.byteLength).toString("utf8").slice(REF_HEAD.length);
}

/** 서류 이미지의 객체 키: <prefix><userId>/<docId>. 이름에 쓸 수 없는 글자는 받지 않는다 */
export function imageKey(userId: string, docId: string, prefix = s3Config().prefix): string {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(docId)) throw new BlobError(`서류 번호가 올바르지 않아요: ${docId}`, "KEY");
  if (!/^[A-Za-z0-9_.@-]{1,120}$/.test(userId)) throw new BlobError("사용자 번호를 객체 키에 쓸 수 없어요", "KEY");
  return `${prefix}${userId}/${docId}`;
}

/** 키에서 사용자·서류 번호를 읽는다 (고아 정리) */
export function parseImageKey(key: string, prefix: string): { userId: string; docId: string } | null {
  if (!key.startsWith(prefix)) return null;
  const m = /^([A-Za-z0-9_.@-]{1,120})\/([A-Za-z0-9_-]{1,80})$/.exec(key.slice(prefix.length));
  return m ? { userId: m[1], docId: m[2] } : null;
}

// ───────────────────────── 작업 스레드 ─────────────────────────

const g = globalThis as unknown as {
  __claimIeumS3?: S3Bridge;
  __claimIeumBlobJobs?: Set<Promise<void>>;
  __claimIeumBlobUnattached?: Map<string, number>;
};

/** S3 다리 — 프로세스에 하나(개발 서버가 모듈을 다시 읽어도). 설정이 바뀌면(시험이 접두사를 바꿈) 새로 연다 */
function bridge(): S3Bridge {
  const cfg = s3Config();
  const b = g.__claimIeumS3;
  if (b && !b.closed && JSON.stringify(b.config) === JSON.stringify(cfg)) return b;
  b?.close();
  g.__claimIeumS3 = new S3Bridge(cfg);
  return g.__claimIeumS3;
}

/** 열어 둔 작업 스레드를 닫는다 (시험·스크립트 끝) */
export function closeBlob(): void {
  g.__claimIeumS3?.close();
  g.__claimIeumS3 = undefined;
}

const jobs = (): Set<Promise<void>> => (g.__claimIeumBlobJobs ??= new Set());

// ───────────────────────── 쓰고 아직 행에 붙이지 않은 객체 ─────────────────────────
//
// 객체는 먼저 쓰고(keepImage) 가리킴은 그 뒤에 행에 넣는다(받은 서류는 행째 새로 넣는다). 그 사이의 객체는 '행이 없는 객체'로
// 보이지만 고아가 아니다. 시연 되돌리기의 뒤에서 도는 비우기(resetBlobs)가 그 틈에 나열하면 방금 쓴 받은 서류의 객체를 지웠다 —
// 그 서류는 판독 없이 '이미지가 없어요'로 끝나 자동 다시 읽기도 돌지 않고, 다시 읽기로도 되살릴 수 없었다.
// 그래서 이 프로세스가 쓰기 시작한 키를 행에 붙을 때까지(또는 지울 때까지) 적어 두고 비우기는 그 키를 남긴다.
// 붙지 못한 채 남은 객체는 고아 정리(sweepOrphans — 1시간 여유)가 줍는다. 다른 프로세스가 쓰는 중인 객체는 모른다(남은 한계).

/** 적어 둔 키를 믿는 시간 — 부르는 쪽이 붙이지도 지우지도 못하고 멈췄을 때 표가 커지지 않게 (모의 규칙: 쓰기 제한 10초보다 넉넉히) */
const UNATTACHED_TTL_MS = 10 * 60_000;
const unattached = (): Map<string, number> => (g.__claimIeumBlobUnattached ??= new Map());

/** 이 프로세스가 쓰고(쓰는 중이고) 아직 행에 붙이지 않은 객체 키인가 */
function isUnattached(key: string, now = Date.now()): boolean {
  const at = unattached().get(key);
  if (at === undefined) return false;
  if (now - at <= UNATTACHED_TTL_MS) return true;
  unattached().delete(key);
  return false;
}

/** 가리킴을 서류 행에 넣었다(또는 그 객체를 버린다) — 이제 그 객체의 쓰임은 행이 말한다 (claims/store 의 insertDoc·attachDocImage) */
export function markAttached(col: Uint8Array | null | undefined): void {
  const key = keyOfRef(col);
  if (key) unattached().delete(key);
}

// ───────────────────────── 열 값 ↔ 이미지 ─────────────────────────

/**
 * 보관할 이미지를 받아 ci_docs.image 열에 넣을 값을 돌려준다. db: 바이트 그대로 · s3: 객체를 쓰고(서버 쪽 암호화) 가리킴.
 * s3 에서는 이 호출이 끝나야 객체가 있다 — 열에 가리킴을 넣는 일은 부르는 쪽이 한다(못 넣으면 discardObject).
 * 쓰지 못하면(연결 거부·오류·10초 안에 답이 없음) BlobError 를 던진다. 그때 객체가 실제로는 쓰였을 수도 있어(답만 늦음) 뒤에서 한 번 지워 본다
 */
export async function keepImage(userId: string, docId: string, image: Uint8Array, mime: string): Promise<Uint8Array> {
  if (blobDriver() === "db") return image;
  const key = imageKey(userId, docId);
  const b = bridge();
  // 쓰기를 보내기 전에 적는다 — 쓰는 사이에 비우기가 나열해도 남긴다
  unattached().set(key, Date.now());
  try {
    await b.callAsync({ op: "put", key, body: image, contentType: mime }, PUT_WAIT_MS);
  } catch (e) {
    // 가리킴은 아무 행에도 붙지 않았다 — 남았을지 모를 객체를 지운다(실패하면 고아 정리가 줍는다)
    unattached().delete(key);
    forgetImage(refOf(key), () => false);
    throw e instanceof BlobError ? e : new BlobError(e instanceof Error ? e.message : String(e), "S3");
  }
  return refOf(key);
}

/** 열 값에서 이미지를 읽는다 (주 스레드를 멈추지 않는다). 객체가 없으면 null */
export async function readImage(col: Uint8Array): Promise<Buffer | null> {
  const key = keyOfRef(col);
  if (!key) return Buffer.from(col);
  const r = await bridge().callAsync({ op: "get", key });
  return r.found && r.body ? Buffer.from(r.body.buffer, r.body.byteOffset, r.body.byteLength) : null;
}

/** 열 값에서 이미지를 읽는다 — 동기 (s3 면 답이 올 때까지 주 스레드를 멈춘다). 객체가 없으면 null */
export function readImageSync(col: Uint8Array): Buffer | null {
  const key = keyOfRef(col);
  if (!key) return Buffer.from(col);
  const r = bridge().callSync({ op: "get", key });
  return r.found && r.body ? Buffer.from(r.body.buffer, r.body.byteOffset, r.body.byteLength) : null;
}

/**
 * 열에서 빠진(또는 행째 지운) 가리킴의 객체를 지운다 — 지금의 동기 실행(트랜잭션)이 끝난 뒤에.
 * 그때 stillUsed() 가 참이면(트랜잭션이 되돌려져 행이 아직 그 가리킴을 가짐) 지우지 않는다. 바이트(db)면 할 일이 없다.
 * 실패는 기록만 한다 — 남은 객체는 고아 정리가 줍는다
 */
export function forgetImage(col: Uint8Array | null | undefined, stillUsed: () => boolean): void {
  const key = keyOfRef(col);
  if (!key) return;
  const set = jobs();
  const job: Promise<void> = Promise.resolve()
    .then(async () => {
      if (stillUsed()) return;
      await bridge().callAsync({ op: "del", key });
    })
    .catch((e) => console.error("서류 이미지 객체를 지우지 못했어요 — 고아 정리(npm run blob:sweep)가 지워요", e instanceof Error ? e.message : e))
    .finally(() => set.delete(job));
  set.add(job);
}

/** 쓴 객체를 바로 지운다 (가리킴을 열에 넣지 못했을 때 — 판정 사이에 서류가 지워짐·되돌리기 등) */
export async function discardObject(col: Uint8Array): Promise<void> {
  const key = keyOfRef(col);
  if (!key) return;
  unattached().delete(key);
  try {
    await bridge().callAsync({ op: "del", key });
  } catch (e) {
    console.error("쓰고 쓰지 않은 서류 이미지 객체를 지우지 못했어요 — 고아 정리가 지워요", e instanceof Error ? e.message : e);
  }
}

/** 미뤄 둔 객체 지우기가 끝날 때까지 기다린다 (시험·스크립트) */
export async function flushBlobJobs(): Promise<void> {
  const set = jobs();
  while (set.size) await Promise.allSettled([...set]);
}

/** 마지막 되돌리기의 객체 비우기 — 실패했으면 /api/health 의 blob.cleanup 이 'failed' (다음 비우기가 성공할 때까지) */
let lastCleanup: { at: number; ok: boolean } | null = null;

/**
 * 시연 되돌리기(resetDemo): s3 면 접두사 아래의 객체를 지운다 — DB 의 서류 행이 모두 사라졌으므로 그 아래 객체는 고아다.
 * 기다리지 않는다(검증 VDB-3): 전에는 답이 올 때까지 주 스레드를 멈췄고(S3 가 답하지 않으면 서버 전체가 60초 멈춤),
 * S3 에 닿지 않으면 DB 를 이미 되돌린 뒤에 예외를 던져 /api/demo/reset 이 500 을 돌려주면서 자료는 지워진 상태가 됐다.
 * 이제 DB 되돌리기는 그대로 성공하고, 객체 비우기는 뒤에서 돈다. 실패는 기록하고(남은 객체는 npm run blob:sweep 이 줍는다)
 * /api/health 의 blob.cleanup: "failed" 로 따로 알린다.
 * 뒤에서 도는 사이에 새로 올린 서류의 객체를 지우지 않게, 그 서류 행이 있는 키는 남긴다(행이 없는 키·꼴이 다른 키만 지운다).
 * 쓰고 아직 행에 붙이지 않은 키(보내기의 받은 서류 — 객체를 쓴 뒤에 행을 넣는다)도 남긴다(markAttached).
 * 돌려주는 Promise 는 실패해도 거부되지 않는다(지운 수, 실패면 0). db 면 할 일이 없다(행과 함께 사라졌다)
 */
export function resetBlobs(): Promise<number> {
  let b: S3Bridge;
  let prefix: string;
  try {
    if (blobDriver() !== "s3") return Promise.resolve(0);
    b = bridge();
    prefix = s3Config().prefix;
  } catch (e) {
    lastCleanup = { at: Date.now(), ok: false };
    console.error("시연 되돌리기: S3 설정이 틀려 서류 이미지 객체를 비우지 못했어요 — DB 는 되돌렸어요", e instanceof Error ? e.message : e);
    return Promise.resolve(0);
  }
  const work = (async () => {
    // 서류 표(claims/store)는 이 모듈을 부른다 — 서로 부르는 고리를 만들지 않게 쓸 때 연다
    const { docImageRefState } = await import("../claims/store");
    let deleted = 0;
    let token: string | null = null;
    do {
      const page = await b.callAsync({ op: "list", prefix, token });
      // 고르기와 지우기 요청 사이에는 기다림이 없다 — 그사이 새로 쓰기 시작한 키는 나열에 없던 키다(서류 번호는 무작위)
      const doomed = (page.items ?? []).filter((o) => {
        const who = parseImageKey(o.key, prefix);
        if (!who) return true;
        return !isUnattached(o.key) && docImageRefState(who.docId, who.userId, refOf(o.key)) === "none";
      }).map((o) => o.key);
      if (doomed.length) deleted += (await b.callAsync({ op: "delMany", keys: doomed })).deleted ?? 0;
      token = page.next ?? null;
    } while (token);
    return deleted;
  })();
  const set = jobs();
  const job: Promise<number> = work.then(
    (n) => {
      lastCleanup = { at: Date.now(), ok: true };
      return n;
    },
    (e) => {
      lastCleanup = { at: Date.now(), ok: false };
      console.error(
        "시연 되돌리기: S3 의 서류 이미지 객체를 비우지 못했어요 — DB 는 되돌렸어요. 남은 객체는 고아 정리(npm run blob:sweep)가 지워요",
        e instanceof Error ? e.message : e,
      );
      return 0;
    },
  );
  const tracked: Promise<void> = job.then(() => undefined).finally(() => set.delete(tracked));
  set.add(tracked);
  return job;
}

/** 시험 정리용: 이 서비스의 접두사 아래를 모두 지운다(행이 있어도) — 기다린다, 실패하면 던진다 */
export async function clearPrefix(): Promise<number> {
  if (blobDriver() !== "s3") return 0;
  return (await bridge().callAsync({ op: "clear", prefix: s3Config().prefix }, 60_000)).deleted ?? 0;
}

/** 객체 하나를 지운다 (고아 정리) — 이 서비스의 접두사 아래만 */
export async function deleteKey(key: string): Promise<void> {
  if (!key.startsWith(s3Config().prefix)) throw new BlobError("접두사 밖의 객체는 지우지 않아요", "KEY");
  await bridge().callAsync({ op: "del", key });
}

/** 시험용: 객체가 있는가 · 읽기 (접두사 밖은 읽지 않는다) */
export async function objectBytes(key: string): Promise<Buffer | null> {
  if (!key.startsWith(s3Config().prefix)) throw new BlobError("접두사 밖의 객체는 읽지 않아요", "KEY");
  const r = await bridge().callAsync({ op: "get", key });
  return r.found && r.body ? Buffer.from(r.body.buffer, r.body.byteOffset, r.body.byteLength) : null;
}

/** 시험·고아 정리용: 객체를 쓴다 (서버 쪽 암호화) */
export async function putKey(key: string, body: Uint8Array, contentType = "application/octet-stream"): Promise<void> {
  if (!key.startsWith(s3Config().prefix)) throw new BlobError("접두사 밖에는 쓰지 않아요", "KEY");
  await bridge().callAsync({ op: "put", key, body, contentType });
}

/** 접두사 아래 객체 목록 (쪽 단위) */
export async function listObjects(token?: string | null): Promise<{ items: S3Item[]; next: string | null }> {
  const r = await bridge().callAsync({ op: "list", prefix: s3Config().prefix, token: token ?? null });
  return { items: r.items ?? [], next: r.next ?? null };
}

// ───────────────────────── 헬스 ─────────────────────────

const HEALTH_TTL_MS = 10_000;
const HEALTH_TIMEOUT_MS = 2_000;
let healthCache: { at: number; ok: boolean; error?: string } | null = null;

/**
 * 보관 계층이 쓸 수 있는가 (/api/health). 쓰기 없음: s3 면 접두사 아래를 한 건만 나열한다(2초 제한, 10초 기억).
 * error 는 설정·연결 오류의 종류만(비밀값·키 없음)
 */
export async function blobHealth(): Promise<{ driver: BlobDriver | "invalid"; ok: boolean; error?: string; cleanup?: "failed" }> {
  let driver: BlobDriver;
  try {
    driver = blobDriver();
  } catch {
    return { driver: "invalid", ok: false, error: "config" };
  }
  if (driver === "db") return { driver, ok: true };
  // 마지막 되돌리기의 객체 비우기가 실패했으면 따로 알린다 (DB 되돌리기는 성공했다 — resetBlobs)
  const cleanup = lastCleanup && !lastCleanup.ok ? { cleanup: "failed" as const } : {};
  const now = Date.now();
  if (healthCache && now - healthCache.at < HEALTH_TTL_MS) return { driver, ok: healthCache.ok, ...(healthCache.error ? { error: healthCache.error } : {}), ...cleanup };
  let ok = false;
  let error: string | undefined;
  try {
    await bridge().callAsync({ op: "ping" }, HEALTH_TIMEOUT_MS);
    ok = true;
  } catch (e) {
    error = e instanceof BlobError ? (e.code === "CONFIG" ? "config" : e.code === "TIMEOUT" ? "timeout" : "unreachable") : "unreachable";
  }
  healthCache = { at: now, ok, error };
  return { driver, ok, ...(error ? { error } : {}), ...cleanup };
}

/** 시험용: 헬스 기억을 비운다 */
export function forgetBlobHealth(): void {
  healthCache = null;
}
