"use client";

import { useEffect, useRef, useState } from "react";
import { api, speak } from "./client";
import { Speak } from "./Speak";

/** 도우미의 답 한 개 (서버 AssistantReply 의 화면 쪽 모양) */
interface Reply {
  text: string;
  source: "claude" | "rules";
  /** ai: 'AI 답변(모의)' / fixed: '정해 둔 안내' */
  label?: "ai" | "fixed";
  intent?: string;
  warning?: boolean;
  actions?: string[];
}
interface Turn { role: "user" | "assistant"; content: string; failed?: boolean; label?: "ai" | "fixed"; warning?: boolean; actions?: string[] }

/** 자주 묻는 말 — 누르면 바로 물어본다 */
const SUGGEST = [
  "받을 돈이 얼마인가요?",
  "기한이 급한 게 있나요?",
  "서류가 왜 필요한가요?",
  "가족이 대신 해 줄 수 있나요?",
  "지급까지 얼마나 걸리나요?",
];

/** 말로 묻기 고지를 본 적이 있는지 — 이 기기의 편의 기록일 뿐(없어도 매번 다시 보여 주면 그만이다) */
const VOICE_NOTICE_KEY = "ieum.voiceNoticeSeen";
function seenVoiceNotice(): boolean {
  try { return window.localStorage.getItem(VOICE_NOTICE_KEY) === "1"; } catch { return false; }
}
function markVoiceNotice() {
  try { window.localStorage.setItem(VOICE_NOTICE_KEY, "1"); } catch { /* 저장할 수 없으면 다음에 다시 보여 준다 */ }
}

const LABEL_TEXT = { ai: "AI 답변(모의)", fixed: "정해 둔 안내" } as const;

type Recognition = { lang: string; onresult: (e: { results: { 0: { 0: { transcript: string } } } }) => void; onend: () => void; onerror: () => void; start: () => void };

export function Chat({ greeting, aiOn }: { greeting: string; aiOn: boolean }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [voice, setVoice] = useState(false);
  const [listening, setListening] = useState(false);
  const [note, setNote] = useState("");
  /** 말로 물을 때: 받아쓴 글을 보내기 전에 확인한다 */
  const [heard, setHeard] = useState<string | null>(null);
  /** 처음 말로 물을 때 한 번 보여 주는 고지 */
  const [voiceNotice, setVoiceNotice] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!turns.length && !busy && heard === null) return;
    // 최신 크롬에서는 scrollIntoView 가 Promise 를 돌려주므로 그대로 반환하면 안 된다
    end.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [turns, busy, heard]);

  async function send(q: string) {
    q = q.trim();
    if (!q || busy) return;
    setHeard(null);
    // 실패한 답은 대화 기록으로 다시 보내지 않는다
    const next: Turn[] = [...turns.filter((t) => !t.failed), { role: "user", content: q }];
    setTurns(next);
    setText("");
    setNote("");
    setBusy(true);
    try {
      const r = await api<Reply>("/api/assistant", "POST", {
        messages: next.map(({ role, content }) => ({ role, content })),
      });
      const label = r.label ?? (r.source === "claude" ? "ai" : "fixed");
      setTurns([...next, { role: "assistant", content: r.text, label, warning: !!r.warning, actions: r.actions ?? [] }]);
      if (voice) speak(r.text);
    } catch (e) {
      setTurns([...next, { role: "assistant", content: `답을 가져오지 못했어요. ${(e as Error).message} 잠시 뒤에 다시 물어봐 주세요.`, failed: true }]);
    } finally {
      setBusy(false);
    }
  }

  function startListening() {
    const w = window as unknown as Record<string, new () => Recognition>;
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SR) {
      setNote("이 휴대전화(브라우저)는 말로 묻기를 지원하지 않아요. 글로 적거나 위의 단추를 눌러 주세요.");
      return;
    }
    const r = new SR();
    r.lang = "ko-KR";
    // 받아쓴 글을 바로 보내지 않는다 — 큰 글씨로 보여 주고 '보낼까요?'를 묻는다 (6차 A01)
    r.onresult = (e) => setHeard(e.results[0][0].transcript.trim());
    r.onend = () => setListening(false);
    r.onerror = () => { setListening(false); setNote("말소리를 듣지 못했어요. 다시 눌러서 말씀해 주세요."); };
    setNote("");
    setHeard(null);
    setListening(true);
    r.start();
  }

  function listen() {
    if (!seenVoiceNotice()) { setVoiceNotice(true); return; }
    startListening();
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
        <span aria-hidden>🤖 </span>이음이는 인공지능이 답해요. 보험금은 보험사 담당자가 정해요(모의).
        {aiOn
          ? <> 답마다 ‘AI 답변(모의)’인지 ‘정해 둔 안내’인지 적어 두었어요.</>
          : <> 지금은 AI 연결이 없어 정해 둔 안내로 답해요.</>}
      </p>

      <div className="bubbles" aria-live="polite">
        <div className="f-bubble-wrap">
          <p className="bubble bot">{greeting}</p>
          <span className="tag f-grey">{LABEL_TEXT.fixed}</span>
          <Speak text={greeting} label="듣기" />
        </div>
        {turns.map((t, i) => (
          t.role === "user" ? (
            <p key={i} className="bubble me"><span className="f-sr">내 질문: </span>{t.content}</p>
          ) : (
            <div key={i} className="f-bubble-wrap">
              {t.warning ? (
                <div className="bubble bot f-box f-warn" role="alert">
                  <p className="f-strong" style={{ margin: "0 0 4px" }}><span aria-hidden>⚠️ </span>사기일 수 있어요</p>
                  <p style={{ margin: 0 }}>{t.content}</p>
                </div>
              ) : (
                <p className="bubble bot">{t.failed && <span aria-hidden>⚠️ </span>}{t.content}</p>
              )}
              {!t.failed && t.label && (
                <span className={`tag ${t.label === "ai" ? "f-blue" : "f-grey"}`}>{LABEL_TEXT[t.label]}</span>
              )}
              {!t.failed && <Speak text={t.content} label="듣기" />}
              {!t.failed && !!t.actions?.length && i === turns.length - 1 && (
                <div className="chips" aria-label="이렇게 물어볼 수 있어요">
                  {t.actions.map((a) => <button key={a} type="button" className="chip" disabled={busy} onClick={() => send(a)}>{a}</button>)}
                </div>
              )}
            </div>
          )
        ))}
        {busy && <p className="bubble bot muted"><span className="f-spin" aria-hidden /> 답을 준비하고 있어요…</p>}
        <div ref={end} />
      </div>

      {voiceNotice && (
        <div className="notice" role="dialog" aria-labelledby="voice-notice-title" style={{ margin: "8px 0" }}>
          <p id="voice-notice-title" className="f-strong" style={{ margin: "0 0 6px" }}>말로 묻기 전에 알려 드려요</p>
          <p style={{ margin: "0 0 8px" }}>브라우저에 따라 목소리가 바깥 서버로 갈 수 있어요. 받아쓴 글은 보내기 전에 한 번 더 보여 드려요.</p>
          <div className="chips">
            <button type="button" className="btn primary" onClick={() => { markVoiceNotice(); setVoiceNotice(false); startListening(); }}>알겠어요, 말할게요</button>
            <button type="button" className="btn ghost" onClick={() => setVoiceNotice(false)}>글로 적을게요</button>
          </div>
        </div>
      )}

      {heard !== null && (
        <div className="notice" role="dialog" aria-labelledby="heard-title" style={{ margin: "8px 0" }}>
          <p id="heard-title" className="f-strong" style={{ margin: "0 0 6px" }}>이렇게 들었어요. 보낼까요?</p>
          <p style={{ fontSize: "1.35rem", fontWeight: 700, margin: "0 0 10px", wordBreak: "keep-all" }}>“{heard || "(들은 말이 없어요)"}”</p>
          <div className="chips">
            <button type="button" className="btn primary" disabled={busy || !heard} onClick={() => send(heard)}>보내기</button>
            <button type="button" className="btn secondary" disabled={busy || listening} onClick={startListening}>다시 말하기</button>
            <button type="button" className="btn ghost" onClick={() => { setText(heard); setHeard(null); }}>글로 고치기</button>
          </div>
        </div>
      )}

      <p className="f-strong" style={{ marginTop: 12 }}>자주 묻는 말</p>
      <div className="chips">
        {SUGGEST.map((s) => <button key={s} type="button" className="chip" disabled={busy} onClick={() => send(s)}>{s}</button>)}
      </div>
      {turns.length > 0 && (
        <button type="button" className="btn ghost small" disabled={busy} onClick={() => { setTurns([]); setNote(""); setHeard(null); window.speechSynthesis?.cancel(); }}>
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
