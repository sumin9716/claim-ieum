"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "./client";

/** 서버에 요청을 보내고 화면을 새로 고치는 단추 */
export function ActionButton({
  path, method = "POST", data, children, className = "btn primary", goto, confirmText, busyText = "잠시만요…",
}: {
  path: string; method?: string; data?: unknown; children: ReactNode; className?: string; goto?: string; confirmText?: string; busyText?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={busy}
        onClick={async () => {
          if (confirmText && !window.confirm(confirmText)) return;
          setBusy(true);
          setErr("");
          try {
            await api(path, method, data);
            if (goto) router.push(goto);
            router.refresh();
          } catch (e) {
            setErr((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? busyText : children}
      </button>
      {err && <p className="error" role="alert">{err}</p>}
    </>
  );
}

const SIZES = [["보통", "100%"], ["크게", "115%"], ["아주 크게", "130%"]] as const;

export function FontSize() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const saved = Number(localStorage.getItem("fontStep") ?? 0);
    if (saved > 0 && saved < SIZES.length) setI(saved);
  }, []);
  useEffect(() => {
    document.documentElement.style.fontSize = SIZES[i][1];
  }, [i]);
  return (
    <button
      type="button"
      className="btn ghost small"
      onClick={() => {
        const n = (i + 1) % SIZES.length;
        setI(n);
        try { localStorage.setItem("fontStep", String(n)); } catch {}
      }}
    >
      글씨 {SIZES[i][0]}
    </button>
  );
}

/** 심사 진행이 바뀌는 것을 보여 주려고 몇 초마다 화면을 새로 고친다 */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}
