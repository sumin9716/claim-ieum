"use client";

import { useEffect } from "react";

/**
 * 붙박이 머리말(.top)과 아래 메뉴(.tabs), 아래에 붙는 합계 띠(.f-bar · .selbar)의 실제 높이를 CSS 변수(--top-h · --tabs-h · --bar-h)로 알린다
 * (6차 A03 · S2). html 의 scroll-padding 이 이 값을 써서, 키보드 초점·'#서류 올리기' 같은 이동이 머리말 밑이나 아래 메뉴·합계 띠 뒤에 숨지 않게 한다.
 * 글씨 크기·가족 띠·고른 건 띠에 따라 높이가 바뀌므로 바뀔 때마다 다시 잰다. 재지 못하면 CSS 의 기본값을 쓴다.
 */
export function ChromeSize() {
  useEffect(() => {
    const root = document.documentElement;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const h = (sel: string) => Math.ceil(document.querySelector<HTMLElement>(sel)?.getBoundingClientRect().height ?? 0);
      const top = h("header.top");
      const tabs = h("nav.tabs");
      // 아래에 붙는 띠는 하나만 보인다 (청구서 고르기의 합계 띠 또는 받을 돈 목록의 고른 건 띠)
      const bar = Math.max(h(".f-bar"), h(".selbar"));
      const before = parseFloat(root.style.getPropertyValue("--top-h")) || 0;
      if (top) root.style.setProperty("--top-h", `${top}px`);
      if (tabs) root.style.setProperty("--tabs-h", `${tabs}px`);
      root.style.setProperty("--bar-h", `${bar ? bar + 8 : 0}px`);
      // (6차 검증 — FIX-B 메모 N-05) 가족 띠가 붙어 머리말이 높아지기 전에 '#서류 올리기'로 옮겨 가면, 옛 높이로 스크롤해 대상이
      // 머리말 밑에 몇 px 가렸다. 머리말이 높아졌고 주소의 대상이 그 밑에 걸쳐 있으면(위쪽이 머리말 아래 0~새 높이 사이) 한 번 다시 맞춘다
      if (top > before && before > 0 && location.hash.length > 1) {
        const target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
        const at = target?.getBoundingClientRect().top;
        if (target && at !== undefined && at >= 0 && at < top) target.scrollIntoView({ block: "start" });
      }
    };
    const later = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(later) : null;
    for (const el of document.querySelectorAll("header.top, nav.tabs")) ro?.observe(el);
    const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(later) : null;
    mo?.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", later);
    return () => { ro?.disconnect(); mo?.disconnect(); window.removeEventListener("resize", later); if (frame) cancelAnimationFrame(frame); };
  }, []);
  return null;
}
