import Link from "next/link";
import { notFound } from "next/navigation";
import { LinkPanel } from "@/components/consoles/hospital/LinkPanel";
import { NewVisitForm, type OpenRx } from "@/components/consoles/hospital/NewVisitForm";
import { BLOCK_EXPLAIN, DOC_SHORT, KIND_LABEL, LINK_LABEL, LINK_TAG, PAID_LABEL, TYPE_LABEL } from "@/components/consoles/labels";
import { Crumbs } from "@/components/consoles/Shell";
import { age, listUsers } from "@/lib/core";
import { today } from "@/lib/db";
import { docTypesFor } from "@/lib/docs";
import { won } from "@/lib/format";
import {
  catalogFor, deptsOf, diagnosesFor, drugCatalog, drugsOf, getHospital, patientsAt, pharmacyPicksFor, visitsAt, visitsByRxNo, visitsOfPatient,
} from "@/lib/hospital";
import { blockReason, launchDateOf, listTransmissions } from "@/lib/silson24";
import { TRANSMITTABLE, patientTotal, type Hospital, type VisitKind } from "@/lib/types";

export const dynamic = "force-dynamic";

type Query = { tab?: string | string[]; q?: string | string[]; kind?: string | string[]; n?: string | string[] };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const TABS = [["visits", "수납 내역"], ["new", "새 수납 등록"], ["link", "실손24 연계 설정"]] as const;
const PAGE = 40;

/** 원무 창구 화면(직원용): 기관 정보, 수납 내역, 새 수납 등록, 실손24 연계 설정 */
export default async function HospitalDesk({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Query> }) {
  const { id } = await params;
  const h = getHospital(id);
  if (!h) notFound();
  const q = await searchParams;
  const tab = TABS.find(([k]) => k === one(q.tab))?.[0] ?? "visits";
  const depts = deptsOf(h.id);
  const base = `/hospital/${h.id}`;

  return (
    <>
      <Crumbs items={[["기관 목록", "/hospital"], [h.name]]} />
      <div className="c-head">
        <div>
          <h1>{h.name} <span className="muted">원무 창구</span></h1>
          <div className="c-tags">
            <span className="tag">{TYPE_LABEL[h.type]}</span>
            <span className={LINK_TAG[h.linkStatus]}>실손24 {LINK_LABEL[h.linkStatus]}</span>
            {h.linkStatus === "linked" && <span className={h.online ? "tag ok" : "tag gray"}>{h.online ? "지금 응답함" : "운영시간 외"}</span>}
            <span className={h.hasApp ? "tag" : "tag gray"}>{h.hasApp ? "환자용 자체 앱 있음" : "자체 앱 없음"}</span>
          </div>
        </div>
        <div className="c-actions">
          <Link className="btn primary" href={`${base}?tab=new`}>＋ 새 수납 등록</Link>
          {h.hasApp === 1 && <Link className="btn secondary" href={`${base}/app`}>환자용 자체 앱</Link>}
        </div>
      </div>

      <nav className="c-tabs" aria-label="창구 업무">
        {TABS.map(([k, label]) => (
          <Link key={k} href={k === "visits" ? base : `${base}?tab=${k}`} aria-current={tab === k ? "page" : undefined}>{label}</Link>
        ))}
      </nav>

      {tab === "new" ? (
        <NewVisit h={h} depts={depts} />
      ) : (
        <div className="c-grid">
          <aside>
            <div className="card">
              <h2>기관 정보</h2>
              <dl className="kv">
                <dt>요양기관기호</dt><dd className="mono">{h.id}</dd>
                <dt>사업자등록번호</dt><dd className="mono">{h.bizNo}</dd>
                <dt>대표자</dt><dd>{h.ceo}</dd>
                <dt>전화</dt><dd>{h.phone}</dd>
                <dt>주소</dt><dd>{h.address}</dd>
                <dt>진료과</dt><dd>{depts.join(" · ")}</dd>
                <dt>EMR</dt><dd>{h.emrVendor}</dd>
                <dt>외래 영수증</dt><dd>{h.type === "pharmacy" ? "약제비 계산서·영수증" : h.receiptForm === "simple" ? "간이 외래 영수증" : "진료비 계산서·영수증(법정 서식형)"}</dd>
                <dt>실손24 연계일</dt><dd>{h.linkedSince ?? "—"}</dd>
              </dl>
              <p className="muted">기관·번호·주소는 모두 지어낸 것입니다.</p>
            </div>
          </aside>
          <div>{tab === "link" ? <LinkSettings h={h} /> : <Visits h={h} find={one(q.q).trim()} kind={one(q.kind)} shown={Number(one(q.n)) || PAGE} />}</div>
        </div>
      )}
    </>
  );
}

// ───────────────────────── 수납 내역 ─────────────────────────

function Visits({ h, find, kind, shown }: { h: Hospital; find: string; kind: string; shown: number }) {
  const all = visitsAt(h.id);
  const kinds = [...new Set(all.map((v) => v.kind))];
  const rows = all.filter((v) => (!find || v.patientName.includes(find)) && (!kinds.includes(kind as VisitKind) || v.kind === kind));
  const page = rows.slice(0, Math.max(PAGE, shown));
  // 실손24 전송 이력에서 이 병원 진료가 지나간 적이 있는지 본다 (이력에는 서류 내용이 없고 건·서류 종류만 있다)
  const sent = new Set(listTransmissions(500).filter((t) => t.status === "sent").flatMap((t) => t.items.map((i) => i.visitId)));
  const base = `/hospital/${h.id}`;
  const href = (next: { q?: string; kind?: string; n?: number }) => {
    const p = new URLSearchParams();
    if (next.q) p.set("q", next.q);
    if (next.kind) p.set("kind", next.kind);
    if (next.n) p.set("n", String(next.n));
    const s = p.toString();
    return s ? `${base}?${s}` : base;
  };

  return (
    <>
      <div className="c-stats">
        <div className="c-stat"><span>수납 기록</span><b>{all.length.toLocaleString("ko-KR")}건</b></div>
        <div className="c-stat"><span>환자</span><b>{patientsAt(h.id).length}명</b></div>
        <div className="c-stat"><span>환자부담 합계</span><b>{won(all.reduce((s, v) => s + patientTotal(v), 0))}</b></div>
        <div className="c-stat em"><span>실손24로 전송된 건</span><b>{all.filter((v) => sent.has(v.id)).length}건</b></div>
      </div>

      <form className="c-search" action={base} method="get" role="search">
        <label>환자 이름으로 찾기
          <input name="q" defaultValue={find} placeholder="예: 김영자" maxLength={10} />
        </label>
        {kinds.includes(kind as VisitKind) && <input type="hidden" name="kind" value={kind} />}
        <button className="btn secondary">찾기</button>
        {(find || kind) && <Link className="btn ghost" href={base}>모두 보기</Link>}
      </form>
      {kinds.length > 1 && (
        <div className="c-filter">
          <span>구분</span>
          <div className="chips">
            <Link className="chip" href={href({ q: find })} aria-current={!kinds.includes(kind as VisitKind) ? "true" : undefined}>전체</Link>
            {kinds.map((k) => (
              <Link key={k} className="chip" href={href({ q: find, kind: k })} aria-current={kind === k ? "true" : undefined}>{KIND_LABEL[k]}</Link>
            ))}
          </div>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="c-empty">
          <strong>{all.length === 0 ? "아직 수납 기록이 없습니다" : "조건에 맞는 수납 기록이 없습니다"}</strong>
          <p>{all.length === 0 ? "새 수납을 등록하면 여기에 쌓입니다." : "이름을 다시 확인하거나 거르기를 풀어 보세요."}</p>
          <p><Link className="btn primary" href={`${base}?tab=new`}>＋ 새 수납 등록</Link></p>
        </div>
      ) : (
        <>
          <p className="muted">{find ? `“${find}” ` : ""}{rows.length.toLocaleString("ko-KR")}건 가운데 {page.length}건 · 최근 것부터. 건을 누르면 세부 항목과 서류 발급 화면이 열립니다.</p>
          <div className="scroll for-rtable">
            <table className="table rtable">
              <thead>
                <tr><th>환자</th><th>진료일</th><th>구분 · 진료과</th><th className="num">환자부담 총액 · 결제</th><th>뗄 수 있는 서류 · 실손24 전송</th></tr>
              </thead>
              <tbody>
                {page.map((v) => {
                  const docs = docTypesFor(v, h);
                  return (
                    <tr key={v.id} className="click">
                      <td className="lead">
                        <Link href={`${base}/visit/${v.id}`}>{v.patientName}</Link> <span className="muted nowrap">{v.patientBirth}</span>
                        <div className="muted mono nowrap">영수증 {v.receiptNo}</div>
                      </td>
                      <td data-label="진료일">{v.date === v.endDate ? <span className="nowrap">{v.date}</span> : <><span className="nowrap">{v.date} ~</span> <span className="nowrap">{v.endDate}</span></>}</td>
                      <td data-label="구분 · 진료과">{KIND_LABEL[v.kind]} · {v.dept}</td>
                      <td data-label="환자부담 총액 · 결제" className="num"><strong>{won(patientTotal(v))}</strong> <span className="muted">{PAID_LABEL[v.paidBy]}</span></td>
                      <td data-label="서류" className="docs">
                        <span className="c-tags">
                          {docs.map((t) => <span key={t} className={TRANSMITTABLE.includes(t) ? "tag" : "tag gray"}>{DOC_SHORT[t]}</span>)}
                          {sent.has(v.id) && <span className="tag ok">실손24 전송됨</span>}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {rows.length > page.length && (
            <p><Link className="btn ghost block" href={href({ q: find, kind, n: page.length + PAGE })} scroll={false}>더 보기 (남은 {rows.length - page.length}건)</Link></p>
          )}
          <p className="muted">파란 꼬리표는 실손24로 전자 전송되는 서류(실제로 전송된 건에는 초록 ‘실손24 전송됨’), 회색은 환자가 따로 받아 사진으로 내는 서류(확인서)와 청구에 쓸 수 없는 카드 전표입니다.</p>
        </>
      )}
    </>
  );
}

// ───────────────────────── 새 수납 등록 ─────────────────────────

function NewVisit({ h, depts }: { h: Hospital; depts: string[] }) {
  const pharmacy = h.type === "pharmacy";
  const kinds: VisitKind[] = pharmacy
    ? ["pharmacy"]
    : (["outpatient", "inpatient"] as VisitKind[]).filter((k) => (k === "inpatient" ? h.type !== "clinic" : true) && catalogFor(h.id, k).length > 0);
  const known = patientsAt(h.id);
  const seniors = listUsers().filter((u) => u.role === "senior");
  const patients = seniors.map((u) => ({
    id: u.id, name: u.name, birth: u.birth, age: age(u),
    visits: known.find((p) => p.name === u.name && p.birth === u.birth)?.visits ?? 0,
  }));

  // 약국: 환자마다 아직 조제하지 않은 처방전을 최근 것부터 몇 장 보여 준다 (다른 병원이 낸 처방전을 들고 온 것의 대역)
  const openRx: OpenRx[] = !pharmacy ? [] : seniors.flatMap((u) =>
    visitsOfPatient(u)
      .filter((v) => v.kind !== "pharmacy" && v.rxNo && !visitsByRxNo(v.rxNo).some((x) => x.kind === "pharmacy"))
      .slice(0, 5)
      .map((v) => ({
        rxNo: v.rxNo!, patientId: u.id, date: v.date, from: getHospital(v.hospitalId)?.name ?? "",
        drugs: drugsOf(v.id).map((d) => d.name), picks: pharmacyPicksFor(v.rxNo!),
      })));

  if (kinds.length === 0 || patients.length === 0) {
    return <div className="c-empty"><strong>이 기관에서는 수납을 등록할 수 없습니다</strong><p>수가 카탈로그에 이 기관의 진료과 항목이 없거나 시연용 인물이 없습니다.</p></div>;
  }
  return (
    <>
      <p className="notice info">
        가상 {pharmacy ? "조제" : "진료"} 기록을 새로 만듭니다. 등록하면 본인부담이 계산되어 {pharmacy ? "약제비 계산서·영수증" : "영수증·세부내역·처방전"} 이미지가 발급되고, 청구이음에서 이 환자의 ‘미청구 찾기’에 잡힙니다.
        {h.linkStatus === "linked"
          ? " 이 기관은 실손24에 연계되어 있어, 연계일 뒤의 진료라면 전산으로 전송할 수 있습니다."
          : " 이 기관은 실손24에 연계되어 있지 않아, 환자가 서류를 받아 사진으로 올려야 합니다."}
      </p>
      <NewVisitForm
        hospitalId={h.id} pharmacy={pharmacy} kinds={kinds} patients={patients} today={today()}
        catalog={Object.fromEntries(kinds.map((k) => [k, catalogFor(h.id, k)]))}
        drugs={drugCatalog()} depts={depts} diagnoses={diagnosesFor(h.id)} openRx={openRx}
      />
    </>
  );
}

// ───────────────────────── 실손24 연계 설정 ─────────────────────────

/**
 * 연계 절차 안내 — 조사한 실제 연계 방식(EMR 업체 참여 → 연계 신청 → 인증서·고정 IP → 프로그램 점검 → 연계 완료)을 줄인 것.
 * 이 화면의 스위치는 그 절차를 한 번에 건너뛰는 가상 절차다.
 */
const LINK_STEPS: [title: string, detail: string][] = [
  ["EMR 업체 참여 확인", "쓰고 있는 EMR(약국은 청구프로그램) 업체가 실손24 연계 프로그램을 개발했는지 확인합니다. 아직이면 개발을 요청하거나 참여한 프로그램으로 바꿉니다."],
  ["연계 신청", "EMR 업체를 거쳐 신청하거나, 2026년부터는 요양기관이 실손24 프로그램에서 직접 신청할 수 있습니다."],
  ["인증서 · 고정 IP", "전산 연결에 필요한 SSL 보안 인증서와 고정 IP를 갖춥니다. 2026년 3월부터는 전송대행기관이 지원합니다."],
  ["프로그램 점검", "EMR 프로그램을 업데이트하고 설정·점검을 마칩니다."],
  ["연계 완료", "가입자가 요청한 진료 건의 서류를 전자 전송할 수 있습니다. 연계일 뒤의 진료분부터입니다."],
];

function LinkSettings({ h }: { h: Hospital }) {
  const now = today();
  const launch = launchDateOf(h.type);
  // 오늘 이 병원에서 진료를 받았다면 전산으로 청구할 수 있는가
  const block = blockReason(h, now);
  // 미연계: 아무 단계도 시작 전 / 절차 중: 신청은 했고 인증서·점검이 남음 / 완료: 모두 끝
  const done = h.linkStatus === "linked" ? 5 : h.linkStatus === "in_progress" ? 2 : 0;

  return (
    <>
      <div className="card">
        <h2>실손24 연계 상태</h2>
        <div className="c-tags">
          <span className={LINK_TAG[h.linkStatus]}>{LINK_LABEL[h.linkStatus]}</span>
          {h.linkedSince && <span className="tag">연계일 {h.linkedSince}</span>}
          <span className="tag gray">이 종별의 제도 시행일 {launch}</span>
        </div>
        <p className={block ? "notice bad" : "notice info"} style={{ marginTop: 10 }}>
          <strong>오늘({now}) 진료분은 {block ? "전산으로 청구할 수 없습니다" : "전산으로 청구할 수 있습니다"}.</strong>{" "}
          {block
            ? `${BLOCK_EXPLAIN[block].meaning} ${BLOCK_EXPLAIN[block].then}`
            : "가입자가 고른 진료 건의 영수증·세부산정내역·처방전만 실손24를 거쳐 보험사로 갑니다. 확인서류(통원확인서·입퇴원확인서)는 전송 대상이 아닙니다."}
        </p>
        <ul className="dots muted">
          <li>전산 청구는 제도 시행일({TYPE_LABEL[h.type]}: {launch})과 이 기관의 연계일, 둘 다 지난 진료분만 됩니다.</li>
          <li>진료내역 조회는 최근 3년까지이고 병원 전산이 응답할 때만 됩니다.</li>
        </ul>
      </div>

      <LinkPanel hospitalId={h.id} status={h.linkStatus} linkedSince={h.linkedSince} online={h.online === 1} today={now} />

      <div className="card">
        <h2>연계 절차 안내 <span className="tag warn">가상 절차</span></h2>
        <p className="muted">실제 요양기관이 밟는 순서를 줄여 적은 것입니다. 이 화면에서는 위 스위치로 단계를 한 번에 바꿉니다.</p>
        <ol className="c-steps">
          {LINK_STEPS.map(([title, detail], i) => (
            <li key={title} className={i < done ? "done" : i === done ? "now" : undefined}>
              <b>{title}{i === done && h.linkStatus !== "linked" ? (h.linkStatus === "in_progress" ? " — 진행 중" : " — 여기서 시작") : ""}</b>
              <span>{detail}</span>
            </li>
          ))}
        </ol>
        <p className="muted">EMR: {h.emrVendor} (가상 업체명)</p>
      </div>
    </>
  );
}
