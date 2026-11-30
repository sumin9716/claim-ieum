import Link from "next/link";
import { AutoRefresh } from "@/components/consoles/AutoRefresh";
import { CLAIM_TAG, kst } from "@/components/consoles/labels";
import { rangeText, won } from "@/lib/format";
import {
  ONLINE_CLAIM_LIMIT, PAID_AFTER_SEC, PAY_BUSINESS_DAYS, PAY_BUSINESS_DAYS_IF_INVESTIGATED, PROCESS_STEPS, REVIEW_AFTER_SEC, STAGE_LABELS, inbox,
  reviewAmountKind,
} from "@/lib/insurer";
import { maskName } from "@/lib/silson24";
import type { ClaimStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

const STAGES: ClaimStatus[] = ["received", "reviewing", "paid"];
const LIMIT = 100;

/** 접수함: 청구이음에서 본인이 전송한 청구가 도착하는 곳. 5초마다 다시 그려 심사 단계가 넘어가는 것을 보여 준다 */
export default function InsurerInbox() {
  const rows = inbox(LIMIT);
  const count = (s: ClaimStatus) => rows.filter((r) => r.status === s).length;
  const paid = rows.reduce((n, r) => n + (r.paidAmount ?? 0), 0);

  return (
    <>
      <div className="c-head">
        <div>
          <h1>보험금 청구 접수함</h1>
          <p className="muted">가입자 본인이 청구이음에서 전송한 청구가 여기에 접수됩니다. 접수번호를 누르면 청구 건·서류·서류 검토 결과를 볼 수 있습니다.</p>
        </div>
        <AutoRefresh seconds={5} />
      </div>

      <div className="c-stats">
        <div className="c-stat"><span>접수 건</span><b>{rows.length}{rows.length === LIMIT ? "+" : ""}건</b></div>
        {STAGES.map((s) => (
          <div key={s} className={s === "paid" ? "c-stat em" : "c-stat"}><span>{STAGE_LABELS[s].label}</span><b>{count(s)}건</b></div>
        ))}
        <div className="c-stat"><span>지급액 합계</span><b>{won(paid)}</b></div>
      </div>

      <h2>접수함</h2>
      {rows.length === 0 ? (
        <div className="c-empty">
          <strong>아직 접수된 청구가 없습니다</strong>
          <p>청구이음에서 가입자 본인이 청구서를 보내면 여기에 접수번호와 함께 나타납니다. 가족이 작성해 둔 청구서는 본인이 전송해야 접수됩니다.</p>
        </div>
      ) : (
        <div className="scroll for-rtable">
          <table className="table rtable">
            <thead>
              <tr>
                <th>접수번호 · 접수 시각</th><th>상태</th><th>피보험자</th><th>상품</th><th className="num">청구 건 · 금액</th><th className="num">서류</th>
                <th>실손24 전송번호</th><th>작성자</th><th>서류 검토</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.receiptNo} className="click">
                  <td className="lead">
                    <Link className="mono nowrap" href={`/insurer/${r.receiptNo}`}>{r.receiptNo}</Link>
                    <div className="muted nowrap">{kst(r.receivedAt)} 접수</div>
                  </td>
                  <td data-label="상태">
                    <span className={CLAIM_TAG[r.status]}>{STAGE_LABELS[r.status].label}</span>
                    {r.paidAmount != null && <div className="muted nowrap">{won(r.paidAmount)} 지급</div>}
                    {r.staffCheck === "needed" ? <div className="nowrap"><span className="tag warn">담당자 확인 필요(모의)</span></div>
                      : r.waitingForReview && r.status === "reviewing" && <div className="muted nowrap">서류 읽는 중 — 지급 대기</div>}
                    {r.staffCheck === "done" && <div className="muted nowrap">담당자가 원본으로 확인(모의)</div>}
                  </td>
                  <td data-label="피보험자">{maskName(r.insuredName)}</td>
                  <td data-label="상품">{r.product}</td>
                  <td data-label="청구 건 · 금액" className="num">
                    {r.cases.length}건
                    <div>{r.estAmount != null ? <strong>{won(r.estAmount)}</strong>
                      : r.estRange ? <span className="nowrap">{rangeText(r.estRange.low, r.estRange.high)} (어림)</span>
                        : <span className="muted">청구인 어림 없음 — 서류로 산정</span>}</div>
                  </td>
                  <td data-label="서류" className="num">{r.docs.length}장</td>
                  <td data-label="실손24 전송번호">{r.transmissionNo ? <span className="mono nowrap">{r.transmissionNo}</span> : <span className="muted">없음 (사진 서류)</span>}</td>
                  <td data-label="작성자">{r.draftedByName ? <><span className="tag warn">가족 작성</span> {r.draftedByName}</> : "본인"}</td>
                  <td data-label="서류 검토">
                    {/* 지급해도 되는 결과일 때만 '확정' — 담당자 확인이 필요한 결과의 금액은 어림의 작은 쪽일 수 있다 (v3 5차 검토 D5-2) */}
                    {!r.review ? <span className="muted">서류를 읽는 중</span> : (() => {
                      const kind = reviewAmountKind(r);
                      const payable = won(r.review.payable);
                      return (
                        <>
                          {kind === "staff" ? <>담당자 산정 <strong>{won(r.staff!.payable)}</strong><div className="muted">검토 결과 {payable} — 지급에 쓰지 않음</div></>
                            : kind === "settled" ? <>확정 <strong>{payable}</strong></>
                              : <><strong>{kind === "staff_needed" ? "담당자 확인 필요" : kind === "waiting" ? "확인 대기" : "서류를 읽는 중"}</strong><div className="muted">어림 {payable}부터 — 확정 아님</div></>}
                          {r.review.flags.length > 0 && <div className="muted">주의 {r.review.flags.length}건</div>}
                        </>
                      );
                    })()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted">청구 금액은 청구서에 적힌 예상 보험금입니다. 서류를 읽기 전의 어림뿐인 청구는 금액 없이(또는 범위로) 받고 서류로 산정합니다. 실손24로 온 서류는 전송되는 순간에야 도착하므로, 금액은 접수 뒤 서류를 읽어 확정합니다(서류 검토).</p>

      <h2>처리 절차</h2>
      <div className="c-cols2">
        <div className="card">
          <h3>실제 절차</h3>
          <ol className="c-steps">
            {PROCESS_STEPS.map((s) => (
              <li key={s.title}><b>{s.title} <span className="tag gray">시연의 ‘{STAGE_LABELS[s.stage].label}’ 단계</span></b><span>{s.detail}</span></li>
            ))}
          </ol>
          <p className="muted">
            실제 지급 기일은 접수 후 {PAY_BUSINESS_DAYS}영업일, 조사가 필요하면 {PAY_BUSINESS_DAYS_IF_INVESTIGATED}영업일 이내입니다.
            인터넷·모바일로는 건별 {(ONLINE_CLAIM_LIMIT / 10000).toLocaleString("ko-KR")}만원까지 접수할 수 있고, 넘으면 창구에서 접수합니다.
          </p>
        </div>
        <div className="card">
          <h3>이 화면에서는 <span className="tag warn">시간 경과로 흉내</span></h3>
          <ol className="c-progress" aria-label="시연의 세 단계">
            <li className="done">접수</li>
            <li className="done">{REVIEW_AFTER_SEC}초 뒤 심사 중</li>
            <li className="done">{PAID_AFTER_SEC}초 뒤 지급 완료</li>
          </ol>
          <ul className="dots">
            {STAGES.map((s) => <li key={s}><strong>{STAGE_LABELS[s].label}</strong> — {STAGE_LABELS[s].real}</li>)}
          </ul>
          <p className="muted">
            사람이 심사하지 않습니다. 접수한 지 {REVIEW_AFTER_SEC}초가 지나면 ‘심사 중’, {PAID_AFTER_SEC}초가 지나면 ‘지급 완료’로 보일 뿐입니다.
            보험금은 계약자 본인 명의 계좌로만 지급합니다 — 계좌가 다르면 접수 자체를 받지 않습니다.
          </p>
        </div>
      </div>
    </>
  );
}
