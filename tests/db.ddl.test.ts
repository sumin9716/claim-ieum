/**
 * 요청 중 DDL 0 (6차 LOGIC-b — PLAN A17 의 '런타임 DDL 을 스키마로', FINAL-PLAN 1절 '요청 중 CREATE TABLE 0').
 *
 * 전에는 ci_unreachable(찾기에서 조회하지 못한 병원)과 ci_claim_meta(청구서 덧정보)를 '이미 만들어진 시연 DB 에도 붙도록'
 * 쓰고 읽을 때마다 CREATE TABLE IF NOT EXISTS 로 만들었다 — 찾기·요약·건 보기·청구서 보기마다 DDL 이 돌았다(쓰기 잠금을 잡는다).
 * 이제 두 테이블은 청구이음 모듈 스키마(src/lib/claims/schema.ts)에 들고, DB 판(user_version)을 올려 옛 DB 는 새로 만든다.
 *
 *   ① 소스: src 안에서 CREATE/ALTER/DROP TABLE·INDEX 는 모듈 스키마 파일과 db.ts 의 조립(판이 다를 때 한 번)에만 있다. IF NOT EXISTS 0.
 *   ② 실행: DB 를 연 뒤 찾기 → 목록·요약·건 보기 → 청구서 작성·보내기·청구 내역 → 때가 된 일 → 되돌리기를 돌려도 DDL 문장 0.
 *   ③ 두 테이블은 처음부터 있고, 시연 되돌리기가 비운다(모듈 tables 에 듦).
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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

import {
  casesOf, caseView, claimView, claimsOf, draftClaim, findGaps, flushJobs, sendClaim, settleDueClaims, summaryFor,
} from "@/lib/claims";
import { CLAIMS_MODULE } from "@/lib/claims/schema";
import { getUser, type Ctx } from "@/lib/core";
import { all, db, get, resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc } from "@/lib/hospital";
import { transmittableDocs } from "@/lib/silson24";
import type { DocModel, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

const DDL = /\b(CREATE|ALTER|DROP)\s+(TEMP\s+|TEMPORARY\s+|UNIQUE\s+)?(TABLE|INDEX|VIEW|TRIGGER)\b/i;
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

/** DB 연결에 오가는 SQL 을 모두 적는다 (prepare·exec) */
function recordSql(): { seen: string[]; stop: () => void } {
  const d = db();
  const seen: string[] = [];
  const prepare = d.prepare, exec = d.exec;
  d.prepare = ((sql: string) => { seen.push(sql); return prepare.call(d, sql); }) as typeof d.prepare;
  d.exec = ((sql: string) => { seen.push(sql); return exec.call(d, sql); }) as typeof d.exec;
  return { seen, stop: () => { d.prepare = prepare; d.exec = exec; } };
}

describe("① 소스 — 요청 경로에 DDL 이 없다", () => {
  const root = path.resolve(import.meta.dirname, "..", "src");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx|mts)$/.test(e.name)) files.push(p);
    }
  };
  walk(root);
  const rel = (p: string) => path.relative(path.resolve(root, ".."), p).replaceAll(path.sep, "/");

  it("IF NOT EXISTS 로 '쓰기 전에 만드는' 테이블이 하나도 없다 (전: ci_unreachable · ci_claim_meta)", () => {
    const hits = files.filter((f) => /IF\s+NOT\s+EXISTS/i.test(fs.readFileSync(f, "utf8"))).map(rel);
    expect(hits).toEqual([]);
  });

  it("CREATE TABLE·INDEX 는 모듈 스키마 파일(schema.ts · schema-core.ts)에만 있다", () => {
    // db.ts 는 판(user_version)이 다를 때 모듈 스키마를 한 번 실행하는 조립이라 뺀다 (문장은 모듈이 갖고, db.ts 에는 설명 주석만 있다)
    const hits = files
      .filter((f) => !/(^|\/)schema(-core)?\.ts$/.test(rel(f)) && rel(f) !== "src/lib/db.ts")
      .filter((f) => /\bCREATE\s+(UNIQUE\s+)?(TABLE|INDEX)\b/i.test(fs.readFileSync(f, "utf8")))
      .map(rel);
    expect(hits).toEqual([]);
  });
});

describe("② 실행 — DB 를 연 뒤 요청 처리 중 DDL 문장 0", () => {
  let rec: ReturnType<typeof recordSql>;
  beforeAll(() => {
    resetDemo();
    rec = recordSql();
  });
  afterAll(async () => {
    rec.stop();
    await flushJobs();
  });

  it("찾기 → 목록·요약·건 보기 → 청구서 작성·보내기·청구 내역 → 때가 된 일 → 되돌리기", async () => {
    for (const id of ["u_kim", "u_lee", "u_jung", "u_han", "u_parkms"]) {
      findGaps(self(id));
      casesOf(id);
      summaryFor(id);
    }
    const kim = self("u_kim");
    const c = casesOf("u_kim").find((x) => x.hospitalName === "달구벌대학교병원" && x.date === "2026-04-16")!;
    caseView(kim, c.id);
    teachS24(c.visitId!);
    const d = draftClaim(kim, [c.id]);
    claimView(kim, d.id);
    const s = await sendClaim(kim, d.id);
    expect(s.sent).toBe(true);
    await flushJobs();
    claimsOf("u_kim");
    caseView(kim, c.id);
    settleDueClaims();
    summaryFor("u_kim");
    resetDemo();
    summaryFor("u_kim");

    expect(rec.seen.length).toBeGreaterThan(100);
    expect(rec.seen.filter((s) => DDL.test(s))).toEqual([]);
  });
});

describe("③ 두 테이블은 처음부터 있고, 되돌리기가 비운다", () => {
  it("ci_unreachable · ci_claim_meta 가 모듈 스키마에 들고(tables), DB 판은 10 (6차 검증 ADV-09 에서 9 → 10)", () => {
    const names = all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(["ci_unreachable", "ci_claim_meta"]));
    expect(CLAIMS_MODULE.tables).toEqual(expect.arrayContaining(["ci_unreachable", "ci_claim_meta"]));
    expect(CLAIMS_MODULE.schema).toMatch(/CREATE TABLE ci_unreachable \(/);
    expect(CLAIMS_MODULE.schema).toMatch(/CREATE TABLE ci_claim_meta \(/);
    // (6차 검증 ADV-09) ci_elsewhere(동의를 거둘 때 남기는 '다른 곳에서 청구' 표시)를 더해 판을 10 으로 올렸다 — 옛 DB 는 새로 만든다
    expect(get<{ user_version: number }>("PRAGMA user_version")!.user_version).toBe(10);
  });

  it("되돌리기 뒤에는 조회하지 못한 병원 기록과 청구서 덧정보가 비어 있다", () => {
    db().prepare("INSERT INTO ci_unreachable (userId,hospitalId,hospitalName,reason,message,at) VALUES ('u_kim','h','병원','NOT_LINKED','m','t')").run();
    db().prepare("INSERT INTO ci_claim_meta (claimId, data) VALUES ('cl_x', '{}')").run();
    resetDemo();
    expect(get<{ n: number }>("SELECT COUNT(*) n FROM ci_unreachable")!.n).toBe(0);
    expect(get<{ n: number }>("SELECT COUNT(*) n FROM ci_claim_meta")!.n).toBe(0);
  });
});
