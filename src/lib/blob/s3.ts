/**
 * S3 보관 (BLOB_STORE=s3). AWS SDK 는 작업 스레드(s3-worker.cjs)에서만 돈다 — 번들에 넣지 않고 실행 때 경로로 연다.
 *
 * 부르는 길 둘:
 *   callAsync()  Promise 로 기다린다 — 주 스레드를 멈추지 않는다. 올리기·화면 이미지·서류 검토의 읽기·지우기·고아 정리·헬스
 *   callSync()   답이 올 때까지 주 스레드를 멈춘다(Atomics.wait) — 동기 API 를 지켜야 하는 곳만: 시연 되돌리기(resetDemo)의 접두사 비우기,
 *                동기 이미지 읽기(docImage — 시험과 옛 호출부). PostgreSQL 드라이버(src/lib/db/pg.ts)와 같은 방식
 */
import path from "node:path";
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from "node:worker_threads";

export interface S3Config {
  bucket: string;
  prefix: string;
  region: string;
  endpoint: string | null;
}

export interface S3Item { key: string; size: number; lastModified: number }

type Req =
  | { op: "put"; key: string; body: Uint8Array; contentType: string }
  | { op: "get"; key: string }
  | { op: "del"; key: string }
  | { op: "list"; prefix: string; token?: string | null; max?: number }
  | { op: "delMany"; keys: string[] }
  | { op: "clear"; prefix: string }
  | { op: "ping" };

interface Reply {
  id: number;
  ok?: boolean;
  found?: boolean;
  body?: Uint8Array;
  items?: S3Item[];
  next?: string | null;
  deleted?: number;
  error?: { message: string; code?: string; status?: number };
}

/**
 * 한 요청을 기다리는 최대 시간. 작업 스레드도 같은 시간에 그 요청을 그만둔다(abortSignal — 늦게 끝난 요청이 쌓이지 않게).
 * 전에는 60초였다 — S3 가 답하지 않으면 올리기가 60초 '읽는 중'에 머물렀고, 동기 호출(되돌리기)은 서버 전체를 60초 멈췄다(검증 VDB-2·3)
 */
export const WAIT_MS = 15_000;
/** 서류 이미지 한 장 쓰기의 제한 (올리기가 '읽는 중'에 머무는 시간의 상한 — 넘으면 '사진을 보관하지 못했어요') */
export const PUT_WAIT_MS = 10_000;

export class BlobError extends Error {
  code?: string;
  status?: number;
  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = "BlobError";
    this.code = code;
    this.status = status;
  }
}

/** 작업 스레드 파일. 번들에 넣지 않고 실행 때 연다(Next 의 outputFileTracingIncludes 가 배포 산출물에 넣는다) */
export const s3WorkerFile = () => path.join(process.cwd(), "src", "lib", "blob", "s3-worker.cjs");

export class S3Bridge {
  private worker: Worker;
  private syncPort: MessagePort;
  private asyncPort: MessagePort;
  private flag: Int32Array;
  private seq = 0;
  private waiting = new Map<number, { resolve: (r: Reply) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  closed = false;

  constructor(readonly config: S3Config) {
    const signal = new SharedArrayBuffer(4);
    this.flag = new Int32Array(signal);
    const sync = new MessageChannel();
    const asyncCh = new MessageChannel();
    this.syncPort = sync.port1;
    this.asyncPort = asyncCh.port1;
    this.worker = new Worker(s3WorkerFile(), {
      workerData: { config, syncPort: sync.port2, asyncPort: asyncCh.port2, signal },
      transferList: [sync.port2, asyncCh.port2],
    });
    this.worker.on("error", (e: Error) => {
      for (const [, w] of this.waiting) { clearTimeout(w.timer); w.reject(new BlobError(`S3 작업 스레드 오류: ${e.message}`, "WORKER")); }
      this.waiting.clear();
      this.closed = true;
    });
    this.asyncPort.on("message", (r: Reply) => {
      const w = this.waiting.get(r.id);
      if (!w) return;
      this.waiting.delete(r.id);
      clearTimeout(w.timer);
      if (!this.waiting.size) this.asyncPort.unref();
      if (r.error) w.reject(new BlobError(r.error.message, r.error.code, r.error.status));
      else w.resolve(r);
    });
    // 기다리는 요청이 없으면 프로세스가 끝나는 것을 막지 않는다
    this.worker.unref();
    this.syncPort.unref();
    this.asyncPort.unref();
  }

  /** 답이 올 때까지 주 스레드를 멈춘다 */
  callSync(msg: Req, timeoutMs = WAIT_MS): Reply {
    if (this.closed) throw new BlobError("S3 보관 계층이 닫혔어요");
    const id = ++this.seq;
    Atomics.store(this.flag, 0, 0);
    this.syncPort.postMessage({ ...msg, id, timeoutMs });
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      Atomics.store(this.flag, 0, 0);
      const m = receiveMessageOnPort(this.syncPort);
      if (m) {
        const r = m.message as Reply;
        if (r.id !== id) continue; // 시간 제한에 걸렸던 옛 요청의 늦은 답
        if (r.error) throw new BlobError(r.error.message, r.error.code, r.error.status);
        return r;
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new BlobError(`S3 가 ${Math.round(timeoutMs / 1000)}초 동안 답하지 않았어요`, "TIMEOUT");
      Atomics.wait(this.flag, 0, 0, Math.min(left, 1000));
    }
  }

  /** Promise 로 기다린다 (주 스레드를 멈추지 않는다) */
  callAsync(msg: Req, timeoutMs = WAIT_MS): Promise<Reply> {
    if (this.closed) return Promise.reject(new BlobError("S3 보관 계층이 닫혔어요"));
    const id = ++this.seq;
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        if (!this.waiting.size) this.asyncPort.unref();
        reject(new BlobError(`S3 가 ${Math.round(timeoutMs / 1000)}초 동안 답하지 않았어요`, "TIMEOUT"));
      }, timeoutMs);
      timer.unref?.();
      this.waiting.set(id, { resolve, reject, timer });
      // 기다리는 동안은 프로세스가 끝나지 않게(스크립트가 답을 받기 전에 끝나지 않게)
      this.asyncPort.ref();
      this.asyncPort.postMessage({ ...msg, id, timeoutMs });
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const [, w] of this.waiting) { clearTimeout(w.timer); w.reject(new BlobError("S3 보관 계층이 닫혔어요")); }
    this.waiting.clear();
    void this.worker.terminate();
  }
}
