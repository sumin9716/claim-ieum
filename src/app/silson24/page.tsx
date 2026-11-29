import Link from "next/link";
import { AutoRefresh } from "@/components/consoles/AutoRefresh";
import { BLOCK_EXPLAIN, DOC_SHORT, LINK_LABEL, LINK_TAG, TYPE_LABEL, bytes, kst, pct } from "@/components/consoles/labels";
import { today } from "@/lib/db";
import { listHospitals } from "@/lib/hospital";
import {
  FAILURE_LABELS, LAUNCH_CLINIC, LAUNCH_HOSPITAL, LOOKBACK_YEARS, REAL_LINK_STATUS, blockReason, linkStats, listInquiries, listTransmissions,
  maskName, transmissionDocs,
} from "@/lib/silson24";
import type { S24Block } from "@/lib/types";

export const dynamic = "force-dynamic";

const BLOCKS: S24Block[] = ["NOT_LINKED", "LINK_IN_PROGRESS", "BEFORE_LAUNCH", "BEFORE_LINK", "HOSPITAL_OFFLINE"];
const LIMIT = 50;

/**
 * 실손24 중계(가상)의 현황판: 지키는 원칙, 흐름, 시행 규칙, 기관 연계 현황, 조회·전송 이력.
 * 화면을 그릴 때는 이력만 읽는다 — inquire() 는 부를 때마다 조회 이력을 남기므로 부르지 않는다.
 */
export default function Silson24Hub() {
  const now = today();
  const hospitals = listHospitals();
  const stats = linkStats();
  const inquiries = listInquiries(LIMIT);
  const transmissions = listTransmissions(LIMIT);
  const withDocs = transmissions.map((t) => ({ t, docs: transmissionDocs(t.id) }));
  const sent = withDocs.filter((x) => x.t.status === "sent");
  const failed = withDocs.filter((x) => x.t.status === "failed");
  const docCount = sent.reduce((n, x) => n + x.docs.length, 0);
  const byteCount = sent.reduce((n, x) => n + x.docs.reduce((s, d) => s + d.bytes, 0), 0);

  return (
    <>
      <div className="c-head">
        <div>
          <h1>중계 현황</h1>
          <p className="muted">
            요양기관과 보험회사 사이에서 가입자가 요청한 서류만 넘겨 주는 전송대행기관을 흉내 낸 화면입니다.
            실제 제도의 운영 주체(전송대행기관으로 지정된 보험개발원)와는 무관하며, 여기 보이는 기관·이력은 모두 가상입니다.
          </p>
        </div>
        <AutoRefresh seconds={5} />
      </div>

      <nav className="c-tabs" aria-label="이 화면의 차례">
        <a href="#principles">원칙</a><a href="#flow">흐름</a><a href="#rules">시행 규칙</a><a href="#links">연계 현황</a>
        <a href="#inquiries">조회 이력</a><a href="#transmissions">전송 이력</a><a href="#failures">실패 사유</a>
      </nav>

      <div className="c-stats">
        <div className="c-stat em"><span>연계 완료 기관</span><b>{stats.all.linked} / {stats.all.total}곳</b><small>{pct(stats.all.ratio)}</small></div>
        <div className="c-stat"><span>진료내역 조회</span><b>{inquiries.length}{inquiries.length === LIMIT ? "+" : ""}회</b></div>
        <div className="c-stat"><span>전송 성공</span><b>{sent.length}건</b><small>서류 {docCount}장</small></div>
        <div className="c-stat"><span>전송 실패</span><b>{failed.length}건</b></div>
        <div className="c-stat"><span>지나간 암호문</span><b>{bytes(byteCount)}</b><small>보관한 서류 0장</small></div>
      </div>

      <h2 id="principles">지키는 원칙</h2>
      <div className="c-cols2">
        <div className="card">
          <h3>① 가입자가 요청한 진료 건의 서류만 전송</h3>
          <p>병원이 알아서 보내지 않습니다. 가입자가 고른 진료 건의 서류만 요양기관에서 보험회사로 갑니다. 청구하지 않은 진료의 자료는 보험회사도 중계기관도 볼 수 없습니다.</p>
        </div>
        <div className="card">
          <h3>② 중계기관은 내용을 열람·보관하지 않음</h3>
          <p>병원 전산이 보험회사만 열 수 있게 봉한 암호문을 그대로 넘깁니다. 이 화면의 전송 이력에는 <strong>암호문의 해시와 크기만</strong> 남고, 서류 이미지·금액·진단 내용은 어디에도 저장하지 않습니다.</p>
        </div>
        <div className="card">
          <h3>③ 전송은 본인만</h3>
          <p>가족이나 대리인은 청구서를 대신 <em>작성</em>해 줄 수 있을 뿐입니다. 작성된 청구서는 본인이 직접 전송해야 완료되고, 보험금은 본인 명의 계좌로만 지급됩니다(나의부모/제3자 청구 규칙). 본인이 아닌 전송 요청은 이 중계가 거부합니다.</p>
        </div>
        <div className="card">
          <h3>④ 근거와 벌칙</h3>
          <ul className="dots">
            <li><strong>보험업법 제102조의6</strong> — 가입자가 요양기관에 청구 서류를 보험회사로 전자 전송해 달라고 요청할 수 있습니다.</li>
            <li><strong>보험업법 제102조의7</strong> — 보험회사가 전송용 전산시스템을 구축·운영하며, 전송대행기관에 맡길 수 있습니다. 이 업무에 종사하는 사람은 알게 된 정보를 누설하거나 서류 전송 업무 외의 용도로 사용·보관해서는 안 되고, 어기면 3년 이하의 징역 또는 3천만원 이하의 벌금에 처합니다.</li>
            <li>우체국보험은 우체국예금·보험에 관한 법률 제45조의2·제45조의3이 근거입니다.</li>
          </ul>
          <p className="muted">조문 번호와 문구는 조사 자료를 줄여 적은 것으로, 원문 대조가 필요합니다.</p>
        </div>
      </div>

      <h2 id="flow">서류가 흐르는 길</h2>
      <div className="c-flow" role="img" aria-label="가입자의 요청에 따라 요양기관에서 전송대행기관을 거쳐 보험회사로 서류가 전송되는 흐름">
        <div className="node"><b>가입자</b><small>청구이음(연계 채널)에서 진료 건을 고르고 본인이 전송</small></div>
        <div className="arrow">요청</div>
        <div className="node"><b>요양기관 (EMR)</b><small>병원·의원·약국의 전산이 그 건의 서류를 발급해 암호화</small></div>
        <div className="arrow">암호문</div>
        <div className="node me"><b>전송대행기관 (이 화면)</b><small>열지 않고 전달 · 해시와 크기만 기록</small></div>
        <div className="arrow">암호문</div>
        <div className="node"><b>보험회사</b><small>우체국보험(가상)이 열어 접수·심사</small></div>
      </div>
      <p className="muted">
        가상 설정: 전자 서류의 실제 포맷은 공개 자료가 없어 이미지(PNG)로 가정했습니다. 청구이음은 네이버·토스·보험사 앱처럼 실손24에 붙은 ‘연계 채널’ 가운데 하나로 설정했습니다.
        전송 뒤의 심사·지급은 보험회사가 합니다 — <Link href="/insurer">우체국보험 접수 화면 ›</Link>
      </p>

      <h2 id="rules">시행 규칙</h2>
      <div className="scroll">
        <table className="table">
          <thead><tr><th>규칙</th><th>내용</th></tr></thead>
          <tbody>
            <tr><td className="nowrap">병원급 시행</td><td><strong>{LAUNCH_HOSPITAL}</strong> — 병상 30개 이상 병원(병원·종합병원·상급종합병원)과 보건소의 진료분부터</td></tr>
            <tr><td className="nowrap">의원·약국 시행</td><td><strong>{LAUNCH_CLINIC}</strong> — 의원·약국의 진료분부터</td></tr>
            <tr><td className="nowrap">기관 연계일</td><td>기관이 실손24에 연계된 날 이후의 진료분만 전산 청구 (연계일 전 진료분이 되는지는 확인하지 못해 ‘안 된다’로 둔 모의 규칙)</td></tr>
            <tr><td className="nowrap">조회 범위</td><td>진료내역 조회는 <strong>최근 {LOOKBACK_YEARS}년</strong>까지. 병원 전산에 그때그때 묻기 때문에 병원이 응답하지 않으면 조회·전송이 되지 않습니다</td></tr>
            <tr><td className="nowrap">전송 서류</td><td>진료비(약제비) 계산서·영수증, 진료비 세부산정내역, 처방전. 진단서·입퇴원확인서·통원확인서 같은 추가 서류는 가입자가 사진으로 첨부</td></tr>
          </tbody>
        </table>
      </div>

      <h2 id="links">연계 현황 <span className="muted">(가상 요양기관 {stats.all.total}곳)</span></h2>
      <div className="scroll for-rtable">
        <table className="table rtable">
          <thead><tr><th>종별</th><th>시행일</th><th className="num">기관</th><th className="num">연계 완료</th><th className="num">절차 중</th><th className="num">미연계</th><th>연계율</th></tr></thead>
          <tbody>
            {stats.byType.map((s) => (
              <tr key={s.type}>
                <td className="lead">{s.label}</td>
                <td data-label="시행일" className="nowrap">{s.launch}</td>
                <td data-label="기관" className="num">{s.total}</td>
                <td data-label="연계 완료" className="num">{s.linked}</td>
                <td data-label="절차 중" className="num">{s.inProgress}</td>
                <td data-label="미연계" className="num">{s.unlinked}</td>
                <td data-label="연계율"><Ratio ratio={s.ratio} /></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td className="lead">{stats.all.label}</td>
              <td />
              <td data-label="기관" className="num">{stats.all.total}</td>
              <td data-label="연계 완료" className="num">{stats.all.linked}</td>
              <td data-label="절차 중" className="num">{stats.all.inProgress}</td>
              <td data-label="미연계" className="num">{stats.all.unlinked}</td>
              <td data-label="연계율"><Ratio ratio={stats.all.ratio} /></td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="notice">
        <strong>참고 (실제 제도의 수치 — 위 가상 데이터와 무관)</strong>: {REAL_LINK_STATUS.asOf} 기준 실제 연계 기관은{" "}
        {REAL_LINK_STATUS.linked.toLocaleString("ko-KR")}곳({REAL_LINK_STATUS.percent}%), 대상 기관은 {REAL_LINK_STATUS.target.toLocaleString("ko-KR")}곳({REAL_LINK_STATUS.targetAsOf} 기준)입니다(금융위원회 보도).
      </p>

      <h3>기관별</h3>
      <div className="scroll for-rtable">
        <table className="table rtable">
          <thead><tr><th>이름</th><th>요양기관기호</th><th>종별</th><th>상태</th><th>연계일</th><th>응답 여부</th><th>오늘 진료분</th></tr></thead>
          <tbody>
            {hospitals.map((h) => {
              const block = blockReason(h, now);
              return (
                <tr key={h.id}>
                  <td className="lead"><Link href={`/hospital/${h.id}?tab=link`}>{h.name}</Link></td>
                  <td data-label="요양기관기호" className="mono">{h.id}</td>
                  <td data-label="종별">{TYPE_LABEL[h.type]}</td>
                  <td data-label="상태"><span className={LINK_TAG[h.linkStatus]}>{LINK_LABEL[h.linkStatus]}</span></td>
                  <td data-label="연계일" className="nowrap">{h.linkedSince ?? "—"}</td>
                  <td data-label="응답 여부">
                    {h.linkStatus !== "linked" ? <span className="muted">—</span> : <span className={h.online ? "tag ok" : "tag gray"}>{h.online ? "응답함" : "응답 없음"}</span>}
                  </td>
                  <td data-label="오늘 진료분">{block ? <span className="muted">전송 불가 · {BLOCK_EXPLAIN[block].title}</span> : <span className="okmsg">전송 가능</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="muted">기관 이름을 누르면 그 기관의 창구 화면에서 연계 상태와 응답 여부를 바꿔 볼 수 있습니다.</p>

      <h2 id="inquiries">조회 이력 <span className="muted">(최근 {LIMIT}건까지)</span></h2>
      {inquiries.length === 0 ? (
        <div className="c-empty">
          <strong>아직 진료내역 조회가 없습니다</strong>
          <p>가입자(또는 허락받은 가족)가 청구이음에서 ‘미청구 찾기’를 하면, 연계 기관에 진료내역을 물은 기록이 여기에 쌓입니다.</p>
        </div>
      ) : (
        <div className="scroll for-rtable">
          <table className="table rtable">
            <thead><tr><th>시각</th><th>조회한 사람</th><th>누구의 내역</th><th className="num">응답한 병원</th><th className="num">응답 없는 병원</th><th className="num">조회된 진료</th></tr></thead>
            <tbody>
              {inquiries.map((q) => (
                <tr key={q.id}>
                  <td className="lead nowrap">{kst(q.at)}</td>
                  <td data-label="조회한 사람">
                    {q.requesterId === q.patientId ? <span className="tag">본인</span> : <><span className="tag warn">가족·대리인</span> {maskName(q.requesterName)}</>}
                  </td>
                  <td data-label="누구의 내역">{maskName(q.patientName)}</td>
                  <td data-label="응답한 병원" className="num">{q.hospitals}곳</td>
                  <td data-label="응답 없는 병원" className="num">{q.offline ? `${q.offline}곳` : "—"}</td>
                  <td data-label="조회된 진료" className="num">{q.visits}건</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted">조회로는 진료일·기관·낸 돈(환자부담 총액)만 돌아옵니다. 급여·비급여 구분과 세부 항목은 서류가 전송되어야 알 수 있습니다.</p>

      <h2 id="transmissions">전송 이력 <span className="muted">(최근 {LIMIT}건까지)</span></h2>
      {withDocs.length === 0 ? (
        <div className="c-empty">
          <strong>아직 전송된 서류가 없습니다</strong>
          <p>가입자 본인이 청구이음에서 청구서를 보내면, 그 순간 병원에서 보험회사로 서류가 지나간 기록이 여기에 쌓입니다.</p>
        </div>
      ) : (
        <div className="scroll for-rtable">
          <table className="table rtable">
            <thead>
              <tr><th>전송번호 · 시각</th><th>상태</th><th>가입자</th><th>요청자 구분</th><th>받는 보험사</th><th>기관 · 서류 종류 · 크기 · 해시 앞 12자리</th></tr>
            </thead>
            <tbody>
              {withDocs.map(({ t, docs }) => (
                <tr key={t.id}>
                  <td className="lead"><span className="mono nowrap">{t.id}</span><div className="muted nowrap">{kst(t.at)}</div></td>
                  <td data-label="상태">
                    {t.status === "sent" ? <span className="tag ok">전송 완료</span> : <span className="tag red">전송 실패</span>}
                    {t.status === "failed" && (
                      <div className="muted wrap-any">
                        {t.failureDetail ?? (t.failureCode ? FAILURE_LABELS[t.failureCode] : "사유 기록 없음")}
                      </div>
                    )}
                  </td>
                  <td data-label="가입자">{maskName(t.patientName)}</td>
                  <td data-label="요청자 구분">
                    {t.draftedByName
                      ? <><span className="tag warn">가족 작성 → 본인 전송</span><div className="muted">작성 {maskName(t.draftedByName)}</div></>
                      : <span className="tag">본인</span>}
                    <div className="muted">채널 {t.channel}</div>
                  </td>
                  <td data-label="받는 보험사">{t.insurer}</td>
                  <td className="full">
                    {docs.length === 0 ? <span className="muted">보낸 서류 없음 (요청 {t.requested ?? 0}건)</span> : (
                      <ul className="plain">
                        {t.items.map((item) => (
                          <li key={item.visitId}>
                            <strong>{item.hospitalName}</strong> <span className="muted mono">{item.hospitalId}</span>
                            <ul className="plain small">
                              {docs.filter((d) => d.visitId === item.visitId).map((d) => (
                                <li key={d.seq}>{DOC_SHORT[d.docType] ?? d.docType} · {bytes(d.bytes)} · <span className="mono">{d.sha256.slice(0, 12)}</span></li>
                              ))}
                            </ul>
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted">
        해시는 봉한 암호문의 SHA-256입니다. 보험회사가 받은 서류의 해시와 같아서 두 시스템의 기록을 맞춰 볼 수 있지만, 해시로 서류 내용을 알아낼 수는 없습니다.
        하나라도 보낼 수 없는 건이 섞여 있으면 아무것도 보내지 않고 실패로 남깁니다.
      </p>

      <h2 id="failures">전송할 수 없는 사유</h2>
      <div className="scroll for-rtable">
        <table className="table rtable">
          <thead><tr><th>사유</th><th>무슨 뜻인가요</th><th>그러면 어떻게 하나요</th></tr></thead>
          <tbody>
            {BLOCKS.map((b) => (
              <tr key={b}>
                <td className="lead">{BLOCK_EXPLAIN[b].title}<div className="muted mono">{b}</div></td>
                <td data-label="뜻" className="full">{BLOCK_EXPLAIN[b].meaning}</td>
                <td data-label="대처" className="full">{BLOCK_EXPLAIN[b].then}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">
        이 밖에 요청 자체가 잘못된 경우도 실패로 기록합니다: 본인의 진료 기록이 아님(남의 기록이 있는지조차 알려 주지 않습니다), {LOOKBACK_YEARS}년이 지난 진료, 병원 전산이 서류를 발급하지 못함.
      </p>
    </>
  );
}

function Ratio({ ratio }: { ratio: number }) {
  return (
    <span className="row">
      <span className="c-bar" style={{ flex: 1 }} aria-hidden><i style={{ width: `${Math.round(ratio * 100)}%` }} /></span>
      <span className="num">{pct(ratio)}</span>
    </span>
  );
}
