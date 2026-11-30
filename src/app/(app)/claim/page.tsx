import Link from "next/link";
import { ClaimBuilder, type PickCase } from "@/components/flow/ClaimBuilder";
import { Box, NeedSenior } from "@/components/flow/Parts";
import { docNames, rangeText } from "@/components/flow/text";
import { casesOf, claimsOf, summaryFor, type CaseView } from "@/lib/claims";
import { policiesOf } from "@/lib/core";
import { requireCtx } from "@/lib/session";
import "../../flow.css";

/** 고를 수 없는 까닭을 한 줄로 */
function whyNot(v: CaseView): string {
  if (v.nextAction === "review") return "올린 서류에 확인할 곳이 있어요.";
  if (v.missing.length) return v.route === "s24" ? "병원이 보내 주지 않는 서류가 더 필요해요." : "서류를 사진으로 올려야 해요.";
  return v.explain;
}

/** 범위의 근거 (rules.RoughEstimate.basis — 건 계산이 그대로 넘긴다. 계약의 Estimate 에는 없는 덧정보라 모양만 본다) */
const basisOf = (v: CaseView) => {
  const b = (v.estimate as { basis?: { source: string; text: string } }).basis;
  return b ? { source: b.source, text: b.text } : undefined;
};

function toPick(v: CaseView): PickCase {
  // 담당자 확인으로 넘긴 영수증(held)도 함께 간다 — 보내기 화면(/claim/[id])·접수함과 같은 장수를 말하게 (R3-1, v3 5차 검토 D5-4)
  const uploaded = v.docs.filter((d) => (d.status === "ok" || d.held) && d.source !== "s24");
  return {
    id: v.id, hospitalName: v.hospitalName, date: v.date, endDate: v.endDate, kind: v.kind, route: v.route, paid: v.paid,
    low: v.estimate.low, high: v.estimate.high, exact: v.estimate.exact, daysLeft: v.daysLeft, urgent: v.urgent,
    selectable: v.nextAction === "send",
    why: v.nextAction === "send" ? null : whyNot(v),
    missing: [...new Set(v.missing.map((m) => m.label))],
    s24Docs: docNames(v.s24DocTypes),
    uploaded: uploaded.length,
    uploadedNames: docNames(uploaded.map((d) => d.docType)),
    offline: v.s24Now === "HOSPITAL_OFFLINE",
    mates: v.groupMates,
    // (v3 5차 K1) 이 건의 금액이 같은 날 짝 건과 '함께 보낼 때'의 금액이면, 짝 없이 이 건만 보낼 때의 금액 — 청구서는 담긴 건만으로 계산한다
    alone: v.aloneEstimate,
    // 어림의 까닭(서류를 읽기 전 / 같은 날 짝 건 / 고친 금액)과 범위의 근거 — 화면이 건 카드에는 짧게, 합계 아래에는 한 번 말한다
    // (v3 2차 검토 R2-11 · R2-13, 4차 R4-6 · R4-9)
    rough: {
      exact: v.estimate.exact, roughReason: v.estimate.roughReason,
      waitingFor: v.estimate.waitingFor?.map((m) => ({ caseId: m.caseId, hospitalName: m.hospitalName, date: m.date })),
      basis: basisOf(v),
    },
  };
}

export default async function ClaimPage({ searchParams }: { searchParams: Promise<{ cases?: string | string[] }> }) {
  const ctx = await requireCtx();
  if (ctx.subject.role !== "senior") return <NeedSenior title="청구서 준비" />;
  const subject = ctx.subject;
  const isOwner = !ctx.delegation;

  const raw = (await searchParams).cases;
  const want = String(Array.isArray(raw) ? raw.join(",") : raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);

  const summary = summaryFor(subject.id);
  const open = casesOf(subject.id).filter((v) => v.open).map(toPick);
  const drafts = claimsOf(subject.id).filter((c) => c.waitingForOwner);
  const policy = policiesOf(subject.id).find((p) => p.status === "active") ?? policiesOf(subject.id)[0];

  if (!open.length) {
    return (
      <>
        <h1>청구서 준비</h1>
        {drafts.length > 0 && <DraftNotice drafts={drafts} isOwner={isOwner} ownerName={subject.name} />}
        {summary?.linked ? (
          <Box kind="good" title="지금은 새로 청구할 진료가 없어요">
            <p>병원에 다녀오신 뒤 처음 화면에서 ‘찾기’를 다시 누르면 새 진료를 찾아 드려요.</p>
          </Box>
        ) : (
          <Box kind="info" title="먼저 받을 돈을 찾아야 해요">
            <p>카드 결제내역과 병원 진료내역에서 아직 청구하지 않은 진료를 찾아 드려요. 처음 화면에서 ‘찾기’를 눌러 주세요.</p>
          </Box>
        )}
        <div className="f-actions">
          <Link className="btn primary" href="/home">처음 화면으로 가기</Link>
          <Link className="btn ghost" href="/claims">청구 내역 보기</Link>
        </div>
      </>
    );
  }

  const ready = open.filter((c) => c.selectable).map((c) => c.id);
  // 주소에 건이 적혀 있으면 그 건만, 없으면 바로 보낼 수 있는 건을 모두 미리 골라 둔다 (빼는 것이 고르는 것보다 쉽다).
  // 화면이 고른 것을 주소에 적어 두므로(?cases=), 다 빼서 비어 있는 것도 그대로 따른다 — '뒤로' 와서 다 골라져 있지 않게
  const preselected = raw !== undefined ? want : ready;

  return (
    <>
      {drafts.length > 0 && <DraftNotice drafts={drafts} isOwner={isOwner} ownerName={subject.name} />}
      <ClaimBuilder
        cases={open}
        preselected={preselected}
        owner={{ name: subject.name, account: subject.account, product: policy?.product ?? null }}
        viewer={{ isOwner, canDraft: ctx.canDraft, name: ctx.me.name, relation: ctx.delegation?.relation ?? null }}
      />
    </>
  );
}

function DraftNotice({ drafts, isOwner, ownerName }: { drafts: { id: string; cases: { hospitalName: string }[]; estLow: number; estHigh: number }[]; isOwner: boolean; ownerName: string }) {
  const d = drafts[0];
  return (
    <Box kind="warn" icon="📄" title={isOwner ? "보내기를 기다리는 청구서가 있어요" : `${ownerName} 님의 보내기를 기다리는 청구서가 있어요`}>
      <p>{d.cases.length}건 · {rangeText(d.estLow, d.estHigh)}{drafts.length > 1 ? ` 외 ${drafts.length - 1}개` : ""}</p>
      <p><Link className="f-link" href={`/claim/${d.id}`}>{isOwner ? "확인하고 보내기" : "준비한 내용 보기"}</Link></p>
    </Box>
  );
}
