import Link from "next/link";
import { ActionButton, FontSize } from "@/components/Actions";
import { Tabs } from "@/components/cases/Tabs";
import { ChromeSize } from "@/components/ChromeSize";
import { unreadCount } from "@/lib/core";
import { requireCtx } from "@/lib/session";
import "./search/entry.css";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireCtx();
  const unread = unreadCount(ctx.me.id);
  const seniorView = ctx.subject.role === "senior";
  return (
    <>
      <a className="skip" href="#main">본문으로 건너뛰기</a>
      <header className="top">
        <div className="row between top-row">
          {/* (6차 A03 · S10) 접근 이름은 보이는 글로 시작한다 — aria-label 대신 화면 읽기용 덧말. 큰 글씨에서도 머리말은 한 줄 */}
          <Link href={seniorView ? "/home" : "/family"} className="brand small">
            청구이음 <span className="mock-tag">모의</span><span className="sr"> 첫 화면으로</span>
          </Link>
          <div className="row top-btns">
            <FontSize />
            {/* 찾아보기 입구 (STACK-SPEC §7) — 어르신 화면에서만, 폭 400px 이상에서만(search/entry.css — 좁으면 처음·받을 돈 화면의 링크 카드) */}
            {seniorView && (
              <Link href="/search" className="btn ghost small search-btn">
                <span aria-hidden>🔍</span><span className="sr">찾아보기</span>
              </Link>
            )}
            <Link href="/alerts" className="btn ghost small bell">
              <span aria-hidden>🔔</span>
              <span className="sr">{unread > 0 ? "알림, 안 읽은 것 " : "알림"}</span>
              {unread > 0 && <><b className="badge">{unread}</b><span className="sr">건</span></>}
            </Link>
          </div>
        </div>
        {ctx.delegation && (
          <div className="acting">
            <span><strong>{ctx.subject.name}</strong> 님 화면을 {ctx.delegation.relation}({ctx.me.name})로서 보고 있어요</span>
            <ActionButton path="/api/acting" data={{ seniorId: null }} goto="/family" className="btn small light">내 화면으로</ActionButton>
          </div>
        )}
      </header>
      <main className="pad" id="main">{children}</main>
      <Tabs seniorView={seniorView} />
      <ChromeSize />
    </>
  );
}
