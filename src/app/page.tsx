import Link from "next/link";
import { EnterAs, Login, type Persona } from "@/components/Login";
import { PrepareDemo, ResetDemo } from "@/components/flow/ResetDemo";
import { SCOPE_LABEL } from "@/components/flow/text";
import { age, delegationsOf, listUsers } from "@/lib/core";
import { consolesEnabled, operatorToken } from "@/lib/limits/config";
import { PERSONAS, persona } from "@/lib/personas";
import "./flow.css";
import "./consoles.css";

export const dynamic = "force-dynamic";

/**
 * 진료 한 건의 여정 (6차 A19 · 가족·시연 검토 STORY-1): 수납부터 지급까지 어느 시스템이 무엇을 하는지, 단계마다 그 화면으로.
 * 바깥 기관은 모두 가상 화면이고 실제 기관의 로고·이름 표지를 쓰지 않는다. 청구이음 화면은 사람을 고른 뒤에 열린다(링크 없음).
 */
const JOURNEY: { who: "app" | "ext"; label: string; title: string; desc: string; href?: string; link?: string }[] = [
  { who: "ext", label: "병원 (가상)", title: "병원 창구에서 진료비를 내요", desc: "카드나 현금으로 내요. 병원 전산에 수납 기록이 남아요.", href: "/hospital", link: "병원 창구 화면" },
  { who: "ext", label: "카드사·실손24 (가상)", title: "결제와 진료 기록이 남아요", desc: "카드 결제는 가상 마이데이터에, 진료 기록은 실손24에 연결된 병원에 있어요.", href: "/silson24", link: "실손24 중계 화면" },
  { who: "app", label: "청구이음", title: "놓친 보험금을 찾아요", desc: "어르신이 조회에 동의하면 결제·진료 기록에서 이미 청구한 것과 3년 지난 것을 빼고 보여 드려요." },
  { who: "app", label: "청구이음", title: "서류를 모아요", desc: "실손24에 연결된 병원은 보낼 때 병원이 서류를 보내요. 아니면 종이 서류를 사진으로 올리면 읽어 드려요.", href: "/lab", link: "서류 읽기(OCR) 실험실" },
  { who: "app", label: "청구이음", title: "청구서를 만들고 본인이 보내요", desc: "가족은 준비까지 도울 수 있고, ‘보내기’는 언제나 어르신 본인이 해요." },
  { who: "ext", label: "우체국보험 (가상)", title: "보험사가 접수하고 심사해요", desc: "접수번호가 생기고, 시연에서는 시간이 지나면 심사 중 → 지급 완료로 넘어가요.", href: "/insurer", link: "접수함 화면" },
  { who: "app", label: "청구이음", title: "보험금이 본인 계좌로 들어와요", desc: "청구 내역과 알림에서 지급을 확인해요. 보험금은 누가 준비했든 계약자 본인 명의 계좌로만 가요." },
];

/** 가족 인물의 한 줄 소개: 지금 누구와 어떤 권한으로 연결돼 있는지 (연결이 바뀌면 따라 바뀐다) */
function familyNote(userId: string, fallback: string): string {
  const links = delegationsOf(userId).filter((d) => d.delegateId === userId);
  if (!links.length) return fallback;
  return links
    .map((d) => `${d.seniorName} 님의 ${d.relation} · ${d.status === "active" ? `‘${SCOPE_LABEL[d.scope]}’ 허락받음` : "허락을 기다리는 중"}`)
    .join(" / ");
}

export default function Entrance() {
  // 시연 순서 안내와 같은 차례(김영자 → 이순돌 → …)로 보여 준다
  const order = (id: string) => {
    const i = PERSONAS.findIndex((x) => x.id === id);
    return i < 0 ? PERSONAS.length : i;
  };
  const people: Persona[] = listUsers().sort((a, b) => order(a.id) - order(b.id)).map((u) => {
    const note = persona(u.id)?.note ?? "";
    return { id: u.id, name: u.name, age: age(u), role: u.role, note: u.role === "family" ? familyNote(u.id, note) : note };
  });
  const seniors = people.filter((p) => p.role === "senior");
  const family = people.filter((p) => p.role === "family");
  // 6차 A16: DEMO_CONSOLES=off 면 가상 기관 화면·시연 도우미가 없는 주소라 그리로 가는 길을 감춘다.
  // DEMO_OPERATOR_TOKEN 이 있으면 되돌리기는 운영자만(토큰을 실은 요청으로) — 입구의 단추를 감춘다
  const consoles = consolesEnabled();
  const operatorOnly = operatorToken() !== null;

  return (
    <main className="pad">
      <p className="mock">시연용 모의 화면 · 실제 우체국보험·실손24와 연결되지 않습니다</p>
      <h1 className="brand">청구이음</h1>
      <p className="f-sub">우체국보험 앱(모의) 안의 청구이음</p>
      <p className="lead">병원은 다녀오셨는데 보험금은 못 받으셨나요?<br />놓친 실손보험금을 찾아서, 청구서를 보내는 데까지 도와 드려요.</p>
      <p className="f-sub">인물·병원·금액은 모두 지어낸 것이에요. 본인확인도 모의라서, 인물을 고르면 바로 그 사람의 화면으로 들어가요.</p>

      <h2 className="f-h2">이런 순서로 써 보세요</h2>
      <p className="f-sub">처음이라면 아래 세 가지를 차례로 해 보면 서비스 전체를 볼 수 있어요.</p>
      <ol className="f-scn">
        <li>
          <p className="who">① 김영자 님 — 기한이 얼마 남지 않은 옛 진료</p>
          <ol>
            <li>김영자 님으로 들어가 ‘찾기’를 눌러요.</li>
            <li>청구 기한이 한 달 반쯤 남은 정형외과 진료를 열어요. 실손24가 시작되기 전의 진료라 병원이 서류를 보내 주지 못해요.</li>
            <li>영수증·세부내역서·처방전을 사진으로 올리고(시연 도우미), 읽은 값을 확인해요.</li>
            <li>청구서를 만들어 ‘보내기’를 누르고, 청구 내역에서 접수 → 심사 → 지급을 봐요.</li>
          </ol>
          <EnterAs userId="u_kim">김영자 님으로 시작하기</EnterAs>
        </li>
        <li>
          <p className="who">② 딸 최은서 님 → 이순돌 님 — 가족이 준비하고 본인이 보내기</p>
          <ol>
            <li>먼저 이순돌 님으로 들어가 조회에 동의하고 ‘찾기’를 눌러요. 처음 동의는 본인만 할 수 있어요. 그다음 ‘나가기’를 눌러요.</li>
            <li>최은서 님으로 들어가 ‘이순돌 님 화면으로 들어가기’를 누르고, 바로 보낼 수 있는 진료로 청구서 준비를 끝내요. 가족에게는 ‘보내기’ 단추가 없어요.</li>
            <li>‘나가기’를 누르고 다시 이순돌 님으로 들어가요. 알림을 눌러 내용을 확인하고 ‘보내기’를 눌러요.</li>
          </ol>
          <div className="f-actions">
            <EnterAs userId="u_lee">이순돌 님으로 시작하기</EnterAs>
            <EnterAs userId="u_choi" className="btn ghost">최은서 님으로 들어가기</EnterAs>
          </div>
        </li>
        {consoles && (
          <li>
            <p className="who">③ 병원에서 새로 수납 → 다시 찾기</p>
            <ol>
              <li>병원 화면(가상)에서 병원을 골라 새 수납을 등록해요. 환자는 정만복 님으로 해요.</li>
              <li>정만복 님으로 들어가 ‘찾기’를 다시 눌러요.</li>
              <li>방금 등록한 진료가 받을 돈 목록에 새로 나타나요.</li>
            </ol>
            <Link className="btn secondary" href="/hospital">병원 화면(가상)으로 가기</Link>
          </li>
        )}
      </ol>

      <h2 className="f-h2">누구로 들어갈까요?</h2>
      <section className="f-group" aria-label="계약자">
        <p className="f-strong">어르신 (실손보험 계약자) {seniors.length}명</p>
        <Login people={seniors} label="계약자 고르기" />
      </section>
      <section className="f-group" aria-label="가족">
        <p className="f-strong">가족 {family.length}명</p>
        <p className="f-sub">가족은 어르신이 허락한 만큼만 볼 수 있어요. 마지막 ‘보내기’는 언제나 어르신 본인이 해요.</p>
        <Login people={family} label="가족 고르기" />
      </section>

      <section aria-labelledby="journey-h">
        <h2 className="f-h2" id="journey-h">진료 한 건의 여정</h2>
        <p className="f-sub">진료비를 낸 뒤 보험금을 받기까지, 어느 곳이 무엇을 하는지 차례로 보여 드려요. 청구이음 바깥의 기관은 모두 가상이에요.</p>
        <ol className="journey">
          {JOURNEY.map((j) => (
            <li key={j.title} className={j.who === "ext" ? "outside" : undefined}>
              <span className={`j-who ${j.who}`}>{j.label}</span>
              <span className="j-title">{j.title}</span>
              <span className="j-desc">
                {j.desc}
                {j.href && consoles && <> <Link href={j.href}>{j.link} 보기</Link></>}
              </span>
            </li>
          ))}
        </ol>
      </section>

      {consoles && (
        <aside className="f-demo" aria-label="가상 기관 화면">
          <span className="f-demo-title">가상 기관 화면</span>
          <p>청구이음 바깥의 시스템을 흉내 낸 화면이에요(넓은 화면용). 실제 기관과 연결되지 않아요.</p>
          <div className="f-actions">
            <Link className="btn ghost" href="/hospital">🏥 병원 자체 앱 — 수납 등록 · 서류 발급</Link>
            <Link className="btn ghost" href="/silson24">🔁 실손24 중계 — 연계 병원 · 전송 이력</Link>
            <Link className="btn ghost" href="/insurer">📮 우체국보험 접수 — 접수 · 심사 · 지급</Link>
            <Link className="btn ghost" href="/lab">🔬 서류 읽기(OCR) 실험실</Link>
          </div>
          {operatorOnly ? (
            <p style={{ marginTop: 14 }}>시연 자료 되돌리기는 운영자만 할 수 있게 해 두었어요(운영자 토큰). 시연 준비도 같아요.</p>
          ) : (
            <>
              <p style={{ marginTop: 14 }}>시연을 여러 번 하려면 자료를 처음으로 되돌려요. &lsquo;시연 준비&rsquo;는 되돌린 뒤 이순돌·한옥분 님을 미리 찾아 둬요.</p>
              <div className="f-actions">
                <PrepareDemo />
                <ResetDemo />
              </div>
            </>
          )}
        </aside>
      )}
    </main>
  );
}
