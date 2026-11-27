import Link from "next/link";
import { ClaimWizard } from "@/components/ClaimWizard";
import { detect } from "@/lib/service";
import { requireCtx } from "@/lib/session";

export default async function ClaimPage({ searchParams }: { searchParams: Promise<{ ids?: string }> }) {
  const ctx = await requireCtx();
  const ids = new Set(((await searchParams).ids ?? "").split(",").filter(Boolean));
  const items = detect(ctx.subject.id)
    .gaps.filter((g) => ids.has(g.treatment.id))
    .map((g) => ({
      id: g.treatment.id, hospital: g.treatment.hospital, date: g.treatment.date, diagnosis: g.treatment.diagnosis,
      paid: g.estimate.paidByPatient, amount: g.estimate.amount, daysLeft: g.daysLeft, linked: Boolean(g.treatment.linked), docId: g.treatment.docId, confidence: g.treatment.confidence,
    }));
  if (!ctx.canClaim || items.length === 0) {
    return (
      <>
        <h1>청구하기</h1>
        <div className="card stack">
          <p>{ctx.canClaim ? "청구할 수 있는 진료가 없어요. 이미 청구하셨을 수 있어요." : "내역 확인만 허락받은 상태라 대신 청구할 수 없어요."}</p>
          <Link className="btn primary" href="/gaps">받을 돈으로 돌아가기</Link>
        </div>
      </>
    );
  }
  return (
    <ClaimWizard
      items={items}
      subjectName={ctx.subject.name}
      account={ctx.subject.account}
      helperName={ctx.delegation ? ctx.me.name : null}
    />
  );
}
