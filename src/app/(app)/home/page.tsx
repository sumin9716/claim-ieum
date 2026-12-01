import Link from "next/link";
import { redirect } from "next/navigation";
import { FreshOnBack } from "@/components/Actions";
import { NoScamCard } from "@/components/Safety";
import { Speak } from "@/components/Speak";
import { Finder } from "@/components/cases/Finder";
import { Dday, MoneyLayers } from "@/components/cases/parts";
import {
  BLOCK_SHORT, INPATIENT_DEADLINE, KIND_LABEL, UPTO_HINT, estimateCaveat, RIDER_MISSING, daysLeftSay, deadlineBasis, deadlineHint, estimateNote,
  estimateText, isUpTo, nextStepOf, rangeShort, rangeWon, shownName,
} from "@/components/cases/text";
import { casesOf, claimsOf, consentOf, summaryFor, urgentText } from "@/lib/claims";
import { policiesOf } from "@/lib/core";
import { koDate } from "@/lib/format";
import { RIDER_KEYS, RIDER_LABEL, planSpec } from "@/lib/rules";
import { requireCtx } from "@/lib/session";
import type { Policy } from "@/lib/types";

function PolicyCard({ policy, third, premium }: { policy: Policy; third: boolean; premium: string | null }) {
  const spec = planSpec(policy);
  const riders = spec.plan === "gen3" || spec.plan === "gen4";
  const has: Record<string, number> = { manual: policy.riderManual, injection: policy.riderInjection, mri: policy.riderMri };
  // (6차 검증 P3) 보험 이름까지만 보이고, 가입한 날·세대·자기부담·특약은 '자세히'로 접는다 — 처음 화면은 할 일과 돈이 먼저
  return (
    <section className="card policy-card" aria-labelledby="policy-h">
      <h2 id="policy-h" className="flat">{third ? "가입한 보험" : "내 보험"}</h2>
      <p><strong>{policy.product}</strong></p>
      <details className="policy-more">
        <summary>가입한 날·자기부담·특약 보기</summary>
        <dl className="fields">
          <dt>가입한 날</dt><dd>{koDate(policy.startDate)}</dd>
          <dt>상태</dt><dd>{policy.status === "active" ? "✓ 유지 중" : `해지됨${policy.endDate ? ` (${koDate(policy.endDate)})` : ""}`}</dd>
        </dl>
        <p>{spec.label}</p>
        <p className="muted">내가 내는 몫(자기부담금): {spec.selfPay}</p>
        {riders && (
          <ul className="plain">
            {RIDER_KEYS.map((k) => (
              <li key={k}>{has[k] ? "✓" : "✕"} {RIDER_LABEL[k]} 특약 — {has[k] ? "가입했어요" : RIDER_MISSING[k]}</li>
            ))}
          </ul>
        )}
        {spec.plan === "gen4" && (
          <p className="notice">
            {premium ?? "4세대 실손은 최근 1년 동안 받은 비급여(건강보험이 안 되는 진료) 보험금이 100만원을 넘으면, 다음 갱신 때 비급여 특약 보험료가 오를 수 있어요."}
          </p>
        )}
        {spec.notes.length > 0 && (
          <details>
            <summary>이 보험에서 알아 둘 점</summary>
            <ul className="notes">{spec.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            <p className="muted">약관을 단순하게 옮긴 모의 규칙이에요. 실제 보험금은 약관과 심사 결과에 따라 달라져요.</p>
          </details>
        )}
      </details>
    </section>
  );
}

export default async function Home() {
  const ctx = await requireCtx();
  const s = ctx.subject;
  if (s.role !== "senior") redirect("/family");
  const third = !!ctx.delegation;
  const policies = policiesOf(s.id);
  const policy = policies.find((p) => p.status === "active") ?? policies[0];

  // ── 아직 한 번도 찾지 않았다(또는 동의를 거뒀다): 서비스 소개와 동의 ──
  if (!s.linked) {
    const consent = consentOf(s.id);
    const say = third
      ? `${s.name} 님은 아직 조회에 동의하지 않았어요. ${s.name} 님 본인이 동의해야 놓친 보험금을 찾을 수 있어요.`
      : `${s.name} 님, 안녕하세요. 병원에 다녀오고도 청구하지 않은 보험금이 있는지 찾아 드릴게요. 세 가지 조회에 동의하고 놓친 보험금 찾기 단추를 눌러 주세요.`;
    return (
      <>
        <div className="row between greet">
          <h1>{third ? `${s.name} 님의 보험금` : `${s.name} 님, 안녕하세요`}</h1>
          <Speak text={say} />
        </div>
        {consent.revokedAt && (
          // (6차 A18) 동의를 거둔 뒤: 무엇이 남았는지와 다시 동의하면 처음부터 찾는다는 것
          <p className="notice" role="note">
            {koDate(consent.revokedAt.slice(0, 10))}에 조회 동의를 거두셨어요. 다시 찾으려면 아래에서 세 가지 조회에 다시 동의해 주세요 — 처음부터 다시 찾아요.
            {consent.keptClaims > 0 && <> 이미 보낸 청구 {consent.keptClaims}건은 <Link href="/claims">청구 내역</Link>에서 볼 수 있어요.</>}
          </p>
        )}
        {/* (6차 검증 P2·KNOWN-A03) 세 동의 칸과 찾기 단추를 먼저 — 큰 글씨에서도 첫 화면 안에. 서비스 소개는 찾기 단추·설명 아래로 */}
        <Finder
          mode="first" name={s.name} third={third}
          blocked={third ? `처음 조회 동의는 ${s.name} 님 본인만 할 수 있어요. ${s.name} 님이 본인 화면에서 동의하면 여기서도 함께 볼 수 있어요.` : null}
        />
        <h2 className="f-h2">청구이음은 이런 일을 해요</h2>
        <p className="where">우체국보험 앱(모의) 안의 청구이음이에요.</p>
        <ol className="intro">
          <li><span aria-hidden>🔍</span><span>병원·약국에 다녀온 기록을 모아 <strong>아직 청구하지 않은 보험금</strong>을 찾아요.</span></li>
          <li><span aria-hidden>📄</span><span>필요한 서류는 병원이 바로 보내 주거나, <strong>사진을 찍어 올리면</strong> 읽어 드려요.</span></li>
          <li><span aria-hidden>✉️</span><span>청구서를 만들어 드리고, <strong>마지막 보내기는 본인이</strong> 눌러요.</span></li>
        </ol>
        <p className="muted small-print">
          금융위원회가 2027년 1분기에 도입하겠다고 발표한 &lsquo;미청구 보험금 찾기&rsquo;(카드 결제내역 × 신용정보원 청구 이력 대조)에,
          실손24 연결 병원의 진료내역 조회를 더한 모의 화면이에요. 발표된 방식에는 병원 진료내역을 한꺼번에 묻는 단계가 없어, 현금으로 낸 진료는 빠질 수 있어요.
        </p>
        {policy && <PolicyCard policy={policy} third={third} premium={null} />}
      </>
    );
  }

  // ── 찾은 뒤 ──
  const cases = casesOf(s.id);
  const sum = summaryFor(s.id)!;
  const open = cases.filter((c) => c.open);
  const waiting = claimsOf(s.id).filter((c) => c.waitingForOwner);
  const urgent = open.filter((c) => c.urgent).sort((a, b) => a.daysLeft - b.daysLeft);
  const first = urgent[0];
  const offline = [...new Set(open.filter((c) => c.s24Now === "HOSPITAL_OFFLINE" || c.blocked === "HOSPITAL_OFFLINE").map((c) => c.hospitalName))];
  const premium = open.map((c) => c.premium?.message).find((m) => !!m) ?? null;
  const whose = third ? `${s.name} 님이 ` : "";
  const amount = rangeWon(sum.low, sum.high);
  const needWork = sum.needDocs + sum.review;
  const note = estimateNote(open);
  // 지난 찾기에서 진료내역을 조회하지 못한 병원 — 그 병원의 진료는 목록에서 빠졌을 수 있다. 건이 하나도 없는 병원도 알린다
  const unreachable = sum.unreachable.filter((u) => !offline.includes(u.hospitalName));

  // 다음 할 일 하나: 기다리는 청구서(본인) → 기한 임박 → 바로 보낼 수 있는 건 → 서류가 필요한 건 (6차 A03 — 금액 카드보다 위에 둔다)
  // hint 는 화면의 한 문단, doing 은 읽어 주기 끝의 '다음 할 일: …'
  let next: { href: string; label: string; hint: string; doing: string } | null = null;
  if (waiting.length && ctx.canSend) {
    next = {
      href: `/claim/${waiting[0].id}`, label: "준비된 청구서 보내기",
      hint: `${waiting[0].draftedByOther ? `${waiting[0].draftedByName} 님이 ` : ""}청구서를 준비해 두었어요. 확인하고 보내기만 누르면 돼요.`,
      doing: "준비된 청구서를 확인하고 보내기",
    };
  } else if (first) {
    const step = nextStepOf({ ...first, counterDocs: first.counterDocs }, ctx.canDraft);
    next = {
      href: `/gaps/${first.id}`, label: "기한이 가까운 것부터 하기",
      // 사람이 고친 이름은 '(직접 고친 이름 — 확인 전)'을 붙여 글자 그대로 (6차 검증 ADV-01)
      hint: `${deadlineHint(shownName(first), first.deadline, first.daysLeft)} ${step.brief}.`,
      doing: `${shownName(first)} 진료 — ${step.brief}`,
    };
  } else if (sum.sendable > 0) {
    next = {
      href: "/gaps?f=send", label: `바로 보낼 수 있는 ${sum.sendable}건 보기`, hint: "병원이 서류를 직접 보내 줘서, 청구서만 만들면 돼요.",
      doing: `바로 보낼 수 있는 ${sum.sendable}건으로 청구서 만들기`,
    };
  } else if (needWork > 0) {
    next = {
      href: "/gaps?f=docs", label: `서류가 필요한 ${needWork}건 보기`, hint: "병원에서 서류를 받아 사진으로 올리면 돼요.",
      doing: "서류가 필요한 건부터 서류 챙기기",
    };
  }

  const say = sum.open
    ? `${whose}받을 수 있는 돈은 ${amount}, 모두 ${sum.open}건이에요.`
      + (first ? ` 그중 ${shownName(first)} 진료는 청구 기한이 ${daysLeftSay(first.daysLeft)}.` : "")
      + ` 바로 보낼 수 있는 건이 ${sum.sendable}건, 서류가 필요한 건이 ${needWork}건이에요.`
      + (sum.waitMate ? ` 같은 날 다른 건과 함께 보내야 하는 건이 ${sum.waitMate}건 있어요.` : "")
      + (sum.mayNotPay ? ` 받지 못할 수도 있는 건이 ${sum.mayNotPay}건 있어요. 서류를 떼기 전에 먼저 병원에 물어보세요.` : "")
      + (waiting.length ? ` 보내기를 기다리는 청구서가 ${waiting.length}건 있어요.` : "")
      // 읽어 주기에도 어림이라는 단서를 넣는다 — 화면의 작은 글씨만 보지 못하는 분도 듣게 (v3 검토 fidelity-5)
      + (sum.exact ? " 금액은 심사에 따라 달라질 수 있어요." : ` ${estimateCaveat(open)}`)
      + (next ? ` 다음 할 일: ${next.doing}.` : "")
    : `${third ? `${s.name} 님은 ` : ""}지금 받지 못한 보험금이 없어요.${urgentText(sum)}`;

  return (
    <>
      <FreshOnBack renderId={crypto.randomUUID()} />
      <div className="row between">
        <h1>{s.name} 님</h1>
        <Speak text={say} />
      </div>

      {next && (
        <section className="next card" aria-label="다음 할 일">
          <p className="next-hint"><strong>다음 할 일</strong> — {next.hint}</p>
          <Link className="btn primary" href={next.href}>{next.label}</Link>
        </section>
      )}

      {sum.open > 0 ? (
        <section className="card hero" aria-label="받을 수 있는 돈">
          <p>{third ? `${s.name} 님이 받을 수 있는 돈` : "받을 수 있는 돈"}</p>
          <p className="amount">{rangeShort(sum.low, sum.high)}</p>
          {/* 작은 쪽이 0원이면 위의 큰 글씨가 이미 '많게는 …까지'다 — 같은 말을 두 번 쓰지 않고 덧말을 단다 (R3-8) */}
          {isUpTo(sum.low, sum.high) ? <p>{UPTO_HINT}</p> : sum.low !== sum.high && <p>{amount}</p>}
          <p>청구하지 않은 진료 <strong>{sum.open}건</strong></p>
          <MoneyLayers sum={sum} tone="hero" />
          {note && <p className="hero-note">{note}</p>}
        </section>
      ) : (
        <section className="card center">
          <p className="big ok">✓ 놓친 보험금이 없어요</p>
          <p className="muted">병원에 다녀온 뒤 &lsquo;다시 찾기&rsquo;를 누르면 또 살펴봐요.</p>
        </section>
      )}

      {urgent.length > 0 && (
        <section className="card urgent" aria-labelledby="urgent-h">
          <h2 id="urgent-h" className="flat">⏰ 기한이 얼마 남지 않았어요</h2>
          {/* (6차 A18) 법률 근거와 기한을 센 방법은 '자세히'로 — 첫 화면은 기한과 할 일만. (6차 검증 P3) '3년 안에'도 그 안에 */}
          <details className="deadline-why">
            <summary>자세히 — 기한은 어떻게 셌나요?</summary>
            <p className="muted">보험금은 진료받은 날부터 3년 안에 청구해야 받을 수 있어요. {deadlineBasis("outpatient")} 입원은 퇴원한 날로 셌어요 — 모의 규칙이라 보험사 확인이 필요해요.</p>
          </details>
          <ul className="list tight">
            {urgent.slice(0, 3).map((c) => (
              <li key={c.id}>
                <Link href={`/gaps/${c.id}`} className="urgent-row">
                  <span className="row between"><strong>{shownName(c)}</strong><Dday daysLeft={c.daysLeft} urgent /></span>
                  <span className="muted">{koDate(c.date)} · {KIND_LABEL[c.kind]}</span>
                  {c.kind === "inpatient" && <span className="muted">{INPATIENT_DEADLINE}</span>}
                  <span>{c.estimate.exact ? "예상 보험금" : "예상 보험금 (어림)"} <strong className="money">{estimateText(c.estimate)}</strong></span>
                  <span>{koDate(c.deadline)}까지 — <strong>{c.daysLeft}일 남음</strong></span>
                </Link>
              </li>
            ))}
          </ul>
          {urgent.length > 3 && <Link href="/gaps?f=urgent" className="btn ghost">기한이 가까운 {urgent.length}건 모두 보기</Link>}
        </section>
      )}

      {waiting.length > 0 && (
        <section className="card" aria-labelledby="wait-h">
          <h2 id="wait-h" className="flat">✉️ 보내기를 기다리는 청구서 {waiting.length}건</h2>
          <ul className="list tight">
            {waiting.map((cl) => (
              <li key={cl.id}>
                <Link href={`/claim/${cl.id}`} className="linkrow">
                  <span>
                    <strong>{cl.cases.length > 1 ? `${cl.cases[0].hospitalName} 등 ${cl.cases.length}건` : cl.cases[0]?.hospitalName ?? "청구서"}</strong>
                    <br /><span className="muted">{cl.draftedByName} 님이 준비 · {rangeWon(cl.estLow, cl.estHigh)}</span>
                  </span>
                  <span aria-hidden>›</span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="muted">
            {ctx.canSend ? "내용을 확인하고 '보내기'를 누르면 접수돼요." : `마지막 보내기는 ${s.name} 님 본인만 할 수 있어요. ${s.name} 님께 알려 주세요.`}
          </p>
        </section>
      )}

      {sum.open > 0 && (
        <div className="tiles">
          <Link href="/gaps?f=send" className="tile">
            <span className="tile-n">{sum.sendable}<small>건</small></span>
            <span className="tile-t"><span aria-hidden>⚡</span> 바로 보낼 수 있어요</span>
            <span className="muted">{sum.waitMate > 0 ? `같은 날 다른 건과 함께 ${sum.waitMate}건은 따로 셌어요` : "병원이 서류를 보내 줘요"}</span>
          </Link>
          <Link href="/gaps?f=docs" className="tile">
            <span className="tile-n">{needWork}<small>건</small></span>
            <span className="tile-t"><span aria-hidden>📷</span> 서류가 필요해요</span>
            <span className="muted">{sum.review > 0 ? `그중 ${sum.review}건은 읽은 값 확인` : "사진을 올리면 읽어 드려요"}</span>
          </Link>
        </div>
      )}

      {offline.length > 0 && (
        <p className="notice" role="note">
          <strong>⚠ 지금 응답하지 않는 병원이 있어요:</strong> {offline.join(", ")}. 병원 운영시간에 &lsquo;다시 찾기&rsquo;를 누르면 서류를 바로 보낼 수 있어요.
        </p>
      )}
      {unreachable.length > 0 && (
        <div className="notice" role="note">
          <p><strong>⚠ 지난번 찾기에서 진료내역을 조회하지 못한 병원이 있어요</strong></p>
          <ul className="plain">
            {unreachable.map((u) => <li key={u.hospitalId}>{u.hospitalName} — {BLOCK_SHORT[u.reason]}</li>)}
          </ul>
          <p>이 병원의 진료는 목록에서 빠졌을 수 있어요. 병원 운영시간에 아래 &lsquo;다시 찾기&rsquo;를 누르면 다시 물어봐요.</p>
        </div>
      )}

      <section className="card" aria-labelledby="sync-h">
        <h2 id="sync-h" className="flat">병원에 또 다녀오셨나요?</h2>
        <p className="muted">
          마지막으로 찾은 때: {sum.lastSyncAt ? new Date(sum.lastSyncAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "long", timeStyle: "short" }) : "-"}
        </p>
        <Finder mode="again" name={s.name} third={third} blocked={null} />
      </section>

      <Link href="/upload" className="card linkcard">📷 목록에 없는 진료가 있나요? 영수증 사진 올리기 ›</Link>
      {!third && <Link href="/assistant" className="card linkcard">💬 궁금한 것은 도우미에게 물어보세요 ›</Link>}

      {policy && <PolicyCard policy={policy} third={third} premium={premium} />}
      {/* (6차 A18) 내 정보 — 조회 동의한 날·범위·마지막으로 찾은 날, 동의 거두기 */}
      <Link href="/me" className="card linkcard">👤 {third ? `${s.name} 님의 정보` : "내 정보"} — 조회 동의 확인·거두기 ›</Link>
      {/* (6차 A18) 사칭 연락 경고 — 일반 원칙과 공공 신고 번호(112·1332)만 */}
      <NoScamCard />
      {sum.skipped > 0 && (
        <p className="muted">
          청구 대상이 아닌 진료 {sum.skipped}건(이미 청구했거나 내가 내는 몫보다 적은 진료 등)은 <Link href="/gaps#skipped">받을 돈 목록 아래</Link>에서 사유와 함께 볼 수 있어요.
        </p>
      )}
      <p className="muted small-print">우체국보험 앱(모의) 안의 청구이음 · 금액은 모의 산식으로 계산한 예상이며 실제 지급액은 약관과 심사에 따라 달라져요.</p>
    </>
  );
}
