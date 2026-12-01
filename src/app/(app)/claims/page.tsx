import Link from "next/link";
import { Box, NeedSenior, ReadMeter, StatusProgress } from "@/components/flow/Parts";
import { Refresher } from "@/components/flow/Refresher";
import { koDateTime, rangeText, whereText } from "@/components/flow/text";
import { claimsOf, summaryFor, type ClaimView } from "@/lib/claims";
import { won } from "@/lib/format";
import { requireCtx } from "@/lib/session";
import "../../flow.css";

const reading = (c: ClaimView) => c.review.state === "queued" || c.review.state === "running";
/** 아직 바뀔 것이 남은 청구인가 (심사 단계가 넘어가거나 서류를 읽는 중) */
const moving = (c: ClaimView) => c.state === "sent" && (c.status !== "paid" || reading(c));

const STATUS_ICON = { received: "📥", reviewing: "🔎", paid: "✅" } as const;

export default async function ClaimsPage() {
  const ctx = await requireCtx();
  if (ctx.subject.role !== "senior") return <NeedSenior title="청구 내역" />;
  const subject = ctx.subject;
  const isOwner = !ctx.delegation;
  const claims = claimsOf(subject.id);
  const drafts = claims.filter((c) => c.waitingForOwner);
  const sent = claims.filter((c) => c.state === "sent");
  const summary = summaryFor(subject.id);

  return (
    <>
      <h1>{isOwner ? "청구 내역" : `${subject.name} 님의 청구 내역`}</h1>
      {/* 진행 중인 청구가 있을 때만 몇 초마다 다시 그린다 */}
      {(sent.some(moving) || drafts.some((c) => c.sending)) && <Refresher seconds={3} />}

      {claims.length === 0 && (
        <>
          <Box kind="info" icon="📭" title="아직 청구한 내역이 없어요">
            <p>{summary?.open ? `청구할 수 있는 진료가 ${summary.open}건 있어요. ‘받을 돈’에서 골라 청구해 보세요.` : "받을 돈을 찾으면 여기에서 청구 진행을 볼 수 있어요."}</p>
          </Box>
          <Link className="btn primary" href={summary?.open ? "/gaps" : "/home"}>{summary?.open ? "받을 돈 보러 가기" : "처음 화면으로 가기"}</Link>
        </>
      )}

      {drafts.length > 0 && (
        <section aria-label="보내기를 기다리는 청구서">
          <h2 className="f-h2">보내기를 기다리는 청구서 {drafts.length}개</h2>
          <ul className="list">
            {drafts.map((c) => (
              <li key={c.id} className="card urgent">
                <div className="f-head">
                  <span className="f-title"><span aria-hidden>📄 </span>{whereText(c.cases)}</span>
                  {c.sending ? <span className="tag f-blue">보내고 있어요</span> : <span className="tag red">아직 안 보냈어요</span>}
                </div>
                <p>{c.estExact ? "예상 보험금" : "예상 보험금 (어림)"} <strong className="money">{rangeText(c.estLow, c.estHigh)}</strong></p>
                <p className="f-sub">
                  {c.draftedByOther ? `${c.draftedByName} 님이 준비` : isOwner ? "내가 준비" : `${subject.name} 님이 준비`} · {koDateTime(c.createdAt)}
                </p>
                {c.lastError && !c.sending && <p className="notice">⚠️ 지난번에 보내지 못했어요. 눌러서 까닭을 확인해 주세요.</p>}
                {/* 담긴 건이 모두 '짝 건 없이 이 건만 보내면 0원'이라 보낼 수 없는 청구서 (v3 5차 K1) — '확인하고 보내기'라고 하지 않는다 */}
                {c.sendBlock && !c.sending && <p className="notice">⚠️ 이 청구서는 지금은 보낼 수 없어요. 눌러서 까닭을 확인해 주세요.</p>}
                {/* 보내는 중에는 지우기·고치기·다시 보내기가 막힌다(본체 409) — 단추 대신 지금 하는 일을 알린다 (v3 2차 검토 R2-1) */}
                {c.sending ? (
                  <p role="status"><span className="f-spin" aria-hidden /> 우체국보험에 보내고 있어요. 끝나면 ‘보낸 청구’로 옮겨 가요.</p>
                ) : isOwner ? (
                  <Link className="btn primary" href={`/claim/${c.id}`} style={{ marginTop: 10 }}>{c.sendBlock ? "까닭 보기" : "확인하고 보내기"}</Link>
                ) : (
                  <>
                    {!c.sendBlock && <p><span aria-hidden>🔒</span> {subject.name} 님이 ‘보내기’를 눌러야 접수돼요.</p>}
                    <Link className="btn secondary" href={`/claim/${c.id}`} style={{ marginTop: 6 }}>준비한 내용 보기</Link>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {sent.length > 0 && (
        <section aria-label="보낸 청구">
          <h2 className="f-h2">보낸 청구 {sent.length}건</h2>
          <ul className="list">
            {sent.map((c) => {
              const status = c.status ?? "received";
              const fixed = c.estExact && c.review.state !== "queued" && c.review.state !== "running";
              return (
                <li key={c.id} className="card">
                  <div className="f-head">
                    <span className="f-title">{whereText(c.cases)}</span>
                    <span className={status === "paid" ? "tag" : "tag f-blue"}><span aria-hidden>{STATUS_ICON[status]} </span>{c.statusLabel}</span>
                  </div>
                  <p className="f-sub">접수번호 {c.receiptNo} · {koDateTime(c.sentAt)} 보냄 · 진료 {c.cases.length}건</p>
                  <StatusProgress status={status} />

                  {reading(c) && (
                    <>
                      <p><span className="f-spin" aria-hidden /> 병원에서 온 서류를 읽고 있어요 ({Math.min(c.review.done, c.review.total)}/{c.review.total}장)</p>
                      <ReadMeter done={c.review.done} total={c.review.total} />
                    </>
                  )}
                  {/* 지급이 무엇을 기다리는지 (v3 2차 검토 R2-2) — 읽는 중이면 위의 진행 막대로 충분하다 */}
                  {c.waitingForReview && c.waitingForReview.what !== "reading" ? (
                    <p className="notice">{c.waitingForReview.what === "staff" ? "🧑‍💼" : "⚠️"} {c.waitingForReview.text} 눌러서 확인해 주세요.</p>
                  ) : !c.waitingForReview && status !== "paid" && (c.review.state === "failed" || c.review.state === "partial") ? (
                    <p className="notice">⚠️ 읽지 못한 서류가 있어 금액을 다 정하지 못했어요. 눌러서 확인해 주세요.</p>
                  ) : null}

                  {status === "paid" && c.nothingPaid ? (
                    // 지급액 0원 — '보험금 0원이 들어왔어요'라고 하지 않는다. 알림(본체)과 같은 말 (v3 5차 검토 L5-6)
                    <p><strong>받을 보험금이 없어요</strong> (심사 끝)<br /><span className="f-sub">{c.nothingPaid.why}</span></p>
                  ) : status === "paid" ? (
                    <p><span aria-hidden>💰 </span>보험금 <strong className="f-amount">{won(c.paidAmount ?? c.estAmount)}</strong>이 들어왔어요<br /><span className="f-sub">{c.account} 계좌{c.staffCheck === "done" ? " · 보험사 담당자가 원본으로 확인(모의)" : ""}</span></p>
                  ) : fixed ? (
                    <p>확정 예상액 <strong className="f-amount">약 {won(c.estAmount)}</strong><br /><span className="f-sub">서류를 읽고 계산했어요. 심사 결과에 따라 달라질 수 있어요.</span></p>
                  ) : (
                    // 어림의 까닭은 위의 '기다리는 것' 글(담당자 확인·서류 확인 등)이 이미 말한다 — 그때는 '다 읽으면 정확해져요'를 붙이지 않는다.
                    // 서류를 다 읽었고 담당자가 정하는 청구에 그 말은 틀리다 (v3 4차 검토 R4-6 · R4-9)
                    <p>예상 보험금 (어림) <strong className="f-amount">{rangeText(c.estLow, c.estHigh)}</strong>
                      {(!c.waitingForReview || c.waitingForReview.what === "reading") && <><br /><span className="f-sub">서류를 다 읽으면 정확해져요.</span></>}
                    </p>
                  )}
                  {c.draftedByOther && <p className="f-sub">{c.draftedByName} 님이 준비하고 {c.sentByName} 님이 보냈어요.</p>}
                  <Link className="btn secondary" href={`/claims/${c.id}`} style={{ marginTop: 10 }}>자세히 보기</Link>
                </li>
              );
            })}
          </ul>
          <p className="f-sub">※ 모의 화면이라 접수 20초쯤 뒤 ‘심사 중’, 1분쯤 뒤 ‘지급 완료’로 바뀌어요. 실제로는 접수하고 주말 빼고 3일 안에 지급돼요.</p>
        </section>
      )}

      {claims.length > 0 && ctx.canDraft && (summary?.sendable ?? 0) > 0 && (
        <Link className="btn ghost" href="/claim" style={{ marginTop: 16 }}>청구할 수 있는 진료 {summary!.sendable}건 더 청구하기</Link>
      )}
    </>
  );
}
