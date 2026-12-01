import Link from "next/link";
import { ActionButton } from "@/components/Actions";
import { FamilyRequest } from "@/components/FamilyRequest";
import { DecideRequest } from "@/components/flow/DecideRequest";
import { Box } from "@/components/flow/Parts";
import { ProxyGuide } from "@/components/Safety";
import { SCOPE_LABEL, familyActs, koDateTime, rangeText, whereText } from "@/components/flow/text";
import { daysLeftSay, nextStepOf, shownName } from "@/components/cases/text";
import { casesOf, claimsOf, summaryFor, type ClaimView } from "@/lib/claims";
import { auditOf, delegationsOf, getUser, type DelegationView } from "@/lib/core";
import { koDate, won } from "@/lib/format";
import { PERSONAS } from "@/lib/personas";
import { requireCtx } from "@/lib/session";
import type { User } from "@/lib/types";
import "../../flow.css";

/** 가족이 할 수 있는 일과 없는 일 — 실손24 의 가족(제3자) 청구와 같은 원칙 */
const CAN: [string, boolean, boolean][] = [
  ["받을 돈·청구 진행 보기", true, true],
  ["서류 사진 올리기", false, true],
  ["청구서 준비하기", false, true],
  ["마지막 ‘보내기’", false, false],
  ["보험금 받기", false, false],
];

function CanTable() {
  const cell = (ok: boolean) => (ok ? <span className="f-yes">✓ 돼요</span> : <span className="f-no">✕ 안 돼요</span>);
  return (
    <>
      <table className="f-table">
        <caption className="f-sr">가족이 할 수 있는 일과 없는 일</caption>
        <thead>
          <tr><th scope="col">할 일</th><th scope="col">보기만</th><th scope="col">준비까지</th></tr>
        </thead>
        <tbody>
          {CAN.map(([what, view, claim]) => (
            <tr key={what}><th scope="row" style={{ fontWeight: 500 }}>{what}</th><td>{cell(view)}</td><td>{cell(claim)}</td></tr>
          ))}
        </tbody>
      </table>
      <p className="f-sub">마지막 ‘보내기’는 언제나 본인이 하고, 보험금은 본인 이름의 계좌로만 들어와요. 허락은 1년 동안 이어지고 언제든 끊을 수 있어요.</p>
    </>
  );
}

const claimLine = (c: ClaimView, ownerName: string) =>
  c.waitingForOwner
    ? `${ownerName} 님의 보내기를 기다리는 중`
    : c.status === "paid" ? "지급 완료" : `${c.statusLabel} (보냄)`;

/** 어르신 화면: 나를 돕는 가족 */
function SeniorSide({ me, links }: { me: User; links: DelegationView[] }) {
  const pending = links.filter((d) => d.status === "pending");
  const active = links.filter((d) => d.status === "active");
  const proxy = getUser(me.designatedProxyId);
  const byFamily = claimsOf(me.id).filter((c) => c.draftedByOther).slice(0, 5);
  // 가족이 내 화면에서 한 일 — 감사 기록에서 (들어와 보기 · 서류 올리기 · 청구서 준비 …)
  const acts = familyActs(auditOf(me.id, 200), me.id).slice(0, 10);
  return (
    <>
      {pending.length > 0 && (
        <section aria-label="들어온 요청">
          <h2 className="f-h2">들어온 요청 {pending.length}건</h2>
          <ul className="list">
            {pending.map((d) => (
              <li key={d.id} className="card urgent">
                <p className="f-title">{d.delegateName} 님 <span className="f-sub">({d.relation})</span></p>
                <p>{d.delegateName} 님이 <strong>‘{SCOPE_LABEL[d.scope]}’</strong> 도와드리고 싶다고 요청했어요.</p>
                <p className="notice">⚠️ 아는 분이 맞을 때만 허락해 주세요. 허락해도 보내기는 내가 하고, 보험금은 내 계좌로만 들어와요.</p>
                <DecideRequest id={d.id} name={d.delegateName} asked={d.scope} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <h2 className="f-h2">나를 도와주는 가족</h2>
      {active.length === 0 ? (
        <Box kind="info" icon="👪" title="아직 연결된 가족이 없어요">
          <p>자녀나 손주가 자기 휴대전화의 청구이음에서 내 전화번호({me.phone})로 요청을 보내면 여기에 나타나요. 내가 허락해야 연결돼요.</p>
        </Box>
      ) : (
        <ul className="list">
          {active.map((d) => (
            <li key={d.id} className="card">
              <div className="f-head">
                <span className="f-title">{d.delegateName} 님 <span className="f-sub">({d.relation})</span></span>
                <span className="tag">✓ 연결됨</span>
              </div>
              <p>허락한 일: <strong>{SCOPE_LABEL[d.scope]}</strong></p>
              <p className="f-sub">
                {d.scope === "claim" ? "서류를 올리고 청구서를 대신 준비할 수 있어요. 보내기는 내가 눌러요." : "받을 돈과 청구 진행을 함께 볼 수만 있어요."}
                {d.expiresAt ? ` · ${koDate(d.expiresAt)}까지` : ""}
              </p>
              {me.designatedProxyId === d.delegateId && <p><span className="tag f-blue">지정대리청구인</span></p>}
              <div className="f-actions">
                <ActionButton
                  path={`/api/delegations/${d.id}`} method="PATCH" data={{ action: "revoke" }} className="btn f-danger"
                  confirmText={`${d.delegateName} 님과의 연결을 끊을까요? 끊으면 바로 내 화면을 볼 수 없게 돼요.`}
                >
                  연결 끊기
                </ActionButton>
              </div>
            </li>
          ))}
        </ul>
      )}

      <h2 className="f-h2">가족이 한 일</h2>
      {acts.length === 0 ? (
        <p className="f-sub">가족이 내 화면에서 한 일이 아직 없어요.</p>
      ) : (
        <ul className="f-log" aria-label="가족이 최근에 한 일">
          {acts.map((a, i) => (
            <li key={`${a.at}-${i}`}><strong>{a.who} 님</strong>이 {koDateTime(a.at)}에 {a.what}</li>
          ))}
        </ul>
      )}
      <h3 className="f-h2">가족이 준비한 청구서</h3>
      {byFamily.length === 0 ? (
        <p className="f-sub">가족이 준비한 청구서가 아직 없어요.</p>
      ) : (
        <ul className="f-log">
          {byFamily.map((c) => (
            <li key={c.id}>
              <strong>{c.draftedByName} 님</strong>이 {koDateTime(c.createdAt)}에 청구서를 준비했어요.<br />
              <span className="f-sub">{whereText(c.cases)} · {rangeText(c.estLow, c.estHigh)} · {c.waitingForOwner ? "내가 아직 보내지 않았어요" : `내가 ${koDateTime(c.sentAt)}에 보냈어요`}</span><br />
              <Link className="f-link" href={c.waitingForOwner ? `/claim/${c.id}` : `/claims/${c.id}`}>{c.waitingForOwner ? "확인하고 보내기" : "자세히 보기"}</Link>
            </li>
          ))}
        </ul>
      )}
      <p className="f-sub">가족이 내 화면을 보거나 서류를 올리고 청구서를 준비할 때마다 기록이 남아요. 최근 10가지를 보여 드려요.</p>

      <h2 className="f-h2">지정대리청구인</h2>
      <section className="card">
        {proxy ? (
          <>
            <p><strong>{proxy.name} 님</strong>이 지정대리청구인으로 등록돼 있어요.</p>
            <p className="f-sub">내가 아프거나 의식이 없어 스스로 청구하기 어려울 때, 미리 정해 둔 가족이 나 대신 보험금을 청구할 수 있게 하는 제도예요.</p>
          </>
        ) : (
          <>
            <p>아직 정해 둔 지정대리청구인이 없어요.</p>
            <p className="f-sub">지정대리청구인은 스스로 청구하기 어려울 때를 대비해 대신 청구할 가족을 미리 정해 두는 제도예요. 우체국 창구나 우체국보험 고객센터에서 신청할 수 있어요.</p>
          </>
        )}
        <p className="f-sub">※ 이 화면의 등록 정보는 모의예요. 청구이음에서는 지정대리청구인도 ‘청구서 준비까지’만 도와요.</p>
      </section>
      <ProxyGuide self />

      <h2 className="f-h2">가족에게 허락하는 일</h2>
      <CanTable />
    </>
  );
}

/**
 * (6차 A15) 가족 화면 맨 위 '가장 급한 일' — 도와드리는 분마다 우선순위 첫 건(CaseView.priority 순)과 그 건의 할 일 단추 하나,
 * 보내기를 기다리는 청구서, 지금까지 받은 보험금. 단추는 그분 화면으로 들어가며 그 건의 할 일 자리로 바로 간다
 * ('서류 올리러 가기' → 건 화면의 #upload — 가족 화면에서 사진 찍기까지 누름 2번)
 */
function UrgentFirst({ links }: { links: DelegationView[] }) {
  const rows = links.filter((d) => d.status === "active").flatMap((d) => {
    const s = summaryFor(d.seniorId);
    if (!s?.linked) return [];
    const top = casesOf(d.seniorId).find((c) => c.open);
    const claims = claimsOf(d.seniorId);
    const waiting = claims.filter((c) => c.waitingForOwner);
    const paid = claims.filter((c) => c.status === "paid" && (c.paidAmount ?? 0) > 0);
    return [{ d, top, waiting, paid, paidSum: paid.reduce((a, c) => a + (c.paidAmount ?? 0), 0) }];
  });
  if (!rows.length) return null;
  return (
    <section className="card f-urgent" aria-labelledby="fam-top-h">
      <h2 id="fam-top-h" className="flat">가장 급한 일</h2>
      {rows.map(({ d, top, waiting, paid, paidSum }) => {
        const canDraft = d.scope === "claim";
        const step = top ? nextStepOf(top, canDraft) : null;
        // 할 일 한 줄: 서류가 모자라면 장수만(창구에서 달라고 할 서류 목록은 건 화면의 '창구에서 이렇게 말하세요'에), 아니면 그 건의 할 일
        const what = !top || !step ? ""
          : step.tone === "docs" && top.missing.length ? `서류 ${top.missing.length}장이 더 필요해요`
            : `${step.title.replace(/^\S+\s/, "")} — ${step.brief}`;
        return (
          <div key={d.id} className="f-urgent-one">
            {top && step ? (
              <>
                {/* 사람이 고친 병원 이름은 '(직접 고친 이름 — 확인 전)'을 붙여 글자 그대로 (6차 검증 ADV-01) */}
                <p className="f-title">{d.seniorName} 님 — {shownName(top)} {koDate(top.date)} 진료</p>
                <p><strong>{koDate(top.deadline)}까지</strong> · {daysLeftSay(top.daysLeft)} · {what}</p>
                {top.priority?.why && <p className="f-sub"><span aria-hidden>👉 </span>{top.priority.why}</p>}
                <ActionButton path="/api/acting" data={{ seniorId: d.seniorId }} goto={canDraft ? step.href : `/gaps/${top.id}`} busyText="들어가고 있어요…">
                  {canDraft ? step.label : "자세히 보기"}
                </ActionButton>
                {!canDraft && <p className="f-sub">보기만 허락받아 서류를 올리거나 청구서를 준비할 수는 없어요. {d.seniorName} 님께 이 건을 알려 드리세요.</p>}
              </>
            ) : (
              <p className="ok">✓ {d.seniorName} 님은 지금 놓친 보험금이 없어요</p>
            )}
            {waiting.length > 0 && (
              <p className="notice">
                📄 {d.seniorName} 님의 &lsquo;보내기&rsquo;를 기다리는 청구서 {waiting.length}개 — {whereText(waiting[0].cases)}.
                {" "}보내기는 {d.seniorName} 님 본인만 눌러요.
              </p>
            )}
            <p className="f-sub">
              지금까지 받은 보험금: {paid.length ? <strong>{won(paidSum)} ({paid.length}건)</strong> : "아직 없어요"} · 본인 이름의 계좌로 들어가요.
            </p>
          </div>
        );
      })}
    </section>
  );
}

/** 가족 화면: 내가 돕는 분 */
function HelperSide({ me, links, viewingId }: { me: User; links: DelegationView[]; viewingId: string | null }) {
  // 시연용 번호는 아직 연결·요청하지 않은 어르신만
  const samples = PERSONAS.filter((p) => p.role === "senior" && !links.some((d) => d.seniorId === p.id)).map((p) => ({ name: p.name, phone: p.phone }));
  return (
    <>
      <h2 className="f-h2">내가 도와드리는 분</h2>
      {links.length === 0 && (
        <Box kind="info" icon="👪" title="아직 연결된 분이 없어요">
          <p>아래에서 부모님(조부모님)의 휴대전화 번호로 요청을 보내 보세요. 그분이 허락하시면 연결돼요.</p>
        </Box>
      )}
      <ul className="list">
        {links.map((d) => {
          if (d.status === "pending") {
            // 요청한 쪽에는 상대의 이름 대신 가린 번호만 보인다 — 번호만으로 가입 여부와 이름을 알아낼 수 없게 (v3 검토 access-4)
            return (
              <li key={d.id} className="card">
                <div className="f-head">
                  <span className="f-title">{d.seniorId ? `${d.seniorName} 님` : `${d.seniorName} 번호`} <span className="f-sub">(나는 {d.relation})</span></span>
                  <span className="tag red">⏳ 허락을 기다리는 중</span>
                </div>
                <p>‘{SCOPE_LABEL[d.scope]}’ 요청을 보냈어요. 그분이 본인 휴대전화의 ‘가족’ 화면에서 허락하셔야 연결돼요.</p>
                <p className="f-sub">전화로 “청구이음 맨 아래 ‘가족’을 누르고 ‘허락하기’를 눌러 주세요” 하고 알려 드리면 좋아요.</p>
                <div className="f-actions">
                  <ActionButton path={`/api/delegations/${d.id}`} method="PATCH" data={{ action: "revoke" }} className="btn ghost" confirmText="보낸 요청을 취소할까요?">요청 취소</ActionButton>
                </div>
              </li>
            );
          }
          const s = summaryFor(d.seniorId);
          const mine = claimsOf(d.seniorId).filter((c) => c.draftedBy === me.id).slice(0, 3);
          return (
            <li key={d.id} className="card">
              <div className="f-head">
                <span className="f-title">{d.seniorName} 님 <span className="f-sub">(나는 {d.relation})</span></span>
                <span className="tag">✓ {SCOPE_LABEL[d.scope]}</span>
              </div>
              {!s?.linked ? (
                <p>아직 받을 돈을 찾아보지 않았어요. {d.seniorName} 님 본인이 먼저 조회에 동의하고 ‘찾기’를 눌러야 함께 볼 수 있어요.</p>
              ) : s.open > 0 ? (
                <>
                  <p>받지 못한 보험금 <strong>{s.open}건</strong></p>
                  <p className="f-amount">{rangeText(s.low, s.high)}</p>
                  <div className="f-tags">
                    {s.urgent > 0 && <span className="tag red">⏰ 기한 임박 {s.urgent}건</span>}
                    {s.sendable > 0 && <span className="tag">바로 보낼 수 있음 {s.sendable}건</span>}
                    {s.needDocs > 0 && <span className="tag f-blue">서류 필요 {s.needDocs}건</span>}
                  </div>
                </>
              ) : (
                <p className="ok">✓ 지금은 놓친 보험금이 없어요</p>
              )}
              {s && s.drafts > 0 && <p className="notice">📄 {d.seniorName} 님의 ‘보내기’를 기다리는 청구서가 {s.drafts}개 있어요.</p>}
              {mine.length > 0 && (
                <>
                  <p className="f-strong" style={{ marginTop: 10 }}>내가 준비한 청구서</p>
                  <ul className="f-log">
                    {mine.map((c) => (
                      <li key={c.id}>
                        {whereText(c.cases)} · {rangeText(c.estLow, c.estHigh)}<br />
                        <span className="f-sub">{koDateTime(c.createdAt)} 준비 · <strong>{claimLine(c, d.seniorName)}</strong></span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className="f-actions">
                <ActionButton path="/api/acting" data={{ seniorId: d.seniorId }} goto="/home" busyText="들어가고 있어요…">
                  {viewingId === d.seniorId ? `${d.seniorName} 님 화면 계속 보기` : `${d.seniorName} 님 화면으로 들어가기`}
                </ActionButton>
                <ActionButton path={`/api/delegations/${d.id}`} method="PATCH" data={{ action: "revoke" }} className="btn ghost" confirmText={`${d.seniorName} 님과의 연결을 끊을까요?`}>연결 끊기</ActionButton>
              </div>
              <p className="f-sub">
                {d.scope === "claim" ? "들어가서 서류를 올리고 청구서를 준비할 수 있어요. 마지막 보내기는 본인만 해요." : "들어가서 내용을 볼 수만 있어요."}
                {d.expiresAt ? ` · ${koDate(d.expiresAt)}까지` : ""}
              </p>
            </li>
          );
        })}
      </ul>

      {/* (6차 A18) 어르신이 직접 보내기 어려워지면 — 대리 청구의 공식 길만 알려 준다 (docs/SOURCES.md 8절) */}
      <ProxyGuide />

      <h2 className="f-h2">도와드릴 분께 요청 보내기</h2>
      <p className="f-sub">요청만으로는 아무것도 볼 수 없어요. 그분이 허락하셔야 해요.</p>
      <FamilyRequest samples={samples} />

      <h2 className="f-h2">가족이 할 수 있는 일</h2>
      <CanTable />
    </>
  );
}

export default async function Family({ searchParams }: { searchParams: Promise<{ acting?: string | string[] }> }) {
  const ctx = await requireCtx();
  const ended = (await searchParams).acting === "ended";
  // 가족 연결은 언제나 로그인한 본인(me) 자격으로 다룬다 — 어르신 화면에 들어가 있는 동안에도
  const me = ctx.me;
  const all = delegationsOf(me.id);
  const helpers = all.filter((d) => d.seniorId === me.id);
  const helping = all.filter((d) => d.delegateId === me.id);
  const asSenior = me.role === "senior";

  return (
    <>
      <h1>가족</h1>
      {ended && (
        <Box kind="warn" role="status" title="가족 연결이 끊어져서 그분 화면이 닫혔어요">
          <p>연결이 끊기거나 허락 기간이 끝나면 그분의 받을 돈과 청구서를 더 볼 수 없어요. 연결이 끊긴 뒤 그 화면에서 누른 일은 처리되지 않았어요.</p>
          <p className="f-sub">다시 도와드리려면 아래에서 요청을 다시 보내 주세요. 그분이 허락하시면 다시 연결돼요.</p>
        </Box>
      )}
      {ctx.delegation && (
        <Box kind="info" title={`지금은 ${ctx.subject.name} 님 화면을 보고 있어요`}>
          <p>아래는 {me.name} 님 본인의 가족 연결이에요. 맨 위 ‘내 화면으로’를 누르면 내 화면으로 돌아가요.</p>
        </Box>
      )}
      {/* (6차 A15) 도와드리는 분의 가장 급한 일을 맨 위에 — 단추 하나로 그 건의 할 일 자리까지 */}
      {!asSenior && <UrgentFirst links={helping} />}
      <p className="lead">
        {asSenior
          ? "가족이 내 받을 돈을 함께 보고, 청구서를 대신 준비해 줄 수 있어요."
          : "부모님의 받을 돈을 함께 보고, 청구서를 대신 준비해 드릴 수 있어요."}
      </p>
      {asSenior ? <SeniorSide me={me} links={helpers} /> : <HelperSide me={me} links={helping} viewingId={ctx.delegation?.seniorId ?? null} />}
      {asSenior && helping.length > 0 && <HelperSide me={me} links={helping} viewingId={ctx.delegation?.seniorId ?? null} />}
    </>
  );
}
