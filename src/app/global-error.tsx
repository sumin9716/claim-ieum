"use client"; // 오류 화면은 클라이언트 컴포넌트여야 한다 (Next 의 오류 경계)

import { useEffect } from "react";

/**
 * 맨 바깥 틀(layout)까지 그리지 못한 오류의 한국어 화면 (6차 A16 · ENG-11).
 * 이 화면은 앱의 틀과 글꼴·색(globals.css)을 쓰지 못한다(Next 가 따로 그린다) — 그래서 모양을 이 안에 적는다.
 */
const S = {
  body: { margin: 0, background: "#f4f1ea", color: "#1c1b19", fontFamily: "system-ui, -apple-system, 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif", fontSize: "19px", lineHeight: 1.6 },
  main: { maxWidth: 480, margin: "0 auto", padding: "16px" },
  mock: { background: "#2b2a27", color: "#fff", fontSize: "0.85rem", padding: "6px 10px", borderRadius: 8, textAlign: "center" as const },
  card: { background: "#fff", border: "1px solid #d9d4c8", borderRadius: 16, padding: 16, margin: "12px 0" },
  btn: { display: "block", width: "100%", minHeight: 56, borderRadius: 14, fontSize: "1.1rem", fontWeight: 700, margin: "8px 0", textAlign: "center" as const, textDecoration: "none", boxSizing: "border-box" as const, padding: "14px 12px" },
};

export default function GlobalError({ error, retry, reset }: { error: unknown; retry?: () => void; reset?: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = error && typeof error === "object" && "digest" in error ? String((error as { digest?: unknown }).digest ?? "") : "";
  const again = retry ?? reset;
  return (
    <html lang="ko">
      <body style={S.body}>
        <title>잠시 문제가 생겼어요 — 청구이음 (모의)</title>
        <main style={S.main} id="main">
          <p style={S.mock}>시연용 모의 화면</p>
          <h1>잠시 문제가 생겼어요</h1>
          <div style={S.card} role="alert">
            <p>화면을 보여 드리다가 문제가 생겼어요. 이미 보낸 청구와 올린 서류는 그대로 있어요.</p>
            <p>조금 뒤에 다시 해 보시고, 그래도 안 되면 처음 화면으로 돌아가 주세요.</p>
            {again && (
              <button type="button" style={{ ...S.btn, background: "#0b5c4d", color: "#fff", border: 0 }} onClick={() => again()}>다시 해 보기</button>
            )}
            {/* 틀이 망가졌을 수 있어 화면 이동(Link) 대신 새로 불러오는 주소로 간다 */}
            <a style={{ ...S.btn, color: "#2b2a27", border: "1px solid #d9d4c8" }} href="/home">청구이음 첫 화면으로</a>
            <a style={{ ...S.btn, color: "#2b2a27", border: "1px solid #d9d4c8" }} href="/">입구(사람 고르기)로</a>
            {digest && <p style={{ fontSize: "0.9rem", color: "#5c584f" }}>문제 번호 {digest} — 도움을 청할 때 이 번호를 알려 주세요.</p>}
          </div>
        </main>
      </body>
    </html>
  );
}
