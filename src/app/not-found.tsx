import Link from "next/link";

/**
 * 없는 주소를 열었을 때의 화면 (v3 검토 ux-11). Next 의 기본 화면은 영어 한 줄뿐이고 돌아갈 길이 없었다.
 * 로그인 여부를 몰라도 되게 입구와 첫 화면 두 곳으로 가는 길을 둔다 (첫 화면은 들어오지 않았으면 입구로 보낸다).
 */
export default function NotFound() {
  return (
    <main className="pad" id="main">
      <p className="mock">시연용 모의 화면</p>
      <h1>찾는 화면이 없어요</h1>
      <div className="card">
        <p>주소가 잘못됐거나, 시연 자료를 처음 상태로 되돌려서 없어진 화면일 수 있어요.</p>
        <p><Link className="btn primary" href="/home">청구이음 첫 화면으로</Link></p>
        <p><Link className="btn ghost" href="/">입구(사람 고르기)로</Link></p>
      </div>
    </main>
  );
}
