import Link from "next/link";
import { redirect } from "next/navigation";
import { FreshOnBack } from "@/components/Actions";
import { Speak } from "@/components/Speak";
import { GapList, type GapFilter } from "@/components/cases/GapList";
import { MoneyLayers } from "@/components/cases/parts";
import { KIND_LABEL, UPTO_HINT, estimateCaveat, SKIP_TITLE, estimateNote, fixJosa, isUpTo, nextStepOf, rangeWon, rangeWonIs, shownName, toCard } from "@/components/cases/text";
import { casesOf, summaryFor, urgentText, zeroText, type CaseView } from "@/lib/claims";
import { koDate, won } from "@/lib/format";
import { requireCtx } from "@/lib/session";
import type { SkipReason } from "@/lib/types";

const FILTERS: readonly GapFilter[] = ["all", "send", "docs", "urgent"];
/** 건너뛴 사유를 보여 주는 순서: 사용자가 가장 궁금해할 것부터 */
const SKIP_ORDER: readonly SkipReason[] = [
  "claimed", "claimed_elsewhere", "below_deductible", "excluded_item", "rider_missing", "pharmacy_not_covered", "over_limit", "expired", "no_policy",
  "plan_not_modeled",
];

function SkippedLine({ c }: { c: CaseView }) {
  return (
    <li>
      <Link href={`/gaps/${c.id}`}>
        {koDate(c.date)} · {shownName(c)} <span className="muted">({KIND_LABEL[c.kind]}, 낸 돈 {won(c.paid)})</span>
      </Link>
      {c.skipReason === "excluded_item" && c.excludedWhy.length > 0 && (
        <span className="muted"> — {c.excludedWhy.map((x) => x.label).join(", ")}</span>
      )}
    </li>
  );
}

export default async function Gaps({ searchParams }: { searchParams: Promise<{ f?: string | string[] }> }) {
  const ctx = await requireCtx();
  const s = ctx.subject;
  if (s.role !== "senior") redirect("/family");
  if (!s.linked) redirect("/home");
  const f = (await searchParams).f;
  const initial = FILTERS.find((x) => x === f) ?? "all";
  const third = !!ctx.delegation;

  const cases = casesOf(s.id);
  const sum = summaryFor(s.id)!;
  const open = cases.filter((c) => c.open);
  const drafted = cases.filter((c) => c.stage === "drafted");
  const claimed = cases.filter((c) => c.stage === "claimed");
  const skipped = cases.filter((c) => c.stage === "skipped");
  const byReason = new Map<SkipReason, CaseView[]>();
  for (const c of skipped) {
    const why = c.skipReason ?? "below_deductible";
    byReason.set(why, [...(byReason.get(why) ?? []), c]);
  }
  // 청구서 하나에 담긴 건들은 한 줄로 모아 보여 준다
  const draftClaims = [...new Set(drafted.map((c) => c.claimId).filter((x): x is string => !!x))];
  const sentClaims = [...new Set(claimed.map((c) => c.claimId).filter((x): x is string => !!x))];

  const title = third ? `${s.name} 님이 받을 돈` : "받을 돈";
  const say = sum.open
    ? `${third ? `${s.name} 님이 ` : ""}청구할 수 있는 진료는 ${sum.open}건이고, 모두 받으면 ${rangeWonIs(sum.low, sum.high)}.`
      // 기한 임박 건수에는 보내기를 기다리는 청구서의 건도 들어 있어 따로 말한다 (v3 검토 flow-5)
      + urgentText(sum)
      + ` 바로 보낼 수 있는 건이 ${sum.sendable}건, 서류가 필요한 건이 ${sum.needDocs + sum.review}건이에요.`
      + (sum.waitMate ? ` 같은 날 다른 건과 함께 보내야 하는 건이 ${sum.waitMate}건 있어요.` : "")
      + (sum.mayNotPay ? ` 받지 못할 수도 있는 건이 ${sum.mayNotPay}건 있어요. 서류를 떼기 전에 먼저 병원에 물어보세요.` : "")
      + (sum.exact ? " 금액은 심사에 따라 달라질 수 있어요." : ` ${estimateCaveat(open)}`)
      + (open[0] ? ` 맨 위의 할 일: ${shownName(open[0])} 진료 — ${nextStepOf(open[0], ctx.canDraft).doing}.` : "")
    : `지금은 청구할 진료가 없어요.${urgentText(sum)}`;
  // '많게는 …까지'의 덧말(서류를 읽으면 정확해져요)은 카드마다 되풀이하지 않고 위에 한 번 (v3 4차 검토 R4-9).
  // 덧말 문장(note)이 이미 그 말을 하면 따로 붙이지 않는다
  const baseNote = estimateNote(open);
  const upToHint = open.some((c) => isUpTo(c.estimate.low, c.estimate.high)) && !/정확해져요/.test(baseNote ?? "")
    ? `‘많게는 …까지’인 건은 ${UPTO_HINT}.` : null;
  const note = [baseNote, upToHint].filter(Boolean).join(" ") || null;
  const lockedWhy = ctx.canDraft ? null
    : `내역 확인만 허락받았어요. 청구서 준비는 ${s.name} 님 본인이나 '청구서 작성까지' 허락받은 가족이 할 수 있어요.`;

  return (
    <>
      <FreshOnBack renderId={crypto.randomUUID()} />
      <div className="row between">
        <h1>{title}</h1>
        <Speak text={say} />
      </div>

      {sum.open > 0 ? (
        <p className="lead">
          {sum.open}건 · 모두 받으면 <strong className="money">{rangeWon(sum.low, sum.high)}</strong>
          {note && <><br /><span className="muted">{note}</span></>}
        </p>
      ) : null}
      {sum.open > 0 ? (
        <MoneyLayers sum={sum} />
      ) : (
        <div className="card center">
          <p className="big ok">✓ 지금은 청구할 진료가 없어요</p>
          <p className="muted">병원에 다녀온 뒤 처음 화면에서 &lsquo;다시 찾기&rsquo;를 눌러 주세요.</p>
          <Link className="btn secondary" href="/home">처음 화면으로</Link>
        </div>
      )}

      {third && (
        <p className="notice" role="note">
          {ctx.canDraft
            ? `${s.name} 님 대신 서류를 올리고 청구서를 준비할 수 있어요. 마지막 보내기는 ${s.name} 님 본인만 할 수 있어요.`
            : lockedWhy}
        </p>
      )}

      {open.length > 0 && (
        <GapList
          cases={open.map(toCard)} initial={initial} canDraft={ctx.canDraft} lockedWhy={lockedWhy}
          sendNote={third ? `마지막 보내기는 ${s.name} 님 본인이 해요` : null}
        />
      )}

      {draftClaims.length > 0 && (
        <section className="card" aria-labelledby="drafted-h">
          <h2 id="drafted-h" className="flat">✉️ 청구서가 준비된 진료 {drafted.length}건</h2>
          <p className="muted">{ctx.canSend ? "내용을 확인하고 '보내기'를 누르면 접수돼요." : `${s.name} 님 본인이 '보내기'를 눌러야 접수돼요.`}</p>
          <ul className="list tight">
            {draftClaims.map((id) => {
              const mine = drafted.filter((c) => c.claimId === id);
              return (
                <li key={id}>
                  <Link href={`/claim/${id}`} className="linkrow">
                    <span>
                      <strong>{mine[0].hospitalName}{mine.length > 1 ? ` 등 ${mine.length}건` : ""}</strong>
                      <br /><span className="muted">{koDate(mine[0].date)} · {rangeWon(mine.reduce((a, c) => a + c.estimate.low, 0), mine.reduce((a, c) => a + c.estimate.high, 0))}</span>
                    </span>
                    <span aria-hidden>›</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {claimed.length > 0 && (
        <details className="card">
          <summary>청구를 보낸 진료 {claimed.length}건</summary>
          <ul className="plain">
            {sentClaims.map((id) => {
              const mine = claimed.filter((c) => c.claimId === id);
              return (
                <li key={id}>
                  <Link href={`/claims/${id}`}>{mine[0].hospitalName}{mine.length > 1 ? ` 등 ${mine.length}건` : ""} — 진행 상황 보기 ›</Link>
                </li>
              );
            })}
          </ul>
        </details>
      )}

      <Link href="/search" className="card linkcard">🔍 병원 이름·병명·날짜로 찾아보기 ›</Link>
      <Link href="/upload" className="card linkcard">📷 목록에 없는 진료가 있나요? 현금으로 냈거나 연결 안 된 병원이면 영수증 사진을 올려 주세요 ›</Link>
      {open.length > 0 && <Link href="/print" className="card linkcard">🖨 받을 돈을 한 장으로 뽑기 — 병원 창구에 가져갈 서류 목록 ›</Link>}

      {skipped.length > 0 && (
        <section id="skipped" className="card" aria-labelledby="skipped-h">
          <h2 id="skipped-h" className="flat">청구 대상이 아닌 진료 {skipped.length}건</h2>
          <p className="muted">찾기는 했지만 보험금을 받을 수 없는 진료예요. 까닭을 눌러 보면 어떤 진료인지 볼 수 있어요.</p>
          {SKIP_ORDER.filter((r) => byReason.has(r)).map((r) => {
            const list = byReason.get(r)!;
            return (
              <details key={r}>
                <summary>{SKIP_TITLE[r]} — {list.length}건</summary>
                <p>{fixJosa(zeroText(r))}</p>
                {r === "below_deductible" && (
                  <p className="muted">&lsquo;내가 내는 몫&rsquo;(공제금액)은 보험이 있어도 가입자가 직접 내기로 한 돈이에요. 병원에서 낸 돈이 이보다 적으면 보험금이 나오지 않아요.</p>
                )}
                <ul className="plain skipped-list">
                  {list.map((c) => <SkippedLine key={c.id} c={c} />)}
                </ul>
              </details>
            );
          })}
        </section>
      )}

      <p className="muted small-print">
        예상 금액은 약관을 단순하게 옮긴 모의 산식으로 계산했어요. 실제 보험금은 약관과 심사 결과에 따라 달라져요.
      </p>
    </>
  );
}
