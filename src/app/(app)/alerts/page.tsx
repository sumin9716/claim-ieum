import { ActionButton } from "@/components/Actions";
import { AlertLink } from "@/components/flow/AlertLink";
import { Box } from "@/components/flow/Parts";
import { NoScamCard } from "@/components/Safety";
import { isSubjectPath, koDateTime } from "@/components/flow/text";
import { notificationsFor } from "@/lib/core";
import { requireCtx } from "@/lib/session";
import "../../flow.css";

/** 알림 종류마다 그림 글자와 '어디로 가는지' */
const KIND: Record<string, { icon: string; go: string }> = {
  gap: { icon: "💰", go: "받을 돈 보기" },
  claim: { icon: "📄", go: "청구 내역 보기" },
  ocr: { icon: "🔎", go: "청구 내역 보기" },
  paid: { icon: "✅", go: "청구 내역 보기" },
  delegation: { icon: "👪", go: "가족 화면 보기" },
  doc: { icon: "📷", go: "서류 보기" },
  // (6차 A14r) 청구 기한 D-30·14·7 알림과, 준비해 둔 청구서를 3일 넘게 보내지 않았을 때의 재알림
  deadline: { icon: "⏰", go: "받을 돈 보기" },
  remind: { icon: "✉️", go: "청구서 보기" },
  // (6차 A10) 같은 진료가 두 번 잡혔을 수 있는 건 — 그 건 화면의 '확인해 주세요'로 간다
  anomaly: { icon: "🔎", go: "그 진료 확인하기" },
  // (6차 A18) 가족이 '다른 곳에서 청구했어요' 표시를 바꿨을 때
  case: { icon: "🏷️", go: "그 진료 보기" },
};
const GO: Record<string, string> = { "/gaps": "받을 돈 보기", "/claims": "청구 내역 보기", "/family": "가족 화면 보기" };
/** 건 하나(/gaps/{id})로 가는 알림은 종류의 말을 쓴다 — '/gaps' 의 '받을 돈 보기'로 뭉개지 않게 */
const goOf = (href: string, kind: string, fallback: string) => (/^\/gaps\/[^/]+/.test(href) && KIND[kind] ? KIND[kind].go : GO[href] ?? GO[`/${href.split("/")[1]}`] ?? fallback);

export default async function Alerts() {
  const ctx = await requireCtx();
  // 알림은 언제나 로그인한 본인(me)의 것 — 어르신 화면에 들어가 있어도 가족 자신의 알림을 본다
  const items = notificationsFor(ctx.me.id);
  const unread = items.filter((n) => !n.read).length;
  return (
    <>
      <div className="f-head">
        <h1>알림</h1>
        {unread > 0 && <ActionButton path="/api/notifications" className="btn ghost small">모두 읽음으로</ActionButton>}
      </div>
      {ctx.delegation && (
        <Box kind="info" title={`${ctx.me.name} 님 본인의 알림이에요`}>
          <p>지금은 {ctx.subject.name} 님 화면에 들어가 있지만, 여기 알림은 {ctx.me.name} 님에게 온 것이에요. {ctx.subject.name} 님의 알림은 그분 휴대전화에서 보여요.</p>
          <p className="f-sub">받을 돈·청구 내역으로 가는 알림은 내 화면으로 돌아간 뒤 열어요 — {ctx.subject.name} 님의 자료와 헷갈리지 않게.</p>
        </Box>
      )}
      {items.length === 0 ? (
        <Box kind="info" icon="🔕" title="아직 알림이 없어요">
          <p>받을 돈을 찾았을 때, 가족이 청구서를 준비했을 때, 보험금이 들어왔을 때 여기로 알려 드려요.</p>
        </Box>
      ) : (
        <p className="f-sub" role="status">{unread > 0 ? `읽지 않은 알림이 ${unread}건 있어요.` : "새 알림은 없어요."} 알림을 누르면 그 알림을 읽음으로 하고 관련 화면으로 가요.</p>
      )}
      {/* (6차 A18 · A14r 알림 문구 규칙) 청구이음 알림에는 링크·전화번호·계좌번호가 없다 — 그런 문자가 오면 청구이음이 아니다 */}
      <p className="f-sub"><span aria-hidden>🛡️ </span>청구이음 알림에는 링크·전화번호·계좌번호를 넣지 않아요. 문자로 온 링크는 누르지 마세요 — 아래 &lsquo;이런 연락을 하지 않아요&rsquo;를 보세요.</p>
      <ul className="list">
        {items.map((n) => {
          const k = KIND[n.kind] ?? { icon: "🔔", go: "보러 가기" };
          // 가족이 어르신 화면에 들어가 있을 때 '/claims' 는 어르신의 청구 내역이 된다 — 가는 곳을 글로 밝힌다
          const go = goOf(n.href, n.kind, k.go);
          const leave = !!ctx.delegation && isSubjectPath(n.href);
          return (
            <li key={n.id}>
              <AlertLink id={n.id} href={n.href} read={!!n.read} leaveActing={leave} className={`card f-alert ${n.read ? "" : "unread"}`}>
                <span className="ico" aria-hidden>{k.icon}</span>
                <div>
                  <p className="f-strong">{n.title}{!n.read && <span className="f-new">새 알림</span>}</p>
                  <p>{n.body}</p>
                  <p className="f-sub">{koDateTime(n.createdAt)} · <span className="f-link">{leave ? `내 화면으로 돌아가 ${go}` : go} →</span></p>
                </div>
              </AlertLink>
            </li>
          );
        })}
      </ul>
      <NoScamCard />
    </>
  );
}
