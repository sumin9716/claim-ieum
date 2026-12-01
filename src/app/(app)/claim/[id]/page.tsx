import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionButton, FreshOnBack } from "@/components/Actions";
import { ACCOUNT_SCAM } from "@/components/Safety";
import { Speak } from "@/components/Speak";
import { Box, ConfirmCard, FlowSteps, NeedSenior, NoBreak } from "@/components/flow/Parts";
import { Refresher } from "@/components/flow/Refresher";
import { SendPanel } from "@/components/flow/SendPanel";
import { roughShort, roughTotalNote } from "@/components/cases/text";
import { KIND, docNames, ieyo, isUpTo, josa, koDateTime, rangeText, whereText } from "@/components/flow/text";
import { casesOf, claimView, type CaseView, type ClaimView } from "@/lib/claims";
import { AppError, helpersOf, policiesOf } from "@/lib/core";
import { koDate, won } from "@/lib/format";
import { requireCtx } from "@/lib/session";
import "../../../flow.css";

type Search = { made?: string; agreed?: string; removed?: string; revised?: string; excluded?: string };

/** 짝 건을 빼려 할 때의 경고 — 본체(claims.partnerNotes 'separate')와 같은 말. 모의 규칙이라 약관 확인 필요를 단다 (R3-3) */
const SEPARATE_WARN = "따로 보내면 공제를 따로 빼서 덜 받을 수 있어요(모의 규칙 — 실제로는 보험사가 합쳐 볼 수 있어요, 약관 확인 필요).";

/** 이 건의 서류가 어떻게 가는지 */
function howSent(v: CaseView | undefined, c: ClaimView["cases"][number]): string {
  // 담당자 확인으로 넘긴 영수증(held)도 함께 간다 (R3-1)
  const uploaded = v ? v.docs.filter((d) => (d.status === "ok" || d.held) && d.source !== "s24") : [];
  if (c.route === "s24") {
    const docs = docNames(v?.s24DocTypes ?? []) || "영수증";
    const extra = uploaded.length ? ` 올리신 ${docNames(uploaded.map((d) => d.docType))} ${uploaded.length}장도 함께 가요.` : "";
    return `${c.hospitalName}에서 ${docs}${josa(docs, "을", "를")} 실손24를 거쳐 우체국보험으로 직접 보내요.${extra}`;
  }
  return `올리신 서류 ${uploaded.length}장(${docNames(uploaded.map((d) => d.docType))})을 함께 보내요.`;
}

export default async function SendPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Search> }) {
  const ctx = await requireCtx();
  if (ctx.subject.role !== "senior") return <NeedSenior title="청구서" />;
  const { id } = await params;
  const sp = await searchParams;
  const subject = ctx.subject;
  const isOwner = !ctx.delegation;

  let claim: ClaimView | null = null;
  try {
    claim = claimView(ctx, id);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
  }
  if (!claim) {
    return (
      <>
        <h1>청구서를 찾지 못했어요</h1>
        <Box kind="warn" title="이미 지웠거나 없는 청구서예요">
          <p>준비한 사람이 청구서를 지웠을 수 있어요. 청구 내역에서 다시 확인해 주세요.</p>
        </Box>
        <div className="f-actions">
          <Link className="btn primary" href="/claims">청구 내역 보기</Link>
          <Link className="btn ghost" href="/claim">청구서 새로 준비하기</Link>
        </div>
      </>
    );
  }
  // 이미 보낸 청구서는 진행 화면에서 본다 (보낸 뒤 '뒤로·앞으로'로 돌아와도 FreshOnBack 이 새로 그려 여기로 온다 — 6차 A12)
  if (claim.state === "sent") redirect(`/claims/${claim.id}`);
  const fresh = <FreshOnBack renderId={crypto.randomUUID()} />;

  const views = new Map(casesOf(subject.id).map((v) => [v.id, v]));
  // (6차 검증 ADV-02) 고른 진료 가운데 같은 진료로 보이는 건(중복 의심)을 빼고 담았다 — 본체 draftClaim 의 excluded 수가 주소로 온다
  const excludedN = Number(sp.excluded ?? 0);
  const excludedBox = Number.isInteger(excludedN) && excludedN > 0 && excludedN < 41 && (
    <Box kind="warn" role="status" title={`같은 진료로 보이는 ${excludedN}건은 빼고 담았어요 — 확인해 주세요`}>
      <p>같은 날·같은 금액의 진료가 하나 더 잡혀 있어 한 번만 담았어요. 뺀 건은 ‘받을 돈’ 목록에 그대로 있어요. 다른 진료가 맞다면 그 진료 화면에서 따로 청구할 수 있어요.</p>
    </Box>
  );
  const policy = policiesOf(subject.id).find((p) => p.id === claim.policyId);
  const relation = helpersOf(subject.id).find((h) => h.delegateId === claim.draftedBy)?.relation ?? "가족";
  const drafter = claim.draftedByOther ? `${relation} ${claim.draftedByName} 님` : `${subject.name} 님 본인`;
  const sum = rangeText(claim.estLow, claim.estHigh);
  // 합계 아래 어림 안내 한 문단 (R4-9) — 건의 어림 까닭은 본체의 건 계산(roughReason·basis)에서
  const roughNote = roughTotalNote(
    claim.cases.map((c) => ({ estimate: { ...views.get(c.id)?.estimate, exact: c.estimate.exact }, route: c.route })),
    { stage: "draft", upTo: isUpTo(claim.estLow, claim.estHigh) },
  ) ?? "어림한 금액이에요.";
  const where = whereText(claim.cases);
  const hasS24 = claim.s24Cases > 0;
  const offline = claim.cases.filter((c) => views.get(c.id)?.hospital && !views.get(c.id)!.hospital!.online && c.route === "s24");

  const speakText = [
    claim.draftedByOther ? `${drafter}이 준비한 청구서예요.` : "준비한 청구서예요.",
    `${where}의 보험금을 청구해요.`,
    `예상 보험금은 ${sum}${ieyo(sum)}. 심사 결과에 따라 달라질 수 있어요.`,
    `보험금은 ${subject.name} 님 본인 이름의 계좌로 들어와요.`,
    // 보낼 수 없는 청구서(K1)에 '보내기 단추를 눌러 주세요'라고 읽어 주지 않는다
    claim.sendBlock ? `이 청구서는 지금 보낼 수 없어요. ${claim.sendBlock}`
      : isOwner ? "맞으면 큰 보내기 단추를 눌러 주세요." : `마지막 보내기는 ${subject.name} 님이 직접 눌러야 해요.`,
  ].join(" ");

  // 담긴 건이 모두 '짝 건 없이 이 건만 보내면 공제를 따로 빼서 0원'인 청구서는 보낼 수 없다 (v3 5차 K1 — 본체 sendClaim 도 같은 글로 409).
  // 보내기 단추 대신 그 금액과 까닭, 할 일(지우고 짝 건과 함께 담기)을 보여 준다. 글은 본체가 준 그대로
  const blockBox = claim.sendBlock && (
    <Box kind="bad" icon="✋" role="alert" title="이 청구서는 지금 보낼 수 없어요">
      <p>{claim.sendBlock}</p>
    </Box>
  );

  // 같은 날 공제를 나누는 짝 건 (R3-3): 저절로 함께 넣었으면 알리고 뺄 수 있게, 빠져 있으면 경고
  const nameOfCase = (id: string) => claim!.cases.find((c) => c.id === id)?.hospitalName ?? views.get(id)?.hospitalName ?? "같은 날 다른";
  const canEditDraft = ctx.canDraft && !claim.sending && (isOwner || claim.draftedBy === ctx.me.id);
  // 이 건을 빼면 같은 날 짝 건과 공제를 따로 빼게 되는가 (청구서에 짝이 함께 담겨 있다)
  const mateIn = (id: string) => (views.get(id)?.groupMates ?? []).some((m) => claim!.caseIds.includes(m));
  const partnerBoxes = claim.partnerNotes.map((n, i) => n.kind === "added" ? (
    <Box key={`p${i}`} kind="info" icon="🔗" title={n.text}>
      <p>같은 날 같은 병으로 받은 진료와 약값은 한 청구서로 보내면 &lsquo;내가 내는 몫&rsquo;(공제)을 한 번만 빼요.</p>
      {canEditDraft && (
        <ActionButton
          path={`/api/claims/${claim!.id}/without`} data={{ exclude: n.partnerIds }} className="btn ghost small"
          confirmText={`${[...new Set(n.partnerIds.map(nameOfCase))].join("·")} 건을 이 청구서에서 뺄까요? ${SEPARATE_WARN}`}
          busyText="빼고 있어요…"
        >
          {[...new Set(n.partnerIds.map(nameOfCase))].join("·")} 건은 빼고 따로 보내기
        </ActionButton>
      )}
      {canEditDraft && <p className="f-sub">{SEPARATE_WARN}</p>}
    </Box>
  ) : (
    <Box key={`p${i}`} kind="warn" icon="⚠️" title={`${claim!.cases.find((c) => c.id === n.caseId)?.hospitalName ?? ""} 건 — 같은 날 다른 건과 따로 보내요`}>
      <p>{n.text}</p>
      <p className="f-sub">
        {n.partnerIds.map((id) => <Link key={id} className="f-link" href={`/gaps/${id}`}>{nameOfCase(id)} 건 보기</Link>)}
        {" "}— 그 건도 청구할 수 있으면 한 청구서에 함께 담는 게 좋아요.
      </p>
    </Box>
  ));
  // 보험사 담당자가 확인할 것 (R3-1): 고친 영수증 금액이 카드 결제액과 다르다 — 보내기 전에 알린다
  const checksBox = claim.insurerChecks.length > 0 && (
    <Box kind="warn" icon="🧑‍💼" title="보내면 보험사 담당자가 확인한 뒤 지급해요 (모의)">
      <ul className="plain">{claim.insurerChecks.map((x, i) => <li key={i}>· {x.text}</li>)}</ul>
      <p>이 청구는 저절로 지급되지 않아요. 담당자가 병원 기록과 금액을 맞춰 본 뒤 지급해요. 금액을 잘못 고쳤다면 진료 화면에서 서류에서 읽은 대로 되돌릴 수 있어요.</p>
      <p className="f-sub">
        {[...new Set(claim.insurerChecks.map((x) => x.caseId))].map((id) => <Link key={id} className="f-link" href={`/gaps/${id}#docs`}>{nameOfCase(id)} 서류 보기</Link>)}
      </p>
    </Box>
  );

  const summaryList = (
      <ul className="list">
        {claim.cases.map((c) => {
          const v = views.get(c.id);
          // 건 카드에는 이름표 '(어림)'과 이 건만의 까닭(짝 건·고친 금액)만 — 공통 안내와 범위의 근거(R2-11)는 합계 아래에 한 번 (R4-9)
          const why = !c.estimate.exact && v ? roughShort(v.estimate) : null;
          return (
            <li key={c.id} className="card">
              <div className="f-head">
                <span className="f-title">{c.hospitalName}</span>
                <span className="tag f-grey">{KIND[c.kind]}</span>
              </div>
              <p className="f-sub">{c.endDate !== c.date ? `${koDate(c.date)} ~ ${koDate(c.endDate)}` : koDate(c.date)} · 낸 돈 {won(c.paid)}{c.heldPaid != null ? ` (고친 영수증 금액 ${won(c.heldPaid)}은 보험사 담당자가 확인해요)` : ""}</p>
              <p>{c.estimate.exact ? "예상 보험금" : "예상 보험금 (어림)"} <strong className="money">{rangeText(c.estimate.low, c.estimate.high)}</strong></p>
              {why && <p className="f-sub">{why.text}</p>}
              <p className="f-sub"><span aria-hidden>{c.route === "s24" ? "🏥" : "📷"}</span> {howSent(v, c)}</p>
              {/* (6차 A12) 보내기 전에 진료 하나를 뺀다 — 뺀 진료는 '받을 돈'으로 돌아가고 청구서의 예상액은 남은 진료로 다시 계산한다
                  (본체 removeFromDraft · POST /api/claims/{id}/without). 같은 날 짝 건이면 공제를 따로 빼는 경고를 함께 묻는다 */}
              {canEditDraft && claim.cases.length > 1 && (
                <div className="f-remove">
                  <ActionButton
                    path={`/api/claims/${claim.id}/without`} data={{ exclude: [c.id] }} className="btn ghost small"
                    confirmText={`${c.hospitalName} ${koDate(c.date)} 진료를 이 청구서에서 뺄까요? 뺀 진료는 ‘받을 돈’에 그대로 남아 나중에 청구할 수 있어요.${mateIn(c.id) ? ` ${SEPARATE_WARN}` : ""}`}
                    busyText="빼고 있어요…"
                  >
                    이 진료 빼기<span className="sr"> — {c.hospitalName} {koDate(c.date)}</span>
                  </ActionButton>
                </div>
              )}
            </li>
          );
        })}
      </ul>
  );
  const summaryMoney = (
    <>
      <section className="card" aria-label="예상 보험금과 받는 계좌">
        <p className="f-strong">{claim.estExact ? "예상 보험금" : "예상 보험금 (어림)"}</p>
        <p className="f-amount big">{sum}</p>
        {/* 어림 안내는 이 화면에 한 번 — 건마다의 까닭을 모아 여기서 말한다 (R4-9). 고친 금액(held)은 담당자가 정한다 (R4-6) */}
        <p className="f-sub">
          {claim.estExact ? "서류를 읽고 계산한 금액이에요." : roughNote}
          {" "}실제 보험금은 심사 결과에 따라 달라질 수 있어요.
        </p>
        <dl className="f-kv">
          <dt>받는 계좌</dt><dd><NoBreak text={claim.account} /></dd>
          <dt>받는 분</dt><dd>{subject.name} 님 (본인)</dd>
          {policy && <><dt>보험</dt><dd>{policy.product}</dd></>}
          <dt>준비한 사람</dt><dd>{claim.draftedByOther ? `${claim.draftedByName} 님 (${relation})` : "본인"}</dd>
          <dt>준비한 때</dt><dd>{koDateTime(claim.createdAt)}</dd>
        </dl>
        <p className="f-sub">🔒 보험금은 본인 이름의 계좌로만 들어와요. 다른 계좌로 바꿀 수 없어요.</p>
        <p className="f-sub"><strong>⚠ {ACCOUNT_SCAM}</strong></p>
      </section>
      {claim.premium?.message && <Box kind="warn" icon="📈" title="보험료 안내">{claim.premium.message}</Box>}
    </>
  );
  const summary = (
    <>
      {checksBox}
      {partnerBoxes}
      <h2 className="f-h2">청구할 진료 {claim.cases.length}건</h2>
      {summaryList}
      {summaryMoney}
    </>
  );

  // ───────────────────────── 보내는 중 ─────────────────────────
  // 보내기를 누른 뒤 실손24 전송·접수가 끝나기 전이다. 이때 지우거나 고치면 본체가 409 로 막는다 —
  // 단추를 보여 주지 않고 지금 하는 일을 알린 뒤, 끝나면 진행 화면으로 넘어가게 몇 초마다 새로 그린다 (v3 2차 검토 R2-1)
  if (claim.sending) {
    return (
      <>
        {fresh}
        <FlowSteps now={3} />
        <h1>{isOwner ? "보내고 있어요" : `${subject.name} 님의 청구서를 보내고 있어요`}</h1>
        <Box kind="info" icon="📨" title="이 청구서를 보내고 있어요" role="status">
          <p>병원 서류를 실손24로 보내고 우체국보험에 접수하는 중이에요. 보통 몇 초에서 1분쯤 걸려요.</p>
          <p>보내는 동안에는 청구서를 지우거나 고칠 수 없어요. 끝나면 ‘청구 진행’ 화면으로 넘어가요.</p>
        </Box>
        <Refresher seconds={2} />
        {summary}
        <div className="f-actions">
          <Link className="btn ghost" href="/claims">청구 내역 보기</Link>
        </div>
      </>
    );
  }

  // ───────────────────────── 가족이 열었을 때 ─────────────────────────
  if (!isOwner) {
    const mine = claim.draftedBy === ctx.me.id;
    return (
      <>
        {fresh}
        <FlowSteps now={3} />
        <div className="f-head">
          <h1>{claim.sendBlock ? `${subject.name} 님의 청구서 — 지금은 보낼 수 없어요` : `${subject.name} 님의 보내기를 기다리고 있어요`}</h1>
          <Speak text={speakText} label="소리로 듣기" />
        </div>
        {sp.made === "1" && (
          <Box kind="good" role="status" title={`청구서 준비가 끝났어요. ${subject.name} 님께 알림을 보냈어요.`}>
            <p>{subject.name} 님이 ‘보내기’를 누르면 그때 접수돼요. 보내시면 {ctx.me.name} 님께도 알림이 와요.</p>
          </Box>
        )}
        {excludedBox}
        {claim.lastError && (
          <Box kind="warn" title={`${subject.name} 님이 보내려 했지만 되지 않았어요`}>
            <p>{claim.lastError}</p>
          </Box>
        )}
        {blockBox}

        {/* 보낼 수 없는 청구서에는 '보내기를 눌러요' 안내를 보이지 않는다 (K1) */}
        {!claim.sendBlock && <section className="card" aria-label={`${subject.name} 님이 하실 일`}>
          <p className="f-strong">{subject.name} 님이 본인 휴대전화에서 하실 일</p>
          <ol className="f-how">
            <li><span className="pic" aria-hidden>{claim.draftedByOther ? "🔔" : "📋"}</span><span className="n">1</span><br />{claim.draftedByOther ? "알림을 눌러요" : "‘청구 내역’을 눌러요"}</li>
            <li><span className="pic" aria-hidden>📄</span><span className="n">2</span><br />내용을 확인해요</li>
            <li><span className="pic" aria-hidden>📨</span><span className="n">3</span><br />‘보내기’를 눌러요</li>
          </ol>
          <p className="f-sub">
            전화로 알려 드릴 때는 이렇게 말씀해 보세요:{" "}
            {claim.draftedByOther
              ? `“청구이음 맨 위 종 모양을 누르고, ${mine ? "제가" : `${claim.draftedByName} 님이`} 준비한 청구서를 열어서, 초록색 ‘보내기’ 단추를 눌러 주세요.”`
              : "“청구이음 맨 아래 ‘청구 내역’을 누르고, ‘확인하고 보내기’를 누른 다음, 초록색 ‘보내기’ 단추를 눌러 주세요.”"}
          </p>
        </section>}

        <Box kind="plain" icon="🔒" title={`마지막 보내기는 ${subject.name} 님 본인만 할 수 있어요`}>
          <p>가족은 청구서를 준비해 두는 데까지 할 수 있어요. 그래서 이 화면에는 ‘보내기’ 단추가 없어요.</p>
          <p><strong>지금 상태:</strong> {claim.sendBlock ? "보낼 수 없음 (위의 안내)" : "보내기를 기다리는 중"} · {koDateTime(claim.createdAt)}에 {claim.draftedByName} 님이 준비</p>
        </Box>

        {summary}

        <div className="f-actions">
          {ctx.canDraft && <Link className="btn secondary" href="/claim">다른 진료도 준비하기</Link>}
          <Link className="btn ghost" href="/claims">청구 내역 보기</Link>
          {ctx.canDraft && mine && (
            <ActionButton
              path={`/api/claims/${claim.id}`} method="DELETE" goto="/claims" className="btn f-danger"
              confirmText="준비한 청구서를 지울까요? 담았던 진료는 ‘받을 돈’으로 돌아가요." busyText="지우고 있어요…"
            >
              준비한 청구서 지우기
            </ActionButton>
          )}
        </div>
        {!mine && <p className="f-sub">이 청구서는 {claim.draftedByName} 님이 준비했어요. 지우기는 준비한 사람과 {subject.name} 님 본인만 할 수 있어요.</p>}
        {!ctx.canDraft && <p className="f-sub">‘보기만’ 허락받은 상태라 청구서를 고치거나 지울 수 없어요.</p>}
      </>
    );
  }

  // ───────────────────────── 본인 — 보낼 수 없는 청구서 (K1) ─────────────────────────
  if (claim.sendBlock) {
    return (
      <>
        {fresh}
        <FlowSteps now={3} />
        <div className="f-head">
          <h1>이 청구서는 보낼 수 없어요</h1>
          <Speak text={speakText} label="소리로 듣기" />
        </div>
        {blockBox}
        <div className="f-actions">
          <ActionButton
            path={`/api/claims/${claim.id}`} method="DELETE" goto="/claim" className="btn primary"
            confirmText="이 청구서를 지울까요? 담았던 진료는 ‘받을 돈’으로 돌아가요." busyText="지우고 있어요…"
          >
            이 청구서 지우고 다시 준비하기
          </ActionButton>
          <Link className="btn ghost" href="/claims">청구 내역 보기</Link>
        </div>
        <p className="f-sub">지워도 진료는 ‘받을 돈’에 그대로 남아요.{claim.draftedByOther ? ` 지우면 ${claim.draftedByName} 님께 알림이 가요.` : ""}</p>
        {summary}
      </>
    );
  }

  // ───────────────────────── 본인 ─────────────────────────
  // (6차 A03) 보내기 단추 위 첫 화면에: 병원·건수·예상 금액·받는 계좌(끝자리까지 보이게 가린 번호). '자세히'로 접지 않는다 —
  // 건마다의 내용·계좌·보험은 단추 바로 아래에 펼쳐 둔다. 돈이 걸린 경고(담당자 확인·병원 응답 없음·지난 실패)는 단추보다 위
  const names = [...new Set(claim.cases.map((c) => c.hospitalName))];
  const intro = (
    <>
      {/* (6차 검증 P2·KNOWN-A03) 가족이 준비한 청구서는 본인이 앞 두 단계를 거치지 않았다 — 단계 표시(진료 고르기 ✓ 내용 확인 ✓) 대신
          누가 준비했는지 한 줄. 요약·동의 칸·보내기 단추가 큰 글씨에서도 첫 화면 안에 들게 */}
      {claim.draftedByOther ? <p className="f-who"><span aria-hidden>👪 </span>{drafter}이 준비했어요</p> : <FlowSteps now={3} />}
      {/* 읽어 주기는 보내기 단추 바로 아래에 둔다 — 확인 요약·동의·보내기 단추가 큰 글씨에서도 첫 화면 안에 들게 (6차 A03) */}
      <h1>확인하고 보내 주세요</h1>
      {/* (6차 검증 ADV-04) 다른 사람이 담긴 진료를 고쳤다 — 단추 위에서 먼저 알린다. 보내기는 이 화면이 보인 진료로만 된다(다르면 409) */}
      {claim.revisedByName && claim.revisedBy !== ctx.me.id && (
        <Box kind="warn" role="status" title={`${claim.revisedByName} 님이 고쳤어요`}>
          <p>{claim.revisedByName} 님이 이 청구서에 담긴 진료를 바꿨어요. 아래 진료 {claim.cases.length}건이 맞는지 확인하고 보내 주세요.</p>
        </Box>
      )}
      <ConfirmCard
        count={claim.cases.length} names={names} amountLabel={claim.estExact ? "예상 보험금" : "예상 보험금 (어림)"} amount={sum}
        account={claim.account} ownerName={subject.name}
      />
      {excludedBox}
      {sp.revised === "1" && (
        <Box kind="good" role="status" title="준비해 둔 청구서를 고쳤어요">
          <p>새 청구서를 만들지 않고, 준비해 둔 청구서를 고른 대로 바꿨어요. 뺀 진료는 ‘받을 돈’에 그대로 있어요.</p>
        </Box>
      )}
      {sp.removed && (
        <Box kind="info" title="보내지 못한 진료를 뺐어요">
          <p>뺀 진료는 ‘받을 돈’에 그대로 있어요. 남은 진료를 다시 확인하고 보내 주세요.</p>
        </Box>
      )}
      {claim.lastError && (
        <Box kind="warn" title="지난번에는 보내지 못했어요">
          <p>{claim.lastError}</p>
        </Box>
      )}
      {offline.length > 0 && (
        <Box kind="warn" title="지금은 병원 전산이 쉬고 있어요">
          <p>{offline.map((c) => c.hospitalName).join(", ")} — 병원이 문을 연 시간에 보내야 해요. 지금 눌러도 접수되지 않을 수 있어요.</p>
        </Box>
      )}
      {checksBox}
    </>
  );
  // 보내기 단추 아래: 건마다의 내용(같은 날 짝 건 안내 포함)은 접지 않고 펼쳐 둔다. 받는 계좌·금액은 단추 위 요약에 있으니
  // 여기서는 계좌 규칙·사기 경고만 펼쳐 두고, 금액의 근거·받는 분·보험·준비한 때는 접는다 (6차 검증 P3 — 같은 말을 두 번 하지 않게.
  // 전에 있던 '마지막 확인' 문장도 요약과 같은 말이라 뺐다 — 읽어 주기가 같은 내용을 읽는다)
  const below = (
    <>
      <Speak text={speakText} label="소리로 듣기" />
      {partnerBoxes}
      <h2 className="f-h2">청구할 진료 {claim.cases.length}건</h2>
      {summaryList}
      <section className="card" aria-label="예상 보험금과 받는 계좌">
        <p className="f-sub">🔒 보험금은 {subject.name} 님 본인 이름의 계좌로만 들어와요. 다른 계좌로 바꿀 수 없어요.</p>
        <p className="f-sub"><strong>⚠ {ACCOUNT_SCAM}</strong></p>
        <details>
          <summary>{claim.estExact ? "예상 보험금" : "예상 보험금 (어림)"} {sum} — 근거·받는 분·보험 보기</summary>
          <p className="f-sub">
            {claim.estExact ? "서류를 읽고 계산한 금액이에요." : roughNote}
            {" "}실제 보험금은 심사 결과에 따라 달라질 수 있어요.
          </p>
          <dl className="f-kv">
            <dt>받는 계좌</dt><dd><NoBreak text={claim.account} /></dd>
            <dt>받는 분</dt><dd>{subject.name} 님 (본인)</dd>
            {policy && <><dt>보험</dt><dd>{policy.product}</dd></>}
            <dt>준비한 사람</dt><dd>{claim.draftedByOther ? `${claim.draftedByName} 님 (${relation})` : "본인"}</dd>
            <dt>준비한 때</dt><dd>{koDateTime(claim.createdAt)}</dd>
          </dl>
        </details>
      </section>
      {claim.premium?.message && <Box kind="warn" icon="📈" title="보험료 안내">{claim.premium.message}</Box>}
    </>
  );
  const footer = (
    <details>
      <summary>이 청구서를 보내지 않고 지우고 싶어요</summary>
      <p className="f-sub">지워도 진료는 ‘받을 돈’에 그대로 남아서 다시 청구할 수 있어요.{claim.draftedByOther ? ` 지우면 ${claim.draftedByName} 님께 알림이 가요.` : ""}</p>
      <ActionButton
        path={`/api/claims/${claim.id}`} method="DELETE" goto="/claims" className="btn f-danger"
        confirmText="이 청구서를 지울까요?" busyText="지우고 있어요…"
      >
        청구서 지우기
      </ActionButton>
    </details>
  );

  return (
    <>
      {fresh}
      <SendPanel
        claimId={claim.id}
        ownerName={subject.name}
        account={claim.account}
        hasS24={hasS24}
        before={{ low: claim.estLow, high: claim.estHigh, exact: claim.estExact }}
        agreed={sp.agreed === "1" && !claim.draftedByOther}
        cases={claim.cases.map((c) => ({ id: c.id, hospitalName: c.hospitalName, date: c.date, route: c.route }))}
        intro={intro}
        below={below}
        footer={footer}
      />
    </>
  );
}
