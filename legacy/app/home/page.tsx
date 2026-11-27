import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionButton } from "@/components/Actions";
import { Speak } from "@/components/Speak";
import { daysLeftText, koDate, won } from "@/lib/format";
import { claimsOf, detect, policiesOf, unreadableDocs } from "@/lib/service";
import { requireCtx } from "@/lib/session";

export default async function Home() {
  const ctx = await requireCtx();
  const s = ctx.subject;
  if (s.role !== "senior") redirect("/family");
  const policy = policiesOf(s.id)[0];

  if (!s.linked) {
    const say = `${s.name} 님, 안녕하세요. 병원에 다녀오신 기록을 불러와서 못 받은 보험금이 있는지 찾아 드릴게요. 아래 큰 단추를 눌러 주세요.`;
    return (
      <>
        <h1>{s.name} 님, 안녕하세요</h1>
        <div className="card stack">
          <p className="big">병원 다녀오신 기록을 불러와서<br /><strong>못 받은 보험금</strong>이 있는지 찾아 드릴게요.</p>
          <Speak text={say} />
          <p className="muted">실손24(모의)가 다니신 병원에서 진료비 영수증을 받아 오면, AI가 영수증을 읽어 정리합니다. 단추를 누르면 진료 정보 조회에 동의하는 것으로 봅니다.</p>
          <ActionButton path="/api/sync" busyText="영수증을 읽고 있어요… (10초쯤 걸려요)">진료내역 불러오기</ActionButton>
        </div>
        {policy && <p className="muted">가입 보험: {policy.product} ({policy.startDate.slice(0, 4)}년 가입)</p>}
      </>
    );
  }

  const d = detect(s.id);
  const unreadable = unreadableDocs(s.id);
  const inProgress = claimsOf(s.id).filter((c) => c.status !== "paid");
  const first = d.gaps[0];
  const say = d.gaps.length
    ? `${s.name} 님이 아직 받지 못한 보험금이 ${d.gaps.length}건 있습니다. 모두 받으면 약 ${won(d.total)}입니다.` +
      (d.urgentCount ? ` 그중 ${d.urgentCount}건은 청구 기한이 얼마 남지 않았습니다.` : "")
    : `${s.name} 님, 지금은 받지 못한 보험금이 없습니다.`;

  return (
    <>
      <div className="row between">
        <h1>{s.name} 님</h1>
        <Speak text={say} />
      </div>

      {d.gaps.length > 0 ? (
        <div className="card hero">
          <p>아직 받지 못한 보험금</p>
          <p className="amount">약 {won(d.total)}</p>
          <p>{d.gaps.length}건을 찾았어요</p>
          <Link className="btn light" href="/gaps">받을 돈 보러 가기</Link>
        </div>
      ) : (
        <div className="card center">
          <p className="big ok">✓ 놓친 보험금이 없어요</p>
          <p className="muted">병원에 다녀오시면 다시 살펴볼게요.</p>
        </div>
      )}

      {first?.urgent && (
        <div className="card urgent">
          <strong>⏰ 서둘러야 해요 — {daysLeftText(first.daysLeft)}</strong>
          <p>{first.treatment.hospital} ({koDate(first.treatment.date)})<br />약 {won(first.estimate.amount)} · {koDate(first.deadline)}까지</p>
          {ctx.canClaim && <Link className="btn primary" href={`/claim?ids=${first.treatment.id}`}>이것부터 청구하기</Link>}
        </div>
      )}

      {unreadable > 0 && (
        <p className="notice">⚠ 병원에서 온 서류 {unreadable}장은 AI가 읽지 못해 빠져 있어요. 놓친 보험금이 있을 수 있으니 우체국 창구에서 확인해 주세요.</p>
      )}
      {inProgress.length > 0 && (
        <Link href="/claims" className="card linkcard">📄 청구 {inProgress.length}건이 진행 중이에요 ›</Link>
      )}
      {ctx.canClaim && <Link href="/upload" className="card linkcard">📷 실손24에 연결 안 된 병원은 영수증 사진을 올려 주세요 ›</Link>}
      <Link href="/assistant" className="card linkcard">💬 궁금한 것은 도우미 이음이에게 물어보세요 ›</Link>

      <div className="stack">
        <ActionButton path="/api/sync" className="btn secondary" busyText="영수증을 읽고 있어요…">진료내역 다시 불러오기</ActionButton>
        <p className="muted">마지막으로 불러온 때: {s.lastSyncAt ? new Date(s.lastSyncAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : "-"}</p>
      </div>
    </>
  );
}
