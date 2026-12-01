"use client";

/** (6차 A06) 한 장 요약 인쇄 단추 — 브라우저의 인쇄 창을 연다 (PDF 로 저장할 수도 있다) */
export function PrintButton() {
  return (
    <button type="button" className="btn primary" onClick={() => window.print()}>
      <span aria-hidden>🖨 </span>인쇄하기
    </button>
  );
}
