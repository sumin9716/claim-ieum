"use client"; // 오류 화면은 클라이언트 컴포넌트여야 한다 (Next 의 오류 경계)

import Link from "next/link";
import { useEffect } from "react";

/**
 * 화면을 그리다 생긴 오류의 한국어 화면 (6차 A16 · ENG-11). Next 의 기본 화면은 영어 한 줄뿐이었다.
 * 어르신이 읽을 말로: 무슨 일인지, 이미 한 일은 어떻게 되는지, 어디로 가면 되는지. 오류의 속 내용(서버 메시지)은 보여 주지 않고
 * 서버 로그와 맞춰 볼 문제 번호(digest)만 작게 적는다.
 */
export default function ErrorPage({ error, retry, reset }: { error: unknown; retry?: () => void; reset?: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = error && typeof error === "object" && "digest" in error ? String((error as { digest?: unknown }).digest ?? "") : "";
  const again = retry ?? reset;
  return (
    <main className="pad" id="main">
      <p className="mock">시연용 모의 화면</p>
      <h1>잠시 문제가 생겼어요</h1>
      <div className="card" role="alert">
        <p>화면을 보여 드리다가 문제가 생겼어요. 이미 보낸 청구와 올린 서류는 그대로 있어요.</p>
        <p>조금 뒤에 다시 해 보시고, 그래도 안 되면 처음 화면으로 돌아가 주세요.</p>
        {again && (
          <p>
            <button type="button" className="btn primary" onClick={() => again()}>다시 해 보기</button>
          </p>
        )}
        <p><Link className="btn ghost" href="/home">청구이음 첫 화면으로</Link></p>
        <p><Link className="btn ghost" href="/">입구(사람 고르기)로</Link></p>
        {digest && <p className="f-sub">문제 번호 {digest} — 도움을 청할 때 이 번호를 알려 주세요.</p>}
      </div>
    </main>
  );
}
