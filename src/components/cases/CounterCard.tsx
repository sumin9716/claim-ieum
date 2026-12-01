"use client";

import { useEffect, useRef, useState } from "react";
import { speak } from "@/components/client";
import { ieyo } from "@/components/flow/text";

/**
 * (6차 A06) 병원 창구에서 보여 줄 서류 카드 — '창구에서 이렇게 말하세요'.
 * 본체가 준 CaseView.counterDocs(창구에서 처음부터 달라고 할 서류)를 한 문장으로 말하고, 누르면 창구 직원에게 내밀 수 있게
 * 전체 화면 큰 글씨로 연다(읽어 주기 포함). 영수증을 읽은 뒤 병원에 또 가지 않게, 세부내역서 같은 서류도 처음부터 함께 말한다.
 */
export interface CounterCardProps {
  patientName: string;
  hospitalName: string;
  /** 진료일(입원이면 기간)을 말로 — 창구 직원이 어느 진료인지 찾게 */
  when: string;
  docs: { label: string; why: string }[];
  /** 받지 못할 수도 있는 건: 서류를 떼기 전에 먼저 물어볼 말 (없으면 null) */
  askFirst: string | null;
  /** 왜 종이 서류를 받아야 하는지 한 줄 (실손24 에 연결되지 않음 등). 없으면 null */
  routeLine: string | null;
}

/** 창구에서 할 말 한 문장 — 화면과 읽어 주기가 같은 말을 쓴다 */
export function counterSentence(labels: readonly string[]): string {
  return `${labels.join(", ")} 주세요. 실손보험 청구용이에요.`;
}

export function CounterCard({ patientName, hospitalName, when, docs, askFirst, routeLine }: CounterCardProps) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const labels = docs.map((d) => d.label);
  const sentence = counterSentence(labels);
  return (
    <section className="card counter-card" aria-labelledby="counter-h">
      <h2 id="counter-h" className="flat"><span aria-hidden>🗣 </span>창구에서 이렇게 말하세요</h2>
      <p className="muted">{hospitalName} 창구에서 처음부터 이렇게 달라고 하세요 — 영수증을 읽은 뒤 병원에 또 가지 않게요.</p>
      {askFirst && <p className="ask-line"><span aria-hidden>☎️ </span>{askFirst} 보상받을 수 있는 진료였다면:</p>}
      <p className="say">&ldquo;{sentence}&rdquo;</p>
      <button ref={opener} type="button" className="btn secondary" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <span aria-hidden>📢 </span>창구에 크게 보여 주기
      </button>
      {routeLine && <p className="muted small-print">{routeLine}</p>}
      {open && (
        <CounterFull
          patientName={patientName} hospitalName={hospitalName} when={when} labels={labels} askFirst={askFirst}
          onClose={() => { setOpen(false); opener.current?.focus(); }}
        />
      )}
    </section>
  );
}

/** 전체 화면 큰 글씨 — 창구 직원에게 내밀어 보여 준다. Esc·닫기로 닫고, 닫으면 연 단추로 초점을 돌려준다 */
function CounterFull({ patientName, hospitalName, when, labels, askFirst, onClose }: {
  patientName: string; hospitalName: string; when: string; labels: string[]; askFirst: string | null; onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState(true);
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    box.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      // 초점이 큰 화면 밖으로 나가지 않게 (Tab 을 눌러도 이 화면의 단추 사이에서만 돈다)
      if (e.key === "Tab" && box.current) {
        const items = [...box.current.querySelectorAll<HTMLElement>("button")];
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener("keydown", onKey);
      window.speechSynthesis?.cancel();
    };
  }, [onClose]);
  const say = `${hospitalName}, ${when} 진료분이에요. 환자는 ${patientName}${ieyo(patientName)}. ${askFirst ? `${askFirst} ` : ""}${counterSentence(labels)}`;
  return (
    <div className="counter-full" role="dialog" aria-modal="true" aria-labelledby="counter-full-h" tabIndex={-1} ref={box}>
      <div className="counter-full-in">
        <p className="counter-full-for">창구 직원께 보여 드리는 화면이에요</p>
        <h2 id="counter-full-h" className="counter-full-h">실손보험 청구용으로<br />아래 서류를 주세요</h2>
        <p className="counter-full-who">{patientName} 님 · {hospitalName}<br />{when} 진료분</p>
        {askFirst && <p className="counter-full-ask"><span aria-hidden>☎️ </span>{askFirst}</p>}
        <ol className="counter-full-list">
          {labels.map((l) => <li key={l}>{l}</li>)}
        </ol>
        <div className="counter-full-btns">
          <button type="button" className="btn secondary" onClick={() => setSaid(speak(say))}><span aria-hidden>🔊 </span>읽어 주기</button>
          <button type="button" className="btn primary" onClick={onClose}>닫기</button>
        </div>
        {!said && <p className="muted">이 브라우저는 읽어 주기를 지원하지 않아요.</p>}
        <p className="muted">청구이음(모의) — 가상 시연 화면이에요. 실제 병원과 관계없어요.</p>
      </div>
    </div>
  );
}
