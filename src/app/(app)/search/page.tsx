import Link from "next/link";
import { redirect } from "next/navigation";
import { Speak } from "@/components/Speak";
import { KIND_LABEL } from "@/components/cases/text";
import { AppError } from "@/lib/core";
import { today } from "@/lib/db";
import { koDate, won } from "@/lib/format";
import { checkQuery, exampleQueries, markParts, search, type SearchHit, type SearchResult, type SearchType } from "@/lib/search";
import { requireCtx } from "@/lib/session";
import type { VisitKind } from "@/lib/types";
import "./search.css";

/**
 * 찾아보기 (STACK-SPEC §7) — 어르신용: 큰 입력칸 하나, 결과는 '받을 돈(진료)' · '청구서' · '서류' · '병원·약국' 묶음, 누르면 기존 화면으로.
 * 폼은 GET(/search?q=) — 자바스크립트 없이도 돌고, '뒤로'가 결과로 돌아온다. 찾는 일은 서버가 한다(web → ops, 브라우저는 ops 를 모름).
 */
const GROUPS: { type: SearchType; title: string; icon: string }[] = [
  { type: "cases", title: "받을 돈 (진료)", icon: "💰" },
  { type: "claims", title: "청구서", icon: "📄" },
  { type: "docs", title: "서류", icon: "🧾" },
  { type: "hospitals", title: "병원·약국", icon: "🏥" },
];
/** 한 묶음에 처음 보여 주는 수 (나머지는 '더 보기'에 접는다 — 한 화면에 할 일 하나) */
const FIRST = 5;

const STAGE_TEXT: Record<string, string> = {
  found: "받을 돈", reading: "서류 읽는 중", review: "확인할 것이 있어요", ready: "청구할 수 있어요",
  drafted: "청구서에 담겼어요", claimed: "청구했어요", skipped: "청구 대상 아님",
};
const DOC_STATUS_TEXT: Record<string, string> = { ok: "확인됨", review: "확인할 것이 있어요", reading: "읽는 중" };

const s = (v: unknown) => (typeof v === "string" ? v : null);
const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? koDate(v.slice(0, 10)) : null);
const line = (parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join(" · ");

function caseTag(f: Record<string, unknown>): { text: string; red?: boolean } {
  if (f.claimedElsewhere) return { text: "다른 곳에서 청구함" };
  if (f.suspect) return { text: "같은 진료로 보이는 건", red: true };
  return { text: STAGE_TEXT[String(f.stage)] ?? "받을 돈" };
}

/** 결과 한 줄의 아랫줄 (저장된 값으로 — 금액은 낸 돈만. 예상 보험금은 누르고 들어간 화면에서) */
function metaOf(h: SearchHit): { meta: string; tag: { text: string; red?: boolean } | null; extra: string | null } {
  const f = h.fields;
  if (h.type === "cases") {
    const end = day(f.endDate);
    const when = (day(f.date) ?? "") + (end && end !== day(f.date) ? ` ~ ${end}` : "");
    return {
      meta: line([when, KIND_LABEL[f.kind as VisitKind] ?? null, s(f.dept), typeof f.paid === "number" ? `낸 돈 ${won(f.paid)}` : null]),
      tag: caseTag(f),
      extra: s(f.diagnosis),
    };
  }
  if (h.type === "claims") {
    const sent = f.state === "sent";
    return {
      meta: sent
        ? line([day(f.sentAt) && `${day(f.sentAt)} 보냄`, s(f.receiptNo) && `접수번호 ${f.receiptNo}`])
        : line([s(f.preparedByName) && `${f.preparedByName} 님이 준비`, day(f.createdAt)]),
      tag: sent ? { text: "보냈어요" } : f.state === "sending" ? { text: "보내고 있어요" } : { text: "아직 안 보냈어요", red: true },
      extra: null,
    };
  }
  if (h.type === "docs") {
    const end = day(f.periodEnd);
    return {
      meta: line([(day(f.periodStart) ?? "") + (end && end !== day(f.periodStart) ? ` ~ ${end}` : ""), s(f.diagnosis)]),
      tag: { text: DOC_STATUS_TEXT[String(f.status)] ?? String(f.status ?? "") },
      extra: null,
    };
  }
  return {
    meta: line([s(f.typeLabel), s(f.dept)]),
    tag: null,
    extra: f.linkStatus === "linked" ? "실손24 연결 — 청구하면 병원이 서류를 바로 보내요" : "실손24 연결 안 됨 — 서류를 사진으로 올려요",
  };
}

function Marked({ text, q }: { text: string; q: string }) {
  return <>{markParts(text, q, today()).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</>;
}

function Hit({ h, q }: { h: SearchHit; q: string }) {
  const m = metaOf(h);
  const body = (
    <span>
      <strong className="search-title"><Marked text={h.title} q={q} /></strong>
      {m.meta && <><br /><span className="muted">{m.meta}</span></>}
      {m.extra && <><br /><span className="muted">{m.extra}</span></>}
      {m.tag && <><br /><span className={m.tag.red ? "tag red" : "tag"}>{m.tag.text}</span></>}
    </span>
  );
  // 병원·약국은 정보만 — 그 병원의 진료는 '받을 돈' 묶음에 나온다. 목록에 없는 진료를 올리는 길은 묶음 아래 링크 하나
  // (링크처럼 보이지 않게 linkrow 가 아닌 search-info — 누를 수 없는 줄)
  if (h.type === "hospitals") return <li className="search-info">{body}</li>;
  return (
    <li>
      <Link href={h.href} className="linkrow">
        {body}
        <span aria-hidden>›</span>
      </Link>
    </li>
  );
}

function Group({ type, title, icon, hits, count, q }: { type: SearchType; title: string; icon: string; hits: SearchHit[]; count: number; q: string }) {
  if (!hits.length) return null;
  const first = hits.slice(0, FIRST);
  const rest = hits.slice(FIRST);
  const more = count - hits.length;
  return (
    <section className="card search-group" aria-labelledby={`sg-${type}`}>
      <h2 id={`sg-${type}`} className="flat"><span aria-hidden>{icon} </span>{title} {count}개</h2>
      <ul className="list tight">{first.map((h) => <Hit key={h.id} h={h} q={q} />)}</ul>
      {rest.length > 0 && (
        <details>
          <summary>나머지 {rest.length}개 보기</summary>
          <ul className="list tight">{rest.map((h) => <Hit key={h.id} h={h} q={q} />)}</ul>
        </details>
      )}
      {more > 0 && <p className="muted">더 있어요({more}개). 낱말을 하나 더 넣으면 좁힐 수 있어요.</p>}
      {type === "hospitals" && <Link href="/upload" className="linkcard">📷 이 병원 진료가 받을 돈 목록에 없나요? 영수증 사진 올리기 ›</Link>}
    </section>
  );
}

function sayOf(r: SearchResult, q: string): string {
  if (!r.total) return `‘${q}’로 찾은 것이 없어요.`;
  const parts = GROUPS.filter((g) => (r.counts[g.type] ?? 0) > 0).map((g) => `${g.title.replace(/ \(진료\)/, "")} ${r.counts[g.type]}개`);
  return `‘${q}’로 찾은 것은 모두 ${r.total}개예요. ${parts.join(", ")}.`;
}

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) {
  const ctx = await requireCtx();
  const subject = ctx.subject;
  if (subject.role !== "senior") redirect("/family");
  const raw = (await searchParams).q;
  const q = (Array.isArray(raw) ? raw[0] : raw ?? "").trim();
  const third = !!ctx.delegation;

  let result: SearchResult | null = null;
  let problem: string | null = null;
  if (q) {
    try {
      result = await search(ctx, checkQuery(q));
    } catch (e) {
      if (e instanceof AppError) problem = e.message;
      else throw e;
    }
  }
  const examples = subject.linked ? exampleQueries(subject.id) : [];

  return (
    <>
      <div className="row between">
        <h1>{third ? `${subject.name} 님 것 찾아보기` : "찾아보기"}</h1>
        {result && <Speak text={sayOf(result, q)} />}
      </div>

      <form role="search" action="/search" method="get" className="search-form" aria-label="찾아보기">
        <label htmlFor="search-q" className="search-label">병원 이름, 병명, 날짜로 찾아보세요</label>
        <div className="search-row">
          <input
            id="search-q" name="q" type="search" defaultValue={q} maxLength={100} enterKeyHint="search" autoComplete="off"
            placeholder="예: 정형외과, 무릎, 4월"
          />
          <button type="submit" className="btn primary">찾기</button>
        </div>
      </form>

      {!subject.linked && (
        <p className="notice" role="note">
          아직 놓친 보험금을 찾기 전이에요. <Link href="/home">처음 화면</Link>에서 찾은 뒤에 진료·청구서·서류를 찾아볼 수 있어요.
        </p>
      )}

      {problem && <p className="notice" role="alert">{problem}</p>}

      {!q && examples.length > 0 && (
        <section aria-labelledby="ex-h">
          <h2 id="ex-h" className="search-ex-h">이렇게 찾아보세요</h2>
          <ul className="search-ex">
            {examples.map((x) => <li key={x}><Link className="btn secondary small" href={`/search?q=${encodeURIComponent(x)}`}>{x}</Link></li>)}
          </ul>
        </section>
      )}

      {result && (
        <>
          <p className="lead" role="status">
            {result.total ? <>‘{q}’ — <strong>{result.total}개</strong> 찾았어요</> : <>‘{q}’로 찾은 것이 없어요</>}
          </p>
          {q.length === 1 && <p className="muted">한 글자로 찾으면 많이 나올 수 있어요. 두 글자 이상 넣으면 더 잘 찾아요.</p>}
          {result.total === 0 && (
            <div className="card">
              <p>병원 이름의 일부(예: 정형외과)나 날짜(예: 4월, 2024년 1월)로 다시 찾아보세요.</p>
              <Link className="btn secondary" href="/gaps">받을 돈 목록 보기</Link>
            </div>
          )}
          {GROUPS.map((g) => (
            <Group key={g.type} {...g} hits={result.hits.filter((h) => h.type === g.type)} count={result.counts[g.type] ?? 0} q={q} />
          ))}
          {/* 검색 서비스(ops)가 답하지 않아 내장 검색으로 대신했다 — 숨기지 않되 어르신에게 방해되지 않게 맨 아래 작게 */}
          {result.fallback && <p className="muted small-print">지금은 기본 찾기로 찾았어요(검색 서비스가 답하지 않음). 찾는 내용은 같아요.</p>}
        </>
      )}
    </>
  );
}
