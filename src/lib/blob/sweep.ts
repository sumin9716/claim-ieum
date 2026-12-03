/**
 * 고아 객체 정리 (B04). S3 보관(BLOB_STORE=s3)에서 DB 행이 가리키지 않는 객체를 지운다 — npm run blob:sweep.
 *
 * 객체가 고아가 되는 때: 미뤄 둔 지우기가 실패함(S3 일시 장애), 객체를 쓴 뒤 프로세스가 멈춤(가리킴을 붙이기 전), 밖에서 DB 를 되돌림.
 * 지우는 것: 키가 <prefix><userId>/<docId> 꼴이고, 그 서류 행이 이 객체를 가리키지 않으며, 마지막으로 쓴 지 grace 가 지난 것.
 *   grace(기본 1시간)는 '쓰고 아직 가리킴을 붙이지 않은' 객체(판독 직후·접수 직전, 보통 1초 안)를 지우지 않으려는 여유다.
 * 지우지 않는 것: 키 꼴이 다른 객체(foreign — 손으로 넣은 것일 수 있다) · 가리키는 객체 · grace 안의 객체.
 * 거꾸로, 가리킴은 있는데 객체가 없는 서류 행(dangling)은 세어서 알리기만 한다(이미지 API 는 404 '보관한 사진을 찾지 못했어요').
 * 버전 관리 버킷이면 지운 객체의 이전 판은 버킷 수명 주기(이전 판 만료 일수)가 없앤다 — infra 의 docsNoncurrentExpireDays.
 */
import { docImageRefs, docImageRefState } from "../claims/store";
import { BlobError, blobDriver, deleteKey, isBlobRef, keyOfRef, listObjects, parseImageKey, refOf, s3Config } from "./index";

export interface SweepResult {
  driver: "s3";
  prefix: string;
  scanned: number;
  kept: number;
  young: number;
  foreign: number;
  orphans: number;
  deleted: number;
  dangling: number;
  /** 지운(또는 dryRun 이면 지울) 키 — 앞의 20개만 */
  sample: string[];
  danglingSample: string[];
}

export const DEFAULT_GRACE_MS = 60 * 60 * 1000;

export async function sweepOrphans(opts: { graceMs?: number; dryRun?: boolean; now?: number } = {}): Promise<SweepResult> {
  if (blobDriver() !== "s3") throw new BlobError("고아 정리는 BLOB_STORE=s3 일 때만 해요 (db 보관은 행과 함께 사라져요)", "CONFIG");
  const cfg = s3Config();
  const grace = opts.graceMs ?? DEFAULT_GRACE_MS;
  const now = opts.now ?? Date.now();
  const out: SweepResult = {
    driver: "s3", prefix: cfg.prefix, scanned: 0, kept: 0, young: 0, foreign: 0, orphans: 0, deleted: 0, dangling: 0, sample: [], danglingSample: [],
  };
  const seen = new Set<string>();
  const doomed: string[] = [];
  let token: string | null = null;
  do {
    const page = await listObjects(token);
    for (const o of page.items) {
      out.scanned++;
      seen.add(o.key);
      const who = parseImageKey(o.key, cfg.prefix);
      if (!who) { out.foreign++; continue; }
      const state = docImageRefState(who.docId, who.userId, refOf(o.key));
      if (state === "held") { out.kept++; continue; }
      if (now - o.lastModified < grace) { out.young++; continue; }
      out.orphans++;
      doomed.push(o.key);
      if (out.sample.length < 20) out.sample.push(o.key);
    }
    token = page.next;
  } while (token);

  if (!opts.dryRun) {
    for (const key of doomed) {
      // 지우기 직전에 한 번 더 본다 — 목록을 읽는 사이 가리킴이 붙었으면 남긴다
      const who = parseImageKey(key, cfg.prefix)!;
      if (docImageRefState(who.docId, who.userId, refOf(key)) === "held") continue;
      await deleteKey(key);
      out.deleted++;
    }
  }

  for (const r of docImageRefs()) {
    if (!isBlobRef(r.image)) continue;
    const key = keyOfRef(r.image)!;
    if (!key.startsWith(cfg.prefix) || seen.has(key)) continue;
    out.dangling++;
    if (out.danglingSample.length < 20) out.danglingSample.push(r.id);
  }
  return out;
}
