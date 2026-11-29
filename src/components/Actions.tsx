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
/**
 * 단추에는 '누르면 무엇이 되는지'를 쓴다. 지금 크기('글씨 아주 크게')를 쓰면, 더 키우려고 누른 분이 도리어 보통 크기로 돌아갔다
 * (v3 검토 ux-12). 지금 크기는 aria-label 과 작은 글씨로 함께 알린다.
 */
export function fontSizeLabel(i: number): { text: string; aria: string } {
  const now = SIZES[i % SIZES.length][0];
  const next = (i + 1) % SIZES.length;
  const text = next === 0 ? "글씨 보통으로" : next === 1 ? "글씨 크게" : "글씨 더 크게";
  return { text, aria: `글씨 크기 바꾸기 — 지금 ${now}, 누르면 ${SIZES[next][0]}` };
}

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
      aria-label={fontSizeLabel(i).aria}
      onClick={() => {
        const n = (i + 1) % SIZES.length;
        setI(n);
        try { localStorage.setItem("fontStep", String(n)); } catch {}
      }}
    >
      {fontSizeLabel(i).text}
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

/**
 * 한 번 알리고 말 주소 꼬리(예: /gaps/[id]?up=new)를 화면을 그린 뒤 지운다. 화면 기록은 늘리지 않는다(replaceState).
 * 남겨 두면 다시 열거나 새로 고칠 때마다 '방금 올렸어요' 안내가 보였다.
 */
export function DropQuery({ name }: { name: string }) {
  useEffect(() => {
    const u = new URL(window.location.href);
    if (!u.searchParams.has(name)) return;
    u.searchParams.delete(name);
    window.history.replaceState(null, "", `${u.pathname}${u.search}${u.hash}`);
  }, [name]);
  return null;
}
