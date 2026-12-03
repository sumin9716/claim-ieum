/**
 * 서류 이미지 보관 계층 (STACK-SPEC §6 · B04) — 두 드라이버(db · s3)에서 같은 시나리오:
 *   올리기 → 판독 → 화면 이미지(API, 권한) → 청구서 → 보내기(실손24 로 받은 서류도 보관 계층으로, 검토가 읽음) → 지우기
 *   거부·중복 서류의 이미지는 저장하지 않음, 동의 거두기·되돌리기(resetDemo)로 객체도 사라짐, 고아 정리, /api/health 의 blob 칸
 *
 * db 는 늘 돈다. s3 는 S3 에뮬레이터 주소가 있을 때만(기본 실행에서는 건너뜀):
 *   S3_TEST_ENDPOINT=http://127.0.0.1:55000 npx vitest run tests/blob.flow.test.ts     (moto: pip install "moto[server]" && moto_server -p 55000)
 *   S3_TEST_BUCKET(기본 claimieum-blob-test) — 없으면 만들고 버전 관리를 켠다(지운 객체의 이전 판을 보려고). 이 파일은 접두사 t/<pid>-<무작위>/ 만 쓰고 끝나면 비운다.
 * 판독(readDocument)은 대역이다 (tests/ui.r8.test.ts 와 같은 대역 — 서류 그림의 지문 → 정답을 읽은 결과).
 */
import { createHash, randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));
const ocr = vi.hoisted(() => ({ table: new Map<string, unknown>() }));
vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  const { createHash: hash } = await import("node:crypto");
  return {
    ...real,
    readDocument: async (image: Buffer) => {
      const p = ocr.table.get(hash("sha256").update(image).digest("hex"));
      if (!p) throw new Error("대역이 모르는 이미지");
      return JSON.parse(JSON.stringify(p));
    },
  };
});

import { GET as imageGet } from "@/app/api/docs/[id]/image/route";
import { GET as healthGet } from "@/app/api/health/route";
import {
  blobDriver, clearPrefix, closeBlob, flushBlobJobs, forgetBlobHealth, isBlobRef, keyOfRef, objectBytes, putKey,
} from "@/lib/blob";
import { sweepOrphans } from "@/lib/blob/sweep";
import {
  casesOf, claimView, docDetail, docImage, docImageAsync, draftClaim, findGaps, flushJobs, removeDoc, revokeConsent, sendClaim, uploadDoc,
  type CaseView,
} from "@/lib/claims";
import { docsOfUser } from "@/lib/claims/store";
import { getUser, type Ctx } from "@/lib/core";
import { get, resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc, docTypesOf, findHospitalByName, visitsOfPatient } from "@/lib/hospital";
import type { DocModel, DocType, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

// ───────────────────────── 준비 ─────────────────────────

const S3_ENDPOINT = process.env.S3_TEST_ENDPOINT?.trim() || "";
const BUCKET = process.env.S3_TEST_BUCKET?.trim() || "claimieum-blob-test";
const PREFIX = `t/${process.pid}-${randomBytes(4).toString("hex")}/`;

const login = (id: string) => {
  jar.cookies.clear();
  jar.cookies.set("sid", id);
};
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const KEYS: FieldKey[] = [
  "hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal",
];
function perfect(m: DocModel): ParsedDoc {
  const t = m.truth as unknown as Record<string, string | number | null>;
  const fields: Partial<Record<FieldKey, OcrField<string | number>>> = {};
  for (const k of KEYS) if (t[k] !== null && t[k] !== undefined) fields[k] = { value: t[k], confidence: 95, bbox: { x0: 100, y0: 100, x1: 400, y1: 140 }, raw: String(t[k]), origin: "ocr" };
  const money = m.truth.totalAmount !== null;
  return {
    docType: m.docType, typeConfidence: 95, kind: m.truth.kind, fields,
    rows: (m.truth.rows ?? []).map((r) => ({ ...r, confidence: 92 })),
    drugs: (m.truth.drugs ?? []).map((d) => ({ ...d })),
    checks: [
      { id: "quality", label: "사진 품질", ok: true, detail: "" },
      ...(money ? [{ id: "sum_total", label: "진료비 총액", ok: true, detail: "" }] : []),
      ...(money && m.docType !== "detail" ? [{ id: "sum_patient", label: "환자부담 총액", ok: true, detail: "" }] : []),
      ...(m.docType === "detail" ? [{ id: "rows_sum", label: "줄의 합", ok: true, detail: "" }, { id: "row_split", label: "줄 검산", ok: true, detail: "" }] : []),
    ],
    confidence: 91, width: 1654, height: 2339, angle: 0, lines: [], ms: 3,
  };
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
/** 진료 기록의 서류를 그리고, 대역이 그 그림을 '정답대로' 읽게 가르친다 (tweak 으로 읽은 결과를 바꿀 수 있다) */
function teachVisit(visitId: string, tweak?: (t: DocType, p: ParsedDoc) => void): Map<DocType, Buffer> {
  const out = new Map<DocType, Buffer>();
  for (const t of docTypesOf(visitId)) {
    const m = buildDoc(visitId, t);
    if (!m) continue;
    const img = renderDoc(m);
    const p = perfect(m);
    tweak?.(t, p);
    ocr.table.set(sha(img), p);
    out.set(t, img);
  }
  return out;
}
const visitOf = (uid: string, hospitalId: string, date: string) => visitsOfPatient(getUser(uid)!).find((v) => v.hospitalId === hospitalId && v.date === date)!;
const one = (uid: string, hospital: string, date: string) => casesOf(uid).find((c) => c.hospitalName === hospital && c.date === date)!;
const visitIdOf = (uid: string, c: CaseView) => c.visitId ?? visitOf(uid, findHospitalByName(c.hospitalName)!.id, c.date).id;
const K1 = () => one("u_kim", "수성튼튼정형외과의원", "2024-01-12");

/** ci_docs.image 열 그대로 (바이트 또는 가리킴) */
const column = (docId: string): Buffer => {
  const r = get<{ image: Uint8Array }>("SELECT image FROM ci_docs WHERE id = ?", docId);
  return Buffer.from(r?.image ?? new Uint8Array(0));
};
const getImage = (docId: string, q = "") =>
  imageGet(new Request(`http://localhost/api/docs/${docId}/image${q}`), { params: Promise.resolve({ id: docId }) });

// ── S3 에뮬레이터(moto)를 서명 없이 직접 본다 — 앱의 길과 따로, '정말 버킷에 무엇이 있는가'를 확인하려고 ──
const s3url = (path: string) => `${S3_ENDPOINT.replace(/\/$/, "")}/${BUCKET}${path}`;
async function ensureBucket() {
  const r = await fetch(s3url(""), { method: "PUT" });
  if (!r.ok && r.status !== 409) throw new Error(`버킷을 만들지 못했어요 ${r.status}`);
  const v = await fetch(s3url("?versioning"), {
    method: "PUT", body: '<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Enabled</Status></VersioningConfiguration>',
  });
  if (!v.ok) throw new Error(`버전 관리를 켜지 못했어요 ${v.status}`);
}
/** 접두사 아래 지금 있는 객체 키 */
async function keysUnder(prefix = PREFIX): Promise<string[]> {
  const xml = await (await fetch(s3url(`?list-type=2&prefix=${encodeURIComponent(prefix)}`))).text();
  return [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]).sort();
}
/** 그 키에 쓰인 적이 있는가(버전·삭제 표시 모두) — '저장하지 않았다'를 확인하려고 */
async function everWritten(key: string): Promise<{ versions: number; deleteMarkers: number }> {
  const xml = await (await fetch(s3url(`?versions&prefix=${encodeURIComponent(key)}`))).text();
  const count = (tag: string) => [...xml.matchAll(new RegExp(`<${tag}>[\\s\\S]*?<Key>([^<]+)</Key>[\\s\\S]*?</${tag}>`, "g"))].filter((m) => m[1] === key).length;
  return { versions: count("Version"), deleteMarkers: count("DeleteMarker") };
}
const objectUrl = (key: string) => s3url(`/${key.split("/").map(encodeURIComponent).join("/")}`);
/** 에뮬레이터는 서명을 검사하지 않는다 — 열쇠 모양의 머리만 있으면 주인으로 본다(이 시험에서 머리 정보만 보려고) */
const OWNER = { authorization: "AWS4-HMAC-SHA256 Credential=test/20261202/ap-northeast-2/s3/aws4_request, SignedHeaders=host, Signature=0" };
async function headObject(key: string): Promise<Headers> {
  return (await fetch(objectUrl(key), { method: "HEAD", headers: OWNER })).headers;
}

const DRIVERS: { name: "db" | "s3"; env: Record<string, string> }[] = [
  { name: "db", env: { BLOB_STORE: "db" } },
  {
    name: "s3",
    env: {
      BLOB_STORE: "s3", S3_BUCKET: BUCKET, S3_PREFIX: PREFIX, S3_ENDPOINT, AWS_REGION: "ap-northeast-2",
      // 에뮬레이터는 아무 열쇠나 받는다(실제 AWS 는 인스턴스 프로파일 — 비밀값을 저장소에 두지 않는다)
      AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID || "test", AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY || "test",
    },
  },
];

for (const drv of DRIVERS) {
  const s3 = drv.name === "s3";
  describe.skipIf(s3 && !S3_ENDPOINT)(`서류 이미지 보관 — ${drv.name} 드라이버`, () => {
    beforeAll(async () => {
      for (const [k, v] of Object.entries(drv.env)) vi.stubEnv(k, v);
      if (s3) await ensureBucket();
    });
    afterAll(async () => {
      if (s3) {
        await flushBlobJobs();
        await clearPrefix();
        closeBlob();
      }
      vi.unstubAllEnvs();
    });
    beforeEach(() => {
      for (const [k, v] of Object.entries(drv.env)) vi.stubEnv(k, v);
      resetDemo();
      ocr.table.clear();
      login("u_kim");
    });
    afterEach(async () => {
      vi.useRealTimers();
      await flushJobs();
    });

    it("드라이버가 설정대로다", () => {
      expect(blobDriver()).toBe(drv.name);
    });

    it("올리기 → 판독 → 화면 이미지(권한) → 청구서 → 보내기(받은 서류도 보관·검토) → 지우기", async () => {
      const kim = self("u_kim");
      findGaps(kim);

      // ① 올리기 → 판독: 쓸 수 있는 서류만 이미지를 보관한다
      const k1 = K1();
      const imgs = teachVisit(visitIdOf("u_kim", k1));
      const up = await uploadDoc(kim, imgs.get("receipt")!, "photo", { caseId: k1.id });
      expect(up.doc).toMatchObject({ status: "ok", docType: "receipt", readState: "done" });
      const shown = docImage(kim, up.doc.id);
      expect(shown.mime).toBe("image/png");
      expect(shown.image.subarray(0, 4).toString("hex")).toBe("89504e47");
      expect((await docImageAsync(kim, up.doc.id)).image.equals(shown.image)).toBe(true);
      const col = column(up.doc.id);
      const key = `${PREFIX}u_kim/${up.doc.id}`;
      if (s3) {
        // 열에는 가리킴만, 이미지는 버킷에 — 서버 쪽 암호화(SSE-S3)로
        expect(isBlobRef(col)).toBe(true);
        expect(keyOfRef(col)).toBe(key);
        expect(col.length).toBeLessThan(200);
        expect((await objectBytes(key))!.equals(shown.image)).toBe(true);
        const h = await headObject(key);
        expect(h.get("x-amz-server-side-encryption")).toBe("AES256");
        expect(h.get("content-type")).toBe("image/png");
        // 비공개 객체: 서명 없는 요청(공개 주소)으로는 읽히지 않는다 (에뮬레이터 기준 — 실제 버킷은 공개 차단, infra)
        expect((await fetch(objectUrl(key))).status).toBe(403);
      } else {
        expect(isBlobRef(col)).toBe(false);
        expect(col.equals(shown.image)).toBe(true);
      }

      // ② 화면 이미지: 앱의 API 가 권한을 본 뒤 내려 준다 (공개·미리 서명한 주소 없음)
      const res = await getImage(up.doc.id);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(Buffer.from(await res.arrayBuffer()).equals(shown.image)).toBe(true);
      const small = await getImage(up.doc.id, "?w=320");
      expect(small.status).toBe(200);
      expect(small.headers.get("content-type")).toBe("image/jpeg");
      // 화면이 받는 서류 자료에 객체 키·버킷·가리킴이 나가지 않는다
      const detail = JSON.stringify(docDetail(kim, up.doc.id));
      for (const leak of ["ci-blob", BUCKET, PREFIX, "s3:"]) expect(detail).not.toContain(leak);
      // 다른 사람은 볼 수 없다 — 남의 서류는 있는지도 알리지 않는다(404, 앱의 기존 규칙)
      login("u_lee");
      const other = await getImage(up.doc.id);
      expect(other.status).toBe(404);
      expect(Buffer.from(await other.arrayBuffer()).includes(shown.image.subarray(0, 64))).toBe(false);
      login("u_kim");

      // ③ 거부·중복 서류의 이미지는 저장하지 않는다 (판독 전에 아는 중복 · 판독해야 아는 남의 서류)
      const dup = await uploadDoc(kim, imgs.get("receipt")!, "photo", { caseId: k1.id });
      expect(dup.doc.status).toBe("rejected");
      const stranger = teachVisit(visitIdOf("u_kim", k1), (t, p) => {
        if (t === "prescription") p.fields.patientName = { ...p.fields.patientName!, value: "홍길동", raw: "홍길동" };
      });
      const notMine = await uploadDoc(kim, stranger.get("prescription")!, "photo", { caseId: k1.id });
      expect(notMine.doc.status).toBe("rejected");
      expect(notMine.doc.issues[0]).toContain("다른 분의 서류예요");
      for (const d of [dup.doc, notMine.doc]) {
        expect(column(d.id).length).toBe(0);
        expect((await getImage(d.id)).status).toBe(404);
        if (s3) expect(await everWritten(`${PREFIX}u_kim/${d.id}`)).toEqual({ versions: 0, deleteMarkers: 0 });
      }

      // ④ 청구서 → 보내기: 실손24 로 받은 서류의 이미지도 보관 계층으로 가고, 접수 뒤 검토가 그것을 읽는다
      const sendable = casesOf("u_kim").find((c) => c.nextAction === "send" && !c.waitMate && c.route === "s24")!;
      expect(sendable).toBeTruthy();
      teachVisit(visitIdOf("u_kim", sendable));
      const draft = draftClaim(kim, [sendable.id]);
      const sent = await sendClaim(kim, draft.id);
      if (!sent.sent) throw new Error(sent.reason);
      expect(sent.docsToRead).toBeGreaterThan(0);
      await flushJobs();
      expect(claimView(kim, draft.id).review).toMatchObject({ state: "done", total: sent.docsToRead, done: sent.docsToRead });
      const received = docsOfUser("u_kim").filter((d) => d.claimId === draft.id && d.source === "s24");
      expect(received).toHaveLength(sent.docsToRead);
      for (const d of received) {
        expect(d).toMatchObject({ readState: "done" });
        expect(d.parsed).not.toBeNull();
        const img = docImage(kim, d.id);
        expect(img.image.subarray(0, 4).toString("hex")).toBe("89504e47");
        expect(isBlobRef(column(d.id))).toBe(s3);
        if (s3) expect((await objectBytes(`${PREFIX}u_kim/${d.id}`))!.equals(img.image)).toBe(true);
      }
      if (s3) {
        // 버킷에는 쓸 수 있는 서류의 객체만 있다
        expect(await keysUnder()).toEqual([key, ...received.map((d) => `${PREFIX}u_kim/${d.id}`)].sort());
      }

      // ⑤ 지우기: 열을 비우고 객체도 지운다 (버전 관리 버킷이면 삭제 표시 — 이전 판은 버킷 수명 주기가 없앤다)
      removeDoc(kim, up.doc.id);
      await flushJobs();
      expect(column(up.doc.id).length).toBe(0);
      expect(() => docImage(kim, up.doc.id)).toThrow("보관하지 않았어요");
      expect((await getImage(up.doc.id)).status).toBe(404);
      if (s3) {
        expect(await objectBytes(key)).toBeNull();
        expect(await everWritten(key)).toEqual({ versions: 1, deleteMarkers: 1 });
        expect(await keysUnder()).toEqual(received.map((d) => `${PREFIX}u_kim/${d.id}`).sort());
      }
    });

    it("동의를 거두면 지운 서류의 객체도 사라지고, 되돌리기(resetDemo)는 접두사 아래를 비운다", async () => {
      const kim = self("u_kim");
      findGaps(kim);
      const k1 = K1();
      const imgs = teachVisit(visitIdOf("u_kim", k1));
      const up = await uploadDoc(kim, imgs.get("receipt")!, "photo", { caseId: k1.id });
      expect(up.doc.status).toBe("ok");
      if (s3) expect(await keysUnder()).toEqual([`${PREFIX}u_kim/${up.doc.id}`]);
      const out = revokeConsent(kim);
      expect(out.removed.docs).toBeGreaterThanOrEqual(1);
      await flushJobs();
      expect(get("SELECT id FROM ci_docs WHERE id = ?", up.doc.id)).toBeUndefined();
      expect(() => docImage(kim, up.doc.id)).toThrow();
      if (s3) expect(await keysUnder()).toEqual([]);

      // 되돌리기: DB 의 서류 행이 모두 사라지므로 객체도 남지 않는다
      findGaps(kim);
      const up2 = await uploadDoc(kim, imgs.get("detail") ?? imgs.get("prescription")!, "photo", { caseId: K1().id });
      expect(up2.doc.status).not.toBe("rejected");
      if (s3) expect((await keysUnder()).length).toBe(1);
      resetDemo();
      // 객체 비우기는 뒤에서 돈다(되돌리기가 S3 를 기다리지 않는다 — 검증 VDB-3)
      await flushBlobJobs();
      if (s3) expect(await keysUnder()).toEqual([]);
      expect(docsOfUser("u_kim")).toEqual([]);

      // 되돌린 바로 뒤(비우기가 끝나기 전)에 새로 올린 서류의 객체는 지우지 않는다 — 행이 없는 객체·꼴이 다른 객체만 지운다
      if (s3) {
        findGaps(kim);
        await uploadDoc(kim, imgs.get("receipt")!, "photo", { caseId: K1().id });
        await putKey(`${PREFIX}u_kim/doc_0000000000dead`, new Uint8Array([1]), "image/png");
        await putKey(`${PREFIX}notes.txt`, new Uint8Array([2]), "text/plain");
        resetDemo();
        findGaps(kim);
        const up3 = await uploadDoc(kim, imgs.get("receipt")!, "photo", { caseId: K1().id });
        expect(up3.doc.status).toBe("ok");
        await flushBlobJobs();
        expect(await keysUnder()).toEqual([`${PREFIX}u_kim/${up3.doc.id}`]);
        expect(docImage(kim, up3.doc.id).image.subarray(0, 4).toString("hex")).toBe("89504e47");
      }
    });

    it("/api/health: db·blob 칸 (드라이버·ok) — 기존 모양은 그대로", async () => {
      forgetBlobHealth();
      const res = await healthGet(new Request("http://localhost:3000/api/health"));
      expect(res.status).toBe(200);
      const j = await res.json();
      expect(j).toMatchObject({ ok: true, status: "ok", db: { driver: expect.stringMatching(/^(sqlite|postgres)$/), ok: true }, blob: { driver: drv.name, ok: true } });
      expect(j.db.journal).toEqual(expect.any(String));
      // 비밀값·버킷 이름·주소가 나가지 않는다
      const text = JSON.stringify(j);
      for (const leak of [BUCKET, PREFIX, "test"]) if (s3) expect(text).not.toContain(leak);
    });

    it.runIf(s3)("S3 가 답하지 않으면 blob.ok false · status degraded (200 — 로드 밸런서가 인스턴스를 빼지 않게)", async () => {
      vi.stubEnv("S3_ENDPOINT", "http://127.0.0.1:9");
      forgetBlobHealth();
      const res = await healthGet(new Request("http://localhost:3000/api/health"));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, status: "degraded", blob: { driver: "s3", ok: false, error: expect.any(String) } });
      vi.stubEnv("S3_ENDPOINT", S3_ENDPOINT);
      forgetBlobHealth();
      closeBlob();
    }, 30_000);

    it.runIf(s3)("고아 정리: 가리키는 객체·grace 안의 객체는 남기고, 행이 가리키지 않는 객체만 지운다. 객체 없는 가리킴은 센다", async () => {
      const kim = self("u_kim");
      findGaps(kim);
      const imgs = teachVisit(visitIdOf("u_kim", K1()));
      const up = await uploadDoc(kim, imgs.get("receipt")!, "photo", { caseId: K1().id });
      const held = `${PREFIX}u_kim/${up.doc.id}`;
      const orphan = `${PREFIX}u_kim/doc_00000000000000`;
      const foreign = `${PREFIX}README.txt`;
      await putKey(orphan, new Uint8Array([1, 2, 3]), "image/png");
      await putKey(foreign, new Uint8Array([4]), "text/plain");
      // 막 쓴 객체는 grace 안이라 남긴다
      const young = await sweepOrphans({ dryRun: false });
      expect(young).toMatchObject({ scanned: 3, kept: 1, young: 1, foreign: 1, orphans: 0, deleted: 0, dangling: 0 });
      // 미리 보기(dryRun)는 지우지 않는다
      const dry = await sweepOrphans({ graceMs: 0, dryRun: true });
      expect(dry).toMatchObject({ orphans: 1, deleted: 0, sample: [orphan] });
      expect(await keysUnder()).toEqual([foreign, held, orphan].sort());
      const done = await sweepOrphans({ graceMs: 0 });
      expect(done).toMatchObject({ kept: 1, orphans: 1, deleted: 1, foreign: 1 });
      expect(await keysUnder()).toEqual([foreign, held].sort());
      // 밖에서 객체를 지웠으면: 가리킴은 남고(dangling 으로 셈), 이미지 API 는 서버 오류가 아니라 404
      const { deleteKey } = await import("@/lib/blob");
      await deleteKey(held);
      expect(await sweepOrphans({ graceMs: 0, dryRun: true })).toMatchObject({ dangling: 1, danglingSample: [up.doc.id] });
      const gone = await getImage(up.doc.id);
      expect(gone.status).toBe(404);
      expect(() => docImage(kim, up.doc.id)).toThrow("보관한 사진을 찾지 못했어요");
      await deleteKey(foreign);
    });
  });
}
