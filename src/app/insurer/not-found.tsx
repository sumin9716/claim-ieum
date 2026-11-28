import Link from "next/link";

export default function InsurerNotFound() {
  return (
    <div className="c-empty">
      <strong>찾는 접수 건이 없습니다</strong>
      <p>접수번호가 틀렸거나, 시연 데이터를 처음 상태로 되돌려 접수함이 비워졌을 수 있습니다.</p>
      <p><Link className="btn secondary" href="/insurer">접수함으로</Link></p>
    </div>
  );
}
