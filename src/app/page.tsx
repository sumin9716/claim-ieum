import Link from "next/link";
import { Login } from "@/components/Login";
import { age, listUsers } from "@/lib/core";
import { persona } from "@/lib/personas";

export const dynamic = "force-dynamic";


export default function Entrance() {
  const people = listUsers().map((u) => ({ id: u.id, name: u.name, age: age(u), role: u.role, note: persona(u.id)?.note ?? "" }));
  return (
    <main className="pad">
      <p className="mock">시연용 모의 화면 · 실제 실손24·우체국 잇다와 연결되지 않습니다</p>
      <h1 className="brand">청구이음</h1>
      <p className="lead">병원은 다녀오셨는데 보험금은 못 받으셨나요?<br />놓친 보험금을 찾아서 청구까지 도와 드려요.</p>
      <h2>누구로 들어갈까요?</h2>
      <p className="muted">본인확인은 시연용 모의입니다. 인물을 고르면 그 사람의 화면으로 들어갑니다.</p>
      <Login people={people} />
      <h2>연계 기관 화면 (가상)</h2>
      <p className="muted">청구이음 바깥의 시스템을 흉내 낸 화면입니다. 여기서 만든 진료 기록이 영수증 이미지가 되어 청구이음으로 흘러갑니다.</p>
      <div className="stack">
        <Link className="btn secondary" href="/hospital">🏥 병원 자체 앱 — 수납 등록 · 영수증 발급</Link>
        <Link className="btn secondary" href="/silson24">🔁 실손24 중계 — 연계 병원 · 전송 이력</Link>
      </div>
    </main>
  );
}
