/**
 * 받을 돈 화면들이 함께 쓰는 작은 표시 부품 (상태 없음 — 서버·클라이언트 어디서나 쓴다).
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { koDate, won } from "@/lib/format";
import type { Estimate } from "@/lib/types";
import { easyLine } from "../flow/text";
import { ddayLabel, ddayWords, estimateText, roughWhy, selfShareText, type RouteInfo } from "./text";

/** 기한 표시. 임박은 색과 함께 시계 그림·글자로도 알린다 */
export function Dday({ daysLeft, urgent }: { daysLeft: number; urgent: boolean }) {
  return (
    <span className={`dday${urgent ? " urgent" : ""}`}>
      {urgent && <span aria-hidden>⏰ </span>}
      <span aria-hidden>{ddayLabel(daysLeft)}</span>
      <span className="sr">청구 기한 {ddayWords(daysLeft)}{urgent ? " — 서둘러야 해요" : ""}</span>
    </span>
  );
}

/** 서류를 구하는 길 한 줄 */
export function RouteLine({ route, withWhy = true }: { route: RouteInfo; withWhy?: boolean }) {
  return (
    <p className={`route ${route.tone}`}>
      <span className="route-label"><span aria-hidden>{route.icon}</span> {route.label}</span>
      {withWhy && <span className="route-why">{route.why}</span>}
    </p>
  );
}

/**
 * 예상 보험금의 계산 과정. 한 줄 식(낸 돈 − 내가 내는 몫 = 받을 돈)을 먼저 보여 주고,
 * 본체가 준 계산 줄(estimate.lines)과 주의 문구(notes)는 펼쳐서 본다.
 */
export function Calc({ paid, estimate, planLabel, extra, open = false, receiptRead = false, third = false }: {
  /** 가족이 어르신 화면에서 보고 있는가 ('내가 내는 몫' → '본인이 내는 몫') */
  third?: boolean;
  paid: number; estimate: Estimate; planLabel: string | null; extra?: ReactNode; open?: boolean;
  /** 영수증은 이미 읽었는가 (그래도 어림이면 세부내역서 같은 다른 서류가 모자란 것이다) */
  receiptRead?: boolean;
}) {
  const last = estimate.lines.length - 1;
  const share = third ? "본인이 내는 몫" : "내가 내는 몫";
  // 왜 아직 어림인지: 범위의 근거 또는 기다리는 같은 날 짝 건 (v3 2차 검토 R2-11 · R2-13)
  const why = roughWhy(estimate, { receiptRead });
  return (
    <div className="calc">
      <p className="calc-eq" aria-label={`낸 돈 ${won(paid)}에서 ${share} ${selfShareText(paid, estimate)}을 빼면 받을 돈은 ${estimateText(estimate)}`}>
        <span><small>낸 돈</small>{won(paid)}</span>
        <b aria-hidden>−</b>
        <span><small>{share}</small>{selfShareText(paid, estimate)}</span>
        <b aria-hidden>=</b>
        <span className="res"><small>받을 돈</small>{estimateText(estimate)}</span>
      </p>
      {/* 같은 날 짝 건을 기다리는 어림이면 그 건으로 가는 단추가 있어 펼쳐 둔다. 그 밖의 어림 까닭·'내가 내는 몫' 뜻은 보조 글이라
          '계산 펼쳐 보기' 안에 둔다 — 제목의 '(어림)'이 먼저 알린다 (6차 검증 P3) */}
      {why && why.partners.length > 0 && (
        <p className="rough-why" role="note">
          <span aria-hidden>ℹ️ </span>{why.text}
          {why.partners.map((m) => (
            <Link key={m.caseId} className="btn ghost small" href={`/gaps/${m.caseId}`}>
              {m.hospitalName} 건 보기 <span className="sr">({koDate(m.date)})</span>
            </Link>
          ))}
        </p>
      )}
      <details open={open}>
        <summary>계산 펼쳐 보기{why && why.partners.length === 0 ? " — 왜 어림인가요?" : ""}</summary>
        {why && why.partners.length === 0 && <p className="rough-why"><span aria-hidden>ℹ️ </span>{why.text}</p>}
        <p className="muted">
          &lsquo;{share}&rsquo;은 보험이 있어도 가입자가 직접 내기로 약속한 돈(자기부담금)이에요.
        </p>
        <table className="calc-lines">
          <tbody>
            {estimate.lines.map((l, i) => (
              <tr key={`${l.label}-${i}`} className={i === last ? "total" : undefined}>
                {/* 청구 진행 화면(CalcLines)과 같은 쉬운 말로 — '공제'·'급여' 같은 약관 말 대신 */}
                <th scope="row">{easyLine(l.label)}</th>
                {/* 마지막 줄(예상 보험금)은 범위일 수 있다 */}
                <td>{i === last && !estimate.exact ? estimateText(estimate) : l.amount < 0 ? `−${won(-l.amount)}` : won(l.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {planLabel && <p className="muted">적용한 약관: {planLabel}</p>}
        {extra}
        {estimate.notes.length > 0 && (
          <ul className="notes">
            {estimate.notes.map((n) => <li key={n}>{n}</li>)}
          </ul>
        )}
      </details>
    </div>
  );
}

/**
 * 합계 두 겹 (6차 A02): '받을 것이 분명한 돈'(받지 못할 수도 있는 건을 뺀 어림의 작은 쪽 합 — Summary.sure)과
 * '받지 못할 수도 있는 돈'(그런 건 수와 큰 쪽 합 — Summary.mayNotPay·mayNotPayHigh). 같은 진료로 보여 한 번만 센 건(notCounted)도 알린다.
 * 받지 못할 수도 있는 건도, 한 번만 센 건도 없으면 그리지 않는다(합계 한 줄로 충분하다).
 */
export function MoneyLayers({ sum, tone = "plain" }: {
  sum: { sure: number; mayNotPay: number; mayNotPayHigh: number; notCounted: number };
  /** hero: 처음 화면의 짙은 금액 카드 안 */
  tone?: "plain" | "hero";
}) {
  if (sum.mayNotPay === 0 && sum.notCounted === 0) return null;
  return (
    <div className={`layers ${tone}`}>
      <dl>
        <div>
          <dt>받을 것이 분명한 돈</dt>
          <dd>{sum.sure > 0 ? `약 ${won(sum.sure)}` : "서류를 읽어야 알 수 있어요"}</dd>
        </div>
        {sum.mayNotPay > 0 && (
          <div>
            <dt>받지 못할 수도 있는 돈</dt>
            <dd>{sum.mayNotPay}건, 많게는 {won(sum.mayNotPayHigh)}</dd>
          </div>
        )}
      </dl>
      {sum.mayNotPay > 0 && <p className="layers-note">받지 못할 수도 있는 건은 서류를 떼기 전에 먼저 병원에 물어보세요.</p>}
      {sum.notCounted > 0 && <p className="layers-note">같은 진료로 보이는 {sum.notCounted}건은 받을 돈 합계에 한 번만 셌어요.</p>}
    </div>
  );
}
