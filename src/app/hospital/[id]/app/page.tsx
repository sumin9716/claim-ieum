import Link from "next/link";
import { notFound } from "next/navigation";
import { KIND_LABEL, period } from "@/components/consoles/labels";
import { Crumbs } from "@/components/consoles/Shell";
import { listUsers } from "@/lib/core";
import { won } from "@/lib/format";
import { docTypesOf, getHospital, getVisit, visitsOfPatient } from "@/lib/hospital";
import { DOC_LABEL, TRANSMITTABLE, patientTotal, type DocType, type Hospital, type User, type Visit } from "@/lib/types";

export const dynamic = "force-dynamic";

type Query = { p?: string | string[]; v?: string | string[] };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/**
 * 환자용 자체 앱(가상): 병원이 환자에게 주는 휴대전화 앱의 대역.
 * 본인확인(가상) → 내 진료내역 → 건별 서류 이미지 보기·내려받기. 자체 앱이 없는 병원은 안내만 한다.
 */
export default async function PatientApp({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Query> }) {
  const { id } = await params;
  const h = getHospital(id);
  if (!h) notFound();
  const q = await searchParams;
  const base = `/hospital/${h.id}/app`;
  const seniors = listUsers().filter((u) => u.role === "senior");
  const me = seniors.find((u) => u.id === one(q.p));
  const mine = me ? visitsOfPatient(me).filter((v) => v.hospitalId === h.id) : [];
  // 남의 진료는 주소를 알아도 열리지 않는다 — 고른 사람의 이 병원 기록에서만 찾는다
  const visit = me ? mine.find((v) => v.id === one(q.v)) : undefined;
  const wrongVisit = !!me && !!one(q.v) && !visit && !!getVisit(one(q.v));

  return (
    <>
      <Crumbs items={[["기관 목록", "/hospital"], [h.name, `/hospital/${h.id}`], ["환자용 자체 앱"]]} />
      {/* 다른 가상 기관 화면과 같은 제목 구조: 화면 제목은 h1, 앱 안의 단계 제목은 h2 (v3 검토 ux-12 c) */}
      <h1>{h.name} <span className="muted">환자용 자체 앱</span></h1>
      <p className="muted">
        병원이 환자에게 내주는 휴대전화 앱을 흉내 낸 화면입니다(휴대전화 폭). 창구 화면은 <Link href={`/hospital/${h.id}`}>원무 창구</Link>에 있습니다.
      </p>

      <div className="c-phone">
        <div className="c-phone-top">
          <strong>{h.name} <span className="c-virtual">가상 앱</span></strong>
          {!h.hasApp ? <span>환자용 앱</span> : !me ? <span>모바일 진료내역 · 제증명</span> : (
            <span>{me.name} 님 · <Link href={base}>나가기</Link></span>
          )}
        </div>
        <div className="c-phone-body">
          {!h.hasApp ? <NoApp h={h} />
            : !me ? <Pick h={h} base={base} seniors={seniors} />
              : visit ? <Docs h={h} me={me} visit={visit} base={base} />
                : <History h={h} me={me} visits={mine} base={base} wrongVisit={wrongVisit} />}
        </div>
      </div>
    </>
  );
}

function NoApp({ h }: { h: Hospital }) {
  return (
    <>
      <p className="notice"><strong>이 병원은 자체 앱이 없어 창구에서 종이 서류를 받아야 합니다.</strong></p>
      <ul className="dots">
        <li>원무 창구에서 진료비 계산서·영수증, 세부산정내역, 처방전을 종이로 받습니다.</li>
        <li>받은 종이를 휴대전화로 찍어 청구이음에 올리면, 청구이음이 사진의 글자를 읽어 청구서를 채웁니다.</li>
        {h.linkStatus === "linked" && <li>이 병원은 실손24에 연계되어 있어, 연계일({h.linkedSince}) 뒤의 진료는 종이 없이 전산으로도 청구할 수 있습니다.</li>}
      </ul>
      <Link className="btn secondary" href={`/hospital/${h.id}`}>원무 창구 화면에서 서류 보기</Link>
    </>
  );
}

function Pick({ h, base, seniors }: { h: Hospital; base: string; seniors: User[] }) {
  return (
    <>
      <h2 style={{ marginTop: 0 }}>본인확인 <span className="tag gray">가상</span></h2>
      <p className="muted">실제 앱이라면 휴대전화 본인인증을 합니다. 여기서는 시연용 인물을 고르면 그 사람으로 들어갑니다.</p>
      <ul className="list">
        {seniors.map((u) => {
          const count = visitsOfPatient(u).filter((v) => v.hospitalId === h.id).length;
          return (
            <li key={u.id}>
              <Link className={count ? "c-person" : "c-person off"} href={`${base}?p=${u.id}`}>
                <span className="avatar" aria-hidden>{u.name[0]}</span>
                <span><strong>{u.name}</strong><small>{u.birth} · {count ? `이 병원 진료 ${count}건` : "이 병원 진료 기록 없음"}</small></span>
              </Link>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function History({ h, me, visits, base, wrongVisit }: { h: Hospital; me: User; visits: Visit[]; base: string; wrongVisit: boolean }) {
  return (
    <>
      <h2 style={{ marginTop: 0 }}>내 진료내역 <span className="muted">{visits.length}건</span></h2>
      {wrongVisit && <p className="notice bad" role="alert">본인의 이 병원 진료가 아니어서 열 수 없습니다.</p>}
      <p className="notice info">보험 청구용 서류를 내려받아 청구이음에 올릴 수 있습니다.</p>
      {visits.length === 0 ? (
        <div className="c-empty">
          <strong>{me.name} 님의 진료 기록이 없습니다</strong>
          <p>{h.name}에서 받은 진료가 없습니다. 원무 창구 화면에서 새 수납을 등록하면 여기에 나타납니다.</p>
        </div>
      ) : (
        <ul className="list">
          {visits.map((v) => (
            <li key={v.id}>
              <Link className="c-visit" href={`${base}?p=${me.id}&v=${v.id}`}>
                <span className="row between"><strong>{period(v)}</strong><strong>{won(patientTotal(v))}</strong></span>
                <span className="muted">{KIND_LABEL[v.kind]} · {v.dept} · 서류 {docTypesOf(v.id).filter((t) => t !== "card_slip").length}종 ›</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Docs({ h, me, visit, base }: { h: Hospital; me: User; visit: Visit; base: string }) {
  // 카드 전표는 병원 서류가 아니라 카드사 전표다 — 병원 앱에서는 내주지 않는다
  const docs = docTypesOf(visit.id).filter((t) => t !== "card_slip");
  const src = (t: DocType) => `/api/hospital/docs/${visit.id}/${t}`;
  return (
    <>
      <p><Link href={`${base}?p=${me.id}`}>‹ 내 진료내역</Link></p>
      <h2 style={{ marginTop: 0 }}>{period(visit)} <span className="muted">{KIND_LABEL[visit.kind]} · {visit.dept}</span></h2>
      <p>낸 돈 <strong>{won(patientTotal(visit))}</strong> <span className="muted">· 영수증 {visit.receiptNo}</span></p>
      <p className="notice info">보험 청구용 서류를 내려받아 청구이음에 올릴 수 있습니다. {h.linkStatus === "linked" ? "실손24로 전송할 수 있는 진료라면 내려받지 않아도 됩니다." : ""}</p>
      <ul className="list">
        {docs.map((t) => (
          <li key={t} className="card">
            <div className="row between">
              <strong>{DOC_LABEL[t]}</strong>
              <span className={TRANSMITTABLE.includes(t) ? "tag" : "tag warn"}>{TRANSMITTABLE.includes(t) ? "청구 기본 서류" : "추가 서류"}</span>
            </div>
            <a className="c-docimg" href={src(t)} target="_blank" rel="noreferrer" aria-label={`${DOC_LABEL[t]} 크게 보기 (새 탭)`} style={{ margin: "8px 0" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`${src(t)}?w=520`} alt={`${DOC_LABEL[t]} 미리보기`} loading="lazy" />
            </a>
            <div className="grid2">
              <a className="btn secondary small" href={src(t)} target="_blank" rel="noreferrer">크게 보기</a>
              <a className="btn primary small" href={`${src(t)}?download=1`}>내려받기</a>
            </div>
          </li>
        ))}
      </ul>
      <p className="muted">서류는 ‘시연용 가상 서류’ 표시가 들어간 이미지(PNG)입니다.</p>
    </>
  );
}
