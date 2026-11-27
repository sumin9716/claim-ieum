import { AutoRefresh } from "@/components/Actions";
import { koDate, won } from "@/lib/format";
import { claimsOf } from "@/lib/service";
import { requireCtx } from "@/lib/session";

const STEPS = [["received", "접수"], ["reviewing", "심사 중"], ["paid", "지급 완료"]] as const;

export default async function Claims() {
  const ctx = await requireCtx();
  const claims = claimsOf(ctx.subject.id);
  const pending = claims.some((c) => c.status !== "paid");
  return (
    <>
      <h1>청구 내역</h1>
      {pending && <AutoRefresh seconds={5} />}
      {claims.length === 0 && <div className="card center"><p>아직 청구한 내역이 없어요.</p></div>}
      <ul className="list">
        {claims.map((c) => {
          const at = STEPS.findIndex(([k]) => k === c.status);
          return (
            <li key={c.id} className="card">
              <div className="row between">
                <strong>{c.hospital}</strong>
                <strong className="money">{c.status === "paid" ? "" : "약 "}{won(c.estAmount)}</strong>
              </div>
              <p className="muted">{koDate(c.date)} 진료 · {c.diagnosis}</p>
              <ol className="progress" aria-label={`진행 상태: ${STEPS[at][1]}`}>
                {STEPS.map(([k, label], i) => <li key={k} className={i <= at ? "done" : ""}>{label}</li>)}
              </ol>
              <p className="muted">
                접수번호 {c.receiptNo} · {koDate(c.submittedAt)} 청구
                {c.submittedBy !== c.userId && <> · <strong>{c.submittedByName}</strong> 님이 대신 청구</>}
                <br />받는 계좌 {c.account} · 서류 {c.docs}
              </p>
            </li>
          );
        })}
      </ul>
    </>
  );
}
