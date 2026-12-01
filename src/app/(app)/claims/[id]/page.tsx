import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionButton } from "@/components/Actions";
import { Speak } from "@/components/Speak";
import { Box, CalcLines, CallCenters, DemoBox, NeedSenior, NoBreak, ReadMeter, StatusProgress } from "@/components/flow/Parts";
import { Refresher } from "@/components/flow/Refresher";
import { docTerm, roughShort, roughTotalNote } from "@/components/cases/text";
import { KIND, WAIT_TITLE, ieyo, isUpTo, koDateTime, rangeText, reviewVerdict, waitBody, whereText } from "@/components/flow/text";
import { POST_CALL_CENTER, S24_CALL_CENTER } from "@/lib/assistant";
import { casesOf, claimsOf, type CaseDocView, type ClaimView } from "@/lib/claims";
import { helpersOf } from "@/lib/core";
import { koDate, won } from "@/lib/format";
import { requireCtx } from "@/lib/session";
import "../../../flow.css";

const reading = (c: ClaimView) => c.review.state === "queued" || c.review.state === "running";

/** 단계마다 지금 무슨 일이 일어나는지 쉬운 말로 */
const STAGE_TEXT = {
  received: { title: "우체국보험이 청구를 받았어요", body: "서류가 다 왔는지, 보험금을 드릴 수 있는 진료인지 살펴보기 시작해요." },
  reviewing: { title: "보험금을 얼마 드릴지 살펴보고 있어요", body: "서류를 보고 심사하는 중이에요. 더 필요한 서류가 있으면 연락이 와요." },
  paid: { title: "보험금이 들어왔어요", body: "본인 이름의 계좌로 지급됐어요." },
} as const;
/**
 * 서류로 금액을 다 정하지 못해 보험사 담당자가 원본을 확인하는 동안 (가상 우체국보험 규칙 — v3 2차 검토 R2-2).
 * 까닭은 읽지 못한 서류만이 아니다 — 확인이 필요한 서류·금액을 정하지 못한 진료·고친 금액도 담당자에게 간다 (3차 R3-1·R3-2).
 * 구체적인 까닭은 아래 '기다리는 것' 칸에 본체가 준 글로 보인다
 */
const STAFF_STAGE = {
  title: "보험사 담당자가 원본 서류를 확인하고 있어요 (모의)",
  body: "서류만으로는 금액을 다 정하지 못해, 우체국보험 담당자가 병원이 보낸 원본 기록으로 금액을 정해요. 어림 금액으로 지급하지 않아요.",
} as const;
/**
 * 담당자가 금액을 정할 때 보는 것. 실손24 전송이 없는(사진 서류만 낸) 청구에는 '병원이 보낸' 서류가 없다 —
 * 담당자가 병원에 진료비 내역을 확인한 것으로 치는 모의다. 본체의 staffNote 와 같은 말 (v3 5차 검토 L5-7)
 */
const staffSource = (c: Pick<ClaimView, "transmissionNo">) => (c.transmissionNo ? "병원이 보낸 원본 기록" : "병원 진료비 내역(담당자가 병원에 확인 — 모의)");

const SOURCE = { s24: "병원이 실손24로 보냄", app: "병원 앱에서 받아 올림", photo: "사진으로 올림" } as const;

function docState(d: CaseDocView): { icon: string; text: string; cls: string } {
  if (d.readState === "pending") return { icon: "…", text: "읽는 중", cls: "tag f-grey" };
  if (d.readState === "failed") return { icon: "⚠️", text: "읽지 못함", cls: "tag red" };
  if (d.status === "ok") return { icon: "✓", text: "확인됨", cls: "tag" };
  if (d.held) return { icon: "🧑‍💼", text: "담당자 확인(모의)", cls: "tag red" };
  if (d.status === "review") return { icon: "!", text: "사람이 확인", cls: "tag red" };
  return { icon: "✕", text: "쓸 수 없음", cls: "tag red" };
}

/**
 * 서류 검토 결과의 주의 표시는 우체국보험 접수 화면(심사자용)과 같은 글이라 딱딱하다.
 * 어르신 화면에서는 날짜를 풀어 쓰고 보험 용어를 쉬운 말로 바꾼다 (뜻은 바꾸지 않는다).
 */
function easyFlag(f: string): string {
  return f
    .replace(/(\d{4})-(\d{2})-(\d{2})/g, (_m, y, mo, d) => `${Number(y)}년 ${Number(mo)}월 ${Number(d)}일`)
    .replace("보상 제외로 본 항목 —", "보험금이 나오지 않는 항목으로 봤어요 —")
    .replace("비급여 항목", "건강보험이 안 되는 항목")
    .replace("보상 여부는", "보험금이 나올지는");
}

export default async function ClaimDetail({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireCtx();
  if (ctx.subject.role !== "senior") return <NeedSenior title="청구 진행" />;
  const { id } = await params;
  const subject = ctx.subject;
  const isOwner = !ctx.delegation;
  // claimsOf 를 거쳐야 멈춘 서류 읽기가 이어지고 지급 완료 알림이 간다
  const claim = claimsOf(subject.id).find((c) => c.id === id);
  if (!claim) {
    return (
      <>
        <h1>청구를 찾지 못했어요</h1>
        <Box kind="warn" title="없는 청구예요">
          <p>주소가 잘못됐거나, 준비만 해 두었던 청구서가 지워졌을 수 있어요.</p>
        </Box>
        <Link className="btn primary" href="/claims">청구 내역으로 가기</Link>
      </>
    );
  }
  // 아직 보내지 않은 청구서는 보내기 화면에서 본다
  if (claim.state !== "sent") redirect(`/claim/${claim.id}`);

  const status = claim.status ?? "received";
  const views = new Map(casesOf(subject.id).map((v) => [v.id, v]));
  const relation = helpersOf(subject.id).find((h) => h.delegateId === claim.draftedBy)?.relation ?? "가족";
  const settled = !reading(claim);
  const unreadDocs = claim.cases.flatMap((c) => views.get(c.id)?.docs ?? []).filter((d) => d.readState === "failed").length;
  // 지급이 서류 검토를 기다리는 중이면 무엇을 기다리는지 (본체가 정한다 — 읽는 중 / 읽지 못함 / 검토 실패 / 담당자 확인)
  const waiting = claim.waitingForReview;
  // 담당자 확인 단계로 보이는 것은 본체가 기다리는 것을 'staff' 라 할 때만 — 보험사가 담당자 확인으로 표시했어도 본인 확인을
  // 기다리는 동안(confirm)은 '서류 확인 대기'다. 상태 줄(statusLabel)·단계 제목·기다리는 칸이 같은 상태를 말하게 (v3 4차 검토 R4-5)
  const staff = claim.staffCheck === "needed" && waiting?.what !== "confirm";
  // 다시 읽기: 본체가 허락할 때만 (지급을 마친 청구는 409 — 담당자 확인으로 지급된 뒤에도 읽지 못한 서류가 남아 단추가 보였다)
  const canRetry = status !== "paid" && (waiting ? waiting.canRetry : claim.review.state === "failed" || unreadDocs > 0);
  const retry = canRetry && (ctx.canDraft
    ? <ActionButton path={`/api/claims/${claim.id}/review`} className="btn secondary" busyText="다시 읽고 있어요…">읽지 못한 서류 다시 읽기</ActionButton>
    : <p className="f-sub">‘보기만’ 허락받은 상태라 다시 읽기를 누를 수 없어요.</p>);
  // 심사는 끝났는데 받을 보험금이 0원 — '보험금이 들어왔어요 · 계좌로 지급됐어요'라고 하지 않는다. 알림(본체)과 같은 말 (v3 5차 검토 L5-6)
  const nothing = status === "paid" ? claim.nothingPaid : null;
  // 담당자가 원본으로 금액을 정해 지급한 청구 — 건별 금액은 담당자가 정한 금액이다 (지급 전의 어림·까닭을 현재형으로 보이지 않는다, L5-8)
  const staffPaid = status === "paid" && claim.staffCheck === "done";
  const stage = staff ? { ...STAFF_STAGE, body: STAFF_STAGE.body.replace("병원이 보낸 원본 기록", staffSource(claim)) }
    : nothing ? { title: nothing.title, body: nothing.why }
      : STAGE_TEXT[status];
  // '다 읽으면 금액이 정해져요(정확해져요)'를 위쪽에서 이미 말했는가 — 기다리는 칸(읽는 중) 또는 읽기 칸 (R4-9)
  const waitHint = !!waiting && status !== "paid" && /정해져요|정확해져요/.test(waitBody(waiting));
  const hintAbove = waitHint || (claim.review.total > 0 && !settled && status !== "paid");
  const fixed = claim.estExact && settled;
  const review = claim.review.result;
  const docs = claim.cases.flatMap((c) => (views.get(c.id)?.docs ?? []).filter((d) => d.status !== "rejected").map((d) => ({ ...d, where: c.hospitalName })));
  // 서류 검토 결과의 주의 표시 (맨 끝의 일반 안내 '모의 산식…'은 아래에 따로). 하나라도 있으면 '걸리는 것이 없었어요'라 하지 않는다 (R2-6)
  const verdict = reviewVerdict(review);
  const flags = verdict.flags.map(easyFlag);
  const amountText = status === "paid" ? won(claim.paidAmount ?? claim.estAmount) : fixed ? `약 ${won(claim.estAmount)}` : rangeText(claim.estLow, claim.estHigh);

  const speakText = [
    `${whereText(claim.cases)} 청구는 지금 ${claim.statusLabel} 단계예요.`,
    stage.title + ".",
    waiting ? waiting.text : "",
    nothing ? "" : status === "paid" ? `보험금 ${amountText}이 본인 계좌로 들어왔어요.` : `예상 보험금은 ${amountText}${ieyo(amountText)}. 심사 결과에 따라 달라질 수 있어요.`,
  ].join(" ");

  return (
    <>
      <Link className="f-back" href="/claims">← 청구 내역</Link>
      <div className="f-head">
        <h1>{isOwner ? "청구 진행" : `${subject.name} 님의 청구 진행`}</h1>
        <Speak text={speakText} label="소리로 듣기" />
      </div>
      {(status !== "paid" || !settled) && <Refresher seconds={3} />}

      <section className="card" aria-label="진행 상태">
        <div className="f-head">
          <p className="f-title">{whereText(claim.cases)}</p>
          {staff ? <span className="tag red">{claim.statusLabel}</span>
            : waiting?.what === "confirm" && status !== "paid" && <span className="tag f-grey">{claim.statusLabel}</span>}
        </div>
        <StatusProgress status={status} />
        <p className="f-strong">{stage.title}</p>
        <p>{stage.body}</p>
        {status === "paid" ? (
          <>
            {nothing
              ? <p className="f-sub">지급된 보험금은 없어요(0원).{flags.length > 0 ? " 자세한 까닭은 아래 ‘서류 검토 결과’에 있어요." : ""} 모의 심사라 실제 결과는 아니에요.</p>
              : <p><span aria-hidden>💰 </span>지급액 <strong className="f-amount big">{amountText}</strong><br /><span className="f-sub"><NoBreak text={`${claim.account} 계좌`} /></span></p>}
            {claim.staffNote && <p className="notice" role="note"><span aria-hidden>🧑‍💼 </span>{claim.staffNote}</p>}
          </>
        ) : (
          <p className="f-sub">
            {claim.payDue ? `실제라면 ${koDate(claim.payDue)}까지(접수하고 주말 빼고 3일 안) 지급돼요. ` : ""}
            {/* 사람이 확인할 것이 남은 청구는 시간이 지나도 지급되지 않는다 — '1분쯤 뒤 지급 완료'라고 하지 않는다 (R3-1·R3-2) */}
            {waiting && (waiting.what === "staff" || waiting.what === "confirm")
              ? "이 모의 화면은 접수 20초쯤 뒤 ‘심사 중’으로 바뀌어요. 이 청구는 아래의 확인이 끝나야 지급돼요 — 시간이 지나도 어림 금액으로 지급하지 않아요."
              : <>이 모의 화면은 접수 20초쯤 뒤 ‘심사 중’, 1분쯤 뒤 ‘지급 완료’로 바뀌어요{claim.review.total > 0 ? " — 병원이 보낸 서류는 다 읽은 뒤에 지급돼요" : ""}.</>}
          </p>
        )}
      </section>

      {/* 지급이 무엇을 기다리는지 — 왜 멈췄는지 모르면 어르신은 기다리기만 한다 (v3 2차 검토 R2-2) */}
      {waiting && status !== "paid" && (
        <section className={`card wait-card${waiting.what === "reading" ? "" : " urgent"}`} aria-labelledby="wait-h" aria-live="polite">
          <h2 id="wait-h" className="f-strong flat">
            <span aria-hidden>{waiting.what === "reading" ? "⏳ " : waiting.what === "staff" ? "🧑‍💼 " : waiting.what === "confirm" ? "📝 " : "⚠️ "}</span>{WAIT_TITLE[waiting.what]}
          </h2>
          {/* 본체 글이 제목과 같은 말로 시작하면 그 머리는 한 번만 보인다 */}
          <p>{waitBody(waiting)}</p>
          {/* 받은 서류에 확인할 곳이 있으면 그 서류로 바로 간다 — 확인하면 검토 결과가 다시 붙어 심사가 이어진다 (R3-2) */}
          {waiting.what === "confirm" && waiting.confirmDocs.length > 0 && (ctx.canDraft ? (
            <>
              <p className="f-sub">확인할 서류: {waiting.confirmDocs.map((d) => `${d.label}${d.caseId && views.get(d.caseId) ? ` (${views.get(d.caseId)!.hospitalName})` : ""}`).join(", ")}</p>
              <div className="f-actions">
                {waiting.confirmDocs.map((d) => (
                  <Link key={d.docId} className="btn primary" href={d.href}>
                    서류 확인하러 가기<span className="sr"> — {d.label}{d.caseId && views.get(d.caseId) ? ` (${views.get(d.caseId)!.hospitalName})` : ""}</span>
                  </Link>
                ))}
              </div>
            </>
          ) : (
            <p className="f-sub">‘보기만’ 허락받은 상태라 서류를 확인할 수 없어요. {subject.name} 님이나 ‘청구서 작성까지’ 허락받은 가족이 확인할 수 있어요.</p>
          ))}
          {waiting.since && <p className="f-sub">{koDateTime(waiting.since)}부터 기다리고 있어요.</p>}
          {retry}
        </section>
      )}

      {claim.review.total > 0 && (
        <section className="card" aria-label="서류 읽기">
          {!settled ? (
            <>
              <p className="f-strong"><span className="f-spin" aria-hidden /> 병원에서 온 서류를 읽고 있어요 ({Math.min(claim.review.done, claim.review.total)}/{claim.review.total}장)</p>
              <ReadMeter done={claim.review.done} total={claim.review.total} />
              <p className="f-sub">
                {status === "paid"
                  // 담당자 확인으로 이미 지급됐다 — '다 읽으면 정확해져요'라고 하면 지급액이 또 바뀔 것처럼 들린다
                  ? "지급은 이미 끝났어요(보험사 담당자 확인). 남은 서류는 기록으로 마저 읽고 있어요. 지급액은 바뀌지 않아요."
                  // 위의 기다리는 칸이 '다 읽으면 금액이 정해져요'를 이미 말했으면 되풀이하지 않는다 (R4-9)
                  : waitHint ? "병원 서류는 보내는 순간에 도착해서, 지금 읽고 있어요."
                    : "병원 서류는 보내는 순간에 도착해서, 지금 읽고 있어요. 다 읽으면 예상 보험금이 정확해져요."}
              </p>
            </>
          ) : claim.review.state === "done" ? (
            <>
              <p className="f-strong">✓ 병원에서 온 서류 {claim.review.total}장을 모두 읽었어요</p>
              <ReadMeter done={claim.review.total} total={claim.review.total} />
            </>
          ) : (
            <>
              <p className="f-strong">
                {/* 다 읽었고 사람이 확인할 값만 남았으면 '다 읽지 못했어요'라고 하지 않는다 (R3-2) */}
                {unreadDocs === 0 && claim.review.state !== "failed"
                  ? "⚠️ 확인이 필요한 서류가 있어요"
                  : `⚠️ 서류를 다 읽지 못했어요${unreadDocs > 0 ? ` (${claim.review.total}장 가운데 ${unreadDocs}장)` : ""}`}
              </p>
              <p>접수는 그대로 돼 있어요. 금액을 다 정하지 못한 진료는 심사에서 사람이 확인해요.{claim.review.error ? ` (${claim.review.error})` : ""}</p>
              {/* 다시 읽기는 읽지 못한 서류가 있을 때만 — 읽기는 끝났고 사람이 확인할 값만 남았으면 본체가 409 로 거절한다.
                  지급을 기다리는 동안에는 위의 '기다리는 것' 칸에 단추가 있다 (한 화면에 같은 단추를 두 번 두지 않는다) */}
              {unreadDocs === 0 && claim.review.state !== "failed"
                ? <p className="f-sub">서류는 모두 읽었어요. 확인이 필요한 값은 아래 서류 목록에 표시돼 있어요.</p>
                : status === "paid"
                  ? <p className="f-sub">지급을 마친 청구라 다시 읽을 수 없어요.</p>
                  : !waiting && retry}
            </>
          )}
        </section>
      )}

      <h2 className="f-h2">{nothing ? "심사 결과" : status === "paid" ? "지급된 보험금" : fixed ? "확정 예상액" : "예상 보험금 (어림)"}</h2>
      <section className="card" aria-label="금액">
        <p className="f-amount big">{amountText}</p>
        <p className="f-sub">
          {nothing
            ? staffPaid ? `보험사 담당자가 ${staffSource(claim)}으로 금액을 정했고, 받을 보험금이 없어요(모의).` : "서류를 읽고 계산한 결과 받을 보험금이 없어요(모의)."
            : status === "paid" ? (staffPaid ? `보험사 담당자가 ${staffSource(claim)}으로 정한 금액으로 지급됐어요(모의).` : "서류를 읽고 계산한 금액으로 지급됐어요(모의).")
            : fixed ? "서류를 읽고 계산한 금액이에요. 실제 지급액은 심사 결과에 따라 달라질 수 있어요."
              : staff ? "서류로 금액을 다 정하지 못해 어림한 범위예요. 지급액은 보험사 담당자가 원본 기록으로 정해요(모의). 어림 금액으로 지급하지 않아요."
                : waiting?.what === "confirm" ? "받은 서류에 확인할 곳이 있어 아직 어림이에요. 서류를 확인하면 정확해져요. 어림 금액으로 지급하지 않아요."
                // 어림 안내는 이 화면에 한 번 — 위(기다리는 칸·읽기 칸)에서 말했으면 '정확해져요'를 빼고, 작은 쪽 0원의 덧말은 여기서만 (R4-9)
                : roughTotalNote(claim.cases.map((c) => ({ estimate: { ...views.get(c.id)?.estimate, exact: c.estimate.exact }, route: c.route })),
                  { stage: "sent", upTo: isUpTo(claim.estLow, claim.estHigh), hintElsewhere: hintAbove })
                  ?? "아직 서류를 다 읽기 전이라 어림한 금액이에요."}
        </p>
        {/* 서류를 읽어 보니 어림보다 줄었으면 그 까닭(보상 제외 항목) — v3 2차 검토 R2-9 */}
        {claim.belowRough && <p className="notice" role="note">{claim.belowRough.text}</p>}
      </section>

      <h2 className="f-h2">진료별 금액 {claim.cases.length}건</h2>
      <ul className="list">
        {claim.cases.map((c) => {
          const v = views.get(c.id);
          // 건 카드에는 이름표 '(어림)'과 이 건만의 까닭(짝 건·고친 금액)만 — 공통 안내와 범위의 근거(R2-11)는 합계 아래에 한 번 (R4-9)
          // 담당자가 정해 지급한 청구에는 지급 전의 어림 까닭('…읽으면 금액이 정해져요')과 어림 계산 줄을 보이지 않는다 (L5-8)
          const why = !staffPaid && !c.estimate.exact && v ? roughShort(v.estimate) : null;
          return (
            <li key={c.id} className="card">
              <div className="f-head">
                <span className="f-title">{c.hospitalName}</span>
                <span className="tag f-grey">{KIND[c.kind]}</span>
              </div>
              <p className="f-sub">{c.endDate !== c.date ? `${koDate(c.date)} ~ ${koDate(c.endDate)}` : koDate(c.date)} · 낸 돈 {won(c.paid)}{c.heldPaid != null && !staffPaid ? ` (고친 영수증 금액 ${won(c.heldPaid)}은 보험사 담당자가 확인해요)` : ""}</p>
              {staffPaid ? (
                // 본체가 건별 금액을 담당자 금액으로 준다(exact). 예전 기록이라 건별 금액이 없으면 금액 대신 그 사실만 말한다
                c.estimate.exact
                  ? <p>담당자가 정한 금액 <strong className="money">{won(c.estimate.amount)}</strong></p>
                  : <p className="f-sub">보험사 담당자가 정한 금액으로 지급됐어요(모의). 건별 금액은 위의 지급액에 들어 있어요.</p>
              ) : (
                <p>{c.estimate.exact ? "예상 보험금" : "예상 보험금 (어림)"} <strong className="money">{c.estimate.exact ? `약 ${won(c.estimate.amount)}` : rangeText(c.estimate.low, c.estimate.high)}</strong></p>
              )}
              {why && <p className="f-sub">{why.text}</p>}
              {c.belowRough && claim.cases.length > 1 && <p className="f-sub">{c.belowRough.text}</p>}
              {!staffPaid && v && v.estimate.lines.length > 0 && (
                <details>
                  <summary>어떻게 계산했는지 보기</summary>
                  <p className="f-sub">낸 돈에서 ‘내가 내는 몫’과 보험이 안 되는 항목을 빼면 받을 돈이에요.</p>
                  <CalcLines lines={v.estimate.lines} />
                  {v.excludedWhy.map((x, i) => <p key={i} className="f-sub">· 보험금이 나오지 않는 항목으로 봤어요: {x.label} {won(x.amount)}</p>)}
                  {v.planLabel && <p className="f-sub">적용한 보험: {v.planLabel}</p>}
                </details>
              )}
            </li>
          );
        })}
      </ul>

      {(flags.length > 0 || (settled && review)) && (
        <>
          <h2 className="f-h2">서류 검토 결과</h2>
          {flags.length > 0 ? (
            <Box kind="warn" title="알아 두실 것">
              <ul className="plain">
                {flags.map((f, i) => <li key={i}>· {f}</li>)}
              </ul>
            </Box>
          ) : verdict.clean ? (
            <Box kind="good" title="서류에서 따로 걸리는 것이 없었어요" />
          ) : (
            <Box kind="info" title="서류 검토가 아직 다 끝나지 않았어요">
              <p>다 읽지 못한 서류가 있어, 걸리는 것이 있는지 아직 다 알 수 없어요.</p>
            </Box>
          )}
          <p className="f-sub">청구이음이 서류를 읽어 미리 계산한 결과예요(모의 산식). 최종 판단은 우체국보험의 심사에서 정해져요.</p>
        </>
      )}

      <h2 className="f-h2">낸 서류 {docs.length}장</h2>
      {docs.length === 0 ? (
        <p className="f-sub">서류 정보를 찾지 못했어요.</p>
      ) : (
        <ul className="f-docs">
          {docs.map((d) => {
            const s = docState(d);
            return (
              <li key={d.id}>
                <div className="f-head">
                  <span className="f-strong">{d.label}</span>
                  <span className={s.cls}><span aria-hidden>{s.icon} </span>{s.text}</span>
                </div>
                <p className="f-sub">{d.where} · {SOURCE[d.source]}</p>
                {d.readState === "done" && d.status !== "ok" && d.issues.slice(0, 2).map((x, i) => <p key={i} className="f-sub">· {docTerm(x)}</p>)}
              </li>
            );
          })}
        </ul>
      )}

      <h2 className="f-h2">접수 정보</h2>
      <section className="card">
        <dl className="f-kv">
          <dt>접수번호</dt><dd><NoBreak text={claim.receiptNo} /></dd>
          {claim.transmissionNo && <><dt>실손24 전송번호</dt><dd><NoBreak text={claim.transmissionNo} /></dd></>}
          <dt>준비한 사람</dt><dd>{claim.draftedByOther ? `${claim.draftedByName} 님 (${relation})` : `${subject.name} 님 (본인)`}</dd>
          <dt>보낸 사람</dt><dd>{claim.sentByName} 님 (본인)</dd>
          <dt>보낸 때</dt><dd>{koDateTime(claim.sentAt)}</dd>
          <dt>받는 계좌</dt><dd><NoBreak text={claim.account} /></dd>
        </dl>
        <p className="f-sub">🔒 누가 준비했든 마지막 보내기는 본인이 했고, 보험금은 본인 이름의 계좌로만 들어와요.</p>
      </section>

      <CallCenters post={POST_CALL_CENTER} s24={S24_CALL_CENTER} />

      <DemoBox>
        <p>같은 접수 건을 가상 기관 화면에서 볼 수 있어요. (실제 기관과 연결되지 않은 모의 화면)</p>
        <div className="f-actions">
          <Link className="btn ghost small" href={`/insurer/${claim.receiptNo}`}>우체국보험 접수 화면에서 보기</Link>
          {claim.transmissionNo && <Link className="btn ghost small" href="/silson24#transmissions">실손24 전송 이력 보기</Link>}
        </div>
      </DemoBox>
    </>
  );
}
