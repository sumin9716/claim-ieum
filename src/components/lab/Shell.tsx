import Link from "next/link";
import type { ReactNode } from "react";

/**
 * 실험실 화면의 틀. 가상 기관 화면(병원·실손24·우체국보험)과 같은 머리띠 모양을 쓰되 색을 달리한다.
 * 인증이 없는 화면이라 머리띠에 '실험실 · 가상' 표시와 "가상 서류만 다룬다"는 말을 언제나 둔다.
 */
export function LabShell({ children }: { children: ReactNode }) {
  return (
    <div className="console lab">
      <header className="c-band">
        <div className="c-band-in">
          <div className="c-band-top">
            <Link href="/">‹ 청구이음 입구로</Link>
            <nav aria-label="가상 기관 화면">
              <Link href="/hospital">병원 자체 시스템</Link>
              <Link href="/silson24">실손24 중계</Link>
              <Link href="/insurer">우체국보험 접수</Link>
              <Link href="/lab" aria-current="page">OCR 실험실</Link>
            </nav>
          </div>
          <div className="c-title">
            <span className="c-virtual">실험실 · 가상</span>
            <strong>서류 읽기(OCR) 실험실</strong>
            <small>청구이음이 서류를 어떻게 읽고, 어디서 사람에게 넘기는지 눈으로 보는 곳</small>
          </div>
        </div>
        <div className="c-notice">
          <p>
            여기의 서류는 모두 이 프로젝트가 그린 가상 서식이고 인물·병원·금액은 지어낸 것입니다. 인증 없이 열리는 시연용 화면이며,
            올린 이미지는 읽은 뒤 저장하지 않습니다. 실제 진료 서류는 올리지 마세요.
          </p>
        </div>
      </header>
      <main className="c-main">{children}</main>
      <footer className="c-foot">시연용 가상 화면 · 글자 인식은 이 서버 안에서만 돌고 외부로 보내지 않습니다 · 청구이음(모의)</footer>
    </div>
  );
}
