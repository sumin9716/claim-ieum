/**
 * S3 작업 스레드 (STACK-SPEC §6 · B04). 서류 이미지 보관 계층(src/lib/blob/s3.ts)이 연다. 번들에 넣지 않고 실행 때 경로로 연다 — 그래서 .cjs 다
 * (PostgreSQL 작업 스레드 src/lib/db/pg-worker.cjs 와 같은 방식).
 *
 * 통로 둘:
 *   syncPort   주 스레드가 Atomics.wait 로 답을 기다리는 통로 (동기 API 를 지켜야 하는 곳: 시연 되돌리기의 접두사 비우기, 동기 이미지 읽기)
 *              답을 보낸 뒤 공유 깃발을 1 로 바꾸고 깨운다
 *   asyncPort  주 스레드가 Promise 로 기다리는 통로 (올리기·화면 이미지·지우기·고아 정리·헬스) — 주 스레드를 멈추지 않는다
 *
 * 받는 것: { id, op, timeoutMs, ... }  op = put {key, body, contentType} · get {key} · del {key} · delMany {keys} · clear {prefix} · list {prefix, token} · ping
 *   timeoutMs: 주 스레드가 기다리는 시간 — 지나면 그 요청을 그만둔다(abortSignal)
 * 보내는 것: { id, ok: true, ... } 또는 { id, error: { message, code, status } }
 * 쓰는 것은 모두 서버 쪽 암호화(SSE-S3, AES256)를 요청한다. 버킷은 비공개 — 주소를 화면에 내보내지 않는다(읽기는 앱의 이미지 API 가 권한을 본 뒤 내려 준다).
 */
"use strict";
const { workerData } = require("node:worker_threads");
const {
  S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, DeleteObjectsCommand, ListObjectsV2Command,
} = require("@aws-sdk/client-s3");

const { config, syncPort, asyncPort, signal } = workerData;
const flag = new Int32Array(signal);

const client = new S3Client({
  region: config.region || "ap-northeast-2",
  // 로컬 에뮬레이터(moto 등): 주소가 있으면 경로 방식(http://host/bucket/key)
  ...(config.endpoint ? { endpoint: config.endpoint, forcePathStyle: true } : {}),
  // 에뮬레이터가 새 기본 체크섬(CRC32)을 모를 수 있어, 꼭 필요한 요청(DeleteObjects)에만 붙인다
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
  maxAttempts: 3,
});
const Bucket = config.bucket;

const errorOf = (e) => ({
  message: e && e.message ? String(e.message) : String(e),
  code: (e && (e.name || e.Code || e.code)) || "S3",
  status: e && e.$metadata ? e.$metadata.httpStatusCode : undefined,
});

async function bytesOf(body) {
  if (!body) return new Uint8Array(0);
  if (typeof body.transformToByteArray === "function") return body.transformToByteArray();
  const chunks = [];
  for await (const c of body) chunks.push(Buffer.from(c));
  return new Uint8Array(Buffer.concat(chunks));
}

async function run(m) {
  // 주 스레드가 기다리는 만큼만 한다 — 시간이 지나면 이 요청(재시도 포함)도 그만둔다 (늦게 끝난 요청이 쌓이지 않게, 검증 VDB-2)
  const abortSignal = m.timeoutMs > 0 ? AbortSignal.timeout(m.timeoutMs) : undefined;
  const send = (command) => client.send(command, abortSignal ? { abortSignal } : undefined);
  switch (m.op) {
    case "put": {
      const Body = Buffer.from(m.body.buffer, m.body.byteOffset, m.body.byteLength);
      await send(new PutObjectCommand({
        Bucket, Key: m.key, Body, ContentType: m.contentType || "application/octet-stream", ServerSideEncryption: "AES256",
        // 개인 서류: 어떤 캐시에도 남기지 않는다 (객체는 앱만 읽지만, 혹시 주소가 새어도 캐시되지 않게)
        CacheControl: "private, no-store",
      }));
      return { ok: true };
    }
    case "get": {
      try {
        const r = await send(new GetObjectCommand({ Bucket, Key: m.key }));
        const body = await bytesOf(r.Body);
        // 복사본을 넘긴다(transfer) — 큰 이미지를 두 번 복제하지 않게
        const copy = new Uint8Array(body.byteLength);
        copy.set(body);
        return { ok: true, found: true, body: copy, transfer: [copy.buffer] };
      } catch (e) {
        if (e && (e.name === "NoSuchKey" || (e.$metadata && e.$metadata.httpStatusCode === 404))) return { ok: true, found: false };
        throw e;
      }
    }
    case "del": {
      await send(new DeleteObjectCommand({ Bucket, Key: m.key }));
      return { ok: true };
    }
    case "list": {
      const r = await send(new ListObjectsV2Command({ Bucket, Prefix: m.prefix, ContinuationToken: m.token || undefined, MaxKeys: m.max || 1000 }));
      return {
        ok: true,
        items: (r.Contents || []).map((o) => ({ key: o.Key, size: o.Size || 0, lastModified: o.LastModified ? o.LastModified.getTime() : 0 })),
        next: r.IsTruncated ? r.NextContinuationToken || null : null,
      };
    }
    case "delMany": {
      // 고른 키들을 지운다 (시연 되돌리기 뒤 — 행이 없는 객체). 한 번에 1000개까지
      let deleted = 0;
      for (let i = 0; i < m.keys.length; i += 1000) {
        const keys = m.keys.slice(i, i + 1000).map((Key) => ({ Key }));
        const d = await send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: keys, Quiet: true } }));
        if (d.Errors && d.Errors.length) throw new Error(`객체 ${d.Errors.length}개를 지우지 못했어요: ${d.Errors[0].Code} ${d.Errors[0].Message}`);
        deleted += keys.length;
      }
      return { ok: true, deleted };
    }
    case "clear": {
      // 접두사 아래를 모두 지운다 (시연 되돌리기 — DB 의 서류 행이 모두 사라졌다). 빈 접두사는 받지 않는다(버킷 전체를 지우지 않게)
      if (!m.prefix) throw new Error("비울 접두사가 없어요");
      let token;
      let deleted = 0;
      for (;;) {
        const r = await send(new ListObjectsV2Command({ Bucket, Prefix: m.prefix, ContinuationToken: token }));
        const keys = (r.Contents || []).map((o) => ({ Key: o.Key }));
        if (keys.length) {
          const d = await send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: keys, Quiet: true } }));
          if (d.Errors && d.Errors.length) throw new Error(`객체 ${d.Errors.length}개를 지우지 못했어요: ${d.Errors[0].Code} ${d.Errors[0].Message}`);
          deleted += keys.length;
        }
        if (!r.IsTruncated) break;
        token = r.NextContinuationToken;
      }
      return { ok: true, deleted };
    }
    case "ping": {
      // 쓰기 없는 확인: 서비스가 쓰는 접두사 아래를 한 건만 나열한다 (IAM 은 이 접두사의 ListBucket 만 준다 — HeadBucket 은 접두사 조건에 걸린다)
      await send(new ListObjectsV2Command({ Bucket, Prefix: config.prefix, MaxKeys: 1 }));
      return { ok: true };
    }
    default:
      throw new Error(`모르는 요청: ${m.op}`);
  }
}

function answer(port, sync, m) {
  run(m).then(
    (r) => {
      const { transfer, ...rest } = r;
      port.postMessage({ ...rest, id: m.id }, transfer || []);
      if (sync) { Atomics.store(flag, 0, 1); Atomics.notify(flag, 0); }
    },
    (e) => {
      port.postMessage({ id: m.id, error: errorOf(e) });
      if (sync) { Atomics.store(flag, 0, 1); Atomics.notify(flag, 0); }
    },
  );
}

syncPort.on("message", (m) => answer(syncPort, true, m));
asyncPort.on("message", (m) => answer(asyncPort, false, m));
