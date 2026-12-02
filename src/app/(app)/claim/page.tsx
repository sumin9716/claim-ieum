import Link from "next/link";
import { FreshOnBack } from "@/components/Actions";
import { ClaimBuilder, type PickCase } from "@/components/flow/ClaimBuilder";
import { Box, NeedSenior } from "@/components/flow/Parts";
import { docNames, rangeText } from "@/components/flow/text";
import { koDate } from "@/lib/format";
import { canSendNow, suspectOf } from "@/components/cases/text";
import { casesOf, claimsOf, summaryFor, type CaseView } from "@/lib/claims";
import { policiesOf } from "@/lib/core";
import { requireCtx } from "@/lib/session";
import "../../flow.css";

/** 고를 수 없는 까닭을 한 줄로 */
function whyNot(v: CaseView): string {
  // (6차) 혼자 보내면 0원인데 같은 날 짝 건을 지금 함께 담을 수 없다 — 본체가 준 까닭 그대로
  if (v.waitMate) return v.waitMate;
  // (6차 검증 ADV-02) 중복 의심 건 — 진료 화면의 '확인해 주세요'를 거쳐 따로 청구한다
  if (suspectOf(v)) return "같은 진료로 보이는 건이 하나 더 있어 받을 돈으로 세지 않았어요. 진료 화면에서 먼저 확인해 주세요.";
  if (v.mayNotPay && v.nextAction === "need_docs") return `받지 못할 수도 있는 진료예요. ${v.mayNotPay.askFirst ?? v.mayNotPay.why}`;
  if (v.nextAction === "review") return "올린 서류에 확인할 곳이 있어요.";
  if (v.missing.length) return v.route === "s24" ? "병원이 보내 주지 않는 서류가 더 필요해요." : "서류를 사진으로 올려야 해요.";
  return v.explain;
}

/** 범위의 근거 (rules.RoughEstimate.basis — 건 계산이 그대로 넘긴다. 계약의 Estimate 에는 없는 덧정보라 모양만 본다) */
const basisOf = (v: CaseView) => {
  const b = (v.estimate as { basis?: { source: string; text: string } }).basis;
  return b ? { source: b.source, text: b.text } : undefined;
};

/**
 * asked: 주소(?cases=)에 이 건만 적어 왔다 — 진료 화면의 '확인했어요 — 이 건만 따로 청구서 준비하기'를 거친 중복 의심 건은 고를 수 있다 (6차 검증 ADV-02).
 * 그래도 짝과 함께 고르면 본체(draftClaim)가 의심 건을 빼고 담는다
 */
function toPick(v: CaseView, inDraft: string | null = null, asked = false): PickCase {
  const selectable = canSendNow(v) || (asked && suspectOf(v) && v.nextAction === "send" && !v.waitMate);
  // 담당자 확인으로 넘긴 영수증(held)도 함께 간다 — 보내기 화면(/claim/[id])·접수함과 같은 장수를 말하게 (R3-1, v3 5차 검토 D5-4)
  const uploaded = v.docs.filter((d) => (d.status === "ok" || d.held) && d.source !== "s24");
  return {
    id: v.id, hospitalName: v.hospitalName, date: v.date, endDate: v.endDate, kind: v.kind, route: v.route, paid: v.paid,
    low: v.estimate.low, high: v.estimate.high, exact: v.estimate.exact, daysLeft: v.daysLeft, urgent: v.urgent,
    // 바로 보낼 수 있는 건만 고를 수 있다 — 같은 날 짝 건을 기다리는 건(waitMate)은 혼자 담으면 0원이라 빼고 까닭을 보인다 (6차)
    selectable,
    why: selectable ? null : whyNot(v),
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
    inDraft,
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
  const all = casesOf(subject.id);
  const claims = claimsOf(subject.id);
  const drafts = claims.filter((c) => c.waitingForOwner);
  // (6차 A12) 주소에 적힌(= 이 화면에서 골랐던) 진료가 이미 작성 중 청구서에 들어 있으면 다시 고를 수 있게 둔다 — '뒤로' 와서 하나를 빼고
  // '다음'을 누르면 본체(draftClaim)가 새로 만들지 않고 그 청구서를 고친다(409 없이). 보내는 중인 청구서의 건은 두지 않는다
  // (FIX-2 · 재검증 REV-N2) 지금 보는 사람(ctx.me)이 만든 청구서만 — 다른 사람이 만든 청구서는 본체가 409 로 고치지 않으므로(ADV-04)
  // 여기서 '준비해 둔 청구서에 있어요'로 다시 고르게 두면 2단계가 '고쳐요'라고 한 뒤 거절한다. 그 청구서는 아래 안내(DraftNotice)로 보인다
  const editable = new Map(drafts.filter((c) => !c.sending && c.draftedBy === ctx.me.id).map((c) => [c.id, c]));
  const inDraft = ctx.canDraft
    ? all.filter((v) => !v.open && v.stage === "drafted" && v.claimId && editable.has(v.claimId) && want.includes(v.id) && v.nextAction === "send")
    : [];
  const open = [...all.filter((v) => v.open).map((v) => toPick(v, null, want.length === 1 && want[0] === v.id)), ...inDraft.map((v) => toPick(v, v.claimId))];
  // (6차 A12) 주소에 적힌 진료가 이미 보낸 청구에 있으면 — 보낸 뒤 '뒤로' 왔다 — 낡은 '보낼 수 있어요' 대신 '이미 보냈어요 — 진행 보기'
  const sentIds = [...new Set(all.filter((v) => want.includes(v.id) && v.stage === "claimed" && v.claimId).map((v) => v.claimId!))];
  const sent = sentIds.map((id) => claims.find((c) => c.id === id)).filter((c): c is NonNullable<typeof c> => !!c);
  const sentNotice = sent.length > 0 && <SentNotice sent={sent} />;
  const policy = policiesOf(subject.id).find((p) => p.status === "active") ?? policiesOf(subject.id)[0];

  if (!open.length) {
    return (
      <>
        <FreshOnBack renderId={crypto.randomUUID()} />
        <h1>청구서 준비</h1>
        {sentNotice}
        {drafts.length > 0 && <DraftNotice drafts={drafts} isOwner={isOwner} ownerName={subject.name} meId={ctx.me.id} />}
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

  // 이 화면에서 다시 고를 수 있게 둔 청구서는 '기다리는 청구서' 안내에서 뺀다 (같은 청구서를 두 번 말하지 않게)
  const waitingOthers = drafts.filter((d) => !inDraft.some((v) => v.claimId === d.id));
  return (
    <>
      <FreshOnBack renderId={crypto.randomUUID()} />
      {sentNotice}
      {waitingOthers.length > 0 && <DraftNotice drafts={waitingOthers} isOwner={isOwner} ownerName={subject.name} meId={ctx.me.id} />}
      <ClaimBuilder
        cases={open}
        preselected={preselected}
        owner={{ name: subject.name, account: subject.account, product: policy?.product ?? null }}
        viewer={{ isOwner, canDraft: ctx.canDraft, name: ctx.me.name, relation: ctx.delegation?.relation ?? null }}
      />
    </>
  );
}

const ORDINAL = ["첫 번째", "두 번째", "세 번째", "네 번째", "다섯 번째"];

function DraftNotice({ drafts, isOwner, ownerName, meId }: {
  drafts: { id: string; cases: { date: string }[]; estLow: number; estHigh: number; draftedBy: string; draftedByName: string }[];
  isOwner: boolean; ownerName: string; meId: string;
}) {
  const title = isOwner ? "보내기를 기다리는 청구서가 있어요" : `${ownerName} 님의 보내기를 기다리는 청구서가 있어요`;
  const action = isOwner ? "확인하고 보내기" : "준비한 내용 보기";
  // (FIX-2 · 재검증 REV-N2) 다른 사람이 준비한 청구서면 누가 준비했는지 말한다 — 그 진료는 이 화면에서 다시 고를 수 없고, 그 청구서를 열어 고치거나 보낸다
  if (drafts.length === 1) {
    const d = drafts[0];
    return (
      <Box kind="warn" icon="📄" title={title}>
        {d.draftedBy !== meId && <p>{d.draftedByName} 님이 준비한 청구서예요. 그 청구서에 담긴 진료는 여기서 다시 고를 수 없어요.</p>}
        <p>{d.cases.length}건 · {rangeText(d.estLow, d.estHigh)}</p>
        <p><Link className="f-link" href={`/claim/${d.id}`}>{action}</Link></p>
      </Box>
    );
  }
  // (FIX-3 · 재검증2 REV2-N5) 작성 중 청구서가 둘 이상이면 청구서마다 준비한 사람·건수·링크를 적는다 — 전에는 첫 청구서(drafts[0])만 말하고
  // '외 1개'로 줄여, 가족이 준비한 청구서가 뒤에 있으면 누가 준비했는지도, 그 청구서로 가는 길도 보이지 않았다.
  // 병원 이름은 적지 않는다(사람이 고친 이름이 꼬리표 없이 옮겨 가지 않게) — 첫 진료 날짜로 가린다
  const byOther = drafts.some((d) => d.draftedBy !== meId);
  return (
    <Box kind="warn" icon="📄" title={title}>
      <p>작성 중인 청구서가 {drafts.length}개 있어요.</p>
      {drafts.map((d, i) => {
        const nth = ORDINAL[i] ?? `${i + 1}번째`;
        const first = d.cases[0]?.date;
        return (
          <p key={d.id}>
            {d.draftedBy !== meId ? `${d.draftedByName} 님이 준비한 청구서예요. ` : "직접 준비한 청구서예요. "}
            {first ? `${koDate(first)}${d.cases.length > 1 ? ` 진료 등 ${d.cases.length}건` : " 진료 1건"}` : `${d.cases.length}건`} · {rangeText(d.estLow, d.estHigh)}
            <br />
            <Link className="f-link" href={`/claim/${d.id}`}>{nth} 청구서 {action}</Link>
          </p>
        );
      })}
      {byOther && <p className="f-sub">다른 사람이 준비한 청구서에 담긴 진료는 여기서 다시 고를 수 없어요.</p>}
    </Box>
  );
}

/** (6차 A12) 보낸 뒤 '뒤로' 왔을 때 — 고른 진료는 이미 보냈다 */
function SentNotice({ sent }: { sent: { id: string; cases: { hospitalName: string }[]; statusLabel: string }[] }) {
  return (
    <Box kind="good" icon="✓" role="status" title="이미 보냈어요">
      {sent.map((c) => (
        <p key={c.id}>
          {c.cases[0]?.hospitalName ?? "청구"}{c.cases.length > 1 ? ` 등 ${c.cases.length}건` : ""} — 지금 {c.statusLabel}{" "}
          <Link className="f-link" href={`/claims/${c.id}`}>진행 보기</Link>
        </p>
      ))}
      <p className="f-sub">보낸 진료는 다시 고를 수 없어요. 아래에는 아직 보내지 않은 진료만 있어요.</p>
    </Box>
  );
}
