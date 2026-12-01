import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/consoles/AutoRefresh";
import { CLAIM_KIND_LABEL, CLAIM_TAG, DOC_SOURCE_LABEL, REVIEW_STATUS, kst } from "@/components/consoles/labels";
import { Crumbs } from "@/components/consoles/Shell";
import { StaffCheckButton } from "@/components/consoles/StaffCheckButton";
import { AdvanceDemoButton } from "@/components/consoles/AdvanceDemoButton";
import { rangeText, won } from "@/lib/format";
import {
  PAID_AFTER_SEC, PAY_BUSINESS_DAYS, PAY_BUSINESS_DAYS_IF_INVESTIGATED, REVIEW_AFTER_SEC, STAFF_AFTER_SEC, STAGE_LABELS, claimDetail, getClaim, payDueDate,
  reviewTotalLabel,
} from "@/lib/insurer";
import { maskName } from "@/lib/silson24";
import { DOC_LABEL, type ClaimStatus, type DocType } from "@/lib/types";

export const dynamic = "force-dynamic";

const STAGES: ClaimStatus[] = ["received", "reviewing", "paid"];
/**
 * 청구인이 보낸 금액: 확정액, 어림 범위, 또는 없음 (어림의 작은 쪽을 청구 금액처럼 보이지 않게 — v3 2차 검토 R2-11).
 * 범위는 청구이음과 같은 말(format.rangeText — 작은 쪽이 0원이면 '많게는 …까지', v3 4차 검토 R4-3)
 */
const claimantAmount = (amount: number | null, range: { low: number; high: number } | null | undefined) =>
  amount != null ? won(amount) : range ? `${rangeText(range.low, range.high)} (어림)` : "청구인 어림 없음 — 서류로 산정";
const docLabel = (t: string) => (Object.hasOwn(DOC_LABEL, t) ? DOC_LABEL[t as DocType] : t === "unknown" ? "알 수 없는 서류" : t);

/** 접수 건 상세: 청구 건, 서류, 서류 검토 결과, 지급 계좌 */
export default async function ClaimDetail({ params }: { params: Promise<{ receiptNo: string }> }) {
  const { receiptNo } = await params;
  const c = getClaim(decodeURIComponent(receiptNo));
  if (!c) notFound();
  // 저장된 검토 결과(getReview)가 아니라 접수 건에 실린 것 — 지급 뒤에는 합계 줄 이름이 바뀐다 (접수함과 같은 규칙, v3 4차 검토 R4-2)
  const review = c.review;
  const at = STAGES.indexOf(c.status);
  const paidSum = c.cases.reduce((n, x) => n + x.paid, 0);
  const checks = claimDetail(c.receiptNo)?.checks ?? [];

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
      {c.staffCheck === "needed" ? (
        <div className="notice" role="status">
          {review?.holds?.length && !review.docs.some((d) => d.status === "failed") && review.state !== "unreadable" ? (
            <>
              {/* v3 3차 검토 R3-1·R3-2: 다 읽었지만 사람이 확인할 것이 남은 검토 결과 */}
              <p><strong>담당자 확인 필요(모의)</strong> — 서류 검토 결과에 사람이 확인할 것이 있어 지급을 멈춰 두었습니다.
                청구인이 청구이음에서 서류를 확인하면 검토 결과가 다시 붙고, 모두 확정되면 그 금액으로 지급합니다.
                담당자가 확인하면 병원 진료비 내역(원본 기록)으로 금액을 정해 지급합니다. 어림 금액이나 청구인이 고친 금액으로는 지급하지 않습니다.</p>
              <ul className="dots">{review.holds.map((h, i) => <li key={i}>{h.text}</li>)}</ul>
            </>
          ) : (
            <p><strong>담당자 확인 필요(모의)</strong> — 받은 서류를 읽지 못해 지급을 멈춰 두었습니다
              {review ? " (서류 검토 결과에 읽지 못한 서류가 있음)" : ` (접수 뒤 ${STAFF_AFTER_SEC / 60}분이 지나도 서류 검토 결과가 없음)`}.
              {/* 사진 서류만 낸 청구에는 실손24로 받은 서류가 없다 (v3 5차 검토 L5-7) */}
              담당자가 원본 서류를 확인하면, {c.transmissionNo ? "실손24로 받은 서류의 원본 기록(병원 진료비 내역)" : "병원 진료비 내역(원본 기록)"}으로 금액을 정해 지급합니다. 어림 금액으로는 지급하지 않습니다.</p>
          )}
          <StaffCheckButton receiptNo={c.receiptNo} />
          <p className="muted">시연용 단추입니다. 실제로는 보험사 담당자가 서류 원본을 보고 심사하며, 보통 며칠이 걸릴 수 있습니다(모의 안내).</p>
        </div>
      ) : c.waitingForReview && c.status !== "received" && (
        <p className="notice info" role="status">받은 서류를 읽는 중이라 지급을 미뤄 두었습니다. 서류 검토 결과가 붙으면 그 금액으로 지급합니다.</p>
      )}

      <ol className="c-progress" aria-label="처리 단계">
        {STAGES.map((s, i) => (
          <li key={s} className={i < at ? "done" : i === at ? "done now" : undefined} aria-current={i === at ? "step" : undefined}>{STAGE_LABELS[s].label}</li>
        ))}
      </ol>
      {/* (6차 A19) 시연: 기다리지 않고 다음 단계로 — 지급 규칙은 그대로(검토 결과를 기다리거나 담당자 확인이 필요하면 단추를 두지 않는다) */}
      {c.status !== "paid" && c.staffCheck !== "needed" && !(c.status === "reviewing" && c.waitingForReview) && (
        <AdvanceDemoButton receiptNo={c.receiptNo} next={STAGE_LABELS[STAGES[Math.min(at + 1, STAGES.length - 1)]].label} />
      )}
      <p className="muted">
        시연용 진행: 접수 {REVIEW_AFTER_SEC}초 뒤 ‘심사 중’, {PAID_AFTER_SEC}초 뒤 ‘지급 완료’로 넘어갑니다(시간 경과로 흉내).
        실손24로 받은 서류가 있는 건은 서류를 다 읽은 검토 결과가 붙기 전에는 시간이 지나도 ‘심사 중’에 머뭅니다(어림 금액으로 지급하지 않음).
        서류를 끝내 읽지 못하거나, 검토 결과에 사람이 확인할 것(확인이 필요한 서류·금액을 정하지 못한 진료·청구인이 고친 금액 — 카드 결제액과 다르거나 견줄 결제 기록이 없음)이 있으면
        ‘담당자 확인 필요(모의)’가 되고, 담당자 확인을 마치면 원본 기록(병원 진료비 내역)으로 금액을 정해 지급합니다.
        실제라면 접수 후 {PAY_BUSINESS_DAYS}영업일인 <strong>{c.payDue ?? payDueDate(c.receivedAt)}</strong>까지, 조사가 필요하면 {PAY_BUSINESS_DAYS_IF_INVESTIGATED}영업일인{" "}
        {payDueDate(c.receivedAt, PAY_BUSINESS_DAYS_IF_INVESTIGATED)}까지 지급합니다(토·일만 쉬는 날로 친 모의 계산).
      </p>

      <div className="c-stats">
        <div className="c-stat"><span>청구 건</span><b>{c.cases.length}건</b><small>낸 돈 {won(paidSum)}</small></div>
        <div className="c-stat"><span>청구서의 예상 보험금</span><b>{claimantAmount(c.estAmount, c.estRange)}</b></div>
        <div className="c-stat em">
          <span>{c.staff ? "담당자가 원본으로 정한 금액" : "서류로 확정한 금액"}</span>
          <b>{c.staff ? won(c.staff.payable) : review && c.staffCheck !== "needed" ? won(review.payable) : c.staffCheck === "needed" ? "담당자 확인 필요" : "읽는 중"}</b>
        </div>
        <div className="c-stat"><span>지급</span><b>{c.paidAmount != null ? won(c.paidAmount) : "지급 전"}</b></div>
      </div>

      {/* (6차 A10) 담당자 점검표 — 같은 진료·이상 신호·금액·출처·전송을 한눈에. 확인할 줄은 눈에 띄게, 자동 거절은 없다(모의) */}
      {checks.length > 0 && (
        <section className="card" aria-labelledby="checks-h">
          <h2 id="checks-h">점검표 (모의)</h2>
          <ul className="c-checks">
            {checks.map((k) => (
              <li key={k.id} className={k.ok ? "ok" : "bad"}>
                <span className={`tag ${k.ok ? "ok" : "warn"}`}>{k.ok ? "✓ 이상 없음" : "⚠ 확인 필요"}</span>{" "}
                <strong>{k.label}</strong>
                {k.note && <><br /><span className="muted">{k.note}</span></>}
              </li>
            ))}
          </ul>
          <p className="muted">청구이음과 가상 우체국보험이 붙인 모의 점검입니다. &lsquo;확인 필요&rsquo; 줄이 있어도 자동으로 거절하지 않고, 담당자가 원본 서류로 확인합니다.</p>
        </section>
      )}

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
                <td data-label="예상 보험금" className="num">{claimantAmount(x.estimate, x.estimateRange)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td className="lead" colSpan={3}>합계</td>
              <td data-label="낸 돈" className="num">{won(paidSum)}</td>
              <td data-label="예상 보험금" className="num">{claimantAmount(c.estAmount, c.estRange)}</td>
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

      {c.staff && (
        <>
          <h2>담당자 확인 (모의) <span className="tag ok">원본 기록으로 산정</span></h2>
          <div className="card">
            <h3>지급액 계산 <span className="muted">· {kst(c.staff.at)} 확인</span></h3>
            <dl className="c-sum">
              {c.staff.lines.map((l, i) => <FragmentRow key={i} label={l.label} amount={l.amount} />)}
              <dt className="total">담당자가 정한 지급액</dt><dd className="total">{won(c.staff.payable)}</dd>
            </dl>
            <ul className="dots">{c.staff.flags.map((f, i) => <li key={i}>{f}</li>)}</ul>
          </div>
        </>
      )}

      <h2>서류 검토 결과</h2>
      {!review ? (
        <div className="c-empty" role="status">
          <strong>서류를 읽는 중</strong>
          <p>받은 서류를 판독(OCR)해 금액을 확정하고 있습니다. 끝나면 서류별 판정과 계산 근거가 여기에 붙습니다.</p>
        </div>
      ) : (
        <div className="c-cols2">
          <div className="card">
            {/* 지급해도 되는 결과가 아니면 '확정'이라고 하지 않는다 (v3 5차 검토 D5-2) */}
            <h3>{!c.staff && c.status !== "paid" && c.waitingForReview ? "금액 계산 (확정 전)" : "확정 금액 계산"} {c.reviewedAt && <span className="muted">· {kst(c.reviewedAt)} 검토</span>}</h3>
            <dl className="c-sum">
              {review.lines.map((l, i) => (
                <FragmentRow key={i} label={l.label} amount={l.amount} />
              ))}
              <dt className="total">{reviewTotalLabel(c)}</dt><dd className="total">{won(review.payable)}</dd>
            </dl>
            {c.estAmount != null && review.payable !== c.estAmount && (
              <p className="muted">청구서의 예상 보험금 {won(c.estAmount)}과 {won(Math.abs(review.payable - c.estAmount))} 차이가 납니다 — 서류를 읽기 전에는 낸 돈만 알았기 때문입니다.</p>
            )}
            {c.estAmount == null && <p className="muted">청구인이 보낸 금액은 서류를 읽기 전의 어림이라 청구 금액으로 쓰지 않았습니다 — 서류로 산정합니다.</p>}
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
