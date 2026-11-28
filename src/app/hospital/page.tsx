import Link from "next/link";
import { LINK_LABEL, LINK_ORDER, LINK_TAG, TYPE_LABEL, TYPE_ORDER } from "@/components/consoles/labels";
import { won } from "@/lib/format";
import { hospitalSummaries } from "@/lib/hospital";
import type { HospitalType, LinkStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

type Query = { type?: string | string[]; link?: string | string[] };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** 기관 목록: 가상 요양기관 전체와 실손24 연계 상태. 기관을 고르면 그 기관의 원무 창구 화면으로 간다 */
export default async function HospitalList({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams;
  const type = TYPE_ORDER.find((t) => t === one(q.type));
  const link = LINK_ORDER.find((s) => s === one(q.link));
  const all = hospitalSummaries();
  const rows = all.filter((s) => (!type || s.hospital.type === type) && (!link || s.hospital.linkStatus === link));

  const count = (f: (s: (typeof all)[number]) => boolean) => all.filter(f).length;
  const href = (next: { type?: HospitalType; link?: LinkStatus }) => {
    const p = new URLSearchParams();
    if (next.type) p.set("type", next.type);
    if (next.link) p.set("link", next.link);
    const s = p.toString();
    return s ? `/hospital?${s}` : "/hospital";
  };

  return (
    <>
      <h1>기관 목록</h1>
      <p className="muted">
        병원·의원·약국이 저마다 운영하는 수납·서류 발급 시스템을 한데 모아 놓은 시연용 입구입니다. 기관을 고르면 그 기관의 원무 창구 화면으로 들어갑니다.
      </p>

      <div className="c-stats">
        <div className="c-stat"><span>가상 요양기관</span><b>{all.length}곳</b></div>
        <div className="c-stat em"><span>실손24 연계 완료</span><b>{count((s) => s.hospital.linkStatus === "linked")}곳</b></div>
        <div className="c-stat"><span>연계 절차 중</span><b>{count((s) => s.hospital.linkStatus === "in_progress")}곳</b></div>
        <div className="c-stat"><span>미연계</span><b>{count((s) => s.hospital.linkStatus === "unlinked")}곳</b></div>
        <div className="c-stat"><span>환자용 자체 앱</span><b>{count((s) => s.hospital.hasApp === 1)}곳</b></div>
        <div className="c-stat"><span>수납 기록</span><b>{all.reduce((n, s) => n + s.visits, 0).toLocaleString("ko-KR")}건</b></div>
      </div>

      <div className="c-filter">
        <span>종별</span>
        <div className="chips">
          <Link className="chip" href={href({ link })} aria-current={!type ? "true" : undefined}>전체</Link>
          {TYPE_ORDER.map((t) => (
            <Link key={t} className="chip" href={href({ type: t, link })} aria-current={type === t ? "true" : undefined}>
              {TYPE_LABEL[t]} {count((s) => s.hospital.type === t)}
            </Link>
          ))}
        </div>
      </div>
      <div className="c-filter">
        <span>실손24 연계</span>
        <div className="chips">
          <Link className="chip" href={href({ type })} aria-current={!link ? "true" : undefined}>전체</Link>
          {(["linked", "in_progress", "unlinked"] as LinkStatus[]).map((s) => (
            <Link key={s} className="chip" href={href({ type, link: s })} aria-current={link === s ? "true" : undefined}>{LINK_LABEL[s]}</Link>
          ))}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="c-empty">
          <strong>조건에 맞는 기관이 없습니다</strong>
          <p><Link href="/hospital">거르기 풀기</Link></p>
        </div>
      ) : (
        <div className="scroll for-rtable">
          <table className="table rtable">
            <thead>
              <tr>
                <th>기관</th><th>종별</th><th>진료과</th><th>실손24 연계</th><th>연계일</th><th>자체 앱</th>
                <th className="num">수납</th><th className="num">환자</th><th>마지막 수납</th><th />
              </tr>
            </thead>
            <tbody>
              {rows.map(({ hospital: h, depts, visits, patients, lastVisit, patientTotal }) => (
                <tr key={h.id} className="click">
                  <td className="lead">
                    <Link href={`/hospital/${h.id}`}>{h.name}</Link>
                    <div className="muted mono">요양기관기호 {h.id}</div>
                  </td>
                  <td data-label="종별">{TYPE_LABEL[h.type]}</td>
                  <td data-label="진료과">{depts.join(" · ")}</td>
                  <td data-label="실손24 연계">
                    <span className="c-tags">
                      <span className={LINK_TAG[h.linkStatus]}>{LINK_LABEL[h.linkStatus]}</span>
                      {h.linkStatus === "linked" && !h.online && <span className="tag gray">운영시간 외</span>}
                    </span>
                  </td>
                  <td data-label="연계일" className="nowrap">{h.linkedSince ?? "—"}</td>
                  <td data-label="자체 앱">{h.hasApp ? <Link href={`/hospital/${h.id}/app`}>있음</Link> : <span className="muted">없음 (창구 발급)</span>}</td>
                  <td data-label="수납 건수" className="num">{visits.toLocaleString("ko-KR")}건</td>
                  <td data-label="환자 수" className="num">{patients}명</td>
                  <td data-label="마지막 수납" className="nowrap">{lastVisit ?? "—"}<div className="muted">환자부담 합계 {won(patientTotal)}</div></td>
                  <td className="full"><Link className="btn secondary small" href={`/hospital/${h.id}`}>창구 화면</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2>이 화면들이 하는 일</h2>
      <ul className="dots">
        <li><strong>수납 등록</strong> — 창구 화면에서 새 진료를 등록하면 본인부담이 계산되고 영수증·세부내역·처방전 같은 서류가 만들어집니다. 시연 중에 “병원에서 새 진료가 생겼다”를 만드는 곳입니다.</li>
        <li><strong>서류 발급</strong> — 서류는 이미지로 나옵니다. 청구이음은 이 이미지를 받아 글자를 읽습니다(OCR).</li>
        <li><strong>실손24 연계</strong> — 연계된 기관의 진료만, 시행일·연계일 뒤의 진료분만 전산으로 청구할 수 있습니다. 창구 화면에서 연계 상태와 응답 여부를 바꿔 볼 수 있습니다.</li>
        <li><strong>환자용 자체 앱</strong> — 앱이 있는 병원은 환자가 서류 이미지를 직접 내려받을 수 있습니다. 없는 병원은 창구에서 종이로 받아 사진을 찍어야 합니다.</li>
      </ul>
    </>
  );
}
