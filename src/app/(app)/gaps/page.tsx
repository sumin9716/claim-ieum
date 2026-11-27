import Link from "next/link";
import { ActionButton } from "@/components/Actions";
import { daysLeftText, koDate, won } from "@/lib/format";
import { PLANS, type SkipReason } from "@/lib/rules";
import { detect } from "@/lib/service";
import { requireCtx } from "@/lib/session";

const WHY: Record<SkipReason, string> = {
  claimed: "이미 청구했어요",
  expired: "청구 기한(3년)이 지났어요",
  no_policy: "보험 가입 전 진료예요",
  below_deductible: "본인이 내는 몫보다 적어 받을 돈이 없어요",
};

export default async function Gaps() {
  const ctx = await requireCtx();
  const s = ctx.subject;
  if (!s.linked) {
    return (
      <>
        <h1>받을 돈</h1>
        <div className="card stack">
          <p>먼저 병원 진료내역을 불러와야 해요.</p>
          <ActionButton path="/api/sync" busyText="영수증을 읽고 있어요… (10초쯤 걸려요)">진료내역 불러오기</ActionButton>
        </div>
      </>
    );
  }
  const d = detect(s.id);
  const allIds = d.gaps.map((g) => g.treatment.id).join(",");
  return (
    <>
      <h1>받을 돈</h1>
      {d.gaps.length === 0 ? (
        <div className="card center"><p className="big ok">✓ 놓친 보험금이 없어요</p></div>
      ) : (
        <>
          <p className="lead">{d.gaps.length}건 · 모두 받으면 <strong className="money">약 {won(d.total)}</strong></p>
          {ctx.canClaim ? (
            d.gaps.length > 1 && <Link className="btn primary" href={`/claim?ids=${allIds}`}>한 번에 모두 청구하기</Link>
          ) : (
            <p className="notice">내역 확인만 허락받은 상태예요. 청구는 {s.name} 님 본인이 하거나, 대리청구 허락을 받아야 해요.</p>
          )}
          <ul className="list">
            {d.gaps.map((g) => (
              <li key={g.treatment.id} className={`card ${g.urgent ? "urgent" : ""}`}>
                <div className="row between">
                  <strong>{g.treatment.hospital}</strong>
                  <span className={g.urgent ? "tag red" : "tag"}>{g.urgent ? "⏰ " : ""}{daysLeftText(g.daysLeft)}</span>
                </div>
                <p className="muted">{koDate(g.treatment.date)} · {g.treatment.diagnosis}</p>
                <div className="row between">
                  <span>병원에 낸 돈 {won(g.estimate.paidByPatient)}</span>
                  <strong className="money">약 {won(g.estimate.amount)}</strong>
                </div>
                <details>
                  <summary>왜 이 금액인가요?</summary>
                  <p className="muted">
                    {g.policy.product} · {PLANS[g.policy.gen].label}<br />
                    급여 본인부담 {won(g.treatment.covered)} + 비급여 {won(g.treatment.noncovered)} = {won(g.estimate.paidByPatient)}<br />
                    여기서 본인이 내는 몫 {won(g.estimate.selfPay)}을 빼면 약 {won(g.estimate.amount)}이에요.<br />
                    {koDate(g.deadline)}까지 청구할 수 있어요. {g.treatment.linked ? "서류는 병원이 실손24로 보내 줬어요." : "올려 주신 영수증 사진으로 청구해요."}<br />
                    <a href={`/api/documents/${g.treatment.docId}`} target="_blank" rel="noreferrer">영수증 보기</a> · AI가 읽은 정확도 {g.treatment.confidence}%
                  </p>
                </details>
                {ctx.canClaim && <Link className="btn secondary" href={`/claim?ids=${g.treatment.id}`}>청구하기</Link>}
              </li>
            ))}
          </ul>
        </>
      )}
      {d.skipped.length > 0 && (
        <details className="card">
          <summary>청구 대상이 아닌 진료 {d.skipped.length}건</summary>
          <ul className="plain">
            {d.skipped.map(({ treatment: t, reason }) => (
              <li key={t.id}>{koDate(t.date)} {t.hospital} — <span className="muted">{WHY[reason]}</span></li>
            ))}
          </ul>
        </details>
      )}
      {ctx.canClaim && <Link href="/upload" className="card linkcard">📷 목록에 없는 병원이 있나요? 영수증 사진 올리기 ›</Link>}
      <p className="muted">예상 금액은 세대별 실손보험 구조를 단순화한 모의 산식으로 계산했습니다. 실제 지급액은 약관과 심사 결과에 따라 달라집니다.</p>
    </>
  );
}
