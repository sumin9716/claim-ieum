import Link from "next/link";
import { notFound } from "next/navigation";
import { DocCard } from "@/components/consoles/hospital/DocCard";
import { BLOCK_EXPLAIN, ITEM_TAG_LABEL, KIND_LABEL, PAID_LABEL, kst, period } from "@/components/consoles/labels";
import { Crumbs } from "@/components/consoles/Shell";
import { ageOn } from "@/lib/dates";
import { won } from "@/lib/format";
import { copayRuleOf, docTypesOf, drugsOf, getHospital, getVisit, itemsOf, visitsByRxNo } from "@/lib/hospital";
import { FAILURE_LABELS, blockReason, listTransmissions } from "@/lib/silson24";
import { DOC_LABEL, TRANSMITTABLE, patientTotal, type DocType } from "@/lib/types";

export const dynamic = "force-dynamic";

const n = (v: number) => (v ? v.toLocaleString("ko-KR") : "");

/** 서류마다: 무엇에 쓰는 서류이고 어떤 길로 보험사에 가는가 */
function docNote(t: DocType): { note: string; tag: string; tagClass: string } {
  if (TRANSMITTABLE.includes(t)) {
    return {
      tag: "전자 전송 대상", tagClass: "tag",
      note: t === "prescription"
        ? "질병분류기호와 요양기관기호가 적혀 있습니다. 연계 기관이면 실손24로 전송됩니다."
        : t === "detail"
          ? "급여·비급여와 항목별 금액이 적혀 있습니다. 연계 기관이면 실손24로 전송됩니다."
          : "낸 돈의 합계가 적혀 있습니다(진단명·질병분류기호 란은 없음). 연계 기관이면 실손24로 전송됩니다.",
    };
  }
  if (t === "card_slip") return { tag: "청구에 쓸 수 없음", tagClass: "tag red", note: "카드 매출전표는 계산서·영수증으로 인정되지 않습니다. 잘못 올렸을 때 걸러 내는지 보려는 서류입니다." };
  return { tag: "사진으로 첨부", tagClass: "tag warn", note: "진단명이 확인되는 추가 서류입니다. 전자 전송 대상이 아니어서 환자가 받아 사진으로 냅니다." };
}

/** 수납 상세: 세부 항목, 상병·처방, 실손24 전송 이력, 서류 발급 */
export default async function VisitDetail({ params, searchParams }: {
  params: Promise<{ id: string; visitId: string }>; searchParams: Promise<{ new?: string | string[] }>;
}) {
  const { id, visitId } = await params;
  const h = getHospital(id);
  const v = getVisit(visitId);
  if (!h || !v || v.hospitalId !== h.id) notFound();
  const justCreated = (await searchParams).new !== undefined;

  const items = itemsOf(v.id);
  const drugs = drugsOf(v.id);
  const docs = docTypesOf(v.id);
  const total = v.coveredSelf + v.coveredInsurer + v.fullSelf + v.noncovered;
  const sum = (k: "total" | "coveredSelf" | "coveredInsurer" | "fullSelf" | "noncovered") => items.reduce((s, i) => s + i[k], 0);
  const linked = v.rxNo ? visitsByRxNo(v.rxNo).filter((x) => x.id !== v.id) : [];
  const block = blockReason(h, v.date);
  // 전송 이력에서 이 건이 지나간 기록(성공)과 막힌 기록(실패)을 찾는다
  const history = listTransmissions(500).flatMap((t) => {
    const item = t.items.find((i) => i.visitId === v.id);
    const blocked = t.blocked?.find((b) => b.visitId === v.id);
    return item || blocked ? [{ t, item, blocked }] : [];
  });
  const base = `/hospital/${h.id}`;

  return (
    <>
      <Crumbs items={[["기관 목록", "/hospital"], [h.name, base], [`수납 ${v.receiptNo}`]]} />
      {justCreated && (
        <p className="notice info" role="status">
          <strong>수납을 등록했습니다.</strong> 아래에서 서류를 발급할 수 있습니다.
          {v.paidBy === "card" ? " 카드 결제라 청구이음에서 이 환자의 ‘미청구 찾기’에 곧 잡힙니다." : " 현금 결제라 카드 결제내역에는 잡히지 않습니다."}
        </p>
      )}
      <div className="c-head">
        <div>
          <h1>{v.patientName} <span className="muted">{period(v)} · {KIND_LABEL[v.kind]}</span></h1>
          <div className="c-tags">
            <span className="tag">{v.dept}</span>
            <span className="tag gray">{PAID_LABEL[v.paidBy]} 결제</span>
            <span className={block ? "tag red" : "tag ok"}>{block ? `전산 청구 불가 — ${BLOCK_EXPLAIN[block].title}` : "전산 청구 가능"}</span>
            {history.some((x) => x.item) && <span className="tag ok">실손24 전송됨</span>}
          </div>
        </div>
        <div className="c-actions">
          <Link className="btn ghost" href={base}>‹ 수납 내역</Link>
          <Link className="btn secondary" href={`${base}?tab=new`}>＋ 새 수납 등록</Link>
        </div>
      </div>

      <div className="c-stats">
        <div className="c-stat"><span>진료비 총액</span><b>{won(total)}</b></div>
        <div className="c-stat"><span>급여 본인부담금</span><b>{won(v.coveredSelf)}</b></div>
        <div className="c-stat"><span>급여 공단부담금</span><b>{won(v.coveredInsurer)}</b></div>
        <div className="c-stat"><span>급여 전액본인부담</span><b>{won(v.fullSelf)}</b></div>
        <div className="c-stat"><span>비급여</span><b>{won(v.noncovered)}</b></div>
        <div className="c-stat em"><span>환자부담 총액</span><b>{won(patientTotal(v))}</b><small>본인부담금 + 전액본인부담 + 비급여</small></div>
      </div>

      <div className="c-cols2">
        <div className="card">
          <h2>수납 정보</h2>
          <dl className="kv">
            <dt>환자</dt><dd>{v.patientName} · {v.patientBirth} (진료일 기준 만 {ageOn(v.patientBirth, v.date)}세)</dd>
            <dt>환자등록번호</dt><dd className="mono">{v.chartNo}</dd>
            <dt>영수증번호</dt><dd className="mono">{v.receiptNo}</dd>
            <dt>진료기간</dt><dd>{period(v)}</dd>
            <dt>구분 · 진료과</dt><dd>{KIND_LABEL[v.kind]} · {v.dept}</dd>
            <dt>{v.kind === "pharmacy" ? "조제 약사" : "담당 의사"}</dt><dd>{v.doctor}</dd>
            <dt>결제 수단</dt><dd>{PAID_LABEL[v.paidBy]}</dd>
            <dt>본인부담 규칙</dt><dd>{copayRuleOf(v.id) ?? "—"} <span className="muted">(단순화한 모의 규칙)</span></dd>
          </dl>
        </div>
        <div className="card">
          <h2>상병 · 처방</h2>
          <dl className="kv">
            <dt>질병분류기호</dt><dd className="mono">{v.kcd || "—"}</dd>
            <dt>병명</dt><dd>{v.diagnosis || "—"}</dd>
            <dt>처방전 교부번호</dt><dd className="mono">{v.rxNo ?? "없음"}</dd>
          </dl>
          <p className="muted">질병분류기호와 병명은 법정 영수증 서식에는 인쇄되지 않고 처방전과 확인서에만 나옵니다.</p>
          {linked.length > 0 && (
            <ul className="plain">
              {linked.map((x) => {
                const xh = getHospital(x.hospitalId);
                return (
                  <li key={x.id}>
                    같은 처방전: <Link href={`/hospital/${x.hospitalId}/visit/${x.id}`}>{xh?.name ?? x.hospitalId} {x.date} {KIND_LABEL[x.kind]}</Link>{" "}
                    <span className="muted">({won(patientTotal(x))})</span>
                  </li>
                );
              })}
            </ul>
          )}
          {drugs.length > 0 && (
            <div className="scroll">
              <table className="table">
                <thead><tr><th>처방 의약품</th><th>1회</th><th className="num">1일</th><th className="num">일수</th><th>용법</th></tr></thead>
                <tbody>
                  {drugs.map((d) => (
                    <tr key={d.seq}><td>{d.name}</td><td className="nowrap">{d.dose}</td><td className="num">{d.perDay}회</td><td className="num">{d.days}일</td><td>{d.usage}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <h2>세부 항목 ({items.length}줄)</h2>
      <div className="scroll for-rtable">
        <table className="table rtable">
          <thead>
            <tr>
              <th>항목</th><th>코드</th><th>명칭</th><th className="num">금액</th><th className="num">횟수</th><th className="num">일수</th>
              <th className="num">총액</th><th className="num">본인부담금</th><th className="num">공단부담금</th><th className="num">전액본인부담</th><th className="num">비급여</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.seq}>
                <td data-label="항목" className="nowrap">{i.category}</td>
                <td data-label="코드" className="mono">{i.code}</td>
                <td className="lead">{i.name}{i.tag && <> <span className="tag warn">{ITEM_TAG_LABEL[i.tag]}</span></>}</td>
                <td data-label="금액" className="num">{i.unitPrice.toLocaleString("ko-KR")}</td>
                <td data-label="횟수" className="num">{i.qty}</td>
                <td data-label="일수" className="num">{i.days}</td>
                <td data-label="총액" className="num"><strong>{i.total.toLocaleString("ko-KR")}</strong></td>
                <td data-label="본인부담금" className="num">{n(i.coveredSelf)}</td>
                <td data-label="공단부담금" className="num">{n(i.coveredInsurer)}</td>
                <td data-label="전액본인부담" className="num">{n(i.fullSelf)}</td>
                <td data-label="비급여" className="num">{n(i.noncovered)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td className="lead" colSpan={6}>합계</td>
              <td data-label="총액" className="num">{sum("total").toLocaleString("ko-KR")}</td>
              <td data-label="본인부담금" className="num">{sum("coveredSelf").toLocaleString("ko-KR")}</td>
              <td data-label="공단부담금" className="num">{sum("coveredInsurer").toLocaleString("ko-KR")}</td>
              <td data-label="전액본인부담" className="num">{sum("fullSelf").toLocaleString("ko-KR")}</td>
              <td data-label="비급여" className="num">{sum("noncovered").toLocaleString("ko-KR")}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="muted">
        총액 = 금액 × 횟수 × 일수 · 줄마다 본인부담금 + 공단부담금 + 전액본인부담 + 비급여 = 총액.
        노란 꼬리표는 실손 보상에서 따로 보는 항목(3대 비급여·보상 제외 추정)입니다.
      </p>

      <h2>실손24 전송</h2>
      <div className="card">
        <p className={block ? "notice bad" : "notice info"}>
          {block
            ? <><strong>이 건은 전산으로 청구할 수 없습니다 — {BLOCK_EXPLAIN[block].title}.</strong> {BLOCK_EXPLAIN[block].meaning} {BLOCK_EXPLAIN[block].then}</>
            : <><strong>이 건은 전산으로 청구할 수 있습니다.</strong> 가입자가 청구이음에서 이 진료를 골라 본인이 전송하면, 그때 전자 전송 대상 서류만 실손24를 거쳐 보험사로 갑니다.</>}
        </p>
        {history.length === 0 ? (
          <p className="muted">아직 이 건이 실손24로 전송된 적이 없습니다.</p>
        ) : (
          <div className="scroll for-rtable">
            <table className="table rtable">
              <thead><tr><th>전송번호</th><th>시각</th><th>결과</th><th>보낸 서류</th><th>받는 보험사</th></tr></thead>
              <tbody>
                {history.map(({ t, item, blocked }) => (
                  <tr key={t.id}>
                    <td className="lead mono">{t.id}</td>
                    <td data-label="시각" className="nowrap">{kst(t.at)}</td>
                    <td data-label="결과">
                      {item ? <span className="tag ok">전송됨</span> : <span className="tag red">실패</span>}
                      {blocked && <div className="muted">{FAILURE_LABELS[blocked.reason]}</div>}
                    </td>
                    <td data-label="보낸 서류">{item ? item.docTypes.map((d) => DOC_LABEL[d]).join(", ") : "—"}</td>
                    <td data-label="받는 보험사">{t.insurer}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted"><Link href="/silson24">실손24 중계 화면에서 전체 전송 이력 보기 ›</Link></p>
      </div>

      <h2>서류 발급 ({docs.length}종)</h2>
      <p className="muted">
        이 건에서 뗄 수 있는 서류입니다. 서식의 항목 구성은 법정 서식을 따르되 ‘시연용 가상 서류’ 표시가 들어 있습니다.
        {h.hasApp ? " 환자는 자체 앱에서도 같은 이미지를 내려받을 수 있습니다." : " 이 기관은 자체 앱이 없어 환자는 창구에서 종이로 받습니다 — ‘종이 사진처럼 보기’가 그때의 모습입니다."}
      </p>
      <div className="c-docs">
        {docs.map((t) => <DocCard key={t} visitId={v.id} docType={t} label={DOC_LABEL[t]} {...docNote(t)} />)}
      </div>
    </>
  );
}
