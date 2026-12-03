/**
 * 검색 (STACK-SPEC §7) — 내장 검색(SEARCH_API_URL 없음, 기본 실행)과 GET /api/search.
 *   - 질의 풀기(ops/search/query.py 와 같은 규칙): 날짜 꼴·조사·'올해/작년'·부호
 *   - 강조 글은 HTML 이스케이프 + <em> 만, 화면 조각은 <em> 만 표시로
 *   - 사람 구분: 다른 사람의 건·청구서·서류는 어떤 질의로도 나오지 않는다(와일드카드·SQL 꼴 글 포함)
 *   - 색인 규칙: 되살아나지 않는 건너뜀은 빼고 '다른 곳에서 청구'는 남김, 지운 서류는 뺌, 사람이 고친 병원 이름은 '확인 전' 표시
 *   - 결과는 기존 화면으로: 건 /gaps/<id> · 작성 중 청구서 /claim/<id> · 보낸 청구서 /claims/<id> · 서류는 그 건
 *   - API: 로그인 401, 빈 질의 400, 가족이 대신 볼 때는 그분 것, 쓰기 0
 *   - 기본 실행에서는 ops 를 부르지 않는다(쓰기 뒤 맞추기도 하지 않음), /api/health 의 search 칸
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`NEXT_REDIRECT ${to}`); } }));

import { countStatements, get, resetDemo, run } from "@/lib/db";
import { activeDelegation, decideDelegation, getUser, requestDelegation, type Ctx } from "@/lib/core";
import { casesOf, claimsOf, draftClaim, findGaps, markClaimedElsewhere, sendClaim } from "@/lib/claims";
import { isDead } from "@/lib/claims/board";
import { search, searchHealth, syncSoon } from "@/lib/search";
import { builtinSearch } from "@/lib/search/builtin";
import { DEAD_SKIP, EDITED_NAME_TAG as SEARCH_TAG, STAGE_LABEL } from "@/lib/search/labels";
import { highlight, parseQuery, snippetParts, variants } from "@/lib/search/query";
import { EDITED_NAME_TAG } from "@/components/cases/text";
import { GET as searchGet } from "@/app/api/search/route";
import { POST as gapsPost } from "@/app/api/gaps/route";
import { GET as healthGet } from "@/app/api/health/route";
import type { SkipReason } from "@/lib/types";

const login = (id: string | null, acting?: string) => {
  jar.cookies.clear();
  if (id) jar.cookies.set("sid", id);
  if (acting) jar.cookies.set("acting", acting);
};
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const ALL = ["cases", "claims", "docs", "hospitals"] as const;
const find = (uid: string, q: string, types: readonly (typeof ALL)[number][] = ALL) => builtinSearch(uid, q, types, 50);
const ids = (r: { hits: { type: string; id: string }[] }, type: string) => r.hits.filter((h) => h.type === type).map((h) => h.id);
const api = async (q: string, extra = "") => {
  const res = await searchGet(new Request(`http://localhost:3000/api/search?q=${encodeURIComponent(q)}${extra}`));
  return { status: res.status, json: await res.json() };
};

/** 서류 한 장을 바로 넣는다 (판독 없이 — 검색이 보는 열만) */
function putDoc(d: { id: string; userId: string; caseId: string | null; docType: string; status: string; hospitalId?: string | null; hospitalName: string | null;
  periodStart?: string | null; fields: Record<string, { value: unknown; origin?: string }>; readState?: string }) {
  run(
    `INSERT INTO ci_docs (id, caseId, userId, uploadedBy, source, docType, status, createdAt, image, mime, sha256, parsed, hospitalId, hospitalName,
                          periodStart, periodEnd, readState)
     VALUES (?, ?, ?, ?, 'photo', ?, ?, ?, ?, 'image/png', ?, ?, ?, ?, ?, ?, ?)`,
    d.id, d.caseId, d.userId, d.userId, d.docType, d.status, "2026-11-27T01:00:00.000Z", new Uint8Array(0), `sha-${d.id}`,
    JSON.stringify({ docType: d.docType, fields: d.fields, rows: [], drugs: [] }), d.hospitalId ?? null, d.hospitalName,
    d.periodStart ?? null, d.periodStart ?? null, d.readState ?? "done",
  );
}

beforeEach(() => {
  resetDemo();
  login("u_kim");
  vi.unstubAllEnvs();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("질의 풀기 — ops 와 같은 규칙", () => {
  it("날짜 꼴: 연월일·연월·월일·빗금·월·연, 그리고 올해·작년·재작년(기준일로)", () => {
    expect(parseQuery("2026년 4월 16일", "2026-11-27")).toEqual({ dates: [{ ymd: "2026-04-16" }], words: [] });
    expect(parseQuery("2026-04-16 달구벌", "2026-11-27")).toEqual({ dates: [{ ymd: "2026-04-16" }], words: ["달구벌"] });
    expect(parseQuery("2026.4.16", "2026-11-27").dates).toEqual([{ ymd: "2026-04-16" }]);
    expect(parseQuery("2024년 1월 정형외과", "2026-11-27")).toEqual({ dates: [{ ym: "2024-01" }], words: ["정형외과"] });
    expect(parseQuery("4월 16일", "2026-11-27").dates).toEqual([{ md: "04-16" }]);
    expect(parseQuery("4/16", "2026-11-27").dates).toEqual([{ md: "04-16" }]);
    expect(parseQuery("4월", "2026-11-27").dates).toEqual([{ m: "04" }]);
    expect(parseQuery("2024년", "2026-11-27").dates).toEqual([{ y: "2024" }]);
    expect(parseQuery("작년 안과", "2026-11-27")).toEqual({ dates: [{ y: "2025" }], words: ["안과"] });
    expect(parseQuery("재작년", "2026-11-27").dates).toEqual([{ y: "2024" }]);
    expect(parseQuery("올해", "2026-11-27").dates).toEqual([{ y: "2026" }]);
    // 달력에 없는 달은 날짜로 보지 않는다(낱말로 남는다)
    expect(parseQuery("13월", "2026-11-27")).toEqual({ dates: [], words: ["13월"] });
  });

  it("낱말: 띄어쓰기·쉼표·가운뎃점으로 나누고 앞뒤 부호를 뗀다 — 접수번호의 '-' 는 남긴다, 8개까지", () => {
    expect(parseQuery("  '정형외과'에서, 무릎·(약국) ", "2026-11-27").words).toEqual(["정형외과'에서", "무릎", "약국"]);
    expect(parseQuery("EP-20261127-00001", "2026-11-27").words).toEqual(["EP-20261127-00001"]);
    expect(parseQuery("가 나 다 라 마 바 사 아 자 차", "2026-11-27").words).toHaveLength(8);
    expect(parseQuery("x".repeat(150), "2026-11-27").words[0]).toHaveLength(100);
  });

  it("조사를 뗀 꼴도 본다 (남는 글이 두 글자 이상일 때만)", () => {
    expect(variants("정형외과에서")).toEqual(["정형외과에서", "정형외과"]);
    expect(variants("약국을")).toEqual(["약국을", "약국"]);
    expect(variants("눈이")).toEqual(["눈이"]);
  });

  it("강조 글은 이스케이프 + <em> 만 — 화면 조각은 <em> 자리만 표시로 되돌린다", () => {
    const h = highlight("<script>x</script> 수성튼튼정형외과의원 & 정형외과", ["정형외과"]);
    expect(h).toBe("&lt;script&gt;x&lt;/script&gt; 수성튼튼<em>정형외과</em>의원 &amp; <em>정형외과</em>");
    expect(snippetParts(h)).toEqual([
      { text: "<script>x</script> 수성튼튼", hit: false }, { text: "정형외과", hit: true }, { text: "의원 & ", hit: false }, { text: "정형외과", hit: true },
    ]);
    // 맞닿거나 겹친 자리는 하나로
    expect(highlight("정형외과의원", ["정형", "형외과"])).toBe("<em>정형외과</em>의원");
    // ops 가 보낸 snippet 에 다른 꼴의 태그가 섞여 있어도 글자로 남는다
    expect(snippetParts("a<b>c</b><em>d</em>")).toEqual([{ text: "a<b>c</b>", hit: false }, { text: "d", hit: true }]);
  });
});

describe("내장 검색 — 찾은 진료·병원", () => {
  it("부분 일치 '정형외과' → 수성튼튼정형외과의원의 건과 병원, 건은 /gaps/<id> 로", () => {
    findGaps(self("u_kim"));
    const r = find("u_kim", "정형외과");
    expect(r.engine).toBe("builtin");
    expect(r.fallback).toBeNull();
    const cases = r.hits.filter((h) => h.type === "cases");
    expect(cases.length).toBeGreaterThan(0);
    expect(cases.every((h) => h.href === `/gaps/${h.id}`)).toBe(true);
    expect(cases.map((h) => h.title)).toContain("수성튼튼정형외과의원");
    const k1 = cases.find((h) => h.fields.date === "2024-01-12")!;
    expect(k1.snippet).toContain("수성튼튼<em>정형외과</em>의원");
    expect(k1.fields).toMatchObject({ hospitalName: "수성튼튼정형외과의원", kind: "outpatient", paid: 97200, nameEdited: false, inTotal: true });
    expect(r.hits.filter((h) => h.type === "hospitals").map((h) => h.title)).toContain("수성튼튼정형외과의원");
    expect(r.counts.cases).toBe(cases.length);
    expect(r.total).toBe(Object.values(r.counts).reduce((a, b) => a + (b ?? 0), 0));
  });

  it("날짜 질의: '2024년 1월 12일' 은 그날 진료만, 병원·약국은 나오지 않는다. '4월'+병원 이름은 AND", () => {
    findGaps(self("u_kim"));
    const r = find("u_kim", "2024년 1월 12일");
    expect(r.hits.length).toBeGreaterThan(0);
    expect(r.hits.filter((h) => h.type === "cases").every((h) => h.fields.date === "2024-01-12" || h.fields.endDate === "2024-01-12")).toBe(true);
    expect(r.counts.hospitals).toBe(0);
    const both = find("u_kim", "4월 달구벌");
    expect(both.hits.filter((h) => h.type === "cases").map((h) => [h.title, String(h.fields.date).slice(5, 7)]))
      .toEqual(expect.arrayContaining([["달구벌대학교병원", "04"]]));
    for (const h of both.hits.filter((x) => x.type === "cases")) {
      expect(h.title).toContain("달구벌");
      expect([String(h.fields.date).slice(5, 7), String(h.fields.endDate).slice(5, 7)]).toContain("04");
    }
  });

  it("질병분류기호·진료과·구분(약국)으로도 찾는다, 한 글자도 찾는다", () => {
    findGaps(self("u_kim"));
    expect(find("u_kim", "약국").hits.filter((h) => h.type === "cases").every((h) => h.fields.kind === "pharmacy" || String(h.title).includes("약국"))).toBe(true);
    expect(find("u_kim", "안과").counts.cases).toBeGreaterThan(0);
    expect(find("u_kim", "눈").total).toBeGreaterThanOrEqual(0);
    expect(find("u_kim", "의").counts.hospitals).toBeGreaterThan(0);
  });

  it("되살아나지 않는 건너뜀(이미 청구함 등)은 빼고, '이미 다른 곳에서 청구했어요'는 남긴다", () => {
    const ctx = self("u_jung");
    findGaps(ctx);
    const all = casesOf("u_jung");
    const dead = all.filter((c) => c.stage === "skipped" && c.skipReason === "claimed");
    expect(dead.length).toBeGreaterThan(0);
    const r = find("u_jung", "의원");
    const found = new Set(ids(r, "cases"));
    for (const c of dead) expect(found.has(c.id)).toBe(false);
    const target = all.find((c) => c.open && c.stage !== "skipped")!;
    markClaimedElsewhere(ctx, target.id);
    const after = find("u_jung", target.hospitalName.slice(0, 4)).hits.find((h) => h.id === target.id)!;
    expect(after.fields).toMatchObject({ claimedElsewhere: true, stage: "skipped", skipReason: "claimed_elsewhere" });
    expect(after.snippet).toContain("이미 다른 곳에서 청구했다고 표시함");
  });

  it("다른 사람의 건·청구서·서류는 어떤 질의로도 나오지 않는다 (와일드카드·SQL 꼴 글·조사 포함)", () => {
    findGaps(self("u_kim"));
    findGaps(self("u_lee"));
    const kim = new Set(casesOf("u_kim").map((c) => c.id));
    const lee = new Set(casesOf("u_lee").map((c) => c.id));
    for (const q of ["수성튼튼", "의원", "*", "%", "_", "' OR '1'='1", "u_kim", "김영자", "정형외과에서", "2024년", "4월", "a OR b", "\\"]) {
      const r = find("u_lee", q);
      for (const id of ids(r, "cases")) {
        expect(lee.has(id)).toBe(true);
        expect(kim.has(id)).toBe(false);
      }
      expect(ids(r, "claims").every((id) => claimsOf("u_lee").some((c) => c.id === id))).toBe(true);
    }
  });
});

describe("내장 검색 — 청구서·서류", () => {
  it("작성 중 청구서는 /claim/<id>, 보내면 /claims/<id> 와 접수번호로 찾는다", async () => {
    const ctx = self("u_kim");
    findGaps(ctx);
    const pick = casesOf("u_kim").filter((c) => c.open && c.nextAction === "send").slice(0, 1);
    const d = draftClaim(ctx, pick.map((c) => c.id));
    const claimId = d.id;
    let r = find("u_kim", pick[0].hospitalName);
    const draft = r.hits.find((h) => h.type === "claims" && h.id === claimId)!;
    expect(draft.href).toBe(`/claim/${claimId}`);
    expect(draft.fields).toMatchObject({ state: "draft", preparedBy: "u_kim", preparedByName: "김영자" });
    expect(draft.title).toBe(`청구서 — ${pick[0].hospitalName}`);
    expect(find("u_kim", "김영자").hits.some((h) => h.type === "claims" && h.id === claimId)).toBe(true);
    await sendClaim(ctx, claimId, { caseIds: pick.map((c) => c.id) });
    const sent = claimsOf("u_kim").find((c) => c.id === claimId)!;
    r = find("u_kim", sent.receiptNo!);
    const hit = r.hits.find((h) => h.type === "claims")!;
    expect(hit).toMatchObject({ id: claimId, href: `/claims/${claimId}` });
    expect(hit.fields).toMatchObject({ state: "sent", receiptNo: sent.receiptNo });
    // 청구한 건은 건 묶음에서도 '청구함'
    expect(find("u_kim", pick[0].hospitalName).hits.find((h) => h.id === pick[0].id)?.fields.stage).toBe("claimed");
  });

  it("서류: 병명으로 서류와 그 건을 찾고, 서류는 그 건 화면으로 — 지운 서류(rejected)는 나오지 않는다", () => {
    findGaps(self("u_kim"));
    const k1 = casesOf("u_kim").find((c) => c.hospitalName === "수성튼튼정형외과의원" && c.date === "2024-01-12")!;
    putDoc({ id: "doc_srch_ok", userId: "u_kim", caseId: k1.id, docType: "visit_cert", status: "ok", hospitalId: k1.hospitalId, hospitalName: k1.hospitalName,
      periodStart: "2024-01-12", fields: { diagnosis: { value: "상세불명의 무릎관절증" }, kcd: { value: "M17.9" } } });
    putDoc({ id: "doc_srch_gone", userId: "u_kim", caseId: k1.id, docType: "receipt", status: "rejected", hospitalName: k1.hospitalName,
      periodStart: "2024-01-12", fields: { diagnosis: { value: "상세불명의 무릎관절증" } } });
    const r = find("u_kim", "무릎관절증");
    expect(ids(r, "docs")).toEqual(["doc_srch_ok"]);
    const doc = r.hits.find((h) => h.type === "docs")!;
    expect(doc).toMatchObject({ title: "통원확인서 — 수성튼튼정형외과의원", href: `/gaps/${k1.id}` });
    expect(doc.fields).toMatchObject({ status: "ok", diagnosis: "상세불명의 무릎관절증", kcd: "M17.9" });
    // 건의 병명은 붙은 확인된 서류의 병명 칸 — 건도 병명으로 찾힌다
    expect(ids(r, "cases")).toContain(k1.id);
    expect(find("u_kim", "M17.9").hits.some((h) => h.type === "cases" && h.id === k1.id)).toBe(true);
  });

  it("사람이 고친 병원 이름(등록되지 않은 기관)은 제목·요약에 '(직접 고친 이름 — 확인 전)' — 화면 표기와 같은 글", () => {
    findGaps(self("u_kim"));
    const c = casesOf("u_kim").find((x) => x.open)!;
    run("UPDATE ci_cases SET hospitalId = NULL, hospitalName = '가상치과의원' WHERE id = ?", c.id);
    putDoc({ id: "doc_srch_edit", userId: "u_kim", caseId: c.id, docType: "receipt", status: "review", hospitalName: "가상치과의원",
      fields: { hospitalName: { value: "가상치과의원", origin: "user" } } });
    const r = find("u_kim", "가상치과");
    const hit = r.hits.find((h) => h.type === "cases" && h.id === c.id)!;
    expect(hit.title).toBe(`가상치과의원 (${EDITED_NAME_TAG})`);
    expect(hit.fields).toMatchObject({ nameEdited: true, hospitalLabel: `가상치과의원 (${EDITED_NAME_TAG})` });
    expect(r.hits.find((h) => h.type === "docs")?.title).toBe(`진료비 계산서·영수증 — 가상치과의원 (${EDITED_NAME_TAG})`);
  });
});

describe("표·말이 앱과 ops 의 원본과 같다", () => {
  it("다시 살아나지 않는 건너뜀 = claims/board.ts isDead, 고친 이름 꼬리표 = components/cases/text.ts", () => {
    const reasons: SkipReason[] = ["claimed", "expired", "no_policy", "plan_not_modeled", "claimed_elsewhere", "below_deductible", "excluded_item",
      "rider_missing", "over_limit", "pharmacy_not_covered"];
    for (const r of reasons) expect(DEAD_SKIP.includes(r)).toBe(isDead({ stage: "skipped", skipReason: r }));
    expect(SEARCH_TAG).toBe(EDITED_NAME_TAG);
  });

  it("ops/appdata/labels.py 의 STAGE_LABEL·DEAD_SKIP·EDITED_NAME_TAG 와 같은 글 (두 엔진의 요약이 같게)", () => {
    const py = fs.readFileSync(path.join(process.cwd(), "ops/appdata/labels.py"), "utf8");
    for (const [k, v] of Object.entries(STAGE_LABEL)) expect(py).toContain(`"${k}": "${v}"`);
    expect(py).toContain(`EDITED_NAME_TAG = "${SEARCH_TAG}"`);
    expect(py).toContain(`DEAD_SKIP = (${DEAD_SKIP.map((x) => `"${x}"`).join(", ")})`);
  });
});

describe("GET /api/search", () => {
  it("로그인 없이 401, 빈 질의·100자 넘음·낱말 없음 400, 모르는 types 400", async () => {
    login(null);
    expect((await api("정형외과")).status).toBe(401);
    login("u_kim");
    expect((await api("")).status).toBe(400);
    expect((await api("   ")).json.error).toBe("찾을 말을 넣어 주세요.");
    expect((await api("가".repeat(101))).status).toBe(400);
    expect((await api("!!! ???")).status).toBe(400);
    expect((await api("정형외과", "&types=cases,users")).status).toBe(400);
  });

  it("200 — 모양(engine·fallback·counts·hits[href]), types·limit 을 지킨다, DB 에 쓰지 않는다", async () => {
    await gapsPost(new Request("http://localhost:3000/api/gaps", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ consents: ["card", "history", "s24"] }) }));
    const { result, writes } = await countStatements(() => api("정형외과", "&types=cases,hospitals&limit=1"));
    expect(result.status).toBe(200);
    expect(writes).toEqual([]);
    const j = result.json;
    expect(j).toMatchObject({ q: "정형외과", engine: "builtin", fallback: null, total: expect.any(Number) });
    expect(Object.keys(j.counts).sort()).toEqual(["cases", "hospitals"]);
    expect(j.hits.filter((h: { type: string }) => h.type === "cases")).toHaveLength(1);
    expect(j.counts.cases).toBeGreaterThan(1);
    expect(j.hits[0]).toEqual(expect.objectContaining({ type: expect.any(String), id: expect.any(String), title: expect.any(String), snippet: expect.any(String), href: expect.any(String), fields: expect.any(Object) }));
  });

  it("가족이 대신 볼 때는 그분의 것 — '보기만' 허락도 찾을 수 있고, 내 것(가족 본인)이 섞이지 않는다. 연결이 끊기면 403", async () => {
    findGaps(self("u_kim"));
    decideDelegation(getUser("u_kim")!, requestDelegation(getUser("u_park")!, getUser("u_kim")!.phone, "아들", "view"), "approve");
    expect(activeDelegation("u_kim", "u_park")).toBeTruthy();
    login("u_park", "u_kim");
    const r = await api("정형외과");
    expect(r.status).toBe(200);
    const kim = new Set(casesOf("u_kim").map((c) => c.id));
    expect(r.json.hits.filter((h: { type: string }) => h.type === "cases").every((h: { id: string }) => kim.has(h.id))).toBe(true);
    expect(r.json.counts.cases).toBeGreaterThan(0);
    login("u_yoon", "u_kim");
    expect((await api("정형외과")).status).toBe(403);
  });
});

describe("기본 실행 (SEARCH_API_URL 없음)", () => {
  it("search() 는 ops 를 부르지 않고, 쓰기 뒤 맞추기(syncSoon)도 아무것도 하지 않는다", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchSpy);
    findGaps(self("u_kim"));
    const r = await search(self("u_kim"), "정형외과");
    expect(r.engine).toBe("builtin");
    syncSoon("u_kim");
    await gapsPost(new Request("http://localhost:3000/api/gaps", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ consents: ["card", "history", "s24"] }) }));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("/api/health 의 search 칸은 { engine: builtin, ok: true } — 기존 칸과 status 는 그대로", async () => {
    expect(await searchHealth()).toEqual({ engine: "builtin", ok: true });
    const j = await (await healthGet(new Request("http://localhost:3000/api/health"))).json();
    expect(j).toMatchObject({ ok: true, status: "ok", search: { engine: "builtin", ok: true } });
  });

  it("내장 검색은 서류 이미지 열을 읽지 않는다", async () => {
    findGaps(self("u_kim"));
    const { statements } = await countStatements(() => builtinSearch("u_kim", "의원", ALL, 20));
    expect(statements.length).toBeGreaterThan(0);
    expect(statements.some((s) => /\bimage\b/i.test(s))).toBe(false);
    expect(get<{ n: number }>("SELECT COUNT(*) AS n FROM ci_cases WHERE userId = ?", "u_kim")!.n).toBeGreaterThan(0);
  });
});
