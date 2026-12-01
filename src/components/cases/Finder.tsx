"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { FindResult } from "@/lib/claims";
import { api } from "@/components/client";
import { ESTIMATE_CAVEAT, findAgainText, ieyo, rangeWon } from "./text";

/** 처음 찾기 전에 받는 동의 세 가지 — 무엇을, 왜 보는지 (모두 가상 설정) */
const CONSENTS = [
  {
    id: "card", title: "카드 결제내역", from: "가상 마이데이터",
    what: "최근 3년 동안 병원·약국에서 카드로 낸 돈을 봐요.",
    why: "어느 병원에 언제 다녀오셨는지 알기 위해서예요.",
  },
  {
    id: "history", title: "보험금 청구·지급 이력", from: "가상 신용정보원",
    what: "이미 청구해서 받은 보험금 기록을 봐요.",
    why: "받은 것을 또 청구하지 않도록 빼기 위해서예요.",
  },
  {
    id: "s24", title: "실손24 진료내역 조회", from: "가상 실손24",
    what: "실손24에 연결된 병원에 진료받은 날과 낸 돈을 물어봐요.",
    why: "병원이 서류를 바로 보내 줄 수 있는 진료를 찾기 위해서예요.",
  },
] as const;

const STEPS = [
  { title: "카드 결제 확인", desc: "병원·약국에서 낸 돈을 살펴봐요" },
  { title: "병원 진료내역 조회", desc: "실손24로 연결된 병원에 물어봐요" },
  { title: "이미 청구한 건 빼기", desc: "받은 보험금은 빼고 남은 것만 골라요" },
];

/** 한 단계를 보여 주는 가장 짧은 시간. 조회는 금방 끝나지만, 무엇을 했는지 읽을 틈을 준다 */
const STEP_MS = 800;

type Phase = "idle" | "running" | "done";

/**
 * 놓친 보험금 찾기.
 *  first: 동의 세 가지를 모두 체크해야 단추가 켜진다. 끝나면 결과를 보여 주고 '결과 보기'로 첫 화면을 새로 그린다.
 *  again: '다시 찾기'. 끝나면 바로 화면을 새로 그리고 달라진 것을 알려 준다.
 */
export function Finder({ mode, name, third, blocked }: {
  mode: "first" | "again";
  /** 누구의 보험금을 찾는가 */
  name: string;
  /** 가족이 어르신 화면에서 보고 있는가 */
  third: boolean;
  /** 찾기를 누를 수 없는 사유 (예: 처음 동의는 본인만). 누를 수 있으면 null */
  blocked: string | null;
}) {
  const router = useRouter();
  const [agreed, setAgreed] = useState<Record<string, boolean>>({});
  const [phase, setPhase] = useState<Phase>("idle");
  const [step, setStep] = useState(0);
  const [result, setResult] = useState<FindResult | null>(null);
  const [err, setErr] = useState("");
  const resultRef = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  // 개발 모드(StrictMode)는 효과를 두 번 돌리므로, 다시 붙을 때 true 로 되돌린다
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const all = CONSENTS.every((c) => agreed[c.id]);
  const who = third ? `${name} 님이` : "";

  async function run() {
    setPhase("running"); setErr(""); setResult(null); setStep(0);
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    try {
      const req = api<FindResult>("/api/gaps", "POST", { consents: CONSENTS.filter((c) => agreed[c.id]).map((c) => c.id) });
      // 실패를 먼저 알 수 있게 요청과 단계 표시를 함께 기다린다
      req.catch(() => {});
      for (let i = 0; i < STEPS.length; i++) {
        if (!alive.current) return;
        setStep(i);
        await wait(STEP_MS);
      }
      const r = await req;
      if (!alive.current) return;
      setStep(STEPS.length);
      setResult(r);
      setPhase("done");
      if (mode === "again") router.refresh();
      setTimeout(() => resultRef.current?.focus(), 50);
    } catch (e) {
      if (!alive.current) return;
      setErr((e as Error).message);
      setPhase("idle");
    }
  }

  const progress = phase !== "idle" && (
    <ol className="find-steps" aria-label="찾는 순서">
      {STEPS.map((s, i) => {
        const state = step > i ? "done" : step === i && phase === "running" ? "now" : "wait";
        return (
          <li key={s.title} className={state}>
            <span className="mark" aria-hidden>{state === "done" ? "✓" : state === "now" ? "…" : i + 1}</span>
            <span>
              <strong>{s.title}</strong>
              <span className="sr"> — {state === "done" ? "끝남" : state === "now" ? "하는 중" : "기다리는 중"}</span>
              <br /><span className="muted">{s.desc}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );

  // 기한 임박 건수에는 보내기를 기다리는 청구서의 건도 들어 있다 — 여기서는 새로 청구할 건만 센다
  const urgentOpen = result ? result.summary.urgent - (result.summary.urgentDrafted ?? 0) : 0;
  const summary = result && (
    <div className="card find-result" ref={resultRef} tabIndex={-1} role="status">
      {result.summary.open > 0 ? (
        <>
          <p className="big"><strong>{who} 받을 수 있는 진료 {result.summary.open}건</strong>을 찾았어요.</p>
          <p>모두 받으면 <strong className="money">{rangeWon(result.summary.low, result.summary.high)}</strong>{ieyo(rangeWon(result.summary.low, result.summary.high))}.</p>
          {/* 찾은 직후의 금액은 낸 돈으로 어림한 것 — 한 값으로 보여도 확정이 아니다 (v3 검토 fidelity-5) */}
          <p className="muted">{result.summary.exact ? "실제 보험금은 심사에 따라 달라질 수 있어요." : ESTIMATE_CAVEAT}</p>
          {mode === "again" && <p className="muted">{findAgainText(result)}</p>}
          {urgentOpen > 0 && <p className="warn-line">⏰ {urgentOpen}건은 청구할 수 있는 기한이 석 달도 남지 않았어요.</p>}
        </>
      ) : (
        <>
          <p className="big"><strong>✓ 놓친 보험금이 없어요.</strong></p>
          {/* 새 진료를 찾았지만 받을 보험금이 없으면 그렇게 말한다 — '달라진 것이 없어요'로 뭉개지 않는다 (6차 A03 DEMO-2) */}
          {mode === "again" && result.created > 0 && <p className="muted">{findAgainText(result)}</p>}
        </>
      )}
      {result.unreachable.length > 0 && (
        <div className="notice">
          <strong>⚠ 조회하지 못한 병원 {result.unreachable.length}곳</strong>
          <ul className="plain">
            {result.unreachable.map((u) => <li key={u.hospitalId}>{u.hospitalName} — 지금 응답하지 않아요</li>)}
          </ul>
          <p>병원 운영시간에 &lsquo;다시 찾기&rsquo;를 누르면 그 병원의 진료도 찾아 드려요.</p>
        </div>
      )}
      {mode === "first" && (
        <button type="button" className="btn primary" onClick={() => router.refresh()}>결과 보기</button>
      )}
      {mode === "again" && result.summary.open > 0 && <Link className="btn secondary" href="/gaps">받을 돈 목록 보기</Link>}
    </div>
  );

  if (mode === "again") {
    return (
      <div className="stack">
        <button type="button" className="btn secondary" disabled={phase === "running" || !!blocked} onClick={run}>
          <span aria-hidden>🔄</span> {phase === "running" ? "찾고 있어요…" : "다시 찾기"}
        </button>
        {blocked && <p className="muted">{blocked}</p>}
        <div aria-live="polite">{progress}</div>
        {err && <p className="error" role="alert">{err}</p>}
        {summary}
      </div>
    );
  }

  if (phase !== "idle") {
    return (
      <div className="card">
        <h2 className="flat">{phase === "running" ? "놓친 보험금을 찾고 있어요" : "다 찾았어요"}</h2>
        <div aria-live="polite">{progress}</div>
        {summary}
      </div>
    );
  }

  // (6차 검증 P2·KNOWN-A03) 세 동의 칸(짧은 이름 + 가상 기관) → '놓친 보험금 찾기' → 자세한 설명(무엇을·왜 보나요) 순서.
  // 큰 글씨(130%)·폭 360px 에서도 칸과 찾기 단추가 첫 화면 안에 든다. 설명은 접지 않고 단추 바로 아래에 두고, 칸이 그 설명을 가리킨다(aria-describedby)
  return (
    <div className="card finder-first">
      <h2 className="flat">세 가지 조회 동의</h2>
      <fieldset disabled={!!blocked}>
        <legend className="sr">조회 동의</legend>
        <ul className="consents">
          {CONSENTS.map((c, i) => (
            <li key={c.id}>
              <label className="consent">
                <input
                  type="checkbox"
                  checked={!!agreed[c.id]}
                  aria-describedby={`consent-${c.id}-why`}
                  onChange={(e) => setAgreed((a) => ({ ...a, [c.id]: e.target.checked }))}
                />
                <span>
                  <strong>{i + 1}. {c.title}</strong> <span className="tag plain-tag">{c.from}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <label className="check all">
          <input
            type="checkbox"
            checked={all}
            onChange={(e) => setAgreed(Object.fromEntries(CONSENTS.map((c) => [c.id, e.target.checked])))}
          />
          <span>세 가지 모두 동의해요</span>
        </label>
      </fieldset>
      <button type="button" className="btn primary" disabled={!all || !!blocked} onClick={run} aria-describedby="find-hint">
        <span aria-hidden>🔍</span> 놓친 보험금 찾기
      </button>
      <p id="find-hint" className={blocked ? "notice" : "muted"} role={blocked ? "note" : undefined}>
        {blocked ?? (all ? "단추를 누르면 조회를 시작해요. 몇 초면 끝나요." : `세 가지 모두 표시하면 단추가 켜져요. (지금 ${CONSENTS.filter((c) => agreed[c.id]).length}/3)`)}
      </p>
      {err && <p className="error" role="alert">{err}</p>}
      <h3 className="flat consent-why-h">무엇을 왜 보나요?</h3>
      <ul className="consent-why">
        {CONSENTS.map((c, i) => (
          <li key={c.id} id={`consent-${c.id}-why`}>
            <strong>{i + 1}. {c.title}</strong> ({c.from}) — {c.what}
            <br /><span className="muted">왜 보나요? {c.why}</span>
          </li>
        ))}
      </ul>
      <p className="muted small-print">
        조회한 내용은 놓친 보험금을 찾는 데만 써요. 이 화면은 모의 서비스라 실제 카드사·신용정보원·실손24와 연결되지 않아요.
      </p>
    </div>
  );
}
