"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/**
 * 몇 초마다 서버 화면을 다시 그린다. 청구이음에서 전송·접수가 일어나면 이 화면에 곧 나타나고,
 * 우체국보험의 심사 단계(시간 경과로 흉내)도 저절로 넘어간다.
 */
export function AutoRefresh({ seconds = 5 }: { seconds?: number }) {
  const router = useRouter();
  const [on, setOn] = useState(true);
  // 시각은 브라우저에서만 채운다 — 서버가 그린 글자와 달라 생기는 하이드레이션 경고를 피한다
  const [at, setAt] = useState("");
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => {
      // 보이지 않는 탭에서는 쉬어 간다
      if (document.hidden) return;
      router.refresh();
      const d = new Date();
      setAt([d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":"));
    }, seconds * 1000);
    return () => clearInterval(timer);
  }, [on, seconds, router]);
  return (
    <div className="c-refresh">
      <span><span className={on ? "dot" : "dot off"} aria-hidden /> {on ? `${seconds}초마다 새로 고침` : "새로 고침 멈춤"}{at && on ? ` · ${at}` : ""}</span>
      <button type="button" className="btn ghost small" onClick={() => setOn(!on)}>{on ? "멈춤" : "다시 켜기"}</button>
      <button type="button" className="btn ghost small" onClick={() => router.refresh()}>지금 새로 고침</button>
    </div>
  );
}
