import Link from "next/link";
import { ActionButton } from "@/components/Actions";
import { notificationsFor } from "@/lib/service";
import { requireCtx } from "@/lib/session";

export default async function Alerts() {
  const ctx = await requireCtx();
  const items = notificationsFor(ctx.me.id);
  return (
    <>
      <div className="row between">
        <h1>알림</h1>
        {items.some((n) => !n.read) && <ActionButton path="/api/notifications" className="btn ghost small">모두 읽음</ActionButton>}
      </div>
      {items.length === 0 && <div className="card center"><p>새 알림이 없어요.</p></div>}
      <ul className="list">
        {items.map((n) => (
          <li key={n.id}>
            <Link href={n.href} className={`card linkcard ${n.read ? "" : "unread"}`}>
              <strong>{n.title}</strong>
              <p>{n.body}</p>
              <p className="muted">{new Date(n.createdAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}</p>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
