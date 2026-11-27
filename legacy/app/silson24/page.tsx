import Link from "next/link";
import { listHospitals } from "@/lib/hospital";
import { relayLog } from "@/lib/silson24";

export const dynamic = "force-dynamic";

export default function Silson24Hub() {
  const hospitals = listHospitals();
  const log = relayLog();
  const linked = hospitals.filter((h) => h.linked).length;
  return (
    <div className="ext hub">
      <header className="bar">
        <Link href="/">‹ 청구이음 입구로</Link>
        <h1>🔁 실손24 중계 <span className="mock-tag">가상</span></h1>
      </header>
      <main className="pad">
        <p className="mock">실손보험 청구 전산화 중계기관을 흉내 낸 화면입니다. 실제 실손24와 연결되지 않습니다.</p>
        <div className="card">
          <p><strong>병원 자체 앱</strong> → 영수증 이미지 → <strong>실손24 중계</strong> → <strong>청구이음</strong> → OCR → 미청구 탐지</p>
          <p className="muted">가입자가 청구이음에서 '진료내역 불러오기'를 누르면, 연계된 병원에서 그 가입자의 영수증 이미지를 받아 넘겨 줍니다. 내용은 열어 보지 않고 전달만 합니다.</p>
        </div>

        <h2>요양기관 연계 현황 ({linked}/{hospitals.length})</h2>
        <div className="scroll">
          <table className="table">
            <thead><tr><th>요양기관기호</th><th>이름</th><th>연계</th></tr></thead>
            <tbody>
              {hospitals.map((h) => (
                <tr key={h.id}>
                  <td>{h.id}</td>
                  <td><Link href={`/hospital?h=${h.id}`}>{h.name}</Link></td>
                  <td><span className={h.linked ? "tag" : "tag red"}>{h.linked ? "연계" : "미연계"}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h2>전송 이력 ({log.length}건)</h2>
        {log.length === 0 ? (
          <div className="card"><p>아직 전송된 서류가 없습니다. 청구이음에서 진료내역을 불러오면 여기에 쌓입니다.</p></div>
        ) : (
          <div className="scroll">
            <table className="table">
              <thead><tr><th>시각</th><th>보낸 병원</th><th>환자</th><th>서류</th><th>요청자</th></tr></thead>
              <tbody>
                {log.map((r) => (
                  <tr key={r.id}>
                    <td>{new Date(r.at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false })}</td>
                    <td>{r.hospitalName}</td>
                    <td>{r.patientName}</td>
                    <td>영수증 {r.visitId}<br /><span className="muted">PNG {Math.round(r.bytes / 1024)}KB</span></td>
                    <td>{r.requestedBy}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
}
