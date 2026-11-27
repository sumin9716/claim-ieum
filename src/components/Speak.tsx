"use client";

import { useEffect, useState } from "react";
import { speak } from "./client";

export function Speak({ text, label = "읽어 주기" }: { text: string; label?: string }) {
  const [on, setOn] = useState(false);
  const [ok, setOk] = useState(true);
  useEffect(() => () => window.speechSynthesis?.cancel(), []);
  if (!ok) return null;
  return (
    <button
      type="button"
      className="btn ghost small"
      aria-pressed={on}
      onClick={() => {
        if (on) {
          window.speechSynthesis.cancel();
          setOn(false);
        } else if (speak(text)) {
          setOn(true);
          setTimeout(function poll() {
            if (window.speechSynthesis.speaking) setTimeout(poll, 400);
            else setOn(false);
          }, 400);
        } else setOk(false);
      }}
    >
      <span aria-hidden>🔊</span> {on ? "그만 읽기" : label}
    </button>
  );
}
