import Link from "next/link";
import { redirect } from "next/navigation";
import { AutoRefresh, DropQuery } from "@/components/Actions";
import { Speak } from "@/components/Speak";
import { CaseDocs } from "@/components/cases/CaseDocs";
import type { DemoType } from "@/components/cases/DemoBox";
import { Calc, Dday, RouteLine } from "@/components/cases/parts";
import {
  DOC_WHERE, KIND_ICON, KIND_LABEL, SKIP_TITLE, ddayWords, deadlineBasis, estimateIs, estimateText, fixJosa, periodText, routeInfo,
} from "@/components/cases/text";
import { PAID_MISMATCH_REASONS, caseView, casesOf, claimView, demoDocTypes, docDetail, type CaseView, type DocDetail } from "@/lib/claims";
import { AppError, type Ctx } from "@/lib/core";
import { koDate, won } from "@/lib/format";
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

/** 필요한 서류 한 줄의 상태: 있음 / 병원이 보냄 / 필요 */
function needState(c: CaseView, r: DocRequirement, have: ReadonlySet<DocType>) {
  if (c.missing.some((m) => m.id === r.id)) return "need" as const;
  if (r.anyOf.some((t) => have.has(t))) return "have" as const;
  if (c.route === "s24" && !r.paperOnly) return r.anyOf.some((t) => c.s24DocTypes.includes(t)) ? "auto" as const : "soft" as const;
  return "have" as const;
}

function Checklist({ c, have }: { c: CaseView; have: ReadonlySet<DocType> }) {
  return (
    <ul className="checklist">
      {c.required.map((r) => {
        const st = needState(c, r, have);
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
              </span>
              <br /><span className="muted">{r.why}</span>
              {st === "need" && <><br /><span><strong>어디서 받나요?</strong> {DOC_WHERE[r.anyOf[0]]}</span></>}
              {st === "soft" && <><br /><span className="muted">청구는 할 수 있어요. 다만 보험사가 병명을 확인할 서류(통원확인서 등)를 따로 요청할 수 있어요 (이 시연에는 그 요청 단계가 없어요).</span></>}
            </div>
          </li>
        );
      })}
    </ul>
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
  const readyMates = mates.filter((m) => m.open && m.nextAction === "send");
  const claimHref = `/claim?cases=${[c.id, ...readyMates.map((m) => m.id)].join(",")}`;
  // (v3 5차 K1) 이 건만으로는 청구서를 만들 수 없다: 짝 건 없이 보내면 공제를 따로 빼서 0원인데, 짝 건은 아직 청구서에 담을 수 없다
  // (서류가 모자람 등). 본체는 이런 건만 고른 청구서를 만들지 않으므로(409) '청구서를 준비할 수 있어요' 대신 짝 건으로 보낸다.
  // 고친 금액 때문에 담당자가 금액을 정하는 건은 혼자 보낼 수 있다 (본체 규칙)
  const needMate = c.open && c.nextAction === "send" && !!c.aloneEstimate && c.aloneEstimate.high <= 0 && readyMates.length === 0 && c.heldPaid == null;
  const openMates = mates.filter((m) => m.open);
  const sendNote = third ? `마지막 보내기는 ${s.name} 님 본인만 할 수 있어요.` : null;

  const say = `${c.hospitalName}, ${when} ${KIND_LABEL[c.kind]} 진료예요. 낸 돈은 ${won(c.paid)}, `
    + (c.open || c.stage === "drafted" ? `예상 보험금은 ${estimateIs(c.estimate)}. 청구할 수 있는 기한은 ${koDate(c.deadline)}까지, ${ddayWords(c.daysLeft)}이에요. ` : "")
    + explain;

  const demo = canEdit ? demoTypesOf(ctx, c, have) : null;
  const offline = c.s24Now === "HOSPITAL_OFFLINE";
  const prepare = offline ? "청구서 미리 준비하기" : "청구서 준비하기";
  const reading = docs.filter((d) => d.readState === "pending").length;
  // '읽은 값 확인하러 가기'는 필요한 서류 목록이 아니라 확인할 서류로 바로 간다 (v3 검토 ux-3)
  const toReview = docs.some((d) => d.status === "review" && d.readState === "done" && !d.held) ? "#review" : "#docs";

  return (
    <>
      <Link href="/gaps" className="back">‹ {third ? `${s.name} 님이 받을 돈 목록` : "받을 돈 목록"}</Link>
      <div className="row between top-line">
        <span className="tag kind"><span aria-hidden>{KIND_ICON[c.kind]}</span> {KIND_LABEL[c.kind]}</span>
        {(c.open || c.stage === "drafted") && <Dday daysLeft={c.daysLeft} urgent={c.urgent} />}
      </div>
      <div className="row between">
        <h1>{c.hospitalName}</h1>
        <Speak text={say} />
      </div>
      <p className="where">
        {third && <>{s.name} 님의 진료 · </>}{when}{c.dept ? ` · ${c.dept}` : ""}
      </p>

      {(up === "new" || up === "added") && (
        <p className="result ok" role="status">
          {/* 한 번 알린 뒤에는 주소에서 지운다 — 남겨 두면 다시 열 때마다 '방금 올렸어요'가 보였다 */}
          <DropQuery name="up" />
          <strong>✓ {up === "new" ? "올린 서류로 이 진료를 새로 찾았어요." : "올린 서류를 이 진료에 붙였어요."}</strong>{" "}
          {up === "new" && "받을 돈 목록에도 넣어 두었어요. "}아래에서 읽은 값과 더 필요한 서류를 확인해 주세요.
        </p>
      )}

      {/* ── 지금 상태와 다음 할 일 하나 ── */}
      {c.open && (
        <section className={`card status-card${c.urgent ? " urgent" : ""}`} aria-labelledby="next-h">
          <h2 id="next-h" className="flat">
            {needMate ? "🔗 같은 날 다른 건과 함께 보내야 해요"
              : c.nextAction === "send"
              ? offline ? "⏳ 병원이 지금 응답하지 않아요" : "✅ 청구서를 준비할 수 있어요"
              : c.nextAction === "review" ? "⚠ 읽은 값을 확인해 주세요" : "📷 서류가 더 필요해요"}
          </h2>
          <p>{explain}</p>
          {c.urgent && <p className="warn-line">⏰ {koDate(c.deadline)}까지 청구해야 해요 — {c.daysLeft}일 남았어요.</p>}
          {c.nextAction === "send" && offline && (
            <p className="notice" role="note">청구서는 미리 준비해 둘 수 있어요. 다만 보내기는 병원이 응답하는 시간(운영시간)에만 돼요.</p>
          )}
          {needMate ? (
            <>
              {openMates.map((m, i) => (
                <Link key={m.id} className={`btn ${i === 0 ? "primary" : "secondary"}`} href={`/gaps/${m.id}`}>
                  {m.hospitalName} 건 {ctx.canDraft ? "서류 챙기러 가기" : "보기"}
                </Link>
              ))}
              {openMates.length === 0 && <p className="notice" role="note">같은 날 다른 건을 지금은 함께 담을 수 없어요. 아래 &lsquo;같은 날 함께 다녀온 곳&rsquo;에서 그 건의 상태를 확인해 주세요.</p>}
              <p className="muted">그 건의 서류가 갖춰지면 두 건을 한 청구서에 함께 담을 수 있어요.</p>
            </>
          ) : c.nextAction === "send" ? (
            ctx.canDraft ? (
              <>
                <Link className="btn primary" href={claimHref}>
                  {readyMates.length > 0 ? `같은 날 ${readyMates.length + 1}건 함께 ${prepare}` : prepare}
                </Link>
                {/* '이 건만 청구서 준비하기'는 두지 않는다 — 본체가 청구할 수 있는 짝 건을 청구서에 저절로 함께 담아(v3 5차 L5-2)
                    '이 건만'이 되지 않는다. 따로 보내려면 청구서에서 '빼고 따로 보내기'를 누른다(경고와 함께) */}
                {sendNote && <p className="muted">청구서 준비까지 도와드릴 수 있어요. {sendNote}</p>}
              </>
            ) : (
              <>
                <button type="button" className="btn primary" disabled aria-describedby="lock-why">{prepare}</button>
                <p id="lock-why" className="notice" role="note">{lockedWhy}</p>
              </>
            )
          ) : (
            <>
              <a className="btn primary" href={c.nextAction === "review" ? toReview : "#docs"}>
                {c.nextAction === "review" ? "읽은 값 확인하러 가기" : ctx.canDraft ? "서류 올리러 가기" : "필요한 서류 보기"}
              </a>
              {!ctx.canDraft && <p className="notice" role="note">{lockedWhy}</p>}
              {ctx.canDraft && sendNote && <p className="muted">서류 올리기와 청구서 준비까지 도와드릴 수 있어요. {sendNote}</p>}
            </>
          )}
        </section>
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
          <h2 id="next-h" className="flat">청구 대상이 아니에요 — {SKIP_TITLE[c.skipReason ?? "below_deductible"]}</h2>
          <p>{explain}</p>
          {c.skipReason === "below_deductible" && (
            <p className="muted">&lsquo;내가 내는 몫&rsquo;(공제금액)은 보험이 있어도 가입자가 직접 내기로 한 돈이에요. 병원에서 낸 돈이 이보다 적으면 보험금이 나오지 않아요.</p>
          )}
          {c.skipReason === "claimed" && <Link className="btn secondary" href="/claims">청구 내역 보기</Link>}
          <Link className="btn ghost" href="/gaps">받을 돈 목록으로</Link>
        </section>
      )}

      {/* ── 무엇인지 ── */}
      <section className="card" aria-labelledby="what-h">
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
          <>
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
          </>
        )}
      </section>

      {/* ── 예상 보험금과 계산 ── */}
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

      {/* ── 기한 ── */}
      {(c.open || c.stage === "drafted") && (
        <section className={`card${c.urgent ? " urgent" : ""}`} aria-labelledby="dead-h">
          <h2 id="dead-h" className="flat">청구할 수 있는 기한</h2>
          <div className="deadline-box">
            <div>
              <p className="big"><strong>{koDate(c.deadline)}</strong>까지</p>
              <p>{c.daysLeft < 0 ? "기한이 지났어요." : `${ddayWords(c.daysLeft)}${c.urgent ? " — 서둘러야 해요." : ""}`}</p>
            </div>
            <Dday daysLeft={c.daysLeft} urgent={c.urgent} />
          </div>
          <p className="muted">{deadlineBasis(c.kind)}</p>
        </section>
      )}

      {/* ── 필요한 서류 · 올리기 · 읽은 값 ── */}
      {(c.open || docs.length > 0 || c.stage === "drafted") && (
        <section className="card anchor" id="docs" aria-labelledby="docs-h">
          <h2 id="docs-h" className="flat">{c.open || c.stage === "drafted" ? "필요한 서류" : "이 진료의 서류"}</h2>
          {(c.open || c.stage === "drafted") && (
            <>
              <RouteLine route={route} />
              {c.route === "s24" && (
                <p>
                  {c.s24DocTypes.length > 0
                    ? <>{fixJosa(`${[...new Set(c.s24DocTypes.map((t) => DOC_LABEL[t]))].join(" · ")}은(는)`)} 보내실 때 <strong>병원이 실손24로 직접 보내요.</strong> 미리 받아 둘 필요가 없어요.</>
                    : <>영수증·세부내역서·처방전은 보내실 때 <strong>병원이 실손24로 직접 보내요.</strong></>}
                  {c.missing.length > 0 && " 아래에 '올려야 해요'라고 적힌 서류만 병원에서 받아 사진으로 올려 주세요."}
                </p>
              )}
              <Checklist c={c} have={have} />
              {c.docNotes.length > 0 && <ul className="notes">{c.docNotes.map((n) => <li key={n}>{n}</li>)}</ul>}
              {c.route === "paper" && c.hospital && c.missing.length > 0 && (
                <p className="muted">
                  병원에 가기 전에 전화로 미리 말해 두면 빨라요: {c.hospitalName} {c.hospital.phone} (가상 번호)
                  {c.hospital.hasApp && " · 이 병원은 환자용 앱에서도 서류를 받을 수 있어요."}
                </p>
              )}
            </>
          )}

          {(c.open || docs.length > 0) && (
            <>
              {c.open && <h3>서류 올리기</h3>}
              <CaseDocs
                caseId={c.id} subjectName={s.name} docs={docs} upload={c.open}
                canDraft={canEdit} lockedWhy={lockedWhy} confirmable={confirmable} demo={demo ? { hasApp: !!c.hospital?.hasApp, types: demo } : null}
                paidReasons={PAID_MISMATCH_REASONS}
              />
            </>
          )}
        </section>
      )}

      {/* ── 왜 서둘러야 하나 ── */}
      {c.open && c.risk.reasons.length > 0 && (
        <section className="card" aria-labelledby="risk-h">
          <h2 id="risk-h" className="flat">
            {c.risk.grade === "high" ? "⚠ " : ""}{RISK_LABEL[c.risk.grade]}
          </h2>
          <p className="muted">청구하지 못하고 넘어가기 쉬운 까닭을 살펴봤어요. 위험도 {c.risk.score}점 (100점에 가까울수록 놓치기 쉬워요).</p>
          <ul className="reasons">
            {c.risk.reasons.slice(0, 4).map((r) => <li key={r}>{r}</li>)}
          </ul>
          {c.risk.reasons.length > 4 && (
            <details>
              <summary>까닭 더 보기 ({c.risk.reasons.length - 4}가지)</summary>
              <ul className="reasons">{c.risk.reasons.slice(4).map((r) => <li key={r}>{r}</li>)}</ul>
            </details>
          )}
          {!third && <Link href="/family" className="btn ghost">가족에게 도움 받기</Link>}
        </section>
      )}

      {c.open && c.nextAction === "send" && ctx.canDraft && !needMate && (
        <Link className="btn primary" href={claimHref}>
          {readyMates.length > 0 ? `같은 날 ${readyMates.length + 1}건 함께 ${prepare}` : prepare}
        </Link>
      )}
      <p className="muted small-print">
        예상 금액은 약관을 단순하게 옮긴 모의 산식으로 계산했어요. 실제 보험금은 약관과 심사 결과에 따라 달라져요.
      </p>
    </>
  );
}
