"use client";

import { useEffect, useRef, useState } from "react";
import { api, speak } from "./client";
import { Speak } from "./Speak";

interface Turn { role: "user" | "assistant"; content: string; failed?: boolean }

/** 자주 묻는 말 — 누르면 바로 물어본다 */
const SUGGEST = [
  "받을 돈이 얼마인가요?",
  "기한이 급한 게 있나요?",
  "서류가 왜 필요한가요?",
  "가족이 대신 해 줄 수 있나요?",
  "지급까지 얼마나 걸리나요?",
];

type Recognition = { lang: string; onresult: (e: { results: { 0: { 0: { transcript: string } } } }) => void; onend: () => void; onerror: () => void; start: () => void };

export function Chat({ greeting, aiOn }: { greeting: string; aiOn: boolean }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [voice, setVoice] = useState(false);
  const [listening, setListening] = useState(false);
  const [source, setSource] = useState(aiOn ? "" : "rules");
  const [note, setNote] = useState("");
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!turns.length && !busy) return;
    // 최신 크롬에서는 scrollIntoView 가 Promise 를 돌려주므로 그대로 반환하면 안 된다
    end.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [turns, busy]);

  async function send(q: string) {
    q = q.trim();
    if (!q || busy) return;
    // 실패한 답은 대화 기록으로 다시 보내지 않는다
    const next: Turn[] = [...turns.filter((t) => !t.failed), { role: "user", content: q }];
    setTurns(next);
    setText("");
    setNote("");
    setBusy(true);
    try {
      const r = await api<{ text: string; source: string }>("/api/assistant", "POST", {
        messages: next.map(({ role, content }) => ({ role, content })),
      });
      setTurns([...next, { role: "assistant", content: r.text }]);
      setSource(r.source);
      if (voice) speak(r.text);
    } catch (e) {
      setTurns([...next, { role: "assistant", content: `답을 가져오지 못했어요. ${(e as Error).message} 잠시 뒤에 다시 물어봐 주세요.`, failed: true }]);
    } finally {
      setBusy(false);
    }
  }

  function listen() {
    const w = window as unknown as Record<string, new () => Recognition>;
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SR) {
      setNote("이 휴대전화(브라우저)는 말로 묻기를 지원하지 않아요. 글로 적거나 위의 단추를 눌러 주세요.");
      return;
    }
    const r = new SR();
    r.lang = "ko-KR";
    r.onresult = (e) => send(e.results[0][0].transcript);
    r.onend = () => setListening(false);
    r.onerror = () => { setListening(false); setNote("말소리를 듣지 못했어요. 다시 눌러서 말씀해 주세요."); };
    setListening(true);
    r.start();
  }

  return (
    <section className="chat">
      <div className="f-head">
        <h1>도우미 이음이</h1>
        <button type="button" className="btn ghost small" aria-pressed={voice} onClick={() => setVoice(!voice)}>
          <span aria-hidden>🔊</span> 답을 바로 읽어 주기: {voice ? "켜짐" : "꺼짐"}
        </button>
      </div>
      <p className="f-chat-note">
        <span aria-hidden>🤖 </span>AI가 만든 안내예요. 실제 지급 여부와 금액은 우체국보험의 심사 결과에 따릅니다.
        {source === "rules" && <> 지금은 AI 연결이 없어 미리 정해 둔 답으로 안내하고 있어요.</>}
      </p>

      <div className="bubbles" aria-live="polite">
        <div className="f-bubble-wrap">
          <p className="bubble bot">{greeting}</p>
          <Speak text={greeting} label="듣기" />
        </div>
        {turns.map((t, i) => (
          t.role === "user" ? (
            <p key={i} className="bubble me"><span className="f-sr">내 질문: </span>{t.content}</p>
          ) : (
            <div key={i} className="f-bubble-wrap">
              <p className="bubble bot">{t.failed && <span aria-hidden>⚠️ </span>}{t.content}</p>
              {!t.failed && <Speak text={t.content} label="듣기" />}
            </div>
          )
        ))}
        {busy && <p className="bubble bot muted"><span className="f-spin" aria-hidden /> 답을 준비하고 있어요…</p>}
        <div ref={end} />
      </div>

      <p className="f-strong" style={{ marginTop: 12 }}>자주 묻는 말</p>
      <div className="chips">
        {SUGGEST.map((s) => <button key={s} type="button" className="chip" disabled={busy} onClick={() => send(s)}>{s}</button>)}
      </div>
      {turns.length > 0 && (
        <button type="button" className="btn ghost small" disabled={busy} onClick={() => { setTurns([]); setNote(""); window.speechSynthesis?.cancel(); }}>
          처음부터 새로 묻기
        </button>
      )}
      {note && <p className="notice" role="status">{note}</p>}

      <form className="ask f-ask" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <button type="button" className="btn secondary" onClick={listen} disabled={busy || listening} aria-label={listening ? "듣는 중" : "말로 묻기"}>
          <span aria-hidden>🎤</span>{listening ? " 듣는 중" : ""}
        </button>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="여기에 적어요" aria-label="질문" maxLength={300} />
        <button className="btn primary" disabled={busy || !text.trim()}>묻기</button>
      </form>
    </section>
  );
}
