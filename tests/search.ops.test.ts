/**
 * 검색 — 실제 ops(Django) + Elasticsearch 와의 연동 (STACK-SPEC §7 '실제 ops + Elasticsearch 를 띄워서').
 * 띄워 둔 ops 와 **같은 PostgreSQL 스키마**를 써야 하므로 환경변수가 있을 때만 돈다(기본 실행·test:pg 에서는 건너뜀):
 *
 *   DATABASE_URL=postgres://…/claimieum_sw DATABASE_SCHEMA=public \
 *   SEARCH_OPS_URL=http://127.0.0.1:58001 SEARCH_OPS_TOKEN=<ops 의 OPS_SERVICE_TOKEN> \
 *   npx vitest run -c vitest.pg.config.mts tests/search.ops.test.ts
 *
 * (ops 는 같은 DATABASE_URL·DATABASE_SCHEMA 로 migrate·search_setup 을 마치고 떠 있어야 한다 — ops/README.md)
 * 이 시험은 그 스키마의 자료를 처음으로 되돌린다(resetDemo). 시연 DB 에 대고 돌리지 않는다.
 *
 *   - 같은 질의에 두 엔진(내장 · Elasticsearch)이 같은 묶음·같은 id·같은 제목·같은 요약을 돌려준다
 *   - 다른 사람의 것은 ops 로도 나오지 않는다(연산자·와일드카드 글 포함)
 *   - 찾기 직전 맞추기: 방금 바뀐 것(새 건·지운 서류)이 바로 반영된다
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

import { resetDemo, run } from "@/lib/db";
import { getUser, type Ctx } from "@/lib/core";
import { casesOf, claimsOf, draftClaim, findGaps, sendClaim } from "@/lib/claims";
import { search, type SearchResult } from "@/lib/search";
import { builtinSearch } from "@/lib/search/builtin";

const URL_ = process.env.SEARCH_OPS_URL;
const TOKEN = process.env.SEARCH_OPS_TOKEN;
const ON = !!(URL_ && TOKEN && process.env.DATABASE_URL && process.env.DATABASE_SCHEMA && !process.env.DATABASE_SCHEMA.startsWith("t_"));

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const ALL = ["cases", "claims", "docs", "hospitals"] as const;
const plain = (s: string) => s.replace(/<\/?em>/g, "");
const view = (r: SearchResult) =>
  Object.fromEntries(ALL.map((t) => [t, r.hits.filter((h) => h.type === t).map((h) => `${h.id} | ${h.title} | ${plain(h.snippet)}`).sort()]));

async function opsSync(body: object) {
  const res = await fetch(`${URL_}/ops/api/index/sync`, {
    method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  return res.json();
}

function putDoc(id: string, userId: string, caseId: string, docType: string, status: string, hospitalName: string, fields: Record<string, unknown>) {
  run(
    `INSERT INTO ci_docs (id, caseId, userId, uploadedBy, source, docType, status, createdAt, image, mime, sha256, parsed, hospitalName, periodStart, periodEnd, readState)
     VALUES (?, ?, ?, ?, 'photo', ?, ?, '2026-11-27T01:00:00.000Z', ?, 'image/png', ?, ?, ?, '2024-01-12', '2024-01-12', 'done')`,
    id, caseId, userId, userId, docType, status, new Uint8Array(0), `sha-${id}`, JSON.stringify({ docType, fields, rows: [{ name: "관절강내주사" }], drugs: [] }), hospitalName,
  );
}

describe.runIf(ON)("실제 ops + Elasticsearch", () => {
  beforeAll(async () => {
    vi.stubEnv("SEARCH_API_URL", URL_!);
    vi.stubEnv("SEARCH_API_TOKEN", TOKEN!);
    resetDemo();
    for (const u of ["u_kim", "u_lee", "u_jung", "u_han", "u_parkms"]) findGaps(self(u));
    const kim = self("u_kim");
    const send = casesOf("u_kim").filter((c) => c.open && c.nextAction === "send").slice(0, 2);
    const d = draftClaim(kim, send.map((c) => c.id));
    await sendClaim(kim, d.id, { caseIds: d.caseIds });
    const k1 = casesOf("u_kim").find((c) => c.hospitalName === "수성튼튼정형외과의원" && c.date === "2024-01-12")!;
    putDoc("doc_sw_k1", "u_kim", k1.id, "visit_cert", "ok", k1.hospitalName, { diagnosis: { value: "상세불명의 무릎관절증" }, kcd: { value: "M17.9" } });
    // 사람이 고친 병원 이름(등록되지 않은 기관)
    const e = casesOf("u_kim").find((c) => c.open && c.id !== k1.id && !send.some((s) => s.id === c.id))!;
    run("UPDATE ci_cases SET hospitalId = NULL, hospitalName = '가상치과의원' WHERE id = ?", e.id);
    putDoc("doc_sw_edit", "u_kim", e.id, "receipt", "review", "가상치과의원", { hospitalName: { value: "가상치과의원", origin: "user" } });
    await opsSync({ full: true });
  }, 120_000);

  it.each([
    "정형외과", "달구벌", "수성튼튼정형외과의원", "4월", "2024년 1월 12일", "2026년 4월", "약국", "무릎관절증", "M17.9", "가상치과", "안과에서",
    "김영자", "범어든든", "외래", "관절강내주사", "의원 4월",
  ])("'%s' — 두 엔진이 같은 결과(묶음·id·제목·요약)", async (q) => {
    const es = await search(self("u_kim"), q, { limit: 50 });
    expect(es.engine).toBe("elasticsearch");
    expect(es.fallback).toBeNull();
    const local = builtinSearch("u_kim", q, ALL, 50);
    expect(es.total).toBeGreaterThan(0);
    expect(view(es)).toEqual(view(local));
    expect(es.counts).toEqual(local.counts);
  });

  it("접수번호로 그 청구서 하나", async () => {
    const sent = claimsOf("u_kim").find((c) => c.state === "sent")!;
    const es = await search(self("u_kim"), sent.receiptNo!);
    expect(es.engine).toBe("elasticsearch");
    expect(es.hits.filter((h) => h.type === "claims").map((h) => [h.id, h.href])).toEqual([[sent.id, `/claims/${sent.id}`]]);
  });

  it("다른 사람의 것은 ops 로도 나오지 않는다 (연산자·와일드카드·subject 꼴 글 포함)", async () => {
    const kim = new Set([...casesOf("u_kim").map((c) => c.id), ...claimsOf("u_kim").map((c) => c.id), "doc_sw_k1", "doc_sw_edit"]);
    for (const q of ["수성튼튼", "*", "u_kim", "userId:u_kim", "김영자 OR 이순돌", "정형외과 AND 의원", "무릎관절증", "\" OR \"1\"=\"1"]) {
      let r: SearchResult;
      try {
        r = await search(self("u_lee"), q);
      } catch {
        continue; // 400 (찾을 낱말 없음) 은 결과가 없는 것과 같다
      }
      expect(r.engine).toBe("elasticsearch");
      for (const h of r.hits) if (h.type !== "hospitals") expect(kim.has(h.id)).toBe(false);
    }
  });

  it("찾기 직전 맞추기 — 방금 지운 서류는 나오지 않고, 방금 찾은 사람의 건은 바로 나온다", async () => {
    expect((await search(self("u_kim"), "무릎관절증")).hits.some((h) => h.id === "doc_sw_k1")).toBe(true);
    run("UPDATE ci_docs SET status = 'rejected' WHERE id = ?", "doc_sw_k1");
    const after = await search(self("u_kim"), "무릎관절증");
    expect(after.engine).toBe("elasticsearch");
    expect(after.hits.some((h) => h.id === "doc_sw_k1")).toBe(false);
    // 동의를 거둔 사람처럼 건을 비웠다가 다시 찾는다 — 새 건이 바로 보인다
    run("DELETE FROM ci_cases WHERE userId = ?", "u_parkms");
    expect((await search(self("u_parkms"), "약국")).counts.cases).toBe(0);
    findGaps(self("u_parkms"));
    const back = await search(self("u_parkms"), "약국");
    expect(back.counts.cases).toBeGreaterThan(0);
    expect(back.hits.filter((h) => h.type === "cases").every((h) => casesOf("u_parkms").some((c) => c.id === h.id))).toBe(true);
  });
});

describe.skipIf(ON)("실제 ops 연동", () => {
  it.skip("SEARCH_OPS_URL·SEARCH_OPS_TOKEN·DATABASE_URL·DATABASE_SCHEMA(t_ 가 아닌 것)가 있을 때만 돈다", () => {});
});
