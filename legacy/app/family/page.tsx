import { ActionButton } from "@/components/Actions";
import { FamilyRequest } from "@/components/FamilyRequest";
import { koDate, won } from "@/lib/format";
import { delegationsOf, detect, getUser } from "@/lib/service";
import { requireCtx } from "@/lib/session";

const SCOPE = { view: "내역 확인만", claim: "내역 확인 + 대신 청구" };

export default async function Family() {
  const ctx = await requireCtx();
  // 가족 연결 관리는 항상 로그인한 본인 자격으로 한다 (대리 화면에서도)
  const me = ctx.me;
  const all = delegationsOf(me.id);
  const helpers = all.filter((d) => d.seniorId === me.id);
  const helping = all.filter((d) => d.delegateId === me.id);

  return (
    <>
      <h1>가족</h1>

      {me.role === "senior" && (
        <>
          <h2>나를 도와주는 가족</h2>
          {helpers.length === 0 && (
            <div className="card"><p>아직 연결된 가족이 없어요. 자녀가 자기 휴대전화에서 요청을 보내면 여기에 나타나요.</p></div>
          )}
          <ul className="list">
            {helpers.map((d) => (
              <li key={d.id} className="card stack">
                <div className="row between">
                  <strong>{d.delegateName} <span className="muted">({d.relation})</span></strong>
                  <span className={d.status === "pending" ? "tag red" : "tag"}>{d.status === "pending" ? "허락 기다리는 중" : "연결됨"}</span>
                </div>
                <p>{SCOPE[d.scope]}{d.expiresAt && <span className="muted"> · {koDate(d.expiresAt)}까지</span>}</p>
                {d.status === "pending" ? (
                  <>
                    <p className="notice">아는 분이 맞을 때만 허락해 주세요. 허락해도 보험금은 내 계좌로만 들어오고, 언제든 끊을 수 있어요.</p>
                    <ActionButton path={`/api/delegations/${d.id}`} method="PATCH" data={{ action: "approve" }}>허락하기</ActionButton>
                    <ActionButton path={`/api/delegations/${d.id}`} method="PATCH" data={{ action: "reject" }} className="btn ghost">거절하기</ActionButton>
                  </>
                ) : (
                  <ActionButton path={`/api/delegations/${d.id}`} method="PATCH" data={{ action: "revoke" }} className="btn ghost" confirmText={`${d.delegateName} 님과의 연결을 끊을까요?`}>연결 끊기</ActionButton>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {(me.role === "family" || helping.length > 0) && (
        <>
          <h2>내가 도와드리는 분</h2>
          {helping.length === 0 && <p className="muted">아직 없어요. 아래에서 부모님께 요청을 보내 보세요.</p>}
          <ul className="list">
            {helping.map((d) => {
              const senior = getUser(d.seniorId)!;
              const det = d.status === "active" && senior.linked ? detect(senior.id) : null;
              return (
                <li key={d.id} className="card stack">
                  <div className="row between">
                    <strong>{d.seniorName} <span className="muted">(나는 {d.relation})</span></strong>
                    <span className={d.status === "pending" ? "tag red" : "tag"}>{d.status === "pending" ? "허락 기다리는 중" : "연결됨"}</span>
                  </div>
                  <p>{SCOPE[d.scope]}</p>
                  {d.status === "active" && (
                    <>
                      {det ? (
                        det.gaps.length > 0 ? (
                          <p>받지 못한 보험금 <strong className="money">{det.gaps.length}건 · 약 {won(det.total)}</strong>
                            {det.urgentCount > 0 && <><br /><span className="tag red">⏰ 기한 임박 {det.urgentCount}건</span></>}
                          </p>
                        ) : <p className="ok">✓ 놓친 보험금이 없어요</p>
                      ) : <p className="muted">아직 진료내역을 불러오지 않았어요. 화면에 들어가서 불러올 수 있어요.</p>}
                      <ActionButton path="/api/acting" data={{ seniorId: d.seniorId }} goto="/home">{d.seniorName} 님 화면 보기</ActionButton>
                    </>
                  )}
                  <ActionButton path={`/api/delegations/${d.id}`} method="PATCH" data={{ action: "revoke" }} className="btn ghost" confirmText="연결을 끊을까요?">
                    {d.status === "pending" ? "요청 취소" : "연결 끊기"}
                  </ActionButton>
                </li>
              );
            })}
          </ul>
          <h2>부모님께 도움 요청 보내기</h2>
          <FamilyRequest />
        </>
      )}
    </>
  );
}
