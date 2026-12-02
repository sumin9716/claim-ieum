import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionButton, FreshOnBack } from "@/components/Actions";
import { Speak } from "@/components/Speak";
import { CONSENT_LABEL, consentOf } from "@/lib/claims";
import { kstDate } from "@/lib/db";
import { koDate } from "@/lib/format";
import { requireCtx } from "@/lib/session";

/**
 * 화면에 보이는 날: 감사 기록의 시각(UTC ISO)을 한국 날짜로. ISO 의 앞 10자는 UTC 날짜라 한국 시각 0~9시에는 하루 앞 날짜가 된다
 * (0시 30분에 동의하면 전날로 보였다)
 */
const dayOf = (iso: string | null) => (iso ? koDate(kstDate(new Date(iso))) : "—");

/**
 * 내 정보 — 조회 동의: 동의한 날·범위·마지막으로 찾은 날, 쓰는 곳(가입 권유·광고에 쓰지 않음), 동의 거두기.
 * 거두기는 본인만. 무엇이 지워지고 무엇이 남는지를 누르기 전에 먼저 보여 준다(모의 규칙 — src/lib/claims/consent.ts).
 */
export default async function MyInfo() {
  const ctx = await requireCtx();
  const s = ctx.subject;
  if (s.role !== "senior") redirect("/family");
  const third = !!ctx.delegation;
  const c = consentOf(s.id);
  const whose = third ? `${s.name} 님의` : "내";
  const say = c.given
    ? `${s.name} 님은 ${dayOf(c.at)}에 세 가지 조회에 동의했어요. 마지막으로 찾은 날은 ${dayOf(c.lastFoundAt)}이에요. 이 정보는 보험 가입 권유나 광고에 쓰지 않아요.`
    : c.revokedAt
      ? `${s.name} 님은 ${dayOf(c.revokedAt)}에 조회 동의를 거뒀어요. 다시 찾으려면 처음 화면에서 다시 동의하면 돼요.`
      : `${s.name} 님은 아직 조회에 동의하지 않았어요.`;
  return (
    <>
      <FreshOnBack renderId={crypto.randomUUID()} />
      <div className="row between">
        <h1>{third ? `${s.name} 님의 정보` : "내 정보"}</h1>
        <Speak text={say} />
      </div>

      <section className="card" aria-labelledby="consent-h">
        <h2 id="consent-h" className="flat">{whose} 조회 동의</h2>
        {c.given ? (
          <>
            <dl className="fields">
              <dt>동의한 날</dt><dd>{dayOf(c.at)}</dd>
              <dt>마지막으로 찾은 날</dt><dd>{dayOf(c.lastFoundAt)}</dd>
            </dl>
            <p><strong>동의한 범위</strong></p>
            <ul className="plain">
              {c.scopes.map((k) => <li key={k}>✓ {CONSENT_LABEL[k].title} <span className="muted">— {CONSENT_LABEL[k].from}</span></li>)}
            </ul>
            <p className="notice" role="note">
              이 정보는 <strong>놓친 보험금을 찾고 청구하는 데만</strong> 써요. <strong>보험 가입 권유·광고에는 쓰지 않아요.</strong>
            </p>
          </>
        ) : c.revokedAt ? (
          <>
            <p><strong>{dayOf(c.revokedAt)}에 조회 동의를 거뒀어요.</strong> 찾아 둔 진료와 준비 중이던 청구서·서류 사진은 지웠어요.</p>
            {c.keptClaims > 0 && <p>이미 보낸 청구 {c.keptClaims}건은 보험사 기록이라 그대로 두었고, 지급까지 진행돼요. <Link href="/claims">청구 내역 보기</Link></p>}
            {/* '이미 다른 곳에서 청구했어요' 표시는 원본 진료 열쇠와 표시만 남겼다 — 다시 찾아도 받을 돈으로 잡히지 않는다 */}
            {c.elsewhereMarked > 0 && (
              <p>{`다른 곳에서 청구했다고 알려 주신 ${c.elsewhereMarked}건은 그 표시만 남겨 두었어요(모의 규칙). 다시 찾아도 그 진료는 받을 돈으로 잡히지 않고, 진료 화면에서 되돌릴 수 있어요.`}</p>
            )}
            <p>다시 찾으려면 처음 화면에서 세 가지 조회에 다시 동의해 주세요. 처음부터 다시 찾아요.</p>
            <Link className="btn primary" href="/home">처음 화면으로</Link>
          </>
        ) : (
          <>
            <p>아직 조회에 동의하지 않았어요. 처음 화면에서 동의하고 놓친 보험금을 찾을 수 있어요.</p>
            <Link className="btn primary" href="/home">처음 화면으로</Link>
          </>
        )}
      </section>

      {c.given && (
        <section className="card" aria-labelledby="revoke-h">
          <h2 id="revoke-h" className="flat">조회 동의 거두기</h2>
          <p>동의를 거두면 이렇게 돼요.</p>
          <ul className="notes">
            <li>찾아 둔 진료 목록과 <strong>준비 중인 청구서</strong>를 지워요.</li>
            <li>올린 <strong>서류 사진</strong>도 지워요.</li>
            <li>
              <strong>이미 보낸 청구{c.keptClaims ? ` ${c.keptClaims}건은` : "는"}</strong> 보험사 기록이라 그대로 두고, <strong>지급까지 진행돼요.</strong>
            </li>
            {/* 사용자가 밝힌 청구 사실은 표시만 남긴다 — 다시 찾을 때 같은 진료가 두 번 청구되지 않게 */}
            {c.elsewhereMarked > 0 && (
              <li>{`다른 곳에서 청구했다고 알려 주신 ${c.elsewhereMarked}건은 같은 진료가 다시 받을 돈으로 잡히지 않도록 그 표시만 남겨요(모의 규칙).`}</li>
            )}
            <li>가족 연결은 그대로예요. 연결된 가족에게 알려 드려요.</li>
            <li>다시 동의하면 처음부터 다시 찾아요.</li>
          </ul>
          <p className="muted">무엇을 지우고 남기는지는 이 시연의 모의 규칙이에요.</p>
          {third ? (
            <p className="notice" role="note">조회 동의는 {s.name} 님 본인만 거둘 수 있어요.</p>
          ) : (
            <ActionButton
              path="/api/consent" method="DELETE" className="btn secondary" busyText="거두는 중…"
              confirmText="조회 동의를 거둘까요? 찾아 둔 진료와 준비 중인 청구서, 올린 서류 사진을 지워요. 이미 보낸 청구는 그대로 지급까지 진행돼요."
            >
              조회 동의 거두기
            </ActionButton>
          )}
        </section>
      )}
    </>
  );
}
