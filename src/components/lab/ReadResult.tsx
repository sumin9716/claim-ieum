"use client";

import { useState } from "react";
import { showValue } from "@/app/lab/_lib/grade";
import { KIND_LABEL } from "@/app/lab/_lib/labels";
import type { LabField, LabReadResult } from "@/app/lab/_lib/read-types";
import type { FieldOrigin } from "@/lib/types";

/** 확신도 갈래 — 선 무늬·굵기와 글로 함께 나타낸다 (색만으로 가르지 않는다) */
type Tier = "hi" | "mid" | "lo";
const tierOf = (c: number | null): Tier => (c === null ? "mid" : c >= 90 ? "hi" : c >= 60 ? "mid" : "lo");
const TIER_LABEL: Record<Tier, string> = { hi: "높음", mid: "보통", lo: "낮음" };

const ORIGIN_LABEL: Record<FieldOrigin, string> = {
  ocr: "읽은 그대로", repaired: "검산으로 고침", derived: "계산해 채움", user: "사람이 고침",
};

const STATUS: Record<LabReadResult["assessment"]["status"], { label: string; desc: string; cls: string }> = {
  ok: { label: "통과 (ok)", desc: "사람 확인 없이 받아들입니다.", cls: "ok" },
  review: { label: "사람 확인 필요 (review)", desc: "읽은 값을 사람이 확인·수정한 뒤에 씁니다.", cls: "warn" },
  rejected: { label: "쓸 수 없음 (rejected)", desc: "다시 찍거나 다른 서류를 올려야 합니다.", cls: "red" },
};

const OUTCOME: Record<NonNullable<LabField["outcome"]>, { mark: string; label: string; cls: string }> = {
  match: { mark: "✓", label: "일치", cls: "match" },
  wrong: { mark: "✕", label: "틀림", cls: "wrong" },
  missing: { mark: "–", label: "못 읽음", cls: "missing" },
};

const won = (n: number | null) => (n === null ? "–" : showValue(n));
const kb = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.round(bytes / 1024)}KB`);

function Conf({ value }: { value: number | null }) {
  if (value === null) return <span className="muted">–</span>;
  const t = tierOf(value);
  return (
    <span className={`lab-conf ${t}`}>
      <span className="bar" aria-hidden><i style={{ width: `${value}%` }} /></span>
      <span className="n">{value}</span>
      <span className="t">{TIER_LABEL[t]}</span>
    </span>
  );
}

/** 정답과 견준 결과. 틀렸거나 못 읽었을 때만 정답을 함께 적는다 (맞으면 값과 같으니 되풀이하지 않는다) */
function Compare({ field: f }: { field: LabField }) {
  if (!f.outcome) return <span className="muted">–</span>;
  const o = OUTCOME[f.outcome];
  const truth = f.truth === null ? "–" : f.key === "kind" ? KIND_LABEL[f.truth as keyof typeof KIND_LABEL] ?? String(f.truth) : showValue(f.truth);
  return (
    <>
      <span className={`lab-cmp ${o.cls}`}><b aria-hidden>{o.mark}</b> {o.label}</span>
      {f.outcome !== "match" && <span className="lab-raw">정답: <strong>{truth}</strong></span>}
    </>
  );
}

/** 읽은 글자가 값과 '모양만' 다르면(쉼표·띄어쓰기) 굳이 보여 주지 않는다 */
const rawDiffers = (raw: string | null, value: LabField["value"]) =>
  raw !== null && raw !== "" && raw.replace(/[\s,]/g, "") !== String(value ?? "").replace(/[\s,]/g, "");

/** 읽은 결과 한 장: 왼쪽에 읽은 자리, 오른쪽에 값·검산·판정 */
export function ReadResult({ result: r, original }: { result: LabReadResult; original: string }) {
  const [active, setActive] = useState<string | null>(null);
  const [view, setView] = useState<"prep" | "original">(r.prep ? "prep" : "original");
  const [showLines, setShowLines] = useState(false);
  const [big, setBig] = useState(false);

  const boxed = r.fields.filter((f) => f.bbox);
  const numberOf = new Map(boxed.map((f, i) => [f.key, i + 1]));
  const st = STATUS[r.assessment.status];
  const c = r.compare;
  const allRight = c && c.typeOk && c.money[0] === c.money[1] && c.ids[0] === c.ids[1] && (!c.rows || c.rows.money === c.rows.truth) && c.missedRows === 0;

  function focusRow(key: string) {
    setActive(key);
    document.getElementById(`lab-f-${key}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  return (
    <div className="lab-out">
      <div className="lab-out-head">
        <h2>2. 읽은 결과</h2>
        <p className="muted">{r.source.label}{r.source.kind !== "upload" ? ` · ${r.source.level === 0 ? "깨끗한 이미지" : `사진 ${r.source.level}단계 · 시드 ${r.source.seed}`}` : ""}</p>
      </div>

      {/* ── 판정 ── */}
      <div className={`lab-verdict ${st.cls}`} role="status">
        <div className="lab-verdict-top">
          <span className={`tag ${st.cls}`}>판정</span>
          <strong>{st.label}</strong>
          <span>{st.desc}</span>
        </div>
        {r.assessment.issues.length > 0 && (
          <ul className="dots">
            {r.assessment.issues.map((x, i) => <li key={i}>{x}</li>)}
          </ul>
        )}
        {c && (
          <p className="lab-truth">
            <strong>정답과 견주면</strong> — 서류 종류 {c.typeOk ? "✓ 맞음" : `✕ 틀림 (정답: ${c.truthLabel})`}
            {c.money[1] > 0 && <> · 금액 {c.money[0]}/{c.money[1]}</>}
            {c.ids[1] > 0 && <> · 식별 항목 {c.ids[0]}/{c.ids[1]}</>}
            {c.rows && <> · 세부내역 금액이 맞은 줄 {c.rows.money}/{c.rows.truth}</>}
            {c.drugs && <> · 의약품 횟수·일수 {c.drugs.perDay + c.drugs.days}/{c.drugs.truth * 2}</>}
          </p>
        )}
        {c?.wrongAccept && (
          <p className="notice bad">
            <strong>틀린 값이 통과했습니다 (오인식 수용).</strong> 판정은 ok 인데 정답과 다른 값이 있습니다{c.wrongKeys.length ? `: ${c.wrongKeys.join(", ")}` : ""}.
            평가 도구가 세는 가장 중요한 실패입니다.
          </p>
        )}
        {c && !c.wrongAccept && r.assessment.status !== "ok" && allRight && (
          <p className="notice info">값은 모두 맞게 읽었지만 확신이 모자라 사람에게 넘겼습니다. 번거롭지만 안전한 쪽의 실패입니다.</p>
        )}
        {!c && <p className="muted">올린 이미지는 정답을 모르기 때문에 ‘일치 여부’가 없습니다. 값은 원본과 눈으로 견줘 보세요.</p>}
      </div>

      <div className="lab-split">
        {/* ── 읽은 자리 ── */}
        <div className="lab-view">
          <div className="lab-view-tools">
            <div className="c-seg" role="group" aria-label="보여 줄 그림">
              <button type="button" aria-pressed={view === "prep"} disabled={!r.prep} onClick={() => setView("prep")}>읽은 자리 (전처리 뒤)</button>
              <button type="button" aria-pressed={view === "original"} onClick={() => setView("original")}>원본</button>
            </div>
            <label className="lab-check"><input type="checkbox" checked={showLines} onChange={(e) => setShowLines(e.target.checked)} disabled={view !== "prep"} /> 읽은 글줄 모두</label>
            <label className="lab-check"><input type="checkbox" checked={big} onChange={(e) => setBig(e.target.checked)} /> 크게 보기</label>
          </div>

          <div className={`lab-canvas-wrap${big ? " big" : ""}`}>
            {view === "prep" && r.prep ? (
              <div className="lab-canvas">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={r.prep.image} alt="전처리 뒤의 서류 그림 (기울기 보정·종이 자르기·밝기 고르기)" />
                <svg viewBox={`0 0 ${r.width} ${r.height}`} preserveAspectRatio="none" aria-hidden>
                  <defs>
                    <pattern id="lab-hatch" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                      <line x1="0" y1="0" x2="0" y2="10" className="hatch" />
                    </pattern>
                  </defs>
                  {showLines && r.lines.map((l, i) => (
                    <rect key={`l${i}`} className="line" x={l.bbox.x0} y={l.bbox.y0} width={Math.max(1, l.bbox.x1 - l.bbox.x0)} height={Math.max(1, l.bbox.y1 - l.bbox.y0)}>
                      <title>{`${l.text} (확신도 ${l.confidence})`}</title>
                    </rect>
                  ))}
                  {boxed.map((f) => {
                    const b = f.bbox!;
                    const pad = 4;
                    const x = b.x0 - pad, y = b.y0 - pad, w = b.x1 - b.x0 + pad * 2, h = b.y1 - b.y0 + pad * 2;
                    const cls = `box ${tierOf(f.confidence)}${f.outcome === "wrong" ? " wrong" : ""}${active === f.key ? " on" : ""}`;
                    return (
                      <g key={f.key} className={cls}>
                        <rect x={x} y={y} width={w} height={h} />
                        {f.outcome === "wrong" && (
                          <>
                            <line x1={x} y1={y} x2={x + w} y2={y + h} />
                            <line x1={x + w} y1={y} x2={x} y2={y + h} />
                          </>
                        )}
                      </g>
                    );
                  })}
                </svg>
                {boxed.map((f) => (
                  <button
                    key={f.key} type="button" className={`lab-pin ${tierOf(f.confidence)}${f.outcome === "wrong" ? " wrong" : ""}${active === f.key ? " on" : ""}`}
                    style={{ left: `${(100 * f.bbox!.x0) / r.width}%`, top: `${(100 * (f.bbox!.y0 + f.bbox!.y1)) / 2 / r.height}%` }}
                    title={`${f.label}: ${showValue(f.value)} (확신도 ${f.confidence ?? "–"})`}
                    aria-label={`${numberOf.get(f.key)}번 ${f.label} — 표에서 보기`}
                    onClick={() => focusRow(f.key)} onMouseEnter={() => setActive(f.key)} onFocus={() => setActive(f.key)}
                  >{numberOf.get(f.key)}</button>
                ))}
              </div>
            ) : (
              <div className="lab-canvas">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={original} alt="읽기 전의 원본 이미지" />
              </div>
            )}
          </div>

          {view === "prep" && (
            <ul className="lab-legend" aria-label="네모의 뜻">
              <li><i className="k hi" /> 가는 실선 — 확신도 90 이상</li>
              <li><i className="k mid" /> 굵은 파선 — 60~89</li>
              <li><i className="k lo" /> 굵은 점선 + 빗금 — 60 미만 (사람 확인)</li>
              <li><i className="k wrong" /> 가위표 — 정답과 다름</li>
              <li>번호는 오른쪽 표의 번호</li>
            </ul>
          )}
          <p className="muted">
            {view === "prep"
              ? "네모의 좌표는 전처리 뒤 그림(기울기를 바로잡고 종이만 잘라 밝기를 고른 그림)을 기준으로 합니다. 그래서 원본이 아니라 이 그림 위에 그립니다."
              : "읽기 전의 이미지입니다. 읽은 자리는 ‘읽은 자리’에서 볼 수 있습니다."}
          </p>

        </div>

        {/* ── 읽은 값 ── */}
        <div className="lab-data">
          <h3>읽기 정보</h3>
          <dl className="kv lab-meta">
            <dt>읽은 서류 종류</dt><dd>{r.docLabel} <span className="muted">(확신도 {r.typeConfidence})</span>{r.kind ? ` · ${KIND_LABEL[r.kind]}` : ""}</dd>
            <dt>장 전체 확신도</dt><dd>{r.pageConfidence}</dd>
            <dt>기울기 보정</dt><dd>{r.angle === 0 ? "없음 (0°)" : `${r.angle.toFixed(2)}° 돌려 바로잡음`}</dd>
            <dt>원본</dt><dd>{r.original.width}×{r.original.height}px · {kb(r.original.bytes)}</dd>
            <dt>전처리 뒤 크기</dt><dd>{r.width}×{r.height}px{r.prep ? ` · 종이 너비 ${r.prep.paperWidth}px × 배율 ${r.prep.scale.toFixed(2)}` : ""}</dd>
            {r.prep && <><dt>글자 높이</dt><dd>{r.prep.textHeight ? `약 ${r.prep.textHeight}px (확대 전)` : "재지 못함"}</dd></>}
            <dt>처리 시간</dt><dd>판독 {(r.ms / 1000).toFixed(1)}초 <span className="muted">(이미지 만들기·전처리 그림까지 {(r.totalMs / 1000).toFixed(1)}초)</span></dd>
          </dl>

          <h3>읽은 값 {r.fields.length}개</h3>
          {r.fields.length === 0 ? <p className="muted">읽어 낸 항목이 없습니다.</p> : (
            <div className="scroll for-rtable">
              <table className="table rtable lab-fields">
                <thead><tr><th className="num">#</th><th>항목</th><th>값</th><th>확신도</th><th>출처</th><th>정답과 비교</th></tr></thead>
                <tbody>
                  {r.fields.map((f) => (
                    <tr
                      key={f.key} id={`lab-f-${f.key}`} tabIndex={0} className={`${active === f.key ? "on " : ""}${f.outcome === "wrong" ? "wrong" : ""}`}
                      onMouseEnter={() => setActive(f.key)} onFocus={() => setActive(f.key)} onMouseLeave={() => setActive(null)} onBlur={() => setActive(null)}
                    >
                      <td className="num" data-label="번호">{numberOf.get(f.key) ?? ""}</td>
                      <td className="lead" data-label="항목">{f.label}{f.review && <span className="tag warn lab-tagline">확인 필요</span>}</td>
                      <td data-label="값"><strong className={`${f.group === "money" ? "num" : ""}${String(f.value ?? "").length <= 12 ? " nw" : ""}`}>{f.key === "kind" && f.value ? KIND_LABEL[f.value as keyof typeof KIND_LABEL] ?? String(f.value) : showValue(f.value)}</strong>
                        {rawDiffers(f.raw, f.value) && <span className="muted lab-raw">읽은 글자: {f.raw}</span>}
                      </td>
                      <td data-label="확신도"><Conf value={f.confidence} /></td>
                      <td data-label="출처">{f.origin ? (
                        f.origin === "ocr" ? <span className="mono muted" title={ORIGIN_LABEL.ocr}>ocr</span>
                          : <span className={`lab-origin ${f.origin}`}>{ORIGIN_LABEL[f.origin]} <span className="mono">{f.origin}</span></span>
                      ) : <span className="muted">–</span>}</td>
                      <td data-label="정답과 비교"><Compare field={f} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="muted lab-note">출처: <span className="mono">ocr</span> 읽은 그대로 · <span className="mono">repaired</span> 검산식으로 고친 값 · <span className="mono">derived</span> 다른 칸에서 계산해 채운 값. 고치거나 채운 값은 밑줄로 표시합니다.</p>

          <h3>검산 {r.checks.length}개</h3>
          <ul className="lab-checks">
            {r.checks.map((k, i) => (
              <li key={i} className={k.ok ? "pass" : "fail"}>
                <span className="mark">{k.ok ? "✓ 통과" : "✕ 실패"}</span>
                <span><strong>{k.label}</strong> <span className="muted mono">{k.id}</span><br />{k.detail}</span>
              </li>
            ))}
          </ul>

          {r.rows.length > 0 && (
            <>
              <h3>세부내역 줄 {r.rows.length}개{c?.rows ? ` (정답 ${c.rows.truth}줄${c.missedRows ? `, 빠뜨린 줄 ${c.missedRows}` : ""})` : ""}</h3>
              <div className="scroll">
                <table className="table lab-rows">
                  <thead>
                    <tr><th>일자</th><th>분류</th><th>코드</th><th>명칭</th><th className="num">총액</th><th className="num">본인부담</th><th className="num">공단부담</th><th className="num">전액본인</th><th className="num">비급여</th><th className="num">확신도</th>{c?.rows && <th>정답과</th>}</tr>
                  </thead>
                  <tbody>
                    {r.rows.map((row, i) => (
                      <tr key={i} className={row.money === "wrong" || row.money === "extra" ? "wrong" : ""}>
                        <td className="nowrap">{row.date ?? "–"}</td><td>{row.category ?? "–"}</td><td className="mono">{row.code ?? "–"}</td><td>{row.name ?? "–"}</td>
                        <td className="num">{won(row.total)}</td><td className="num">{won(row.coveredSelf)}</td><td className="num">{won(row.coveredInsurer)}</td>
                        <td className="num">{won(row.fullSelf)}</td><td className="num">{won(row.noncovered)}</td><td className="num">{Math.round(row.confidence)}</td>
                        {c?.rows && (
                          <td className="nowrap">
                            {row.money === "extra" ? <span className="lab-cmp wrong"><b aria-hidden>✕</b> 정답에 없는 줄</span> : (
                              <>
                                <span className={`lab-cmp ${row.money === "match" ? "match" : "wrong"}`}><b aria-hidden>{row.money === "match" ? "✓" : "✕"}</b> 금액</span>{" "}
                                <span className={`lab-cmp ${row.nameOk ? "match" : "missing"}`}><b aria-hidden>{row.nameOk ? "✓" : "✕"}</b> 명칭</span>
                              </>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {r.drugs.length > 0 && (
            <>
              <h3>처방 의약품 줄 {r.drugs.length}개{c?.drugs ? ` (정답 ${c.drugs.truth}줄)` : ""}</h3>
              <div className="scroll">
                <table className="table lab-rows">
                  <thead><tr><th>명칭</th><th className="num">1일 투여횟수</th><th className="num">총 투약일수</th>{c?.drugs && <th>정답과</th>}</tr></thead>
                  <tbody>
                    {r.drugs.map((d, i) => (
                      <tr key={i} className={d.numbers === "wrong" || d.numbers === "extra" ? "wrong" : ""}>
                        <td>{d.name}</td><td className="num">{d.perDay ?? "–"}</td><td className="num">{d.days ?? "–"}</td>
                        {c?.drugs && (
                          <td className="nowrap">
                            {d.numbers === "extra" ? <span className="lab-cmp wrong"><b aria-hidden>✕</b> 정답에 없는 줄</span> : (
                              <>
                                <span className={`lab-cmp ${d.numbers === "match" ? "match" : "wrong"}`}><b aria-hidden>{d.numbers === "match" ? "✓" : "✕"}</b> 횟수·일수</span>{" "}
                                <span className={`lab-cmp ${d.nameOk ? "match" : "missing"}`}><b aria-hidden>{d.nameOk ? "✓" : "✕"}</b> 명칭</span>
                              </>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          <details className="lab-more">
            <summary>읽은 글줄 {r.lines.length}개 모두 보기</summary>
            <ol className="lab-lines">
              {r.lines.map((l, i) => <li key={i}><span>{l.text}</span> <span className={`lab-conf ${tierOf(l.confidence)}`}><span className="n">{l.confidence}</span></span></li>)}
            </ol>
          </details>
        </div>
      </div>
    </div>
  );
}
