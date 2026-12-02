/**
 * 내장 검색 — SEARCH_API_URL 이 없거나 ops 가 답하지 않을 때. 앱 DB 를 **읽기만** 한다(쓰기 0).
 *
 * ops 의 색인 문서(ops/search/documents.py)와 같은 문서를 사람 한 명 몫만 그 자리에서 만들고, ops 의 질의 규칙(query.ts)으로 거른다.
 * 그래서 두 엔진은 같은 질의에 같은 묶음·같은 제목·같은 요약을 돌려준다(점수와 순서만 다를 수 있다).
 *
 * SQL: 사람별 행을 읽는 SELECT 몇 개뿐이라 SQLite·PostgreSQL 두 방언에서 같은 문장이 돈다(드라이버가 옮긴다). 서류 이미지 열은 읽지 않는다.
 * 부분 일치는 SQL 의 LIKE 가 아니라 여기서 한다 — 맞춰 볼 칸에 판독 결과(JSON)의 병명과 화면 표기('직접 고친 이름 — 확인 전')가 있어
 * 두 방언에서 같은 뜻의 SQL 로 옮기기 어렵다. 한 사람의 행은 수백 줄 안이다.
 *
 * 저장된 값만 쓴다. 앱이 볼 때마다 계산하는 값(예상 보험금·받지 못할 수도·남은 날수·다음 할 일)은 결과에 넣지 않는다 — 화면이 필요하면 caseView 로.
 * 색인에서 빼는 것(ops 와 같은 규칙): 다시 살아나지 않는 건너뜀(단 '다른 곳에서 청구'는 남김), 지운·거절된 서류(status 'rejected').
 */
import { all, today } from "@/lib/db";
import {
  ANOMALY_LABEL, CLAIM_STATE_LABEL, CLAIMABLE_STAGES, DEAD_SKIP, DOC_LABEL, DOC_STATUS_LABEL, KIND_LABEL, LINK_LABEL, ROUTE_LABEL, STAGE_LABEL,
  TYPE_LABEL, label, shownName,
} from "./labels";
import { dateKeys, datesMatch, dayOf, highlight, koDay, parseQuery, variants, type DateKeys, type ParsedQuery } from "./query";
import type { SearchHit, SearchResult, SearchType } from "./types";

type Doc = Record<string, unknown> & { summary: string; search_text: string; keys: DateKeys | null; date: string | null };

const won = (n: number | null | undefined) => (n === null || n === undefined ? "" : `${Number(n).toLocaleString("en-US")}원`);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const join = (parts: (string | null | undefined | false)[], sep = " · ") => parts.filter((x): x is string => !!x).join(sep);
function json<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

interface Parsed { fields?: Record<string, { value?: unknown; origin?: string } | undefined>; rows?: unknown[]; drugs?: unknown[] }
const fieldOf = (p: Parsed | null, key: string) => p?.fields?.[key] ?? null;

export const isDeadCase = (stage: string, skip: string | null) => stage === "skipped" && !!skip && DEAD_SKIP.includes(skip);
/** 색인에 두는 건인가 — 되살아나지 않는 건너뜀은 빼되 '다른 곳에서 청구' 표시는 둔다 (ops documents.indexed_case) */
export const indexedCase = (stage: string, skip: string | null) => !isDeadCase(stage, skip) || skip === "claimed_elsewhere";

// ───────────────────────── 행 읽기 ─────────────────────────

interface CaseRowS {
  id: string; userId: string; hospitalId: string | null; hospitalName: string; hospitalType: string | null; date: string; endDate: string;
  kind: string; dept: string | null; kcd: string | null; paid: number; stage: string; route: string; foundBy: string; skipReason: string | null;
  claimId: string | null; receiptNo: string | null; rxNo: string | null; createdAt: string;
}
interface DocRowS {
  id: string; caseId: string | null; userId: string; uploadedBy: string; source: string; docType: string; status: string; confidence: number;
  createdAt: string; parsed: string | null; hospitalId: string | null; hospitalName: string | null; receiptNo: string | null; rxNo: string | null;
  periodStart: string | null; periodEnd: string | null; claimId: string | null; readState: string;
}
interface ClaimRowS {
  id: string; userId: string; caseIds: string; state: string; draftedBy: string; sentBy: string | null; transmissionNo: string | null;
  receiptNo: string | null; estAmount: number; estLow: number; estHigh: number; createdAt: string; sentAt: string | null; reviewState: string;
}

const casesOf = (userId: string) => all<CaseRowS>(
  `SELECT id, userId, hospitalId, hospitalName, hospitalType, date, endDate, kind, dept, kcd, paid, stage, route, foundBy, skipReason,
          claimId, receiptNo, rxNo, createdAt
     FROM ci_cases WHERE userId = ? ORDER BY id`, userId);
const docsOf = (userId: string) => all<DocRowS>(
  `SELECT id, caseId, userId, uploadedBy, source, docType, status, confidence, createdAt, parsed, hospitalId, hospitalName, receiptNo, rxNo,
          periodStart, periodEnd, claimId, readState
     FROM ci_docs WHERE userId = ? AND status <> 'rejected' ORDER BY createdAt, id`, userId);
const claimsOf = (userId: string) => all<ClaimRowS>(
  `SELECT id, userId, caseIds, state, draftedBy, sentBy, transmissionNo, receiptNo, estAmount, estLow, estHigh, createdAt, sentAt, reviewState
     FROM ci_claims WHERE userId = ? ORDER BY id`, userId);

// ───────────────────────── 문서 만들기 (ops/search/documents.py 와 같은 규칙) ─────────────────────────

interface DocCtx { docs: (DocRowS & { p: Parsed | null })[]; byCase: Map<string, (DocRowS & { p: Parsed | null })[]> }
function loadDocs(userId: string): DocCtx {
  const docs = docsOf(userId).map((d) => ({ ...d, p: json<Parsed | null>(d.parsed, null) }));
  const byCase = new Map<string, (DocRowS & { p: Parsed | null })[]>();
  for (const d of docs) if (d.caseId) byCase.set(d.caseId, [...(byCase.get(d.caseId) ?? []), d]);
  return { docs, byCase };
}
const editedDoc = (p: Parsed | null) => fieldOf(p, "hospitalName")?.origin === "user";
/** 등록 기관이 정해지지 않은 건에 붙은 서류(거절·지움 아님)의 병원 이름 칸을 사람이 고쳤다 (claims/view.ts nameEditedOf) */
const caseEdited = (c: Pick<CaseRowS, "id" | "hospitalId">, dc: DocCtx) => !c.hospitalId && (dc.byCase.get(c.id) ?? []).some((d) => editedDoc(d.p));

function caseDocs(userId: string, dc: DocCtx): Doc[] {
  const anomalies = new Map(all<{ caseId: string; kind: string; inTotal: number }>(
    "SELECT caseId, kind, inTotal FROM ci_anomalies WHERE userId = ?", userId).map((a) => [a.caseId, a]));
  const out: Doc[] = [];
  for (const c of casesOf(userId)) {
    if (!indexedCase(c.stage, c.skipReason)) continue;
    const cdocs = dc.byCase.get(c.id) ?? [];
    const edited = caseEdited(c, dc);
    const okDocs = cdocs.filter((d) => d.status === "ok" && d.readState === "done" && d.docType !== "unknown");
    const diagnosis = okDocs.map((d) => str(fieldOf(d.p, "diagnosis")?.value)).find(Boolean) ?? null;
    const kcd = c.kcd || (okDocs.map((d) => str(fieldOf(d.p, "kcd")?.value)).find(Boolean) ?? null);
    const a = anomalies.get(c.id);
    const inTotal = a ? !!Number(a.inTotal) : true;
    const elsewhere = c.stage === "skipped" && c.skipReason === "claimed_elsewhere";
    const nameLabel = shownName(c.hospitalName, edited);
    const d0 = dayOf(c.date), d1 = dayOf(c.endDate);
    const when = koDay(d0) + (d1 && d1 !== d0 ? ` ~ ${koDay(d1)}` : "");
    const summary = join([
      nameLabel, when, label(KIND_LABEL, c.kind), c.dept ?? "",
      diagnosis && kcd ? `${diagnosis} (${kcd})` : diagnosis || (kcd ? `질병분류기호 ${kcd}` : ""),
      `낸 돈 ${won(c.paid)}`, label(STAGE_LABEL, c.stage),
      elsewhere && "이미 다른 곳에서 청구했다고 표시함",
      a ? label(ANOMALY_LABEL, a.kind) : "",
    ]);
    out.push({
      id: c.id, userId: c.userId,
      hospitalId: c.hospitalId, hospitalName: c.hospitalName, hospitalLabel: nameLabel, nameEdited: edited,
      date: d0, endDate: d1, keys: dateKeys([d0, d1]),
      kind: c.kind, dept: c.dept, kcd, diagnosis, paid: c.paid,
      stage: c.stage, route: c.route, skipReason: c.skipReason, claimedElsewhere: elsewhere,
      anomalyKind: a?.kind ?? null, inTotal, suspect: !!a && !inTotal, claimId: c.claimId,
      summary,
      search_text: join([summary, label(ROUTE_LABEL, c.route), label(TYPE_LABEL, c.hospitalType), kcd, c.receiptNo, c.rxNo, d0, d1], " "),
    });
  }
  return out;
}

function claimDocs(userId: string, dc: DocCtx): Doc[] {
  const claims = claimsOf(userId);
  if (!claims.length) return [];
  const meta = new Map(all<{ claimId: string; data: string }>(
    "SELECT claimId, data FROM ci_claim_meta WHERE claimId IN (SELECT id FROM ci_claims WHERE userId = ?)", userId)
    .map((m) => [m.claimId, json<{ revisedBy?: string }>(m.data, {})]));
  const cases = new Map(all<Pick<CaseRowS, "id" | "hospitalId" | "hospitalName" | "date">>(
    "SELECT id, hospitalId, hospitalName, date FROM ci_cases WHERE userId = ?", userId).map((c) => [c.id, c]));
  const people = new Set<string>();
  for (const c of claims) {
    people.add(c.draftedBy);
    if (c.sentBy) people.add(c.sentBy);
    const r = meta.get(c.id)?.revisedBy;
    if (r) people.add(r);
  }
  const ids = [...people];
  const names = new Map(ids.length
    ? all<{ id: string; name: string }>(`SELECT id, name FROM users WHERE id IN (${ids.map(() => "?").join(", ")})`, ...ids).map((u) => [u.id, u.name])
    : []);
  const out: Doc[] = [];
  for (const c of claims) {
    const caseIds = json<unknown[]>(c.caseIds, []).filter((x): x is string => typeof x === "string");
    const mine = caseIds.map((i) => cases.get(i)).filter((x): x is NonNullable<typeof x> => !!x);
    const hospitals: string[] = [];
    const labels: string[] = [];
    for (const x of mine) {
      if (hospitals.includes(x.hospitalName)) continue;
      hospitals.push(x.hospitalName);
      labels.push(shownName(x.hospitalName, caseEdited(x, dc)));
    }
    const revised = meta.get(c.id)?.revisedBy ?? null;
    const prepared = revised || c.draftedBy;
    const sentDay = dayOf(c.sentAt), madeDay = dayOf(c.createdAt);
    const visitDays = [...new Set(mine.map((x) => dayOf(x.date)).filter((x): x is string => !!x))].sort();
    const summary = join([
      `청구서 ${label(CLAIM_STATE_LABEL, c.state)}`,
      c.receiptNo && `접수번호 ${c.receiptNo}`,
      labels.join(", "),
      sentDay ? `보낸 날 ${koDay(sentDay)}` : `만든 날 ${koDay(madeDay)}`,
      c.state !== "sent" && prepared && `준비한 사람 ${names.get(prepared) ?? prepared}`,
    ]);
    out.push({
      id: c.id, userId: c.userId, state: c.state, receiptNo: c.receiptNo, sentAt: c.sentAt, createdAt: c.createdAt, date: sentDay || madeDay,
      keys: dateKeys([...visitDays, sentDay]),
      estAmount: c.estAmount, estLow: c.estLow, estHigh: c.estHigh,
      hospitalNames: hospitals, hospitalLabels: labels, nameEdited: caseIds.some((i) => { const x = cases.get(i); return !!x && caseEdited(x, dc); }),
      caseIds, visitDates: visitDays,
      draftedBy: c.draftedBy, draftedByName: names.get(c.draftedBy) ?? null,
      revisedBy: revised, revisedByName: revised ? names.get(revised) ?? null : null,
      preparedBy: prepared, preparedByName: prepared ? names.get(prepared) ?? null : null,
      reviewState: c.reviewState,
      summary,
      search_text: join([summary, c.transmissionNo, ...visitDays, ...visitDays.map(koDay)], " "),
    });
  }
  return out;
}

function docDocs(dc: DocCtx): Doc[] {
  const out: Doc[] = [];
  for (const d of dc.docs) {
    const p = d.p;
    const edited = !d.hospitalId && editedDoc(p);
    const name = d.hospitalName || str(fieldOf(p, "hospitalName")?.value);
    const nameLabel = name ? shownName(name, edited) : "";
    const diagnosis = str(fieldOf(p, "diagnosis")?.value);
    const kcd = str(fieldOf(p, "kcd")?.value);
    const dept = str(fieldOf(p, "dept")?.value);
    const itemNames = [...(p?.rows ?? []), ...(p?.drugs ?? [])]
      .map((r) => (r && typeof r === "object" ? str((r as { name?: unknown }).name) : null))
      .filter((x): x is string => !!x);
    const items = [...new Set(itemNames)].join(" ");
    const s0 = dayOf(d.periodStart), s1 = dayOf(d.periodEnd);
    const status = d.readState === "pending" ? "reading" : d.status;
    const statusLabel = status === "reading" ? "읽는 중" : label(DOC_STATUS_LABEL, d.status);
    const docLabel = label(DOC_LABEL, d.docType);
    const summary = join([
      docLabel, nameLabel, koDay(s0) + (s1 && s1 !== s0 ? ` ~ ${koDay(s1)}` : ""), statusLabel,
      diagnosis && kcd ? `${diagnosis} (${kcd})` : diagnosis ?? "",
    ]);
    out.push({
      id: d.id, userId: d.userId, caseId: d.caseId, claimId: d.claimId,
      docType: d.docType, docLabel, status,
      hospitalName: name, hospitalLabel: nameLabel || null, nameEdited: edited,
      date: s0 || dayOf(d.createdAt), periodStart: s0, periodEnd: s1, keys: dateKeys([s0, s1]),
      diagnosis, kcd, dept, items, receiptNo: d.receiptNo,
      summary,
      search_text: join([summary, dept, kcd, d.receiptNo, d.rxNo, items, s0], " "),
    });
  }
  return out;
}

function hospitalDocs(): Doc[] {
  return all<{ id: string; name: string; type: string; dept: string; linkStatus: string; hasApp: number; online: number }>(
    "SELECT id, name, type, dept, linkStatus, hasApp, online FROM hosp_hospitals ORDER BY id",
  ).map((h) => {
    const summary = join([h.name, label(TYPE_LABEL, h.type), h.dept, `실손24 ${label(LINK_LABEL, h.linkStatus)}`]);
    return {
      id: h.id, name: h.name, type: h.type, typeLabel: label(TYPE_LABEL, h.type), dept: h.dept,
      linkStatus: h.linkStatus, linkLabel: label(LINK_LABEL, h.linkStatus), hasApp: !!Number(h.hasApp), online: !!Number(h.online),
      date: null, keys: null, summary, search_text: summary,
    };
  });
}

// ───────────────────────── 맞춰 보기와 점수 (ops/search/query.py 의 FIELDS·EXACT) ─────────────────────────

const FIELDS: Record<SearchType, [string, number][]> = {
  cases: [["hospitalName", 4], ["diagnosis", 3], ["dept", 2], ["search_text", 1]],
  claims: [["hospitalNames", 4], ["preparedByName", 2], ["search_text", 1]],
  docs: [["hospitalName", 3], ["diagnosis", 3], ["docLabel", 2], ["items", 1], ["search_text", 1]],
  hospitals: [["name", 4], ["dept", 2], ["typeLabel", 1], ["search_text", 1]],
};
const EXACT: Record<SearchType, string[]> = { cases: ["kcd"], claims: ["receiptNo"], docs: ["receiptNo", "kcd"], hospitals: [] };

const textOf = (v: unknown): string => (Array.isArray(v) ? v.join(" ") : v === null || v === undefined ? "" : String(v)).toLowerCase();

/** 낱말 하나의 점수 — 어느 칸에도 없으면 0(그 문서는 빠진다) */
function wordScore(kind: SearchType, doc: Doc, word: string): number {
  let best = 0;
  for (const v of variants(word)) {
    const needle = v.toLowerCase();
    for (const [f, w] of FIELDS[kind]) if (textOf(doc[f]).includes(needle)) best = Math.max(best, w);
    for (const f of EXACT[kind]) if (textOf(doc[f]) === needle) best = Math.max(best, 10);
  }
  return best;
}

const TITLE: Record<SearchType, (d: Doc) => string> = {
  cases: (d) => String(d.hospitalLabel ?? d.hospitalName ?? ""),
  claims: (d) => `청구서 — ${((d.hospitalLabels as string[]) ?? []).join(", ") || "진료 없음"}`,
  docs: (d) => (d.hospitalLabel ? `${d.docLabel} — ${d.hospitalLabel}` : String(d.docLabel ?? "")),
  hospitals: (d) => String(d.name ?? ""),
};
/** 결과의 fields 에 싣는 값 (ops FIELD_KEYS 와 같다) */
export const FIELD_KEYS: Record<SearchType, string[]> = {
  cases: ["hospitalId", "hospitalName", "hospitalLabel", "nameEdited", "date", "endDate", "kind", "dept", "kcd", "diagnosis", "paid",
    "stage", "route", "skipReason", "claimedElsewhere", "anomalyKind", "inTotal", "suspect", "claimId"],
  claims: ["state", "receiptNo", "sentAt", "createdAt", "estAmount", "estLow", "estHigh", "hospitalNames", "hospitalLabels", "nameEdited",
    "caseIds", "visitDates", "draftedBy", "draftedByName", "revisedBy", "revisedByName", "preparedBy", "preparedByName", "reviewState"],
  docs: ["caseId", "claimId", "docType", "docLabel", "status", "hospitalName", "hospitalLabel", "nameEdited", "periodStart", "periodEnd",
    "diagnosis", "kcd", "receiptNo"],
  hospitals: ["name", "type", "typeLabel", "dept", "linkStatus", "linkLabel", "hasApp", "online"],
};

/** 화면으로 가는 주소 — 결과를 누르면 기존 화면으로 */
export function hrefOf(type: SearchType, id: string, fields: Record<string, unknown>): string {
  if (type === "cases") return `/gaps/${encodeURIComponent(id)}`;
  if (type === "claims") return fields.state === "sent" ? `/claims/${encodeURIComponent(id)}` : `/claim/${encodeURIComponent(id)}`;
  if (type === "docs") {
    if (typeof fields.caseId === "string" && fields.caseId) return `/gaps/${encodeURIComponent(fields.caseId)}`;
    if (typeof fields.claimId === "string" && fields.claimId) return `/claims/${encodeURIComponent(fields.claimId)}`;
    return "/upload";
  }
  return "/upload";
}

function rank(kind: SearchType, docs: Doc[], pq: ParsedQuery, limit: number): { count: number; hits: SearchHit[] } {
  if (kind === "hospitals" && pq.dates.length) return { count: 0, hits: [] };
  const hlWords = pq.words.flatMap((w) => variants(w)).filter((v) => v.length >= 2);
  const scored: { doc: Doc; score: number }[] = [];
  for (const doc of docs) {
    if (pq.dates.length && !(doc.keys && datesMatch(doc.keys, pq.dates))) continue;
    let score = 0;
    let all = true;
    for (const w of pq.words) {
      const s = wordScore(kind, doc, w);
      if (!s) { all = false; break; }
      score += s;
    }
    if (!all) continue;
    if (!pq.words.length) score = 1;
    // 같은 점수면 지금 청구할 수 있는 건을 위로 (저장된 단계만 본다 — 순위만 바꾸고 거르지 않는다)
    if (kind === "cases" && CLAIMABLE_STAGES.includes(String(doc.stage))) score += 0.5;
    scored.push({ doc, score });
  }
  scored.sort((a, b) => b.score - a.score || String(b.doc.date ?? "").localeCompare(String(a.doc.date ?? "")) || String(a.doc.id).localeCompare(String(b.doc.id)));
  const hits = scored.slice(0, limit).map(({ doc, score }): SearchHit => {
    const fields = Object.fromEntries(FIELD_KEYS[kind].map((k) => [k, doc[k] ?? null]));
    const id = String(doc.id);
    return { type: kind, id, title: TITLE[kind](doc), snippet: highlight(doc.summary, hlWords), date: doc.date, score, fields, href: hrefOf(kind, id, fields) };
  });
  return { count: scored.length, hits };
}

/**
 * 내장 검색. subjectId 의 건·청구서·서류와 (사람 구분 없는) 가상 병원·약국 목록에서 찾는다.
 * 호출자가 ctx.subject.id 를 넘긴다(보기 권한은 ctx 가 이미 확인했다).
 */
export function builtinSearch(subjectId: string, q: string, types: readonly SearchType[], limit: number, todayIso: string = today()): SearchResult {
  const t0 = performance.now();
  const pq = parseQuery(q, todayIso);
  const counts: Partial<Record<SearchType, number>> = {};
  const hits: SearchHit[] = [];
  const wantUser = types.some((t) => t !== "hospitals");
  const dc = wantUser ? loadDocs(subjectId) : { docs: [], byCase: new Map() };
  for (const kind of types) {
    const docs = kind === "cases" ? caseDocs(subjectId, dc) : kind === "claims" ? claimDocs(subjectId, dc) : kind === "docs" ? docDocs(dc) : hospitalDocs();
    const r = rank(kind, docs, pq, limit);
    counts[kind] = r.count;
    hits.push(...r.hits);
  }
  return {
    q, engine: "builtin", fallback: null, took: Math.round(performance.now() - t0),
    total: Object.values(counts).reduce((a, b) => a + (b ?? 0), 0), counts, hits,
  };
}

/** 검색 화면의 '이렇게 찾아보세요' 예 — 그 사람의 자료에서 고른다(진료과 · 약국 · 가장 최근 진료의 달). 없으면 빈 목록 */
export function exampleQueries(subjectId: string): string[] {
  const rows = all<{ dept: string | null; kind: string; date: string; stage: string; skipReason: string | null }>(
    "SELECT dept, kind, date, stage, skipReason FROM ci_cases WHERE userId = ? ORDER BY date DESC, id", subjectId)
    .filter((r) => indexedCase(r.stage, r.skipReason));
  const out: string[] = [];
  const dept = rows.find((r) => r.kind !== "pharmacy" && str(r.dept))?.dept;
  if (dept) out.push(dept.trim());
  if (rows.some((r) => r.kind === "pharmacy")) out.push("약국");
  const d = dayOf(rows[0]?.date);
  if (d) out.push(`${Number(d.slice(5, 7))}월`);
  return [...new Set(out)];
}
