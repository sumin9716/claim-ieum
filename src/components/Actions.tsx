"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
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
 * (v3 검토 ux-12). 지금 크기는 화면 읽기용 덧말로 함께 알린다.
 * (6차 A03 · S10) 접근 이름은 보이는 글로 시작한다 — '글씨 보통으로 — 지금 아주 크게'. 전에는 aria-label 이 '글씨 크기 바꾸기 — …'로 보이는 글과 달라
 * 음성으로 '글씨 보통으로 눌러'라고 말해도 단추를 찾지 못했다 (axe label-content-name-mismatch)
 */
export function fontSizeLabel(i: number): { text: string; aria: string; now: string } {
  const now = SIZES[i % SIZES.length][0];
  const next = (i + 1) % SIZES.length;
  const text = next === 0 ? "글씨 보통으로" : next === 1 ? "글씨 크게" : "글씨 더 크게";
  return { text, now, aria: `${text} — 지금 ${now}` };
}

export function FontSize() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const saved = Number(localStorage.getItem("fontStep") ?? 0);
    if (saved > 0 && saved < SIZES.length) setI(saved);
  }, []);
  useEffect(() => {
    document.documentElement.style.fontSize = SIZES[i][1];
    document.documentElement.dataset.font = String(i);
  }, [i]);
  const label = fontSizeLabel(i);
  return (
    <button
      type="button"
      className="btn ghost small font-btn"
      onClick={() => {
        const n = (i + 1) % SIZES.length;
        setI(n);
        try { localStorage.setItem("fontStep", String(n)); } catch {}
      }}
    >
      {label.text}<span className="sr"> — 지금 {label.now}</span>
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

/** 이 브라우저 창에서 이미 그린 서버 화면 번호 (FreshOnBack) */
const seenRenders = new Set<string>();

/**
 * (6차 A12) 뒤로·앞으로 가기로 돌아온 화면은 서버에서 한 번 다시 그린다.
 * Next 는 뒤로 가기 때 브라우저 쪽에 기억해 둔 예전 화면을 그대로 꺼내 보인다 — 청구를 보낸 뒤 뒤로 가면 '청구서를 준비할 수 있어요'·
 * '보내기' 단추가 그대로 남아, 누르면 409 가 났다. 서버가 그릴 때마다 새 번호(renderId)를 주고, 이미 그린 번호로 다시 나타나면
 * (= 기억에서 꺼낸 화면) router.refresh() 로 지금 상태를 받아 온다. 새로 받은 화면은 새 번호라 다시 새로 고치지 않는다.
 */
export function FreshOnBack({ renderId }: { renderId: string }) {
  const router = useRouter();
  const last = useRef<string | null>(null);
  useEffect(() => {
    // 개발 모드(Strict Mode)는 effect 를 두 번 돌린다 — 같은 화면에서 두 번째는 건너뛴다
    if (last.current === renderId) return;
    last.current = renderId;
    if (seenRenders.has(renderId)) router.refresh();
    else seenRenders.add(renderId);
  }, [renderId, router]);
  // 뒤로 가기로 주소(경로)는 바뀌었는데 이 화면이 그대로 남아 있으면(Next 가 앞 화면을 되살리지 못함 — 보낸 화면에서 '뒤로'를 눌렀는데
  // '보냈어요'가 그대로 보였다) 지금 주소의 화면을 서버에서 받아 온다. 제대로 바뀌는 경우에는 그 사이 이 화면이 사라져 아무것도 하지 않는다
  useEffect(() => {
    const here = window.location.pathname;
    let alive = true;
    const onPop = () => {
      setTimeout(() => {
        if (alive && window.location.pathname !== here) router.refresh();
      }, 400);
    };
    window.addEventListener("popstate", onPop);
    return () => { alive = false; window.removeEventListener("popstate", onPop); };
  }, [router]);
  return null;
}
