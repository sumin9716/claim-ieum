/**
 * 두 드라이버의 결과 견주기 (STACK-SPEC §4): 같은 시나리오를 SQLite(메모리)와 PostgreSQL 로 돌려 다섯 인물의 찾기 결과·금액·청구 접수가 같은지.
 * DATABASE_URL 이 있을 때만 돈다(npm run test:pg). 한 프로세스 안에서 드라이버를 바꾼다 — closeDb() 뒤 다음 db() 가 환경변수를 다시 읽는다.
 * 시각(…At)·처리 시간·무작위 id·봉투 지문처럼 실행마다 다른 값은 견주지 않는다(무작위 id 는 나온 차례로 바꿔 견준다). 판독은 대역(완벽히 읽힌 결과)이라 OCR 차이는 끼지 않는다.
 */
import { createHash } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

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

import { casesOf, claimsOf, draftClaim, findGaps, flushJobs, sendClaim, settleDueClaims, summaryFor } from "@/lib/claims";
import { getUser, notificationsFor, type Ctx } from "@/lib/core";
import { closeDb, dbDriver, resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc } from "@/lib/hospital";
import { claimsOf as insurerClaimsOf } from "@/lib/insurer";
import { listTransmissions, transmittableDocs } from "@/lib/silson24";
import type { DocModel, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

const URL_ = process.env.DATABASE_URL;
const PERSONAS = ["u_kim", "u_lee", "u_jung", "u_han", "u_parkms"];
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};

const KEYS: FieldKey[] = ["hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"];
function perfect(m: DocModel): ParsedDoc {
  const t = m.truth as unknown as Record<string, string | number | null>;
  const fields: Partial<Record<FieldKey, OcrField<string | number>>> = {};
  for (const k of KEYS) if (t[k] !== null && t[k] !== undefined) fields[k] = { value: t[k]!, confidence: 95, bbox: { x0: 1, y0: 1, x1: 9, y1: 9 }, raw: String(t[k]), origin: "ocr" };
  const money = m.truth.totalAmount !== null;
  return {
    docType: m.docType, typeConfidence: 95, kind: m.truth.kind, fields,
    rows: (m.truth.rows ?? []).map((r) => ({ ...r, confidence: 92 })), drugs: (m.truth.drugs ?? []).map((d) => ({ ...d })),
    checks: [
      { id: "quality", label: "사진 품질", ok: true, detail: "" },
      ...(money ? [{ id: "sum_total", label: "진료비 총액", ok: true, detail: "" }] : []),
      ...(money && m.docType !== "detail" ? [{ id: "sum_patient", label: "환자부담 총액", ok: true, detail: "" }] : []),
      ...(m.docType === "detail" ? [{ id: "rows_sum", label: "줄의 합", ok: true, detail: "" }, { id: "row_split", label: "줄 검산", ok: true, detail: "" }] : []),
    ],
    confidence: 91, width: 1654, height: 2339, angle: 0, lines: [], ms: 3,
  } as ParsedDoc;
}
const teachS24 = (visitId: string) => {
  for (const t of transmittableDocs(visitId)) {
    const m = buildDoc(visitId, t);
    if (m) ocr.table.set(createHash("sha256").update(renderDoc(m)).digest("hex"), perfect(m));
  }
};

/** 실행마다 달라지는 값(시각·걸린 시간)을 빼고, 무작위 id(청구서 cl_·서류 doc_·연결 d_)는 처음 나온 차례의 이름으로 바꿔 견줄 모양으로 */
// 전송 봉투의 지문(sha256)은 무작위 IV 로 암호화한 봉투의 것이라 실행마다 다르다
const TIMEY = /(^at|At|Time|time|ms|took|elapsed|clock|since|sha256|Sha256)$/;
const RANDOM_ID = /\b(cl_[0-9a-f]{10}|doc_[0-9a-f]{14}|up-[0-9a-f-]{36})\b/g;
let ids = new Map<string, string>();
function stable(v: unknown): unknown {
  if (typeof v === "string") return v.replace(RANDOM_ID, (m) => ids.get(m) ?? (ids.set(m, `#${m.split(/[_-]/)[0]}${ids.size}`), ids.get(m)!));
  if (Array.isArray(v)) return v.map(stable);
  if (v instanceof Uint8Array) return `bytes:${v.length}`;
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (!TIMEY.test(k)) out[k] = stable(x);
    return out;
  }
  return v;
}

async function scenario() {
  ids = new Map();
  resetDemo();
  const out: Record<string, unknown> = { driver: dbDriver() };
  for (const id of PERSONAS) {
    const found = findGaps(self(id));
    out[`find:${id}`] = stable(found);
    out[`cases:${id}`] = stable(casesOf(id));
    out[`summary:${id}`] = stable(summaryFor(id));
  }
  // 김영자: 실손24 로 바로 보낼 수 있는 건 하나를 청구 → 접수 → 서류 검토 → 때가 된 일
  const kim = self("u_kim");
  const c = casesOf("u_kim").find((x) => x.hospitalName === "달구벌대학교병원" && x.date === "2026-04-16")!;
  teachS24(c.visitId!);
  const d = draftClaim(kim, [c.id]);
  const s = await sendClaim(kim, d.id);
  await flushJobs();
  settleDueClaims();
  out.send = stable(s);
  out.claims = stable(claimsOf("u_kim"));
  out.insurer = stable(insurerClaimsOf("u_kim"));
  out.transmissions = stable(listTransmissions(50, "u_kim"));
  out.notices = stable(notificationsFor("u_kim").map((n) => ({ kind: n.kind, title: n.title, body: n.body, href: n.href })));
  out.summaryAfter = stable(summaryFor("u_kim"));
  return out;
}

afterAll(() => {
  if (URL_) process.env.DATABASE_URL = URL_;
});

describe.skipIf(!URL_)("두 드라이버 — 같은 시나리오, 같은 결과", () => {
  it("다섯 인물의 찾기 결과·건·금액 요약, 청구 보내기·접수·검토·알림이 SQLite 와 PostgreSQL 에서 같다", async () => {
    closeDb();
    delete process.env.DATABASE_URL;
    process.env.DB_PATH = ":memory:";
    const a = await scenario();
    expect(a.driver).toBe("sqlite");
    closeDb();
    process.env.DATABASE_URL = URL_;
    const b = await scenario();
    expect(b.driver).toBe("postgres");
    delete a.driver;
    delete b.driver;
    // 다섯 인물 모두 건이 있어야 견주기가 뜻이 있다
    for (const id of PERSONAS) expect((a[`cases:${id}`] as unknown[]).length, id).toBeGreaterThan(0);
    expect((a.claims as { state: string }[])[0].state).not.toBe("draft");
    for (const k of Object.keys(a)) expect(b[k], k).toEqual(a[k]);
  }, 120_000);
});
