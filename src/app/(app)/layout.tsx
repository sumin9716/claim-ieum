import Link from "next/link";
import { ActionButton, FontSize } from "@/components/Actions";
import { Tabs } from "@/components/cases/Tabs";
import { unreadCount } from "@/lib/core";
import { requireCtx } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireCtx();
  const unread = unreadCount(ctx.me.id);
  const seniorView = ctx.subject.role === "senior";
  return (
    <>
      <a className="skip" href="#main">본문으로 건너뛰기</a>
      <header className="top">
        <div className="row between">
          <Link href={seniorView ? "/home" : "/family"} className="brand small" aria-label="청구이음 (모의) 첫 화면으로">
            청구이음 <span className="mock-tag">모의</span>
          </Link>
          <div className="row">
            <FontSize />
            <Link href="/alerts" className="btn ghost small" aria-label={unread > 0 ? `알림, 안 읽은 것 ${unread}건` : "알림"}>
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
      <main className="pad" id="main">{children}</main>
      <Tabs seniorView={seniorView} />
    </>
  );
}
