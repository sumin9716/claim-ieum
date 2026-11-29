import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/consoles/AutoRefresh";
import { CLAIM_KIND_LABEL, CLAIM_TAG, DOC_SOURCE_LABEL, REVIEW_STATUS, kst } from "@/components/consoles/labels";
import { Crumbs } from "@/components/consoles/Shell";
import { won } from "@/lib/format";
import {
  PAID_AFTER_SEC, PAY_BUSINESS_DAYS, PAY_BUSINESS_DAYS_IF_INVESTIGATED, REVIEW_AFTER_SEC, STAGE_LABELS, getClaim, getReview, payDueDate,
} from "@/lib/insurer";
import { maskName } from "@/lib/silson24";
import { DOC_LABEL, type ClaimStatus, type DocType } from "@/lib/types";

export const dynamic = "force-dynamic";

const STAGES: ClaimStatus[] = ["received", "reviewing", "paid"];
const docLabel = (t: string) => (Object.hasOwn(DOC_LABEL, t) ? DOC_LABEL[t as DocType] : t === "unknown" ? "알 수 없는 서류" : t);

/** 접수 건 상세: 청구 건, 서류, 서류 검토 결과, 지급 계좌 */
export default async function ClaimDetail({ params }: { params: Promise<{ receiptNo: string }> }) {
  const { receiptNo } = await params;
  const c = getClaim(decodeURIComponent(receiptNo));
  if (!c) notFound();
  const review = getReview(c.receiptNo);
  const at = STAGES.indexOf(c.status);
  const paidSum = c.cases.reduce((n, x) => n + x.paid, 0);

  return (
    <>
      <Crumbs items={[["접수함", "/insurer"], [c.receiptNo]]} />
      <div className="c-head">
        <div>
          <h1><span className="mono">{c.receiptNo}</span> <span className={CLAIM_TAG[c.status]}>{STAGE_LABELS[c.status].label}</span></h1>
          <p className="muted">{STAGE_LABELS[c.status].real}</p>
        </div>
        <AutoRefresh seconds={5} />
      </div>
      {c.waitingForReview && c.status !== "received" && (
        <p className="notice info" role="status">받은 서류를 읽는 중이라 지급을 미뤄 두었습니다. 서류 검토 결과가 붙으면 그 금액으로 지급합니다.</p>
      )}

      <ol className="c-progress" aria-label="처리 단계">
        {STAGES.map((s, i) => (
          <li key={s} className={i < at ? "done" : i === at ? "done now" : undefined} aria-current={i === at ? "step" : undefined}>{STAGE_LABELS[s].label}</li>
        ))}
      </ol>
      <p className="muted">
        시연용 진행: 접수 {REVIEW_AFTER_SEC}초 뒤 ‘심사 중’, {PAID_AFTER_SEC}초 뒤 ‘지급 완료’로 넘어갑니다(시간 경과로 흉내).
        실손24로 받은 서류가 있는 건은 서류를 다 읽은 검토 결과가 붙기 전에는 시간이 지나도 ‘심사 중’에 머뭅니다(어림 금액으로 지급하지 않음).
        실제라면 접수 후 {PAY_BUSINESS_DAYS}영업일인 <strong>{c.payDue ?? payDueDate(c.receivedAt)}</strong>까지, 조사가 필요하면 {PAY_BUSINESS_DAYS_IF_INVESTIGATED}영업일인{" "}
        {payDueDate(c.receivedAt, PAY_BUSINESS_DAYS_IF_INVESTIGATED)}까지 지급합니다(토·일만 쉬는 날로 친 모의 계산).
      </p>

      <div className="c-stats">
        <div className="c-stat"><span>청구 건</span><b>{c.cases.length}건</b><small>낸 돈 {won(paidSum)}</small></div>
        <div className="c-stat"><span>청구서의 예상 보험금</span><b>{won(c.estAmount)}</b></div>
        <div className="c-stat em"><span>서류로 확정한 금액</span><b>{review ? won(review.payable) : "읽는 중"}</b></div>
        <div className="c-stat"><span>지급</span><b>{c.paidAmount != null ? won(c.paidAmount) : "지급 전"}</b></div>
      </div>

      <div className="c-cols2">
        <div className="card">
          <h2>접수 정보</h2>
          <dl className="kv">
            <dt>접수 시각</dt><dd>{kst(c.receivedAt)}</dd>
            <dt>피보험자</dt><dd>{maskName(c.insuredName)} <span className="muted">(가림)</span></dd>
            <dt>상품</dt><dd>{c.product}</dd>
            <dt>계약 번호</dt><dd className="mono">{c.policyId}</dd>
            <dt>청구서 번호</dt><dd className="mono">{c.claimId}</dd>
            <dt>작성자</dt>
            <dd>{c.draftedByName ? <><span className="tag warn">가족 작성</span> {c.draftedByName} → 본인이 전송</> : "본인이 작성·전송"}</dd>
            <dt>실손24 전송번호</dt>
            <dd>{c.transmissionNo ? <Link className="mono" href="/silson24#transmissions">{c.transmissionNo}</Link> : <span className="muted">없음 — 사진으로 낸 서류만 있는 청구</span>}</dd>
          </dl>
        </div>
        <div className="card">
          <h2>지급 계좌</h2>
          <p style={{ fontSize: "1.1rem" }}><strong>{c.account}</strong> <span className="tag ok">본인 명의로 고정</span></p>
          <p className="muted">
            보험금은 계약자 본인 명의 계좌로만 지급합니다. 가족이 청구서를 작성했더라도 계좌를 바꿀 수 없고, 청구서의 계좌가 본인 계좌와 다르면 접수하지 않습니다.
          </p>
          <dl className="kv">
            <dt>지급 상태</dt>
            <dd>{c.paidAmount != null ? <><strong>{won(c.paidAmount)}</strong> 지급 완료 (시연)</> : "지급 전"}</dd>
            <dt>실제 지급 기한</dt><dd>{c.payDue ?? payDueDate(c.receivedAt)} <span className="muted">(접수 후 {PAY_BUSINESS_DAYS}영업일)</span></dd>
          </dl>
        </div>
      </div>

      <h2>청구 건 ({c.cases.length}건)</h2>
      <div className="scroll for-rtable">
        <table className="table rtable">
          <thead><tr><th>요양기관</th><th>진료일</th><th>구분</th><th className="num">낸 돈</th><th className="num">청구서의 예상 보험금</th></tr></thead>
          <tbody>
            {c.cases.map((x, i) => (
              <tr key={i}>
                <td className="lead">{x.hospitalName}</td>
                <td data-label="진료일" className="nowrap">{x.date}</td>
                <td data-label="구분">{CLAIM_KIND_LABEL[x.kind] ?? x.kind}</td>
                <td data-label="낸 돈" className="num">{won(x.paid)}</td>
                <td data-label="예상 보험금" className="num">{won(x.estimate)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td className="lead" colSpan={3}>합계</td>
              <td data-label="낸 돈" className="num">{won(paidSum)}</td>
              <td data-label="예상 보험금" className="num">{won(c.cases.reduce((n, x) => n + x.estimate, 0))}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      <h2>받은 서류 ({c.docs.length}장)</h2>
      {c.docs.length === 0 ? (
        <div className="c-empty"><strong>서류 목록이 비어 있습니다</strong><p>청구서에 서류가 딸려 오지 않았습니다.</p></div>
      ) : (
        <div className="scroll for-rtable">
          <table className="table rtable">
            <thead><tr><th>서류 종류</th><th>출처</th><th>해시 (SHA-256)</th></tr></thead>
            <tbody>
              {c.docs.map((d, i) => (
                <tr key={i}>
                  <td className="lead">{docLabel(d.docType)}</td>
                  <td data-label="출처"><span className={d.source === "s24" ? "tag" : "tag warn"}>{DOC_SOURCE_LABEL[d.source] ?? d.source}</span></td>
                  <td data-label="해시" className="mono">{d.sha256 ? `${d.sha256.slice(0, 12)}…${d.sha256.slice(-6)}` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted">접수 건에는 서류의 종류·출처·해시만 남깁니다. 실손24로 온 서류의 해시는 실손24 전송 이력의 해시와 같아 두 기록을 맞춰 볼 수 있습니다.</p>

      <h2>서류 검토 결과</h2>
      {!review ? (
        <div className="c-empty" role="status">
          <strong>서류를 읽는 중</strong>
          <p>받은 서류를 판독(OCR)해 금액을 확정하고 있습니다. 끝나면 서류별 판정과 계산 근거가 여기에 붙습니다.</p>
        </div>
      ) : (
        <div className="c-cols2">
          <div className="card">
            <h3>확정 금액 계산 {c.reviewedAt && <span className="muted">· {kst(c.reviewedAt)} 검토</span>}</h3>
            <dl className="c-sum">
              {review.lines.map((l, i) => (
                <FragmentRow key={i} label={l.label} amount={l.amount} />
              ))}
              <dt className="total">서류로 확정한 지급 예정액</dt><dd className="total">{won(review.payable)}</dd>
            </dl>
            {review.payable !== c.estAmount && (
              <p className="muted">청구서의 예상 보험금 {won(c.estAmount)}과 {won(Math.abs(review.payable - c.estAmount))} 차이가 납니다 — 서류를 읽기 전에는 낸 돈만 알았기 때문입니다.</p>
            )}
            <h3>보상 제외 · 주의</h3>
            {review.flags.length === 0 ? <p className="muted">주의할 점이 없습니다.</p> : (
              <ul className="dots">{review.flags.map((f, i) => <li key={i}>{f}</li>)}</ul>
            )}
          </div>
          <div className="card">
            <h3>서류별 판정 ({review.docs.length}장)</h3>
            {review.docs.length === 0 ? <p className="muted">판정한 서류가 없습니다.</p> : (
              <ul className="list">
                {review.docs.map((d, i) => {
                  const s = REVIEW_STATUS[d.status] ?? { label: d.status, tag: "tag gray" };
                  return (
                    <li key={i}>
                      <div className="row between"><strong>{docLabel(d.docType)}</strong><span className={s.tag}>{s.label}</span></div>
                      {d.issues.length > 0 && <ul className="dots muted">{d.issues.map((x, k) => <li key={k}>{x}</li>)}</ul>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function FragmentRow({ label, amount }: { label: string; amount: number }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{amount < 0 ? `−${won(-amount)}` : won(amount)}</dd>
    </>
  );
}
