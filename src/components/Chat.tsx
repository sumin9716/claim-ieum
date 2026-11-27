"use client";

import { useEffect, useRef, useState } from "react";
import { api, speak } from "./client";

interface Turn { role: "user" | "assistant"; content: string }

const SUGGEST = ["받을 돈이 얼마예요?", "언제까지 청구해야 해요?", "어떻게 청구해요?", "가족이 대신 해도 돼요?"];

type Recognition = { lang: string; onresult: (e: { results: { 0: { 0: { transcript: string } } } }) => void; onend: () => void; start: () => void };

export function Chat({ greeting }: { greeting: string }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [voice, setVoice] = useState(false);
  const [listening, setListening] = useState(false);
  const [source, setSource] = useState("");
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // 최신 크롬에서는 scrollIntoView 가 Promise 를 돌려주므로 그대로 반환하면 안 된다
    end.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns, busy]);

  async function send(q: string) {
    q = q.trim();
    if (!q || busy) return;
    const next: Turn[] = [...turns, { role: "user", content: q }];
    setTurns(next);
    setText("");
    setBusy(true);
    try {
      const r = await api<{ text: string; source: string }>("/api/assistant", "POST", { messages: next });
      setTurns([...next, { role: "assistant", content: r.text }]);
      setSource(r.source);
      if (voice) speak(r.text);
    } catch (e) {
      setTurns([...next, { role: "assistant", content: (e as Error).message }]);
    } finally {
      setBusy(false);
    }
  }

  function listen() {
    const w = window as unknown as Record<string, new () => Recognition>;
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SR) {
      alert("이 브라우저는 말로 묻기를 지원하지 않아요. 글로 적어 주세요.");
      return;
    }
    const r = new SR();
    r.lang = "ko-KR";
    r.onresult = (e) => send(e.results[0][0].transcript);
    r.onend = () => setListening(false);
    setListening(true);
    r.start();
  }

  return (
    <section className="chat">
      <div className="row between">
        <h1>도우미 이음이</h1>
        <button type="button" className="btn ghost small" aria-pressed={voice} onClick={() => setVoice(!voice)}>
          <span aria-hidden>🔊</span> 답 읽어 주기 {voice ? "켜짐" : "꺼짐"}
        </button>
      </div>
      <div className="bubbles" aria-live="polite">
        <p className="bubble bot">{greeting}</p>
        {turns.map((t, i) => (
          <p key={i} className={`bubble ${t.role === "user" ? "me" : "bot"}`}>{t.content}</p>
        ))}
        {busy && <p className="bubble bot muted">생각하고 있어요…</p>}
        <div ref={end} />
      </div>
      {turns.length === 0 && (
        <div className="chips">
          {SUGGEST.map((s) => <button key={s} type="button" className="chip" onClick={() => send(s)}>{s}</button>)}
        </div>
      )}
      {source === "rules" && <p className="muted">AI 연결이 없어 정해진 답변으로 안내하고 있어요.</p>}
      <form className="ask" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <button type="button" className="btn secondary" onClick={listen} disabled={busy || listening} aria-label="말로 묻기">
          <span aria-hidden>🎤</span>{listening ? " 듣는 중" : ""}
        </button>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="궁금한 것을 적어 주세요" aria-label="질문" maxLength={300} />
        <button className="btn primary" disabled={busy || !text.trim()}>보내기</button>
      </form>
    </section>
  );
}
