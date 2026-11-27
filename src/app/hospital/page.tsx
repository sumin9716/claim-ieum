import Link from "next/link";
import { LinkToggle, VisitForm } from "@/components/HospitalForm";
import { today } from "@/lib/db";
import { won } from "@/lib/format";
import { getHospital, listHospitals, visitsAt } from "@/lib/hospital";
import { KIND_LABEL } from "@/lib/receipt";
import { listUsers } from "@/lib/service";

export const dynamic = "force-dynamic";

export default async function HospitalApp({ searchParams }: { searchParams: Promise<{ h?: string }> }) {
  const hospitals = listHospitals();
  const h = getHospital((await searchParams).h) ?? hospitals[0];
  const visits = visitsAt(h.id);
  const patients = listUsers().filter((u) => u.role === "senior").map((u) => ({ name: u.name, birth: u.birth }));
  return (
    <div className="ext">
      <header className="bar">
        <Link href="/">‹ 청구이음 입구로</Link>
        <h1>🏥 병원 자체 앱 <span className="mock-tag">가상</span></h1>
      </header>
      <main className="pad">
        <p className="mock">병원이 직접 운영하는 수납·증명서 시스템을 흉내 낸 화면입니다. 환자·병원·금액은 모두 가상 데이터입니다.</p>
        <h2>병원 고르기</h2>
        <div className="chips">
          {hospitals.map((x) => (
            <Link key={x.id} href={`/hospital?h=${x.id}`} className="chip" aria-current={x.id === h.id ? "page" : undefined}
              style={x.id === h.id ? { background: "var(--brand)", color: "#fff" } : undefined}>
              {x.name}{x.linked ? "" : " ⚠"}
            </Link>
          ))}
        </div>

        <div className="card">
          <div className="row between">
            <strong>{h.name}</strong>
            <span className={h.linked ? "tag" : "tag red"}>{h.linked ? "실손24 연계" : "실손24 미연계"}</span>
          </div>
          <p className="muted">요양기관기호 {h.id} · {h.dept}</p>
          <p>{h.linked
            ? "환자가 요청하면 영수증 이미지를 실손24로 바로 보냅니다."
            : "실손24로 보낼 수 없어, 환자가 영수증 이미지를 받아 직접 올려야 합니다."}</p>
          <LinkToggle hospitalId={h.id} linked={Boolean(h.linked)} />
        </div>

        <h2>수납 내역 · 영수증 ({visits.length}건)</h2>
        <ul className="list">
          {visits.map((v) => (
            <li key={v.id} className="card">
              <div className="row between">
                <strong>{v.patientName} <span className="muted">{v.patientBirth}</span></strong>
                <span>{won(v.covered + v.noncovered)}</span>
              </div>
              <p className="muted">{v.date} · {KIND_LABEL[v.kind]} · {v.diagnosis}<br />급여 본인부담 {won(v.covered)} · 비급여 {won(v.noncovered)}</p>
              <div className="row between">
                <a href={`/api/hospital/receipts/${v.id}`} target="_blank" rel="noreferrer">영수증 이미지 보기 ({v.id})</a>
                <span className={v.relayedAt ? "tag" : "tag red"}>{v.relayedAt ? "실손24 전송됨" : "미전송"}</span>
              </div>
            </li>
          ))}
          {visits.length === 0 && <li className="card"><p>수납 내역이 없습니다.</p></li>}
        </ul>

        <h2>새 수납 등록</h2>
        <p className="muted">가상 진료 기록을 만듭니다. 등록하면 영수증 이미지가 발급되고, 청구이음에서 진료내역을 불러올 때 OCR로 읽힙니다.</p>
        <VisitForm hospitalId={h.id} pharmacy={h.type === "pharmacy"} patients={patients} today={today()} />
      </main>
    </div>
  );
}
