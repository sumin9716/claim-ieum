import Link from "next/link";
import { ActionButton, FontSize } from "@/components/Actions";
import { unreadCount } from "@/lib/service";
import { requireCtx } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireCtx();
  const unread = unreadCount(ctx.me.id);
  const seniorView = ctx.subject.role === "senior";
  return (
    <>
      <header className="top">
        <div className="row between">
          <Link href={seniorView ? "/home" : "/family"} className="brand small">청구이음 <span className="mock-tag">모의</span></Link>
          <div className="row">
            <FontSize />
            <Link href="/alerts" className="btn ghost small" aria-label={`알림 ${unread}건`}>
              <span aria-hidden>🔔</span>{unread > 0 && <b className="badge">{unread}</b>}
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
      <main className="pad">{children}</main>
      <nav className="tabs" aria-label="주 메뉴">
        {seniorView && <Link href="/home"><span aria-hidden>🏠</span>처음</Link>}
        {seniorView && <Link href="/gaps"><span aria-hidden>💰</span>받을 돈</Link>}
        {seniorView && <Link href="/claims"><span aria-hidden>📄</span>청구 내역</Link>}
        <Link href="/family"><span aria-hidden>👪</span>가족</Link>
        {seniorView && <Link href="/assistant"><span aria-hidden>💬</span>도우미</Link>}
        <ActionButton path="/api/session" method="DELETE" goto="/" className="tab-btn"><span aria-hidden>🚪</span>나가기</ActionButton>
      </nav>
    </>
  );
}
