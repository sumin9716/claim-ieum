"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * 몇 초마다 서버 화면을 다시 그린다 — 서류 읽기 진행과 심사 단계(접수 → 심사 중 → 지급 완료)가 저절로 바뀌어 보이게.
 * 진행 중인 청구가 있을 때만 화면에 넣는다. 보이지 않는 탭에서는 쉰다.
 */
export function Refresher({ seconds = 3 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden) router.refresh();
    }, seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return <p className="f-sub" role="status"><span className="f-spin" aria-hidden /> 진행 상황을 {seconds}초마다 새로 보여 드리고 있어요.</p>;
}
