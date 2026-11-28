import Link from "next/link";

export default function HospitalNotFound() {
  return (
    <div className="c-empty">
      <strong>찾는 기관이나 수납 기록이 없습니다</strong>
      <p>주소가 바뀌었거나, 시연 데이터를 처음 상태로 되돌려 기록이 지워졌을 수 있습니다.</p>
      <p><Link className="btn secondary" href="/hospital">기관 목록으로</Link></p>
    </div>
  );
}
