import Link from "next/link";
import type { ReactNode } from "react";

/**
 * 가상 기관 화면의 틀. 세 시스템(병원 · 실손24 · 우체국보험)이 같은 머리띠 모양을 쓰되 색을 달리해
 * 청구이음(녹색)과도, 서로와도 다른 시스템임이 보이게 한다.
 * 인증이 없는 화면이라 머리띠에 '가상' 표시와 "실제 ○○와 연결되지 않습니다"를 언제나 둔다.
 */
const SYSTEMS = {
  hosp: {
    cls: "",
    href: "/hospital",
    nav: "병원 자체 시스템",
    title: "병원 자체 시스템",
    sub: "원무 창구 · 수납 · 서류 발급 · 환자용 앱",
    notice: "실제 병원·약국 전산과 연결되지 않습니다. 기관·환자·요양기관기호·금액은 모두 지어낸 것이며, 인증 없이 열리는 시연용 화면입니다.",
  },
  s24: {
    cls: " s24",
    href: "/silson24",
    nav: "실손24 중계",
    title: "실손24 중계",
    sub: "실손보험 청구 전산화 전송대행기관 대역",
    notice: "실제 실손24·보험개발원과 연결되지 않습니다. 실제 운영 주체와 무관한 시연용 가상 화면이며, 기관·전송 기록은 모두 지어낸 것입니다.",
  },
  ins: {
    cls: " ins",
    href: "/insurer",
    nav: "우체국보험 접수",
    title: "우체국보험 접수",
    sub: "보험금 청구 접수 · 서류 검토 · 지급 대역",
    notice: "실제 우체국보험·우체국금융개발원과 연결되지 않습니다. 접수번호·심사 단계는 지어낸 것이며, 심사는 시간 경과로 흉내 낸 시연용 가상 화면입니다.",
  },
} as const;

export type ConsoleSystem = keyof typeof SYSTEMS;

export function ConsoleShell({ system, children }: { system: ConsoleSystem; children: ReactNode }) {
  const s = SYSTEMS[system];
  return (
    <div className={`console${s.cls}`}>
      <header className="c-band">
        <div className="c-band-in">
          <div className="c-band-top">
            <Link href="/">‹ 청구이음 입구로</Link>
            <nav aria-label="가상 기관 화면">
              {(Object.keys(SYSTEMS) as ConsoleSystem[]).map((k) => (
                <Link key={k} href={SYSTEMS[k].href} aria-current={k === system ? "page" : undefined}>{SYSTEMS[k].nav}</Link>
              ))}
            </nav>
          </div>
          <div className="c-title">
            <span className="c-virtual">가상</span>
            <strong>{s.title}</strong>
            <small>{s.sub}</small>
          </div>
        </div>
        <div className="c-notice"><p>{s.notice}</p></div>
      </header>
      <main className="c-main">{children}</main>
      <footer className="c-foot">시연용 가상 화면 · 실제 기관의 로고·상표·직인을 쓰지 않습니다 · 청구이음(모의)</footer>
    </div>
  );
}

/** 화면 위쪽의 길잡이: [["병원 목록", "/hospital"], ["달구벌대학교병원"]] */
export function Crumbs({ items }: { items: [label: string, href?: string][] }) {
  return (
    <nav className="c-crumbs" aria-label="현재 위치">
      {items.map(([label, href], i) => (
        <span key={i}>
          {i > 0 && <span aria-hidden>› </span>}
          {href ? <Link href={href}>{label}</Link> : <span aria-current="page">{label}</span>}
        </span>
      ))}
    </nav>
  );
}
