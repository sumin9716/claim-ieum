import { frac, pct, upper95, type EvalReport, type Ratio, type Summary } from "@/app/lab/_lib/eval-report";
import { GRADE_LABEL, showValue, type GradeKey } from "@/app/lab/_lib/grade";
import { DOC_LABEL } from "@/lib/types";

const LEVEL_NAME = ["깨끗한 이미지", "사진 1단계", "사진 2단계", "사진 3단계"];

const upper = (r: Ratio) => {
  const u = upper95(r);
  return u === null ? "–" : `${(100 * u).toFixed(1)}%`;
};
const pass = (s: Summary): Ratio => [s.status.ok, s.docs];
const ratio = (r: Ratio) => (r[1] ? `${r[0]} / ${r[1]}장` : "–");
const fieldCounts = (m: Partial<Record<GradeKey, number>>) => {
  const e = Object.entries(m) as [GradeKey, number][];
  return e.length ? e.sort((a, b) => b[1] - a[1]).map(([k, n]) => `${GRADE_LABEL[k]} ${n}건`).join(", ") : "없음";
};

/** 비율 막대 + 숫자 (막대만으로 말하지 않게 숫자를 함께 둔다) */
function Bar({ r }: { r: Ratio }) {
  const v = r[1] ? (100 * r[0]) / r[1] : 0;
  return (
    <span className="lab-rate">
      <span className="c-bar" aria-hidden><i style={{ width: `${v}%` }} /></span>
      <span>{frac(r)}</span>
    </span>
  );
}

function LevelTable({ list, caption }: { list: Summary[]; caption: string }) {
  return (
    <div className="scroll for-rtable">
      <table className="table rtable">
        <caption className="lab-cap">{caption}</caption>
        <thead>
          <tr>
            <th>조건</th><th className="num">장수</th><th>서류 분류</th><th>금액 항목 일치</th><th>식별 항목 일치</th>
            <th>자동 통과율 (ok)</th><th className="num">오인식 수용 · 금액</th><th className="num">오인식 수용 · 금액+식별+종류</th><th className="num">장당 시간 (중앙값)</th>
          </tr>
        </thead>
        <tbody>
          {list.map((s, i) => (
            <tr key={i}>
              <td className="lead" data-label="조건">{LEVEL_NAME[i]}</td>
              <td className="num" data-label="장수">{s.docs}</td>
              <td data-label="서류 분류">{frac(s.classified)}</td>
              <td data-label="금액 항목 일치">{frac(s.moneyFields)}</td>
              <td data-label="식별 항목 일치">{frac(s.idFields)}</td>
              <td data-label="자동 통과율"><Bar r={pass(s)} /></td>
              <td className="num" data-label="오인식 수용 · 금액">{s.wrongAccept.money[1] ? `${s.wrongAccept.money[0]}/${s.wrongAccept.money[1]}` : "–"}</td>
              <td className="num" data-label="오인식 수용 · 전체">{s.wrongAccept.any[1] ? `${s.wrongAccept.any[0]}/${s.wrongAccept.any[1]}` : "–"}</td>
              <td className="num" data-label="장당 시간">{(s.ms.median / 1000).toFixed(1)}초</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 평가 요약 — docs/ocr-eval.json 을 읽어 핵심 숫자와 한계를 보여 준다. 파일이 없으면 실행 방법을 알린다 */
export function EvalSummary({ report }: { report: EvalReport | null }) {
  if (!report) {
    return (
      <div className="c-empty">
        <strong>평가 결과가 아직 없어요</strong>
        터미널에서 <span className="mono">npm run eval:ocr</span> 을 먼저 실행하세요. (전체 약 15분, <span className="mono">-- --quick</span> 은 2~3분)
        <br />결과는 <span className="mono">docs/ocr-eval.json</span> · <span className="mono">docs/ocr-eval.md</span> 에 쓰이고, 이 자리에 요약이 나타납니다.
      </div>
    );
  }
  const o = report.overall;
  const L = report.levels;
  const referN = report.mustRefer.reduce((s, m) => s + m.n, 0);
  const referBad = report.mustRefer.reduce((s, m) => s + m.okWrong, 0);
  return (
    <>
      <p className="notice">
        <strong>이 숫자는 실제 병원 영수증·실제 휴대전화 사진에 대한 성능이 아닙니다.</strong> 평가한 서류는 이 프로젝트가 직접 그린 가상 서식이고
        사진은 합성 열화입니다. 판독 규칙을 같은 서식을 보며 맞췄으므로 실제 성능의 위쪽 한계에 가깝습니다.
      </p>
      {report.mode === "quick" && <p className="notice bad">빠른 실행(--quick)의 결과입니다. 표본이 작아 참고용입니다.</p>}
      <p className="muted">
        {report.generatedAt.slice(0, 16).replace("T", " ")} (UTC)에 만든 결과 · 이미지 {report.images}장 (서식 견본 {report.sample.fixtures}장 + 가상 병원 이력 {report.sample.hospital}장을
        네 가지 촬영 조건으로, 그리고 넘겨야 하는 경우·알려진 문제) · {Math.round(report.durationSec / 60)}분 걸림 · 전체 보고서는 <span className="mono">docs/ocr-eval.md</span>
      </p>

      <div className="c-stats">
        <div className={`c-stat${o.wrongAccept.money[0] ? " lab-bad" : " em"}`}>
          <span>오인식 수용 · 금액</span>
          <b>{ratio(o.wrongAccept.money)}</b>
          <small>통과(ok)했는데 금액이 틀린 서류 · 95% 상한 {upper(o.wrongAccept.money)}</small>
        </div>
        <div className={`c-stat${o.wrongAccept.id[0] ? " lab-bad" : " em"}`}>
          <span>오인식 수용 · 식별 항목</span>
          <b>{ratio(o.wrongAccept.id)}</b>
          <small>이름·번호·기호가 틀린 채 통과 · 95% 상한 {upper(o.wrongAccept.id)}</small>
        </div>
        <div className="c-stat">
          <span>자동 통과율 · 깨끗한 이미지</span>
          <b>{pct(pass(L[0]))}</b>
          <small>사람 손이 안 가는 비율 ({L[0].status.ok}/{L[0].docs})</small>
        </div>
        <div className="c-stat">
          <span>자동 통과율 · 사진 3단계</span>
          <b>{pct(pass(L[3]))}</b>
          <small>어둡고 급히 찍은 사진 ({L[3].status.ok}/{L[3].docs})</small>
        </div>
        <div className={`c-stat${referBad ? " lab-bad" : ""}`}>
          <span>넘겨야 하는 경우의 잘못 통과</span>
          <b>{referBad} / {referN}장</b>
          <small>잘린 사진·가려진 금액·서류 아님·카드 전표·저해상도·돌아간 사진</small>
        </div>
        <div className="c-stat">
          <span>장당 처리 시간</span>
          <b>{(o.ms.median / 1000).toFixed(1)}초</b>
          <small>중앙값 · 90백분위 {(o.ms.p90 / 1000).toFixed(1)}초</small>
        </div>
      </div>
      <p className="muted">
        가장 중요한 지표는 <strong>오인식 수용</strong>입니다. 읽지 못한 서류는 사람에게 넘기면 되지만, 틀리게 읽고 통과시키면 잘못된 청구가 됩니다.
        ‘95% 상한’은 이 표본 수로 말할 수 있는 한계입니다(0건이어도 참값이 0 이라는 뜻이 아닙니다).
      </p>

      <h2>촬영 조건별</h2>
      <LevelTable list={L} caption="서식 견본 + 가상 병원 이력 (카드 전표 제외)" />
      <details className="lab-more">
        <summary>표본별로 나눠 보기 (서식 견본 / 가상 병원 이력)</summary>
        <LevelTable list={report.bySet.fixture} caption={`서식 견본 ${report.sample.fixtures}장 — 엔진을 만들 때 통합 테스트로 쓰던 서류`} />
        <LevelTable list={report.bySet.hospital} caption={`가상 병원 이력 ${report.sample.hospital}장 — 엔진 개발에 쓰이지 않은 서류 (서식 틀은 같다)`} />
      </details>

      <h2>틀린 값이 통과한 사례 {report.wrongAccepts.length}건</h2>
      <p className="muted">
        통과한 서류에서 틀리게 읽힌 식별 항목: {fieldCounts(o.wrongAcceptByField)} · 읽지 못한 채 통과한 식별 항목(필수가 아닌 것): {fieldCounts(o.missingAcceptByField)}
      </p>
      {report.wrongAccepts.length === 0 ? (
        <p className="okmsg">이번 평가에서는 틀린 값이 통과한 서류가 없었습니다.</p>
      ) : (
        <div className="scroll for-rtable">
          <table className="table rtable">
            <thead><tr><th>서류</th><th>조건</th><th>틀린 값 (정답 → 읽은 값)</th><th>청구이음 검사 뒤</th></tr></thead>
            <tbody>
              {report.wrongAccepts.map((w) => (
                <tr key={w.id}>
                  <td className="lead" data-label="서류">{DOC_LABEL[w.docType]}<br /><span className="muted mono wrap-any">{w.id}</span></td>
                  <td data-label="조건">{LEVEL_NAME[w.level]}{w.level ? ` · 시드 ${w.seed}` : ""}</td>
                  <td className="full" data-label="틀린 값">
                    {w.fields.map((f) => (
                      <div key={f.key}>
                        {f.label}: <span className="mono">{showValue(f.truth)}</span> → <strong className="mono">{showValue(f.value)}</strong>
                        {f.confidence !== null && <span className="muted"> (확신도 {f.confidence})</span>}
                      </div>
                    ))}
                    {w.note && <div className="muted">{w.note}</div>}
                  </td>
                  <td data-label="청구이음 검사 뒤">{w.afterClaim}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2>넘겨야 하는 경우</h2>
      <div className="scroll for-rtable">
        <table className="table rtable">
          <thead><tr><th>경우</th><th>기대</th><th className="num">장수</th><th className="num">rejected</th><th className="num">review</th><th className="num">ok · 값은 맞음</th><th className="num">ok · 잘못 통과</th></tr></thead>
          <tbody>
            {report.mustRefer.map((m) => (
              <tr key={m.category}>
                <td className="lead" data-label="경우">{m.label}</td>
                <td data-label="기대">{m.expect}</td>
                <td className="num" data-label="장수">{m.n}</td>
                <td className="num" data-label="rejected">{m.rejected}</td>
                <td className="num" data-label="review">{m.review}</td>
                <td className="num" data-label="ok · 값은 맞음">{m.okCorrect}</td>
                <td className="num" data-label="ok · 잘못 통과">{m.okWrong ? <strong className="error">{m.okWrong}</strong> : 0}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {report.known.length > 0 && (
        <>
          <h2>알려진 문제 재확인</h2>
          <ul className="lab-known">
            {report.known.map((k) => (
              <li key={k.id}>
                <span className={`tag ${k.reproduced ? "red" : "ok"}`}>{k.reproduced ? "그대로 나타남" : "나타나지 않음"}</span>{" "}
                <strong>{k.id}. {k.title}</strong>
                <div className="muted">{k.observed.split(" | ").map((x, i) => <div key={i}>{x}</div>)}</div>
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>한계</h2>
      <ul className="dots">
        {report.limits.map((x, i) => <li key={i}>{x}</li>)}
      </ul>
      <p className="muted">
        사전 실험(spike)과의 비교, 항목별·서류 종류별 표, 혼동표, 실제 서류로 재려면 필요한 것은 <span className="mono">docs/ocr-eval.md</span> 에 있습니다.
      </p>
    </>
  );
}
