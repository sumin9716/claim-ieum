"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, api } from "@/components/client";
import { koDate, won } from "@/lib/format";
import type { ClaimView, SendResult } from "@/lib/claims";
import { Box, ConsentFull, FlowSteps, NoBreak, ReadMeter, StatusProgress } from "./Parts";
import { CONSENT_TEXT, koDateTime, rangeText, sentHold, sentHoldNote } from "./text";

interface Props {
  claimId: string;
  ownerName: string;
  account: string;
  hasS24: boolean;
  /** 보내기 전의 예상 범위 — 서류를 읽은 뒤의 금액과 견주어 보여 준다 */
  before: { low: number; high: number; exact: boolean };
  /** 방금 본인이 확인 화면에서 동의하고 넘어왔는가 */
  agreed: boolean;
  cases: { id: string; hospitalName: string; date: string; route: "s24" | "paper" }[];
  /** 보내기 전에 보여 주는 내용(제목·요약·마지막 확인). 보낸 뒤와 실패했을 때는 결과 화면으로 바꾼다 */
  intro?: ReactNode;
  /** 보내기 단추 바로 아래에 펼쳐 두는 자세한 확인 내용 (6차 A03 — 단추 위에는 요약만) */
  below?: ReactNode;
  /** 보내기 전에만 보이는 아래쪽 내용(청구서 지우기) */
  footer?: ReactNode;
}

type Failed = Extract<SendResult, { sent: false }>;
type Done = Extract<SendResult, { sent: true }>;

const reading = (c: ClaimView) => c.review.state === "queued" || c.review.state === "running";

/**
 * 본인만 쓰는 '보내기' 화면: 내용 확인(intro) → 동의 칸 → 큰 단추 → 동의 전문 → 보내는 동안의 단계 → 결과(성공·실패).
 * 결과가 나오면 '확인하고 보내 주세요' 같은 보내기 전 안내를 치우고 결과만 보여 준다 — 끝났는지 헷갈리지 않게.
 */
export function SendPanel({ claimId, ownerName, account, hasS24, before, agreed, cases, intro, below, footer }: Props) {
  const router = useRouter();
  const [okSend, setOkSend] = useState(agreed);
  const [okInfo, setOkInfo] = useState(agreed);
  const [phase, setPhase] = useState<"idle" | "sending" | "done" | "failed">("idle");
  const [stage, setStage] = useState(0);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const [failed, setFailed] = useState<Failed | null>(null);
  const [live, setLive] = useState<ClaimView | null>(null);
  const [fixing, setFixing] = useState(false);
  const result = useRef<HTMLDivElement>(null);

  const stages = hasS24
    ? ["병원에 서류 요청", "실손24로 전송", "우체국보험 접수"]
    : ["올린 서류 모으기", "우체국보험으로 보내기", "우체국보험 접수"];

  // 보내는 동안 단계 표시를 조금씩 앞으로 — 화면이 멈춘 것처럼 보이지 않게 (실제 완료는 서버 응답으로 정해진다)
  useEffect(() => {
    if (phase !== "sending") return;
    const t = setInterval(() => setStage((s) => Math.min(s + 1, stages.length - 1)), 900);
    return () => clearInterval(t);
  }, [phase, stages.length]);

  // 보낸 뒤: 병원에서 온 서류를 읽는 진행과 심사 단계(접수 → 심사 중 → 지급 완료, 또는 담당자 확인)를 몇 초마다 다시 본다.
  // 지급이 끝날 때까지 상태 줄이 바뀐다 — 보낸 화면에 머물러도 '지급 완료'까지 볼 수 있게 (6차 A12 · DEMO-1). 보이지 않는 탭에서는 쉰다
  useEffect(() => {
    if (phase !== "done") return;
    if (live && live.status === "paid" && !reading(live)) return;
    const t = setInterval(async () => {
      if (document.hidden) return;
      try {
        const r = await api<{ claim: ClaimView }>(`/api/claims/${claimId}`);
        setLive(r.claim);
      } catch {
        // 잠깐 끊겨도 다음 차례에 다시 본다
      }
    }, !live || reading(live) ? 2500 : 4000);
    return () => clearInterval(t);
  }, [phase, live, claimId]);

  // 결과 화면으로 바뀌면 맨 위로 올려 결과부터 읽게 한다
  useEffect(() => {
    if (phase !== "done" && phase !== "failed") return;
    window.scrollTo({ top: 0 });
    result.current?.focus({ preventScroll: true });
  }, [phase]);

  async function send() {
    if ((hasS24 && !okSend) || !okInfo) {
      setErr("동의 칸에 모두 표시해 주세요. 네모 칸을 누르면 표시돼요.");
      return;
    }
    setErr("");
    setFailed(null);
    setStage(0);
    setPhase("sending");
    try {
      // (6차 검증 ADV-04) 이 화면이 보여 준 진료를 싣는다 — 그사이 다른 사람이 청구서를 고쳤으면 본체가 409 로 막는다
      const r = await api<SendResult>(`/api/claims/${claimId}/send`, "POST", { caseIds: cases.map((c) => c.id) });
      if (r.sent) {
        setDone(r);
        setLive(r.claim);
        setStage(stages.length);
        setPhase("done");
      } else {
        setFailed(r);
        setPhase("failed");
      }
    } catch (e) {
      setErr((e as Error).message);
      setPhase("idle");
      // 청구서 내용이 바뀌었다(409 changed) — 지금 내용으로 화면을 다시 그린다. 글은 남겨 두어 왜 바뀌었는지 읽게 한다
      if (e instanceof ApiError && e.status === 409 && e.body.changed) router.refresh();
    }
  }

  /** 실패 화면에서 그대로 다시 보낸다 (화면을 바꾸지 않고 단추에서 기다린다) */
  async function retry() {
    setFixing(true);
    setErr("");
    try {
      const r = await api<SendResult>(`/api/claims/${claimId}/send`, "POST", { caseIds: cases.map((c) => c.id) });
      if (r.sent) {
        setDone(r);
        setLive(r.claim);
        setPhase("done");
      } else {
        setFailed(r);
        setErr("이번에도 보내지 못했어요. 까닭은 위와 같아요.");
      }
    } catch (e) {
      setErr((e as Error).message);
      if (e instanceof ApiError && e.status === 409 && e.body.changed) {
        // 실패 화면에서 다시 보내려는데 그사이 청구서가 바뀌었다 — 보내기 전 화면으로 돌아가 지금 내용을 보인다
        setFailed(null);
        setPhase("idle");
        router.refresh();
      }
    } finally {
      setFixing(false);
    }
  }

  /** 보내지 못한 진료만 빼고 청구서를 다시 만든다 */
  async function sendWithout(exclude: string[]) {
    setFixing(true);
    setErr("");
    try {
      const r = await api<{ claim: { id: string } }>(`/api/claims/${claimId}/without`, "POST", { exclude });
      router.replace(`/claim/${r.claim.id}?agreed=1&removed=${exclude.length}`);
    } catch (e) {
      setErr((e as Error).message);
      setFixing(false);
    }
  }

  // ───────────────────────── 성공 ─────────────────────────
  if (phase === "done" && done) {
    const c = live ?? done.claim;
    const total = c.review.total;
    const settled = !reading(c);
    // 사람이 확인할 것이 남아 저절로 지급되지 않는 청구 — 고친 금액(보낸 뒤에도 insurerChecks 가 남는다)이거나 담당자·본인 확인을 기다린다.
    // 이런 청구에 '1분쯤 뒤 지급 완료'라고 하지 않는다. 청구 진행 화면과 같은 말 (R3-1·R3-2, v3 5차 검토 D5-3)
    const hold = sentHold(c);
    return (
      <div ref={result} tabIndex={-1} className="f-result" aria-live="polite">
        <FlowSteps now={4} />
        <h1>보냈어요</h1>
        <Box kind="good" role="status" title="우체국보험에 접수됐어요.">
          <p>{hold === "confirm" ? "받은 서류에 확인할 곳이 있어요. 청구 내역에서 서류를 확인하면 심사가 이어져요."
            : hold === "staff" ? "이제 기다리시면 돼요. 보험사 담당자가 확인한 뒤 지급해요(모의)." : "이제 기다리시면 돼요. 더 하실 일은 없어요."}</p>
        </Box>
        {/* (6차 A12) 지금 상태 — 접수 → 심사 중 → 지급 완료(또는 담당자 확인). 바뀌면 화면 읽기에도 알린다 */}
        <section className="card" aria-label="지금 상태">
          <StatusProgress status={c.status ?? "received"} />
          <p className="f-strong" role="status">지금 상태: {c.statusLabel}</p>
          {c.status === "paid" && (c.nothingPaid
            ? <p>{c.nothingPaid.title}. {c.nothingPaid.why}</p>
            : <p><span aria-hidden>💰 </span>보험금 <strong className="f-amount">{won(c.paidAmount ?? 0)}</strong>이 {ownerName} 님 본인 이름의 계좌로 들어왔어요(모의).</p>)}
        </section>
        <section className="card" aria-label="접수 내용">
          <dl className="f-kv">
            <dt>접수번호</dt><dd><NoBreak text={done.receiptNo} /></dd>
            {done.transmissionNo && <><dt>실손24 전송번호</dt><dd><NoBreak text={done.transmissionNo} /></dd></>}
            <dt>보낸 때</dt><dd>{koDateTime(c.sentAt)}</dd>
            <dt>받는 계좌</dt><dd><NoBreak text={account} /></dd>
          </dl>
        </section>

        {total === 0 && (
          <section className="card" aria-label="예상 보험금">
            <p>{c.estExact ? "예상 보험금" : "예상 보험금 (어림)"} <strong className="f-amount">{c.estExact ? `약 ${won(c.estAmount)}` : rangeText(c.estLow, c.estHigh)}</strong></p>
            <p className="f-sub">{c.estExact ? "올리신 서류를 읽고 계산한 금액이에요." : "서류로 금액을 다 정하지 못한 진료가 있어요."} 실제 보험금은 심사 결과에 따라 달라질 수 있어요.</p>
          </section>
        )}

        {total > 0 && (
          <section className="card" aria-label="서류 읽기">
            {!settled ? (
              <>
                <p className="f-strong"><span className="f-spin" aria-hidden /> 병원에서 온 서류를 읽고 있어요 ({Math.min(c.review.done, total)}/{total}장)</p>
                <ReadMeter done={c.review.done} total={total} />
                <p className="f-sub">서류를 다 읽으면 예상 보험금이 정확해져요. 한 장에 2~4초쯤 걸려요. 이 화면을 닫아도 계속 읽어요.</p>
              </>
            ) : c.review.state === "done" ? (
              <>
                <p className="f-strong">✓ 서류 {total}장을 모두 읽었어요</p>
                <ReadMeter done={total} total={total} />
                <p>보내기 전 어림: {rangeText(before.low, before.high)}</p>
                <p>서류를 읽은 뒤: <strong className="f-amount">약 {won(c.estAmount)}</strong></p>
                <p className="f-sub">보험이 안 되는 항목이 있으면 처음 어림보다 줄 수 있어요. 자세한 까닭은 청구 내역에서 볼 수 있어요.</p>
              </>
            ) : (
              <>
                <p className="f-strong">⚠️ 서류를 다 읽지 못했어요 ({Math.min(c.review.done, total)}/{total}장)</p>
                <p>접수는 그대로 돼 있어요. 청구 내역에서 ‘다시 읽기’를 누를 수 있어요.</p>
              </>
            )}
          </section>
        )}

        {/* 지급을 마쳤으면 지급 기한 안내는 접는다 — 위의 '지금 상태'가 지급액을 말한다 (6차 A12) */}
        {c.status !== "paid" && <>{hold ? (
          <Box kind="info" icon="🧑‍💼" title="확인이 끝난 뒤 지급돼요 (모의)">
            <p>우체국보험은 접수하고 주말 빼고 3일 안에 지급해요(조사가 필요하면 더 걸려요).</p>
            <p className="f-sub">{sentHoldNote(hold)}</p>
          </Box>
        ) : (
          <Box kind="info" icon="📅" title={c.payDue ? `실제라면 ${koDate(c.payDue)}까지 지급돼요` : "접수하고 주말 빼고 3일 안에 지급돼요"}>
            <p>우체국보험은 접수하고 주말 빼고 3일 안에 지급해요(조사가 필요하면 더 걸려요).</p>
            <p className="f-sub">이 모의 화면에서는 20초쯤 뒤 ‘심사 중’, 1분쯤 뒤 ‘지급 완료’로 바뀌어요{total > 0 ? " — 병원이 보낸 서류는 다 읽은 뒤에 지급돼요" : ""}. 이 화면에 있어도 바뀌는 대로 보여 드려요.</p>
          </Box>
        )}</>}
        <div className="f-actions">
          <Link className="btn primary" href={`/claims/${claimId}`}>청구 내역에서 진행 보기</Link>
          <Link className="btn ghost" href="/home">처음 화면으로</Link>
        </div>
      </div>
    );
  }

  // ───────────────────────── 실패 ─────────────────────────
  if (phase === "failed" && failed) {
    const blocked = failed.blocked.filter((b) => b.caseId);
    const blockedIds = blocked.map((b) => b.caseId!) as string[];
    const rest = cases.filter((c) => !blockedIds.includes(c.id));
    const offline = failed.failureCode === "HOSPITAL_OFFLINE";
    return (
      <div ref={result} tabIndex={-1} className="f-result">
        <FlowSteps now={3} />
        <h1>보내지 못했어요</h1>
        <Box kind="bad" role="alert" title="아무것도 접수되지 않았어요">
          <p>{failed.reason}</p>
        </Box>
        <ol className="f-stages" aria-label="어디서 멈췄는지">
          <li className="fail"><span className="dot" aria-hidden>✕</span><div>{stages[0]} — 여기서 멈췄어요</div></li>
          {stages.slice(1).map((s) => <li key={s}><span className="dot" aria-hidden>·</span><div>{s} — 하지 않았어요</div></li>)}
        </ol>
        {blocked.length > 0 && (
          <section className="card" aria-label="보내지 못한 진료">
            <p className="f-strong">보내지 못한 진료</p>
            <ul className="plain">
              {blocked.map((b) => (
                <li key={b.caseId}>
                  <strong>{b.hospitalName}</strong> {koDate(b.date)}<br />
                  <span className="f-sub">{b.label}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <Box kind="info" icon="📄" title="청구서는 그대로 남아 있어요">
          <p>준비한 내용은 지워지지 않았어요. 아래에서 하나를 골라 주세요.</p>
        </Box>
        <h2 className="f-h2">이렇게 할 수 있어요</h2>
        <div className="f-actions">
          <button type="button" className="btn primary" disabled={fixing} onClick={retry}>
            {fixing ? <><span className="f-spin" aria-hidden /> 다시 보내고 있어요…</> : offline ? "① 다시 보내 보기" : "① 다시 보내기"}
          </button>
          {err && <p className="error" role="alert">{err}</p>}
          <p className="f-sub">{offline ? "병원이 문을 연 시간(보통 평일 낮)에 다시 누르면 돼요. 청구서는 ‘청구 내역’에 남아 있어요." : "잠시 뒤에 다시 눌러 보세요."}</p>
          {blockedIds.length > 0 && rest.length > 0 && (
            <>
              <button type="button" className="btn secondary" disabled={fixing} onClick={() => sendWithout(blockedIds)}>
                {`② 그 진료만 빼고 나머지 ${rest.length}건 보내기`}
              </button>
              <p className="f-sub">뺀 진료는 ‘받을 돈’에 그대로 남아서 나중에 따로 청구할 수 있어요.</p>
            </>
          )}
          {blocked.map((b) => (
            <Link key={b.caseId} className="btn ghost" href={`/gaps/${b.caseId}`}>
              {rest.length > 0 ? "③" : "②"} {blocked.length > 1 ? `${b.hospitalName} ` : ""}서류를 사진으로 내는 방법 보기
            </Link>
          ))}
          {blocked.length > 0 && <p className="f-sub">급하면 병원에서 서류를 받아 사진으로 올려 청구할 수도 있어요. 그 진료 화면에서 안내해 드려요.</p>}
          <Link className="btn ghost" href="/claims">나중에 하기 (청구 내역으로)</Link>
        </div>
      </div>
    );
  }

  // ───────────────────────── 보내기 전 · 보내는 중 ─────────────────────────
  const sending = phase === "sending";
  return (
    <div>
      {intro}
      {!sending && (
        // (6차 검증 P2·KNOWN-A03) 요약 → 동의 칸(짧은 이름표) → 보내기 단추 → 동의 전문(단추 바로 아래, 접지 않음).
        // 칸은 기본으로 비어 있다. 앞 화면(내용 확인)에서 본인이 표시하고 넘어왔을 때만 그 표시를 이어 받는다.
        // 묶음 이름(legend)은 화면 읽기에만 — 칸마다의 이름표가 '…동의'로 이미 말한다. 큰 글씨에서도 보내기 단추가 첫 화면 안에 들게
        <fieldset className="card f-consent">
          <legend className="sr">{agreed ? "앞 화면에서 동의했어요 — 바꾸려면 칸을 눌러요" : "보내기 전에 동의해 주세요"}</legend>
          {hasS24 && (
            <label className="check">
              <input type="checkbox" checked={okSend} aria-describedby="consent-s24-full" onChange={(e) => { setOkSend(e.target.checked); setErr(""); }} />
              <span>{CONSENT_TEXT.s24.short}</span>
            </label>
          )}
          <label className="check">
            <input type="checkbox" checked={okInfo} aria-describedby="consent-info-full" onChange={(e) => { setOkInfo(e.target.checked); setErr(""); }} />
            <span>{CONSENT_TEXT.info.short}</span>
          </label>
        </fieldset>
      )}

      {sending && (
        <section className="card" aria-live="polite" aria-label="보내는 중">
          <p className="f-strong"><span className="f-spin" aria-hidden /> 보내고 있어요. 화면을 닫지 말고 잠시만 기다려 주세요.</p>
          <ol className="f-stages">
            {stages.map((s, i) => (
              <li key={s} className={i < stage ? "done" : i === stage ? "now" : ""}>
                <span className="dot" aria-hidden>{i < stage ? "✓" : i + 1}</span>
                <div>{s}{i < stage ? " — 했어요" : i === stage ? " — 하는 중…" : ""}</div>
              </li>
            ))}
          </ol>
        </section>
      )}

      <button type="button" className="btn primary f-send" disabled={sending} onClick={send}>
        {sending ? "보내는 중…" : <><span aria-hidden>📨</span> 보내기</>}
      </button>
      {err && <p className="error" role="alert">{err}</p>}
      {!sending && <p className="f-sub center">{agreed ? "동의 칸은 앞 화면에서 표시하신 그대로예요. " : ""}누르면 {ownerName} 님 이름으로 우체국보험에 접수돼요.</p>}
      {!sending && <ConsentFull s24={hasS24} />}
      {below}
      {!sending && footer}
    </div>
  );
}
