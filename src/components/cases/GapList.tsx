"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { koDate, won } from "@/lib/format";
import { Dday, RouteLine } from "./parts";
import { KIND_ICON, KIND_LABEL, UPTO_HINT, isUpTo, periodText, rangeWon, type CardData } from "./text";

export type GapFilter = "all" | "send" | "docs" | "urgent";

const FILTERS: { id: GapFilter; label: string; test: (c: CardData) => boolean }[] = [
  { id: "all", label: "전체", test: () => true },
  { id: "send", label: "바로 보낼 수 있는 건", test: (c) => c.nextAction === "send" },
  { id: "docs", label: "서류가 필요한 건", test: (c) => c.nextAction === "need_docs" || c.nextAction === "review" },
  { id: "urgent", label: "기한 임박", test: (c) => c.urgent },
];

const EMPTY: Record<GapFilter, string> = {
  all: "청구할 진료가 없어요.",
  send: "지금 바로 보낼 수 있는 건은 없어요. 서류가 필요한 건에 사진을 올리면 여기에 나타나요.",
  docs: "서류가 필요한 건은 없어요.",
  urgent: "기한이 석 달 안에 끝나는 건은 없어요. 다행이에요.",
};

function Card({ c, picked, onPick, canDraft, lockedWhy }: {
  c: CardData; picked: boolean; onPick: (id: string, on: boolean) => void; canDraft: boolean; lockedWhy: string | null;
}) {
  const sendable = c.nextAction === "send";
  const hintId = `hint-${c.id}`;
  return (
    <article className={`card case${c.urgent ? " urgent" : ""}`} aria-labelledby={`t-${c.id}`}>
      <div className="row between top-line">
        <span className="tag kind"><span aria-hidden>{KIND_ICON[c.kind]}</span> {KIND_LABEL[c.kind]}</span>
        <Dday daysLeft={c.daysLeft} urgent={c.urgent} />
      </div>
      <h3 id={`t-${c.id}`} className="case-title">
        <Link href={`/gaps/${c.id}`}>{c.hospitalName}</Link>
      </h3>
      <p className="muted">{periodText(c.date, c.endDate, koDate)}{c.dept ? ` · ${c.dept}` : ""}</p>
      <dl className="case-money">
        <div><dt>낸 돈</dt><dd>{won(c.paid)}</dd></div>
        <div><dt>{c.exact ? "예상 보험금" : "예상 보험금 (어림)"}</dt><dd className="money">{rangeWon(c.low, c.high)}{isUpTo(c.low, c.high) && <small className="muted upto"> — {UPTO_HINT}</small>}</dd></div>
      </dl>
      {c.urgent && <p className="warn-line">⏰ {koDate(c.deadline)}까지 청구해야 해요 — {c.daysLeft}일 남음</p>}
      <RouteLine route={c.route} />
      {c.missing.length > 0 && <p className="need">필요한 서류: {c.missing.join(", ")}</p>}
      <div className="case-actions">
        {sendable ? (
          canDraft
            ? <Link className="btn primary" href={`/claim?cases=${c.id}`}>청구서 준비하기</Link>
            : <button type="button" className="btn primary" disabled aria-describedby={hintId}>청구서 준비하기</button>
        ) : c.nextAction === "review" ? (
          <Link className="btn primary" href={`/gaps/${c.id}#review`}>읽은 값 확인하기</Link>
        ) : (
          <Link className="btn primary" href={`/gaps/${c.id}#docs`}>{canDraft ? "서류 올리기" : "필요한 서류 보기"}</Link>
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

/**
 * 받을 돈 목록: 거르기, 같은 날 진료+약 묶음, 여러 건 골라 한꺼번에 청구서 준비.
 * cases 는 위험도 높은 순으로 온다(본체의 정렬). 묶음은 그 안에서 가장 앞선 건의 자리에 모아 보여 준다.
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

  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f.id, cases.filter(f.test).length])) as Record<GapFilter, number>, [cases]);
  const shown = useMemo(() => cases.filter(FILTERS.find((f) => f.id === filter)!.test), [cases, filter]);
  const sendableIds = useMemo(() => cases.filter((c) => c.nextAction === "send").map((c) => c.id), [cases]);
  // 화면에 없는 건(다른 사람이 그사이 청구서에 담은 건 등)은 고른 것에서 뺀다
  const chosen = sendableIds.filter((id) => picked.has(id));

  // 같은 날 진료 + 약 묶음: 보이는 건 가운데 groupKey 가 같은 것끼리
  const groups = useMemo(() => {
    const out: CardData[][] = [];
    const at = new Map<string, number>();
    for (const c of shown) {
      const i = c.groupKey ? at.get(c.groupKey) : undefined;
      if (i !== undefined) out[i].push(c);
      else { if (c.groupKey) at.set(c.groupKey, out.length); out.push([c]); }
    }
    return out;
  }, [shown]);

  const onPick = (id: string, on: boolean) => setPicked((p) => {
    const n = new Set(p);
    if (on) n.add(id); else n.delete(id);
    return n;
  });
  const allPicked = sendableIds.length > 0 && chosen.length === sendableIds.length;

  return (
    <>
      <div className="filters" role="group" aria-label="목록 거르기">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" className="chip" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
            {filter === f.id && <span aria-hidden>✓ </span>}{f.label} <span className="chip-n">{counts[f.id]}</span>
          </button>
        ))}
      </div>
      <p className="muted" aria-live="polite">
        {shown.length}건을 보여 드려요. 서두를 것부터 위에 놓았어요.
      </p>

      {canDraft && sendableIds.length > 1 && (
        <button
          type="button" className="btn ghost"
          onClick={() => setPicked(allPicked ? new Set() : new Set(sendableIds))}
        >
          {allPicked ? "고른 것 모두 풀기" : `바로 보낼 수 있는 ${sendableIds.length}건 모두 고르기`}
        </button>
      )}

      {shown.length === 0 && <div className="card center"><p>{EMPTY[filter]}</p></div>}

      <ul className="list">
        {groups.map((g) => (
          <li key={g[0].id}>
            {g.length > 1 ? (
              <section className="bundle" aria-label={`같은 날 진료와 약 ${g.length}건 묶음`}>
                <p className="bundle-h"><span aria-hidden>🔗</span> 같은 날 진료와 약값이에요 — 한 청구서에 함께 담는 게 좋아요</p>
                {g.map((c) => <Card key={c.id} c={c} picked={picked.has(c.id)} onPick={onPick} canDraft={canDraft} lockedWhy={lockedWhy} />)}
                {canDraft && g.every((c) => c.nextAction === "send") && (
                  <Link className="btn secondary" href={`/claim?cases=${g.map((c) => c.id).join(",")}`}>이 {g.length}건 함께 청구서 준비하기</Link>
                )}
              </section>
            ) : (
              <Card c={g[0]} picked={picked.has(g[0].id)} onPick={onPick} canDraft={canDraft} lockedWhy={lockedWhy} />
            )}
          </li>
        ))}
      </ul>

      {chosen.length > 0 && (
        <div className="selbar" role="region" aria-label="고른 건">
          <p><strong>{chosen.length}건</strong>을 골랐어요{sendNote ? ` · ${sendNote}` : ""}</p>
          <Link className="btn primary" href={`/claim?cases=${chosen.join(",")}`}>한꺼번에 청구서 준비</Link>
        </div>
      )}
    </>
  );
}
