import Link from "next/link";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { ActionButton, AutoRefresh, DropQuery, FreshOnBack } from "@/components/Actions";
import { Speak } from "@/components/Speak";
import { CaseDocs } from "@/components/cases/CaseDocs";
import { CounterCard } from "@/components/cases/CounterCard";
import type { DemoType } from "@/components/cases/DemoBox";
import { Calc, Dday, RouteLine } from "@/components/cases/parts";
import {
  ASK_FIRST_LINE, DOC_WHERE, INPATIENT_DEADLINE, KIND_ICON, KIND_LABEL, SKIP_TITLE, counterRouteLine, daysLeftSay, ddayWords, deadlineBasis,
  estimateIs, estimateText, fixJosa, nextStepOf, periodText, routeInfo, EDITED_NAME_TAG, shownName, suspectOf,
} from "@/components/cases/text";
import { PAID_MISMATCH_REASONS, caseView, casesOf, claimView, demoDocTypes, docDetail, type CaseView, type DocDetail } from "@/lib/claims";
import { AppError, type Ctx } from "@/lib/core";
import { koDate, won } from "@/lib/format";
import { consolesEnabled } from "@/lib/limits/config";
import { requireCtx } from "@/lib/session";
import { DOC_LABEL, TRANSMITTABLE, type DocType } from "@/lib/types";
import type { DocRequirement } from "@/lib/rules";

const FOUND_BY: Record<string, string> = { card: "카드 결제내역", s24: "실손24 진료내역", upload: "올린 서류" };
const RISK_LABEL = { high: "놓치기 쉬운 건이에요", medium: "챙겨야 하는 건이에요", low: "급하지 않은 건이에요" } as const;
/** 시연 도우미에서 서류를 보여 주는 순서 */
const DEMO_ORDER: readonly DocType[] = ["receipt", "simple_receipt", "pharmacy_receipt", "detail", "prescription", "visit_cert", "admission_cert"];

/**
 * [시연 도우미용] 이 건의 가상 병원 기록에서 뗄 수 있는 서류 종류.
 * 본체의 demoDocTypes 가 시연 함수(demoPhoto·fetchFromHospitalApp)와 같은 기준으로 건을 병원 기록에 잇는다 —
 * 화면이 같은 기준을 따로 적어 두면 둘이 어긋날 수 있다. 단추를 보여 줄지 정하는 표시용이다.
 */
function demoTypesOf(ctx: Ctx, c: CaseView, have: ReadonlySet<DocType>): DemoType[] | null {
  const can = new Set(demoDocTypes(ctx, c.id));
  if (!can.size) return null;
  // 실손24 로 바로 보낼 수 있는 건은 병원이 보내지 않는 추가 서류(확인서)만 올리면 된다
  const onlyExtra = c.route === "s24" && !c.s24Now;
  const types = DEMO_ORDER.filter((t) => can.has(t) && !(onlyExtra && TRANSMITTABLE.includes(t)));
  if (!types.length) return null;
  return types.map((t) => {
    // 여러 서류 가운데 하나만 있으면 되는 요건(처방전 또는 통원확인서)은 첫째 것만 '필요'로 표시한다
    const first = c.missing.some((m) => m.anyOf[0] === t || (m.anyOf.includes(t) && !types.includes(m.anyOf[0])));
    const other = c.missing.find((m) => m.anyOf.includes(t) && m.anyOf[0] !== t);
    return {
      type: t, label: DOC_LABEL[t], have: have.has(t), needed: !have.has(t) && first,
      alt: !first && other ? `${DOC_LABEL[other.anyOf[0]]}이 없을 때 대신 낼 수 있어요` : null,
    };
  });
}

/** 보낸 청구가 이 건의 받은 서류 확인을 기다리면 그 서류 id 들 (R3-2) */
function waitingConfirm(ctx: Ctx, claimId: string, caseId: string): string[] {
  try {
    const w = claimView(ctx, claimId).waitingForReview;
    return w?.what === "confirm" ? w.confirmDocs.filter((d) => d.caseId === caseId).map((d) => d.docId) : [];
  } catch (e) {
    if (e instanceof AppError) return [];
    throw e;
  }
}

/**
 * 필요한 서류 한 줄의 상태: 있음 / 병원이 보냄 / 필요 / 먼저 물어봄.
 * (6차 A02) 받지 못할 수도 있는 건(mayNotPay)은 서류를 하나도 올리지 않은 동안 본체가 missing 을 비운다 — 'missing 에 없으면 있음(✓)'으로
 * 그리면 없는 서류에 ✓ 가 뜬다. 그런 건의 아직 없는 서류는 'ask'(병원에 먼저 물어본 뒤 받기)로 그린다.
 */
function needState(c: CaseView, r: DocRequirement, have: ReadonlySet<DocType>) {
  if (c.missing.some((m) => m.id === r.id)) return "need" as const;
  if (r.anyOf.some((t) => have.has(t))) return "have" as const;
  if (c.route === "s24" && !r.paperOnly) return r.anyOf.some((t) => c.s24DocTypes.includes(t)) ? "auto" as const : "soft" as const;
  if (c.mayNotPay) return "ask" as const;
  return "have" as const;
}

function Checklist({ c, have, aside }: { c: CaseView; have: ReadonlySet<DocType>; aside?: ReactNode }) {
  const rows = c.required.map((r) => ({ r, st: needState(c, r, have) }));
  return (
    <>
      <ul className="checklist">
        {rows.map(({ r, st }) => {
          const cls = st === "need" ? "need" : st === "have" ? "have" : "auto";
          return (
            <li key={r.id} className={cls}>
              <span className="mark" aria-hidden>{st === "need" ? "!" : st === "have" ? "✓" : st === "auto" ? "⚡" : "?"}</span>
              <div>
                <strong>{r.label}</strong>
                <br />
                <span className="state">
                  {st === "need" && "아직 없어요 — 올려야 해요"}
                  {st === "have" && "있어요"}
                  {st === "auto" && "보내실 때 병원이 직접 보내요"}
                  {st === "soft" && "병원이 보내는 서류에 없을 수 있어요"}
                  {st === "ask" && "아직 없어요 — 병원에 먼저 물어본 뒤 받아요"}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      {/* (6차 검증 P3) 서류마다의 까닭·받는 곳은 보조 글이라 한 번에 접어 둔다 — 첫 화면에는 서류 이름과 '있다/없다'만 */}
      <details className="doc-why">
        <summary>서류마다 왜 필요하고 어디서 받나요?</summary>
        <ul className="plain">
          {rows.map(({ r, st }) => (
            <li key={r.id}>
              <strong>{r.label}</strong> — {r.why}
              {(st === "need" || st === "ask") && <><br /><span><strong>어디서 받나요?</strong> {DOC_WHERE[r.anyOf[0]]}</span></>}
              {st === "soft" && <><br /><span className="muted">청구는 할 수 있어요. 다만 보험사가 병명을 확인할 서류(통원확인서 등)를 따로 요청할 수 있어요 (이 시연에는 그 요청 단계가 없어요).</span></>}
            </li>
          ))}
        </ul>
        {aside}
      </details>
    </>
  );
}

export default async function CaseDetail({ params, searchParams }: {
  params: Promise<{ id: string }>;
  /** up: /upload 에서 서류를 올려 넘어온 경우 — new 새 건이 생김 / added 있던 건에 붙음 */
  searchParams: Promise<{ up?: string | string[] }>;
}) {
  const ctx = await requireCtx();
  const s = ctx.subject;
  if (s.role !== "senior") redirect("/family");
  const { id } = await params;
  const up = (await searchParams).up;

  let c: CaseView;
  try {
    c = caseView(ctx, id);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    return (
      <>
        <Link href="/gaps" className="back">‹ 받을 돈 목록</Link>
        <h1>진료 건을 찾지 못했어요</h1>
        <div className="card">
          <p>{e.message}</p>
          <p className="muted">주소가 잘못됐거나, {s.name} 님의 진료가 아닐 수 있어요. 목록에서 다시 골라 주세요.</p>
          <Link className="btn primary" href="/gaps">받을 돈 목록으로</Link>
        </div>
      </>
    );
  }

  const third = !!ctx.delegation;
  const docs: DocDetail[] = c.docs.map((d) => docDetail(ctx, d.id));
  // 담당자 확인으로 넘긴 영수증(held)도 낸 서류로 센다 — 본체(board.usableDoc)와 같은 기준 (R3-1)
  const liveOk = docs.filter((d) => (d.status === "ok" || d.held) && d.readState === "done" && d.docType !== "unknown");
  const have = new Set(liveOk.map((d) => d.docType as DocType));
  const mates = c.groupMates.length ? casesOf(s.id).filter((m) => c.groupMates.includes(m.id)) : [];
  // 묶음의 처방전·확인서는 같은 날 다른 건에 붙어 있어도 된다
  for (const m of mates) for (const d of m.docs) if (d.status === "ok" && d.readState === "done" && (d.docType === "prescription" || d.docType === "visit_cert")) have.add(d.docType);

  const route = routeInfo({ ...c, missingCount: c.missing.length });
  const diagnosis = liveOk.map((d) => d.parsed?.fields.diagnosis?.value).find((v): v is string => typeof v === "string" && !!v) ?? null;
  const kcd = c.kcd ?? liveOk.map((d) => d.parsed?.fields.kcd?.value).find((v): v is string => typeof v === "string" && !!v) ?? null;
  const when = periodText(c.date, c.endDate, koDate);
  const explain = fixJosa(c.explain);
  const foundBy = c.foundBy.split(",").map((x) => FOUND_BY[x.trim()]).filter(Boolean).join(", ");

  const lockedWhy = !ctx.canDraft
    ? `내역 확인만 허락받았어요. 서류 올리기와 청구서 준비는 ${s.name} 님 본인이나 '청구서 작성까지' 허락받은 가족이 할 수 있어요.`
    : c.stage === "drafted" ? "청구서에 담긴 진료라 서류를 바꿀 수 없어요. 바꾸려면 청구서를 지우고 다시 준비해 주세요."
      : c.stage === "claimed" ? "이미 보낸 청구의 서류라 바꿀 수 없어요."
        : !c.open ? "청구 대상이 아닌 진료라 서류를 올리지 않아도 돼요." : null;
  const canEdit = ctx.canDraft && c.open;
  // 보낸 청구에서 보험사가 기다리는 서류 확인 (R3-2): 실손24 로 받은 서류에 확인할 곳이 있으면 지급 전까지 이 화면에서 확인할 수 있다.
  // 본체(claimView.waitingForReview)가 '확인을 기다린다'고 할 때만 연다 — 지급을 마친 청구는 본체가 409 로 막는다
  const confirmable = ctx.canDraft && c.stage === "claimed" && c.claimId ? waitingConfirm(ctx, c.claimId, c.id) : [];

  // 한꺼번에 준비할 수 있는 같은 날 건 (공제를 한 번만 빼려면 함께 청구하는 게 좋다)
  const readyMates = mates.filter((m) => m.open && m.nextAction === "send" && !m.waitMate);
  // (v3 5차 K1 · 6차) 이 건만으로는 청구서를 만들 수 없다: 짝 건 없이 보내면 공제를 따로 빼서 0원인데, 짝 건은 지금 함께 담을 수 없다
  // (서류가 모자람 · 확인할 곳이 있음 · 다른 청구서에 담김). 본체가 그 까닭을 CaseView.waitMate 로 준다 — 짝이 작성 중 청구서 하나에
  // 있으면 null 이다(고르면 draftClaim 이 그 청구서에 더한다).
  const needMate = c.open && c.waitMate !== null;
  const openMates = mates.filter((m) => m.open);
  const sendNote = third ? `마지막 보내기는 ${s.name} 님 본인만 할 수 있어요.` : null;
  const step = nextStepOf({ ...c, readyMates, counterDocs: c.counterDocs }, ctx.canDraft);
  const missingNames = [...new Set(c.missing.map((m) => m.label))];

  // 읽어 주기: 무엇인지 → 돈 → 기한 → 지금 상태 → '다음 할 일' → '필요한 서류' (6차 A03 S9)
  const say = `${shownName(c)}, ${when} ${KIND_LABEL[c.kind]} 진료예요. 낸 돈은 ${won(c.paid)}, `
    + (c.open || c.stage === "drafted" ? `예상 보험금은 ${estimateIs(c.estimate)}. 청구할 수 있는 기한은 ${koDate(c.deadline)}까지, ${daysLeftSay(c.daysLeft)}. ` : "")
    + explain
    + (c.open ? ` 다음 할 일: ${step.doing}.` : "")
    + (c.open && missingNames.length ? ` 필요한 서류: ${missingNames.join(", ")}.` : "");

  const demo = canEdit && consolesEnabled() ? demoTypesOf(ctx, c, have) : null;
  const offline = c.s24Now === "HOSPITAL_OFFLINE";
  const reading = docs.filter((d) => d.readState === "pending").length;
  // '읽은 값 확인하러 가기'는 필요한 서류 목록이 아니라 확인할 서류로 바로 간다 (v3 검토 ux-3)
  const toReview = docs.some((d) => d.status === "review" && d.readState === "done" && !d.held) ? "#review" : "#docs";
  // 받지 못할 수도 있는 건에 아직 서류를 하나도 올리지 않았다 — 먼저 물어볼 것을 위에 둔다 (6차 A02)
  const askFirst = c.open && !!c.mayNotPay && c.nextAction === "need_docs";

  return (
    <>
      {/* (6차 A12) 뒤로 가기로 돌아오면 지금 상태로 다시 그린다 — 보낸 뒤 낡은 '청구서를 준비할 수 있어요'가 남지 않게 */}
      <FreshOnBack renderId={crypto.randomUUID()} />
      {/* (6차 A03) 읽어 주기 단추는 돌아가기 줄에 — 병원 이름(h1)이 큰 글씨에서도 한 줄에 들고 할 일 단추가 첫 화면 안에 들게 */}
      <div className="row between back-row">
        <Link href="/gaps" className="back">‹ {third ? `${s.name} 님이 받을 돈 목록` : "받을 돈 목록"}</Link>
        <Speak text={say} />
      </div>
      <div className="row between top-line">
        <span className="tag kind"><span aria-hidden>{KIND_ICON[c.kind]}</span> {KIND_LABEL[c.kind]}</span>
        {(c.open || c.stage === "drafted") && <Dday daysLeft={c.daysLeft} urgent={c.urgent} />}
      </div>
      <h1 className="case-h1">{c.hospitalName}</h1>
      {/* (6차 검증 ADV-01) 사람이 고친 이름은 글자 그대로, 확인 전이라고 붙여 보인다 — 등록된 병원 목록에 없는 이름이다 */}
      {c.nameEdited && <p className="tag f-grey">{EDITED_NAME_TAG} · 등록된 병원 목록에 없는 이름이에요</p>}
      <p className="where">
        {third && <>{s.name} 님의 진료 · </>}{when}{c.dept ? ` · ${c.dept}` : ""}
      </p>
      {/* (6차 A18) 입원 건의 기한은 퇴원일로 센 모의 규칙 — 기한 표시(D-n) 바로 아래에 작게. 법률 근거는 '자세히 보기'의 기한 칸에 */}
      {c.kind === "inpatient" && (c.open || c.stage === "drafted") && <p className="muted note-line">{INPATIENT_DEADLINE}</p>}

      {(up === "new" || up === "added") && (
        <p className="result ok" role="status">
          {/* 한 번 알린 뒤에는 주소에서 지운다 — 남겨 두면 다시 열 때마다 '방금 올렸어요'가 보였다 */}
          <DropQuery name="up" />
          <strong>✓ {up === "new" ? "올린 서류로 이 진료를 새로 찾았어요." : "올린 서류를 이 진료에 붙였어요."}</strong>{" "}
          {up === "new" && "받을 돈 목록에도 넣어 두었어요. "}아래에서 읽은 값과 더 필요한 서류를 확인해 주세요.
        </p>
      )}

      {/* ── 지금 할 일 하나 (6차 A03): 제목 · 할 일 한 줄 · 기한 · 큰 단추를 첫 화면 안에, 자세한 설명은 단추 아래 ── */}
      {c.open && (
        <section className={`card status-card${c.urgent ? " urgent" : ""}`} aria-labelledby="next-h">
          <h2 id="next-h" className="flat">{step.title}</h2>
          {!needMate && <p className="doing"><strong>지금 할 일:</strong> {step.doing}</p>}
          {/* (6차 검증 ADV-02) 중복 의심 건: 무엇과 겹쳐 보이는지 단추 위에 — 다른 진료가 맞으면 이 건만 따로 청구서를 준비한다 */}
          {suspectOf(c) && c.anomaly && (
            <p className="notice" role="note">
              {c.anomaly.why} 같은 진료라면 이 건은 청구하지 않아도 돼요 — 서류를 지우거나 &lsquo;이미 다른 곳에서 청구했어요&rsquo;로 표시해 주세요.
              {c.anomaly.mateId && <> <Link className="f-link" href={`/gaps/${c.anomaly.mateId}`}>같은 진료로 보이는 다른 건 보기 ›</Link></>}
            </p>
          )}
          {needMate ? (
            <>
              {openMates.map((m, i) => (
                <Link key={m.id} className={`btn ${i === 0 ? "primary" : "secondary"}`} href={`/gaps/${m.id}`}>
                  {m.hospitalName} 건 {ctx.canDraft ? "서류 챙기러 가기" : "보기"}
                </Link>
              ))}
              {openMates.length === 0 && <p className="notice" role="note">같은 날 다른 건을 지금은 함께 담을 수 없어요. 아래 &lsquo;자세히&rsquo;의 &lsquo;같은 날 함께 다녀온 곳&rsquo;에서 그 건의 상태를 확인해 주세요.</p>}
              <p>{c.waitMate}</p>
            </>
          ) : c.nextAction === "send" ? (
            ctx.canDraft ? (
              <>
                <Link className="btn primary" href={step.href}>{step.label}</Link>
                {/* '이 건만 청구서 준비하기'는 두지 않는다 — 본체가 청구할 수 있는 짝 건을 청구서에 저절로 함께 담아(v3 5차 L5-2)
                    '이 건만'이 되지 않는다. 따로 보내려면 청구서에서 '빼고 따로 보내기'를 누른다(경고와 함께) */}
                {sendNote && <p className="muted">청구서 준비까지 도와드릴 수 있어요. {sendNote}</p>}
                {offline && <p className="notice" role="note">청구서는 미리 준비해 둘 수 있어요. 다만 보내기는 병원이 응답하는 시간(운영시간)에만 돼요.</p>}
              </>
            ) : (
              <>
                <button type="button" className="btn primary" disabled aria-describedby="lock-why">{step.label}</button>
                <p id="lock-why" className="notice" role="note">{lockedWhy}</p>
              </>
            )
          ) : askFirst ? (
            <>
              <a className="btn primary" href="#ask">물어볼 말과 받아 올 서류 보기</a>
              {!ctx.canDraft && <p className="notice" role="note">{lockedWhy}</p>}
              <p className="maybe-box"><strong>왜 받지 못할 수도 있나요?</strong> {c.mayNotPay!.why}</p>
            </>
          ) : (
            <>
              <a className="btn primary" href={c.nextAction === "review" ? toReview : ctx.canDraft ? "#upload" : "#docs"}>
                {c.nextAction === "review" ? "읽은 값 확인하러 가기" : ctx.canDraft ? "서류 올리러 가기" : "필요한 서류 보기"}
              </a>
              {!ctx.canDraft && <p className="notice" role="note">{lockedWhy}</p>}
              {ctx.canDraft && sendNote && <p className="muted">서류 올리기와 청구서 준비까지 도와드릴 수 있어요. {sendNote}</p>}
            </>
          )}
          {/* 기한은 위의 D-day 표시가 먼저 알린다 — 단추가 첫 화면 안에 들게 한 줄 경고는 단추 아래에 */}
          {c.urgent && <p className="warn-line">⏰ {koDate(c.deadline)}까지 청구해야 해요 — {c.daysLeft}일 남았어요.</p>}
          {!needMate && <p className="muted explain">{explain}</p>}
        </section>
      )}

      {/* ── 이상 청구 신호 (6차 A10): 숨기지 않고 보내기도 막지 않는다. 까닭은 본체 글 그대로(사람이 고친 이름이 들어갈 수 있다) ── */}
      {c.anomaly && (
        <section className="card notice-card" aria-labelledby="anomaly-h">
          <h2 id="anomaly-h" className="flat"><span aria-hidden>🔎 </span>확인해 주세요</h2>
          <p>{c.anomaly.why}</p>
          {c.anomaly.mateId && <p><Link className="f-link" href={`/gaps/${c.anomaly.mateId}`}>같은 진료로 보이는 다른 건 보기 ›</Link></p>}
          {!c.anomaly.inTotal && <p className="muted">받을 돈 합계에는 한 번만 셌어요.</p>}
          <p className="muted">그대로 청구할 수 있어요. 청구하면 보험사 담당자가 원본으로 확인해요(모의).</p>
        </section>
      )}

      {/* ── (6차 A06) 창구에서 이렇게 말하세요: 병원에서 받아 올 서류를 처음부터 한 번에 — 누르면 전체 화면 큰 글씨·읽어 주기 ── */}
      {c.open && c.counterDocs.length > 0 && (c.missing.length > 0 || askFirst) && (
        <CounterCard
          patientName={s.name} hospitalName={c.hospitalName} when={when} docs={c.counterDocs}
          askFirst={askFirst ? c.mayNotPay!.askFirst : null} routeLine={counterRouteLine(c)}
        />
      )}

      {c.stage === "drafted" && (
        <section className="card status-card done" aria-labelledby="next-h">
          <h2 id="next-h" className="flat">✉️ 청구서가 준비돼 있어요</h2>
          <p>{ctx.canSend ? "내용을 확인하고 '보내기'를 누르면 접수돼요." : `${s.name} 님 본인이 '보내기'를 눌러야 접수돼요. 마지막 보내기는 본인만 할 수 있어요.`}</p>
          {c.claimId && <Link className="btn primary" href={`/claim/${c.claimId}`}>{ctx.canSend ? "청구서 확인하고 보내기" : "준비된 청구서 보기"}</Link>}
        </section>
      )}
      {c.stage === "claimed" && (
        <section className="card status-card done" aria-labelledby="next-h">
          <h2 id="next-h" className="flat">✓ 청구를 보냈어요</h2>
          <p>접수 → 심사 → 지급 순서로 진행돼요. 지금 어디까지 왔는지 볼 수 있어요.</p>
          {confirmable.length > 0 && (
            <div className="notice" role="status">
              <p><strong>📝 보험사가 서류 확인을 기다려요</strong> — 병원이 보낸 서류 {confirmable.length}장에 확인할 곳이 있어요. 서류를 보고 읽은 값을 확인하면 바로 심사가 이어지고, 그대로 두면 보험사 담당자가 원본을 확인해요(모의).</p>
              <a className="btn primary" href="#review">서류 확인하러 가기</a>
            </div>
          )}
          {reading > 0 && (
            <p className="notice" role="status">
              ⏳ 병원이 보낸 서류를 읽고 있어요 ({docs.length - reading}/{docs.length}장). 다 읽으면 정확한 금액을 알려 드려요.
              <AutoRefresh seconds={3} />
            </p>
          )}
          <Link className={`btn ${confirmable.length ? "secondary" : "primary"}`} href={c.claimId ? `/claims/${c.claimId}` : "/claims"}>진행 상황 보기</Link>
        </section>
      )}
      {c.stage === "skipped" && (
        <section className="card status-card stop" aria-labelledby="next-h">
          <h2 id="next-h" className="flat">
            {c.skipReason === "plan_not_modeled" ? SKIP_TITLE.plan_not_modeled
              : c.skipReason === "claimed_elsewhere" ? "다른 곳에서 청구했다고 표시한 진료예요"
                : `청구 대상이 아니에요 — ${SKIP_TITLE[c.skipReason ?? "below_deductible"]}`}
          </h2>
          <p>{explain}</p>
          {c.skipReason === "plan_not_modeled" && (
            <p className="notice" role="note">5세대 실손보험(2026년 5월 이후 가입) 계약은 청구이음이 아직 보험금을 계산하지 않아요. 받을 수 있는지는 보험사에 직접 확인해 주세요.</p>
          )}
          {c.skipReason === "claimed_elsewhere" && (
            <>
              <p className="muted">받을 돈 합계와 기한 알림에서 뺐어요. 아직 청구하지 않았다면 되돌릴 수 있어요.</p>
              {ctx.canDraft
                ? (
                  <ActionButton
                    path={`/api/cases/${c.id}/elsewhere`} data={{ undo: true }} className="btn secondary"
                    confirmText="'다른 곳에서 청구했어요' 표시를 지우고 받을 돈에 다시 넣을까요?" busyText="되돌리고 있어요…"
                  >
                    되돌리기 — 아직 청구하지 않았어요
                  </ActionButton>
                )
                : <p className="f-sub">&lsquo;보기만&rsquo; 허락받은 상태라 표시를 바꿀 수 없어요.</p>}
            </>
          )}
          {c.skipReason === "below_deductible" && (
            <p className="muted">&lsquo;내가 내는 몫&rsquo;(공제금액)은 보험이 있어도 가입자가 직접 내기로 한 돈이에요. 병원에서 낸 돈이 이보다 적으면 보험금이 나오지 않아요.</p>
          )}
          {c.skipReason === "claimed" && <Link className="btn secondary" href="/claims">청구 내역 보기</Link>}
          <Link className="btn ghost" href="/gaps">받을 돈 목록으로</Link>
        </section>
      )}

      {/* ── 필요한 서류 · 올리기 · 읽은 값 ── */}
      {(c.open || docs.length > 0 || c.stage === "drafted") && (
        <section className="card anchor" id="docs" aria-labelledby="docs-h">
          <h2 id="docs-h" className="flat">{c.open || c.stage === "drafted" ? "필요한 서류" : "이 진료의 서류"}</h2>
          {askFirst && (
            <div id="ask" className="ask-first anchor" tabIndex={-1}>
              <p className="big"><strong><span aria-hidden>☎️ </span>{ASK_FIRST_LINE}</strong></p>
              {c.mayNotPay!.askFirst && <p>{c.mayNotPay!.askFirst}</p>}
              {c.hospital && <p className="muted">{c.hospitalName} {c.hospital.phone} (가상 번호)</p>}
              <p>보상받을 수 있는 진료였다면, 위 &lsquo;창구에서 이렇게 말하세요&rsquo;의 서류를 창구에서 한 번에 받아 사진으로 올려 주세요.</p>
            </div>
          )}
          {(c.open || c.stage === "drafted") && (
            <>
              {/* 까닭(route.why)은 위 '지금 할 일' 카드의 설명과 같은 말이라 이름표만 (6차 검증 P3) */}
              <RouteLine route={route} withWhy={false} />
              {c.route === "s24" && (
                <p>
                  {c.s24DocTypes.length > 0
                    ? <>{fixJosa(`${[...new Set(c.s24DocTypes.map((t) => DOC_LABEL[t]))].join(" · ")}은(는)`)} 보내실 때 <strong>병원이 실손24로 직접 보내요.</strong> 미리 받아 둘 필요가 없어요.</>
                    : <>영수증·세부내역서·처방전은 보내실 때 <strong>병원이 실손24로 직접 보내요.</strong></>}
                  {c.missing.length > 0 && " 아래에 '올려야 해요'라고 적힌 서류만 병원에서 받아 사진으로 올려 주세요."}
                </p>
              )}
              <Checklist
                c={c} have={have}
                aside={<>
                  {c.docNotes.length > 0 && <ul className="notes">{c.docNotes.map((n) => <li key={n}>{n}</li>)}</ul>}
                  {c.route === "paper" && c.hospital && c.missing.length > 0 && (
                    <p className="muted">
                      병원에 가기 전에 전화로 미리 말해 두면 빨라요: {c.hospitalName} {c.hospital.phone} (가상 번호)
                      {c.hospital.hasApp && " · 이 병원은 환자용 앱에서도 서류를 받을 수 있어요."}
                    </p>
                  )}
                </>}
              />
            </>
          )}

          {(c.open || docs.length > 0) && (
            <div id="upload" className="anchor" tabIndex={-1}>
              {c.open && <h3>서류 올리기</h3>}
              <CaseDocs
                caseId={c.id} subjectName={s.name} docs={docs} upload={c.open}
                canDraft={canEdit} lockedWhy={lockedWhy} confirmable={confirmable} demo={demo ? { hasApp: !!c.hospital?.hasApp, types: demo } : null}
                paidReasons={PAID_MISMATCH_REASONS}
                showNext={c.open}
              />
            </div>
          )}
        </section>
      )}

      {/* ── 예상 보험금과 계산 (한 줄 식은 보이고, 계산 줄은 '계산 펼쳐 보기') ── */}
      <section className="card" aria-labelledby="money-h">
        <h2 id="money-h" className="flat">{c.estimate.exact ? "예상 보험금" : "예상 보험금 (어림)"}</h2>
        <Calc
          paid={c.paid} estimate={c.estimate} planLabel={c.planLabel} receiptRead={c.coveredSelf != null} third={third}
          extra={c.excludedWhy.length > 0 && (
            <>
              <p><strong>보상에서 뺀 항목</strong></p>
              <ul className="notes">
                {c.excludedWhy.map((x) => <li key={`${x.tag}-${x.label}`}>{x.label} — {won(x.amount)}</li>)}
              </ul>
            </>
          )}
        />
        {c.route === "s24" && !c.confirmed && c.open && (
          <p className="muted">병원이 보내는 서류는 마지막 &lsquo;보내기&rsquo;를 누를 때 전달돼요. 그래서 정확한 금액은 보낸 뒤 서류를 읽어 알려 드려요.</p>
        )}
        {/* 이 금액이 같은 날 짝 건과 '한 청구서로 함께 보낼 때'의 금액이면 그렇게 말한다 — 청구서는 담긴 건만으로 계산한다 (v3 5차 K1).
            청구서에 담겼는데 짝이 빠져 공제를 따로 뺀 건이면 그 말 */}
        {c.togetherNote && <p className="notice" role="note"><span aria-hidden>🔗 </span>{c.togetherNote}</p>}
        {c.apartNote && <p className="notice" role="note"><span aria-hidden>🔗 </span>{c.apartNote}</p>}
        {/* 서류를 읽어 보니 찾을 때의 어림보다 줄었으면 그 까닭(보상 제외 항목) — v3 2차 검토 R2-9 */}
        {c.belowRough && <p className="notice" role="note">{c.belowRough.text}</p>}
        {c.premium?.message && <p className="notice" role="note">{c.premium.message}</p>}
      </section>

      {/* ── 자세히 (6차 A03): 어떤 진료인가요 · 같은 날 다녀온 곳 · 기한의 근거 · 놓치기 쉬운 까닭 — 첫 화면의 할 일을 가리지 않게 접어 둔다 ── */}
      <details className="card more" id="more">
        <summary>자세히 보기 — 어떤 진료인가요, 청구 기한, 놓치기 쉬운 까닭</summary>
        <section aria-labelledby="what-h">
          <h2 id="what-h" className="flat">어떤 진료인가요</h2>
          <dl className="facts">
            <dt>병원(약국)</dt><dd>{c.hospitalName}</dd>
            <dt>{c.kind === "inpatient" ? "입원 기간" : "다녀온 날"}</dt><dd>{when}</dd>
            <dt>구분</dt><dd>{KIND_LABEL[c.kind]}</dd>
            <dt>진료과</dt><dd>{c.dept ?? "서류를 읽으면 알 수 있어요"}</dd>
            <dt>병명</dt><dd>{diagnosis ? `${diagnosis}${kcd ? ` (${kcd})` : ""}` : kcd ? `분류기호 ${kcd}` : "서류를 읽으면 알 수 있어요"}</dd>
            <dt>낸 돈</dt><dd><strong>{won(c.paid)}</strong>{c.heldPaid != null
              // 고친 영수증 금액은 담당자가 병원 기록으로 정한다 — 어림과 계산 줄은 찾을 때의 낸 돈을 쓴다 (R4-6).
              // 견줄 결제 기록이 없는 건(영수증을 올려 생긴 현금 건)은 서류에서 읽은 금액으로 어림한다 (v3 5차 L5-1)
              ? <span className="muted"> ({c.heldKind === "no_record" ? "서류에서 읽은 금액" : c.foundBy.includes("card") ? "카드로 결제한 금액" : "병원이 알려 준 금액"})</span>
              : c.coveredSelf != null ? <span className="muted"> (영수증에서 읽은 금액)</span> : <span className="muted"> ({c.foundBy.includes("card") ? "카드로 결제한 금액" : "병원이 알려 준 금액"})</span>}</dd>
            {c.heldPaid != null && <><dt>고친 영수증 금액</dt><dd>{won(c.heldPaid)} <span className="muted">(보험사 담당자가 병원 기록으로 확인해요, 모의)</span></dd></>}
            {foundBy && <><dt>찾은 곳</dt><dd>{foundBy}</dd></>}
          </dl>
          {c.confirmed && c.coveredSelf != null && (
            <details>
              <summary>{c.heldPaid != null ? "고친 영수증 금액 보기" : "영수증에서 읽은 금액 보기"}</summary>
              <dl className="facts">
                <dt>건강보험이 되는 진료 중 내가 낸 돈</dt><dd>{won(c.coveredSelf)}</dd>
                <dt>건강보험이 되지만 전부 내가 낸 돈</dt><dd>{won(c.fullSelf ?? 0)}</dd>
                <dt>건강보험이 안 되는 진료</dt><dd>{won(c.noncovered ?? 0)}</dd>
              </dl>
              <p className="muted">서식의 말로는 차례대로 본인부담금 · 전액본인부담 · 비급여예요.</p>
            </details>
          )}
          {c.note && <p className="notice" role="note">{c.note}</p>}
          {mates.length > 0 && (
            <div id="mates">
              <p><strong>🔗 같은 날 함께 다녀온 곳</strong></p>
              <ul className="list tight">
                {mates.map((m) => (
                  <li key={m.id}>
                    <Link href={`/gaps/${m.id}`} className="linkrow">
                      <span>
                        <strong>{m.hospitalName}</strong>
                        <br /><span className="muted">{KIND_LABEL[m.kind]} · 낸 돈 {won(m.paid)}{m.open ? ` · ${estimateText(m.estimate)}` : m.stage === "skipped" ? " · 청구 대상 아님" : ""}</span>
                      </span>
                      <span aria-hidden>›</span>
                    </Link>
                  </li>
                ))}
              </ul>
              {mates.some((m) => m.open) && (
                <p className="muted">같은 날 같은 병으로 받은 진료와 약값은 한 청구서에 함께 담으면 &lsquo;내가 내는 몫&rsquo;을 한 번만 빼요.</p>
              )}
            </div>
          )}
        </section>

        {(c.open || c.stage === "drafted") && (
          <section aria-labelledby="dead-h">
            <h2 id="dead-h" className="flat">청구할 수 있는 기한</h2>
            <div className="deadline-box">
              <div>
                <p className="big"><strong>{koDate(c.deadline)}</strong>까지</p>
                <p>{c.daysLeft < 0 ? "기한이 지났어요." : `${ddayWords(c.daysLeft)}${c.urgent ? " — 서둘러야 해요." : ""}`}</p>
              </div>
              <Dday daysLeft={c.daysLeft} urgent={c.urgent} />
            </div>
            {c.kind === "inpatient" && <p className="note-line">{INPATIENT_DEADLINE}</p>}
            <p className="muted">{deadlineBasis(c.kind)}</p>
          </section>
        )}

        {c.open && c.risk.reasons.length > 0 && (
          <section aria-labelledby="risk-h">
            <h2 id="risk-h" className="flat">
              {c.risk.grade === "high" ? "⚠ " : ""}{RISK_LABEL[c.risk.grade]}
            </h2>
            <p className="muted">청구하지 못하고 넘어가기 쉬운 까닭을 살펴봤어요. 위험도 {c.risk.score}점 (100점에 가까울수록 놓치기 쉬워요).</p>
            <ul className="reasons">
              {c.risk.reasons.map((r) => <li key={r}>{r}</li>)}
            </ul>
            {!third && <Link href="/family" className="btn ghost">가족에게 도움 받기</Link>}
          </section>
        )}
      </details>

      {c.open && c.nextAction === "send" && ctx.canDraft && !needMate && (
        <Link className="btn primary" href={step.href}>{step.label}</Link>
      )}

      {/* ── (6차 A18) 이미 다른 곳에서 청구했어요: 받을 돈 합계·기한 알림에서 빼고, 되돌릴 수 있다 (POST /api/cases/{id}/elsewhere) ── */}
      {c.open && ctx.canDraft && (
        <section className="card elsewhere" aria-labelledby="else-h">
          <h2 id="else-h" className="flat">이미 다른 곳에서 청구하셨나요?</h2>
          <p className="muted">벌써 청구했다면 표시해 주세요. 받을 돈 합계에서 빠지고, 되돌릴 수 있어요.</p>
          <ActionButton
            path={`/api/cases/${c.id}/elsewhere`} data={{}} className="btn ghost"
            confirmText="이 진료를 '이미 다른 곳에서 청구했어요'로 표시할까요? 받을 돈 합계에서 빠져요. 나중에 되돌릴 수 있어요." busyText="표시하고 있어요…"
          >
            이미 다른 곳에서 청구했어요
          </ActionButton>
          <p className="muted small-print">다른 곳에서 청구한 기록은 가상 신용정보원에 늦게 반영될 수 있어요(모의 규칙).</p>
        </section>
      )}
      <p className="muted small-print">
        예상 금액은 약관을 단순하게 옮긴 모의 산식으로 계산했어요. 실제 보험금은 약관과 심사 결과에 따라 달라져요.
      </p>
    </>
  );
}
