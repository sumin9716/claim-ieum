"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { koDate, won } from "@/lib/format";
import { Dday, RouteLine } from "./parts";
import { ASK_FIRST_LINE, EDITED_NAME_TAG, INPATIENT_DEADLINE, KIND_ICON, KIND_LABEL, MAY_NOT_PAY_TITLE, canSendNow, periodText, suspectOf, rangeWon, type CardData } from "./text";

export type GapFilter = "all" | "send" | "docs" | "urgent";

/**
 * 바로 보낼 수 있는 건: 청구서를 만들 수 있고 같은 날 짝 건을 기다리지 않는다 (6차 — waitMate 건은 혼자 보내면 0원).
 * 중복 의심 건(받을 돈에 세지 않는 쪽)도 아니다 — '모두 고르기'에서 빠진다 (6차 검증 ADV-02)
 */
const sendNow = (c: CardData) => canSendNow(c);

const FILTERS: { id: GapFilter; label: string; test: (c: CardData) => boolean }[] = [
  { id: "all", label: "전체", test: () => true },
  { id: "send", label: "바로 보낼 수 있는 건", test: sendNow },
  { id: "docs", label: "서류가 필요한 건", test: (c) => c.nextAction === "need_docs" || c.nextAction === "review" },
  { id: "urgent", label: "기한 임박", test: (c) => c.urgent },
];

const EMPTY: Record<GapFilter, string> = {
  all: "청구할 진료가 없어요.",
  send: "지금 바로 보낼 수 있는 건은 없어요. 서류가 필요한 건에 사진을 올리면 여기에 나타나요.",
  docs: "서류가 필요한 건은 없어요.",
  urgent: "기한이 석 달 안에 끝나는 건은 없어요. 다행이에요.",
};

/** '전체'에서 먼저 보여 주는 건 수 — 나머지는 '나머지 N건 보기'로 접는다 (6차 A03 · 어르신 검토 S3, 모의 설계값) */
const TOP = 3;

/** 첫 문장만 (카드에는 짧게 — 자세한 말은 건 화면에) */
const firstSentence = (s: string) => (s.match(/^.*?[.?!요](?=\s|$)/)?.[0] ?? s).trim();

function Card({ c, picked, onPick, canDraft, lockedWhy }: {
  c: CardData; picked: boolean; onPick: (id: string, on: boolean) => void; canDraft: boolean; lockedWhy: string | null;
}) {
  const sendable = sendNow(c);
  const hintId = `hint-${c.id}`;
  return (
    <article className={`card case${c.urgent ? " urgent" : ""}`} aria-labelledby={`t-${c.id}`}>
      <div className="row between top-line">
        <span className="tag kind"><span aria-hidden>{KIND_ICON[c.kind]}</span> {KIND_LABEL[c.kind]}</span>
        <Dday daysLeft={c.daysLeft} urgent={c.urgent} />
      </div>
      <h3 id={`t-${c.id}`} className="case-title">
        <Link href={`/gaps/${c.id}`}>{c.hospitalName}</Link>
        {/* 사람이 고친 이름은 글자 그대로, 확인 전이라고 붙여 보인다 (6차 검증 ADV-01) */}
        {c.nameEdited && <span className="tag f-grey"> {EDITED_NAME_TAG}</span>}
      </h3>
      <p className="muted">{periodText(c.date, c.endDate, koDate)}{c.dept ? ` · ${c.dept}` : ""}</p>
      {c.kind === "inpatient" && <p className="muted note-line">{INPATIENT_DEADLINE}</p>}
      <dl className="case-money">
        <div><dt>낸 돈</dt><dd>{won(c.paid)}</dd></div>
        <div><dt>{c.exact ? "예상 보험금" : "예상 보험금 (어림)"}</dt><dd className="money">{rangeWon(c.low, c.high)}</dd></div>
      </dl>
      {/* 목록에서 이 자리에 있는 까닭 — 나이 대신 행동 사실로 (6차 A08, 모의 규칙) */}
      {c.priorityWhy && <p className="why-line"><span aria-hidden>👉 </span>{c.priorityWhy}</p>}
      {c.urgent && <p className="warn-line">⏰ {koDate(c.deadline)}까지 청구해야 해요 — {c.daysLeft}일 남음</p>}
      {/* 받지 못할 수도 있는 건은 숨기지 않고, 서류를 떼기 전에 물어볼 것을 먼저 말한다 (6차 A02) */}
      {c.mayNotPay && (
        <div className="maybe-box" role="note">
          <p><strong><span aria-hidden>⚠ </span>{MAY_NOT_PAY_TITLE}</strong> — {firstSentence(c.mayNotPay.why)}</p>
          {c.mayNotPay.askFirst && <p>{ASK_FIRST_LINE}.</p>}
        </div>
      )}
      {c.waitMate && <p className="notice" role="note"><span aria-hidden>🔗 </span>같은 날 다른 건과 함께 보내야 해요 — 이 건만 보내면 0원이에요.</p>}
      {c.anomaly && <p className="notice" role="note"><span aria-hidden>🔎 </span><strong>확인해 주세요</strong> — {c.anomaly.why}</p>}
      <RouteLine route={c.route} />
      {c.missing.length > 0 && <p className="need">필요한 서류: {c.missing.join(", ")}</p>}
      <div className="case-actions">
        {sendable ? (
          canDraft
            ? <Link className="btn primary" href={`/claim?cases=${c.id}`}>청구서 준비하기</Link>
            : <button type="button" className="btn primary" disabled aria-describedby={hintId}>청구서 준비하기</button>
        ) : c.waitMate ? (
          <Link className="btn primary" href={`/gaps/${c.id}#mates`}>함께 보낼 건 보기</Link>
        ) : c.nextAction === "send" && suspectOf(c) ? (
          <Link className="btn primary" href={`/gaps/${c.id}`}>같은 진료인지 확인하기</Link>
        ) : c.nextAction === "review" ? (
          <Link className="btn primary" href={`/gaps/${c.id}#review`}>읽은 값 확인하기</Link>
        ) : c.mayNotPay ? (
          <Link className="btn primary" href={`/gaps/${c.id}#ask`}>무엇을 물어볼지 보기</Link>
        ) : (
          <Link className="btn primary" href={`/gaps/${c.id}#upload`}>{canDraft ? "서류 올리기" : "필요한 서류 보기"}</Link>
        )}
        <Link className="btn ghost" href={`/gaps/${c.id}`}>자세히 보기<span className="sr"> — {c.hospitalName} {koDate(c.date)}</span></Link>
      </div>
      {sendable && !canDraft && lockedWhy && <p id={hintId} className="muted">{lockedWhy}</p>}
      {sendable && canDraft && (
        <label className="check pick">
          <input type="checkbox" checked={picked} onChange={(e) => onPick(c.id, e.target.checked)} />
          <span>다른 건과 한꺼번에 청구하려면 골라 주세요</span>
        </label>
      )}
    </article>
  );
}

/** 목록의 한 칸: 건 하나 · 같은 날 진료와 약 묶음 · 소액 묶음('다음에 그 병원 갈 때 한꺼번에') */
type Unit = { kind: "one"; cases: CardData[] } | { kind: "day"; cases: CardData[] } | { kind: "batch"; cases: CardData[] };

/**
 * 보이는 건을 칸으로 묶는다. 같은 날 진료+약(groupKey)이 먼저, 그다음 같은 소액 묶음 열쇠(batchKey)의 낱건끼리 (foldSmall 일 때만).
 * 칸의 자리는 그 안에서 가장 앞선 건의 자리다(본체의 순서를 그대로 따른다).
 */
function unitsOf(shown: readonly CardData[], foldSmall: boolean): Unit[] {
  const days: CardData[][] = [];
  const at = new Map<string, number>();
  for (const c of shown) {
    const i = c.groupKey ? at.get(c.groupKey) : undefined;
    if (i !== undefined) days[i].push(c);
    else { if (c.groupKey) at.set(c.groupKey, days.length); days.push([c]); }
  }
  const out: Unit[] = [];
  const batchAt = new Map<string, number>();
  for (const g of days) {
    if (g.length > 1) { out.push({ kind: "day", cases: g }); continue; }
    const c = g[0];
    const key = foldSmall ? c.batchKey : null;
    const j = key ? batchAt.get(key) : undefined;
    if (key && j !== undefined) { out[j] = { kind: "batch", cases: [...out[j].cases, c] }; continue; }
    if (key) batchAt.set(key, out.length);
    out.push({ kind: "one", cases: [c] });
  }
  return out;
}

/**
 * 받을 돈 목록: 거르기, 같은 날 진료+약 묶음, 소액 묶음, 여러 건 골라 한꺼번에 청구서 준비.
 * cases 는 본체의 순서(청구공백 점수 v2 — @/lib/ai/priority)로 온다.
 * '전체'에서는 맨 위 TOP 건을 '지금 할 일'로 보여 주고 나머지는 접는다 (6차 A03).
 */
export function GapList({ cases, initial, canDraft, lockedWhy, sendNote }: {
  cases: CardData[];
  initial: GapFilter;
  canDraft: boolean;
  /** 청구서를 준비할 수 없는 사유 (조회만 허락받은 가족) */
  lockedWhy: string | null;
  /** 고른 건을 준비할 때 덧붙이는 말 (가족이면 '마지막 보내기는 본인만') */
  sendNote: string | null;
}) {
  const [filter, setFilter] = useState<GapFilter>(initial);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [restOpen, setRestOpen] = useState(false);

  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f.id, cases.filter(f.test).length])) as Record<GapFilter, number>, [cases]);
  const shown = useMemo(() => cases.filter(FILTERS.find((f) => f.id === filter)!.test), [cases, filter]);
  const sendableIds = useMemo(() => cases.filter(sendNow).map((c) => c.id), [cases]);
  // 화면에 없는 건(다른 사람이 그사이 청구서에 담은 건 등)은 고른 것에서 뺀다
  const chosen = sendableIds.filter((id) => picked.has(id));

  const all = filter === "all";
  const units = useMemo(() => unitsOf(shown, all), [shown, all]);
  // 맨 위 몇 칸만 먼저 — 칸이 TOP+1 개 이하이면 접지 않는다(하나만 접어 두는 것은 오히려 번거롭다)
  const fold = all && units.length > TOP + 1;
  const top = fold ? units.slice(0, TOP) : units;
  const rest = fold ? units.slice(TOP) : [];
  const count = (us: readonly Unit[]) => us.reduce((s, u) => s + u.cases.length, 0);

  const onPick = (id: string, on: boolean) => setPicked((p) => {
    const n = new Set(p);
    if (on) n.add(id); else n.delete(id);
    return n;
  });
  const allPicked = sendableIds.length > 0 && chosen.length === sendableIds.length;

  const cardOf = (c: CardData) => <Card key={c.id} c={c} picked={picked.has(c.id)} onPick={onPick} canDraft={canDraft} lockedWhy={lockedWhy} />;
  const renderUnit = (u: Unit) => (
    <li key={u.cases[0].id}>
      {u.kind === "day" ? (
        <section className="bundle" aria-label={`같은 날 진료와 약 ${u.cases.length}건 묶음`}>
          <p className="bundle-h"><span aria-hidden>🔗</span> 같은 날 진료와 약값이에요 — 한 청구서에 함께 담는 게 좋아요</p>
          {u.cases.map(cardOf)}
          {canDraft && u.cases.every(sendNow) && (
            <Link className="btn secondary" href={`/claim?cases=${u.cases.map((c) => c.id).join(",")}`}>이 {u.cases.length}건 함께 청구서 준비하기</Link>
          )}
        </section>
      ) : u.kind === "batch" ? (
        <section className="bundle batch" aria-label={`${u.cases[0].hospitalName} 작은 금액 ${u.cases.length}건 묶음`}>
          <p className="bundle-h">
            <span aria-hidden>🧺</span> <strong>{u.cases[0].hospitalName}</strong> 작은 금액 {u.cases.length}건 — 모두 {rangeWon(u.cases.reduce((s, c) => s + c.low, 0), u.cases.reduce((s, c) => s + c.high, 0))}
          </p>
          <p className="muted">금액이 작아요. 다음에 그곳에 갈 일이 있을 때 한꺼번에 챙기면 돼요.</p>
          <details>
            <summary>{u.cases.length}건 펼쳐 보기<span className="sr"> — {u.cases[0].hospitalName}</span></summary>
            {u.cases.map(cardOf)}
          </details>
        </section>
      ) : cardOf(u.cases[0])}
    </li>
  );

  return (
    <>
      <div className="filters" role="group" aria-label="목록 거르기">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" className="chip" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
            {filter === f.id && <span aria-hidden>✓ </span>}{f.label} <span className="chip-n">{counts[f.id]}</span>
          </button>
        ))}
      </div>

      {canDraft && sendableIds.length > 1 && (
        <button
          type="button" className="btn ghost"
          onClick={() => setPicked(allPicked ? new Set() : new Set(sendableIds))}
        >
          {allPicked ? "고른 것 모두 풀기" : `바로 보낼 수 있는 ${sendableIds.length}건 모두 고르기`}
        </button>
      )}

      {shown.length === 0 && <div className="card center"><p>{EMPTY[filter]}</p></div>}

      {shown.length > 0 && (
        <>
          <h2 className="list-h">{fold ? `지금 할 일 ${count(top)}건` : `${FILTERS.find((f) => f.id === filter)!.label} ${shown.length}건`}</h2>
          <p className="muted" aria-live="polite">
            {fold ? `서두를 것과 받을 돈이 큰 것부터 위에 놓았어요. 나머지 ${count(rest)}건은 아래에 접어 두었어요.` : `${shown.length}건을 보여 드려요. 서두를 것부터 위에 놓았어요.`}
          </p>
          <ul className="list">{top.map(renderUnit)}</ul>
        </>
      )}
      {rest.length > 0 && (
        <details className="rest" open={restOpen} onToggle={(e) => setRestOpen((e.target as HTMLDetailsElement).open)}>
          <summary className="btn secondary">나머지 {count(rest)}건 {restOpen ? "접기" : "보기"}</summary>
          <ul className="list">{rest.map(renderUnit)}</ul>
        </details>
      )}

      {chosen.length > 0 && (
        <div className="selbar" role="region" aria-label="고른 건">
          <p><strong>{chosen.length}건</strong>을 골랐어요{sendNote ? ` · ${sendNote}` : ""}</p>
          <Link className="btn primary" href={`/claim?cases=${chosen.join(",")}`}>한꺼번에 청구서 준비</Link>
        </div>
      )}
    </>
  );
}
