"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/components/client";
import { won } from "@/lib/format";
import type { CatalogItem, Diagnosis, Drug } from "@/lib/hospital";
import { DOC_LABEL, type DocType, type RxDrug, type Visit, type VisitItem, type VisitKind } from "@/lib/types";
import { COVERAGE_LABEL, COVERAGE_TAG, KIND_LABEL } from "../labels";

export interface FormPatient { id: string; name: string; birth: string; age: number; visits: number }
/** 아직 조제하지 않은 처방전 (약국 수납에서 고른다) */
export interface OpenRx {
  rxNo: string; patientId: string; date: string; from: string; drugs: string[];
  picks: { code: string; qty: number; days: number }[];
}

/** 화면의 한 줄. 횟수·일수는 입력 중인 글자 그대로 들고 있다가 보낼 때 숫자로 바꾼다(빈칸 = 기본값) */
interface Line { code: string; qty: string; days: string }

interface Preview {
  visit: Visit; items: VisitItem[]; drugs: RxDrug[]; rule: string | null; docTypes: DocType[]; total: number; patientTotal: number;
}

const num = (s: string): number | undefined => (s.trim() === "" ? undefined : Number(s));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/**
 * 새 수납 등록 (병원 창구, 가상).
 * 환자와 진료일을 정하고 수가 카탈로그에서 항목을 고르면, 서버가 본인부담을 미리 계산해 보여 준다.
 * 등록하면 진료 기록과 세부 항목이 만들어지고 그 건의 서류 발급 화면으로 간다.
 */
export function NewVisitForm({ hospitalId, pharmacy, kinds, patients, today, catalog, drugs, depts, diagnoses, openRx }: {
  hospitalId: string;
  pharmacy: boolean;
  kinds: VisitKind[];
  patients: FormPatient[];
  today: string;
  catalog: Partial<Record<VisitKind, CatalogItem[]>>;
  drugs: Drug[];
  depts: string[];
  diagnoses: Diagnosis[];
  openRx: OpenRx[];
}) {
  const router = useRouter();
  const [patientId, setPatientId] = useState(patients[0]?.id ?? "");
  const [kind, setKind] = useState<VisitKind>(kinds[0]);
  const [date, setDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [paidBy, setPaidBy] = useState<"card" | "cash">("card");
  const [dept, setDept] = useState("");
  const [kcd, setKcd] = useState("");
  const [rxNo, setRxNo] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [drugLines, setDrugLines] = useState<Line[]>([]);
  const [drugToAdd, setDrugToAdd] = useState("");
  const [find, setFind] = useState("");
  const [cover, setCover] = useState<"all" | "covered" | "noncovered">("all");

  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewErr, setPreviewErr] = useState("");
  const [calc, setCalc] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const seq = useRef(0);

  const items = useMemo(() => catalog[kind] ?? [], [catalog, kind]);
  const byCode = useMemo(() => new Map(items.map((i) => [i.code, i])), [items]);
  const drugByCode = useMemo(() => new Map(drugs.map((d) => [d.code, d])), [drugs]);
  const inpatient = kind === "inpatient";
  const nights = inpatient && date && endDate ? Math.max(0, daysBetween(date, endDate)) : 0;
  const myRx = openRx.filter((r) => r.patientId === patientId);
  const dxOptions = dept ? diagnoses.filter((d) => d.dept === dept) : diagnoses;

  const shown = useMemo(() => {
    const key = find.trim().toLowerCase();
    return items.filter((i) =>
      (cover === "all" || (cover === "covered" ? i.coverage !== "noncovered" : i.coverage === "noncovered"))
      && (!key || `${i.name} ${i.code} ${i.category}`.toLowerCase().includes(key)));
  }, [items, find, cover]);
  const groups = useMemo(() => {
    const out: { category: string; items: CatalogItem[] }[] = [];
    for (const i of shown) {
      const g = out.find((x) => x.category === i.category);
      if (g) g.items.push(i);
      else out.push({ category: i.category, items: [i] });
    }
    return out;
  }, [shown]);

  /** 입원료·식대는 일수를 비우면 입원 일수만큼 센다 (서버 규칙) */
  const perNight = (i: CatalogItem | undefined) => inpatient && !!i && (i.category === "입원료" || i.category === "식대");

  const payload = useMemo(() => ({
    hospitalId, patientId, date, endDate: inpatient ? endDate : undefined, kind, paidBy,
    dept: pharmacy ? undefined : dept || undefined,
    kcd: pharmacy ? undefined : kcd || undefined,
    rxNo: pharmacy ? rxNo || undefined : undefined,
    picks: [...lines, ...(inpatient ? [] : drugLines)].map((l) => ({ code: l.code, qty: num(l.qty), days: num(l.days) })),
  }), [hospitalId, patientId, date, endDate, inpatient, kind, paidBy, pharmacy, dept, kcd, rxNo, lines, drugLines]);
  const body = JSON.stringify(payload);
  const empty = payload.picks.length === 0;

  // 입력이 바뀔 때마다 잠깐 기다렸다가 서버에 본인부담을 물어본다. 늦게 온 옛 답은 버린다
  useEffect(() => {
    const id = ++seq.current;
    if (empty) {
      setPreview(null);
      setPreviewErr("");
      setCalc(false);
      return;
    }
    setCalc(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/hospital/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body });
        const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string } & Partial<Preview>;
        if (id !== seq.current) return;
        if (res.ok && json.ok) {
          setPreview(json as Preview);
          setPreviewErr("");
        } else {
          setPreview(null);
          setPreviewErr(json.error ?? "본인부담을 미리 계산하지 못했어요.");
        }
      } catch {
        if (id !== seq.current) return;
        setPreview(null);
        setPreviewErr("병원 전산(가상)에 연결하지 못했어요.");
      } finally {
        if (id === seq.current) setCalc(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [body, empty]);

  const toggle = (code: string) => setLines((ls) => (ls.some((l) => l.code === code) ? ls.filter((l) => l.code !== code) : [...ls, { code, qty: "1", days: "" }]));
  const edit = (set: typeof setLines, code: string, patch: Partial<Line>) => set((ls) => ls.map((l) => (l.code === code ? { ...l, ...patch } : l)));
  const drugLine = (d: Drug, days?: number, qty?: number): Line =>
    ({ code: d.code, qty: String(qty ?? (d.pack ? 1 : d.perDay)), days: String(days ?? (d.pack ? 7 : 3)) });

  const changeKind = (k: VisitKind) => {
    // 진료 종류마다 쓸 수 있는 항목이 달라 고른 것을 비운다
    setKind(k);
    setLines([]);
    setFind("");
    if (k === "inpatient") setDrugLines([]);
  };

  const applyRx = (no: string) => {
    setRxNo(no);
    const rx = openRx.find((r) => r.rxNo === no);
    if (!rx) return;
    // 조제일은 처방전 교부일보다 앞설 수 없다
    if (date < rx.date) setDate(rx.date);
    setDrugLines(rx.picks.filter((p) => drugByCode.has(p.code)).map((p) => ({ code: p.code, qty: String(p.qty), days: String(p.days) })));
    setLines(rx.picks.filter((p) => byCode.has(p.code)).map((p) => ({ code: p.code, qty: String(p.qty), days: String(p.days) })));
  };

  /** 시연을 빨리 하려고 그 진료 종류의 흔한 묶음을 채운다 */
  const fillExample = () => {
    const first = (f: (i: CatalogItem) => boolean) => items.find(f);
    const pick = (...found: (CatalogItem | undefined)[]) =>
      setLines([...new Set(found.filter((i): i is CatalogItem => !!i).map((i) => i.code))].map((code) => ({ code, qty: "1", days: "" })));
    if (kind === "pharmacy") {
      pick(
        first((i) => i.category === "조제기본료"), first((i) => i.category === "복약지도료"),
        first((i) => i.category === "조제료"), first((i) => i.category === "관리료"),
      );
      if (drugLines.length === 0 && drugs[0]) setDrugLines([drugLine(drugs[0], 3)]);
    } else if (kind === "inpatient") {
      pick(
        first((i) => i.category === "입원료" && i.coverage === "covered"), first((i) => i.category === "식대"),
        first((i) => i.category === "검사료" && i.coverage === "covered"), first((i) => i.category === "주사료" && i.coverage === "covered"),
      );
    } else {
      pick(
        first((i) => i.category === "진찰료" && i.name.includes("재진")) ?? first((i) => i.category === "진찰료"),
        first((i) => i.coverage === "covered" && i.category !== "진찰료"),
        first((i) => i.coverage === "noncovered" && (i.tag === "manual" || i.tag === "injection" || i.tag === "mri")) ?? first((i) => i.coverage === "noncovered"),
      );
    }
  };

  // (6차 A19) 시연 추천 묶음: 재진진찰료 + 무릎 X선 + 도수치료 30분, 카드 결제 — 대본 ⑦(병원에서 새 수납 → 다시 찾기 → '새로 찾은 건 1건')을
  // 한 번에 채운다. 외래 수가에 세 항목이 다 있는 기관(정형외과·재활의학과 의원 등)에서만 보인다
  const outItems = catalog.outpatient ?? [];
  const recommended = [
    outItems.find((i) => i.category === "진찰료" && i.name.startsWith("재진진찰료") && !i.name.includes("치과")),
    outItems.find((i) => i.code === "GA410"),
    outItems.find((i) => i.code === "ZR121"),
  ];
  const canRecommend = !pharmacy && kinds.includes("outpatient") && recommended.every((i) => !!i);
  const fillRecommended = () => {
    if (!canRecommend) return;
    if (kind !== "outpatient") changeKind("outpatient");
    setPaidBy("card");
    if (depts.includes("정형외과")) setDept("정형외과");
    if (diagnoses.some((d) => d.kcd === "M17.9")) setKcd("M17.9");
    setLines(recommended.map((i) => ({ code: i!.code, qty: "1", days: "" })));
  };

  const submit = async () => {
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ id: string }>("/api/hospital/visits", "POST", payload);
      router.push(`/hospital/${hospitalId}/visit/${r.id}?new=1`);
      router.refresh();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  const patient = patients.find((p) => p.id === patientId);

  return (
    <form
      className="c-grid wide-right"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div>
        <div className="card">
          <h3>1. 환자와 진료</h3>
          <div className="c-form">
            <label className="wide">환자 <span className="muted">(시연용 가상 인물 — 창구 본인확인의 대역)</span>
              <select
                value={patientId}
                onChange={(e) => {
                  setPatientId(e.target.value);
                  setRxNo("");
                }}
              >
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} · {p.birth} (만 {p.age}세) · 이 기관 수납 {p.visits}건</option>
                ))}
              </select>
            </label>
            {kinds.length > 1 ? (
              <label>구분
                <select value={kind} onChange={(e) => changeKind(e.target.value as VisitKind)}>
                  {kinds.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                </select>
              </label>
            ) : (
              <label>구분<input value={KIND_LABEL[kind]} readOnly /></label>
            )}
            <label>{inpatient ? "입원일" : kind === "pharmacy" ? "조제일" : "진료일"}
              <input type="date" value={date} max={today} required onChange={(e) => setDate(e.target.value)} />
            </label>
            {inpatient && (
              <label>퇴원일
                <input type="date" value={endDate} min={date} max={today} required onChange={(e) => setEndDate(e.target.value)} />
              </label>
            )}
            <label>결제 수단
              <select value={paidBy} onChange={(e) => setPaidBy(e.target.value as "card" | "cash")}>
                <option value="card">카드 (카드 결제내역에 잡힘)</option>
                <option value="cash">현금 (카드 결제내역에 없음)</option>
              </select>
            </label>
            {!pharmacy && (
              <>
                <label>진료과
                  <select
                    value={dept}
                    onChange={(e) => {
                      setDept(e.target.value);
                      setKcd("");
                    }}
                  >
                    <option value="">자동 (고른 항목에 맞는 과)</option>
                    {depts.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </label>
                <label className="wide">상병 (질병분류기호)
                  <select value={kcd} onChange={(e) => setKcd(e.target.value)}>
                    <option value="">자동 (그 진료과의 대표 상병)</option>
                    {dxOptions.map((d) => <option key={d.kcd} value={d.kcd}>{d.kcd} {d.name} ({d.dept})</option>)}
                  </select>
                </label>
              </>
            )}
            {pharmacy && (
              <label className="wide">조제할 처방전
                <select value={rxNo} onChange={(e) => applyRx(e.target.value)}>
                  <option value="">자동 (조제일 기준 3일 안의 미조제 처방전이 있으면 잇기)</option>
                  {myRx.map((r) => (
                    <option key={r.rxNo} value={r.rxNo}>교부번호 {r.rxNo} · {r.date} {r.from} · {r.drugs.join(", ")}</option>
                  ))}
                </select>
                <span className="muted">
                  {myRx.length
                    ? `${patient?.name ?? "이 환자"} 님의 미조제 처방전 ${myRx.length}건. 고르면 약과 조제료가 채워집니다.`
                    : `${patient?.name ?? "이 환자"} 님의 미조제 처방전이 없습니다. 처방전 없이도 등록할 수 있습니다(질병분류기호 없이 기록됨).`}
                </span>
              </label>
            )}
          </div>
          {inpatient && <p className="muted">입원 기간 {nights}박 {nights + 1}일 · 입원은 퇴원일에 수납한 것으로 기록됩니다.</p>}
        </div>

        <div className="card">
          <div className="c-head">
            <h3>2. 진료 항목 고르기 <span className="muted">({KIND_LABEL[kind]} 수가 {items.length}개)</span></h3>
            <span className="c-btns">
              {canRecommend && (
                <button type="button" className="btn small" onClick={fillRecommended} title="재진진찰료 + 무릎 X선 + 도수치료 30분 · 카드 결제">
                  시연 추천 묶음
                </button>
              )}
              <button type="button" className="btn ghost small" onClick={fillExample}>예시 항목 채우기</button>
            </span>
          </div>
          {canRecommend && (
            <p className="muted">시연 추천 묶음: 재진진찰료 + 무릎 X선 + 도수치료 30분, 카드 결제 — 시연 대본의 &lsquo;병원에서 새 수납 → 다시 찾기&rsquo;에 맞춘 가상 진료예요.</p>
          )}
          <div className="c-search">
            <label>항목 찾기
              <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="명칭·코드·분류 (예: 도수, 진찰료, MM)" />
            </label>
            <div className="c-seg" role="group" aria-label="급여 구분으로 거르기">
              {([["all", "전체"], ["covered", "급여"], ["noncovered", "비급여"]] as const).map(([k, label]) => (
                <button key={k} type="button" aria-pressed={cover === k} onClick={() => setCover(k)}>{label}</button>
              ))}
            </div>
          </div>
          <div className="c-picker" style={{ marginTop: 8 }}>
            {groups.length === 0 && <p className="muted" style={{ padding: 12 }}>찾는 항목이 없습니다.</p>}
            {groups.map((g) => (
              <div key={g.category}>
                <div className="group">{g.category}</div>
                {g.items.map((i) => {
                  const on = lines.some((l) => l.code === i.code);
                  return (
                    <button key={i.code} type="button" className="c-pick" aria-pressed={on} onClick={() => toggle(i.code)}>
                      <span aria-hidden>{on ? "☑" : "☐"}</span>
                      <span className="name">{i.name}<small className="mono">{i.code}</small></span>
                      <span className={COVERAGE_TAG[i.coverage]}>{COVERAGE_LABEL[i.coverage]}</span>
                      <span className="price">{won(i.unitPrice)}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <p className="muted">수가 코드와 단가는 모두 지어낸 값입니다(실제 건강보험 수가·약가가 아님).</p>
        </div>

        {!inpatient && (
          <div className="card">
            <h3>3. {pharmacy ? "조제 의약품 (약품비로 수납)" : "원외처방 의약품 (처방전에 인쇄, 병원 수납액에는 없음)"}</h3>
            <div className="c-search">
              <label>약 고르기
                <select value={drugToAdd} onChange={(e) => setDrugToAdd(e.target.value)}>
                  <option value="">— 고르세요 —</option>
                  {drugs.filter((d) => !drugLines.some((l) => l.code === d.code)).map((d) => (
                    <option key={d.code} value={d.code}>{d.name} · {won(d.unitPrice)}/{d.unit} · {d.usage}</option>
                  ))}
                </select>
              </label>
              <button
                type="button" className="btn secondary" disabled={!drugToAdd}
                onClick={() => {
                  const d = drugByCode.get(drugToAdd);
                  if (d) setDrugLines((ls) => [...ls, drugLine(d)]);
                  setDrugToAdd("");
                }}
              >
                약 추가
              </button>
            </div>
            {drugLines.length === 0 ? (
              <p className="muted">{pharmacy ? "약을 고르지 않으면 이어진 처방전의 약대로 약품비가 들어갑니다." : "약을 넣으면 처방전 교부번호가 발급되고 처방전을 뗄 수 있습니다. 약이 없으면 처방전 없는 진료가 됩니다."}</p>
            ) : (
              <ul className="c-lines">
                {drugLines.map((l) => {
                  const d = drugByCode.get(l.code);
                  return (
                    <li key={l.code}>
                      <span><strong>{d?.name ?? l.code}</strong> <span className="muted">{d ? `${won(d.unitPrice)}/${d.unit} · ${d.usage}` : ""}</span></span>
                      <button type="button" className="c-x" onClick={() => setDrugLines((ls) => ls.filter((x) => x.code !== l.code))}>빼기</button>
                      <span className="ctl">
                        <label>{d?.pack ? `수량(${d.unit})` : "1일 투여횟수"}
                          <input type="number" inputMode="numeric" min={1} max={d?.pack ? 99 : 6} value={l.qty} onChange={(e) => edit(setDrugLines, l.code, { qty: e.target.value })} />
                        </label>
                        <label>총 투약일수
                          <input type="number" inputMode="numeric" min={1} max={365} value={l.days} onChange={(e) => edit(setDrugLines, l.code, { days: e.target.value })} />
                        </label>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className="c-sticky">
        <div className="card">
          <h3>고른 항목 {lines.length}줄{!inpatient && drugLines.length ? ` · 약 ${drugLines.length}종` : ""}</h3>
          {lines.length === 0 ? (
            <p className="muted">왼쪽 목록에서 진료 항목을 고르세요.</p>
          ) : (
            <ul className="c-lines">
              {lines.map((l) => {
                const i = byCode.get(l.code);
                return (
                  <li key={l.code}>
                    <span><strong>{i?.name ?? l.code}</strong> <span className="muted">{i ? `${won(i.unitPrice)} · ${COVERAGE_LABEL[i.coverage]}` : ""}</span></span>
                    <button type="button" className="c-x" onClick={() => toggle(l.code)}>빼기</button>
                    <span className="ctl">
                      <label>횟수
                        <input type="number" inputMode="numeric" min={1} max={99} value={l.qty} onChange={(e) => edit(setLines, l.code, { qty: e.target.value })} />
                      </label>
                      <label>일수
                        <input
                          type="number" inputMode="numeric" min={1} max={365} value={l.days}
                          placeholder={perNight(i) ? String(Math.max(1, nights)) : "1"}
                          onChange={(e) => edit(setLines, l.code, { days: e.target.value })}
                        />
                      </label>
                      {perNight(i) && <span className="muted">비우면 입원 일수</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          <h3>본인부담 미리 계산 {calc && <span className="muted">계산 중…</span>}</h3>
          {empty && <p className="muted">항목을 고르면 병원 전산(가상)이 본인부담금을 계산해 보여 줍니다.</p>}
          {previewErr && <p className="notice bad" role="alert">{previewErr}</p>}
          {preview && (
            <>
              <dl className="c-sum">
                <dt>진료비 총액</dt><dd>{won(preview.total)}</dd>
                <dt>급여 본인부담금</dt><dd>{won(preview.visit.coveredSelf)}</dd>
                <dt>급여 공단부담금</dt><dd>{won(preview.visit.coveredInsurer)}</dd>
                <dt>급여 전액본인부담</dt><dd>{won(preview.visit.fullSelf)}</dd>
                <dt>비급여</dt><dd>{won(preview.visit.noncovered)}</dd>
                <dt className="total">환자부담 총액</dt><dd className="total">{won(preview.patientTotal)}</dd>
              </dl>
              <ul className="plain">
                <li><span className="muted">적용 규칙</span> {preview.rule ?? "—"}</li>
                {kind !== "pharmacy" && (
                  <li><span className="muted">진료과 · 의사</span> {preview.visit.dept} · {preview.visit.doctor}</li>
                )}
                <li><span className="muted">상병</span> {preview.visit.kcd ? `${preview.visit.kcd} ${preview.visit.diagnosis}` : "없음 (처방전 없이 조제)"}</li>
                <li><span className="muted">처방전 교부번호</span> {preview.visit.rxNo ?? "없음"}</li>
                <li><span className="muted">뗄 수 있는 서류</span> {preview.docTypes.map((t) => DOC_LABEL[t]).join(", ")}</li>
              </ul>
              <details>
                <summary>줄별 계산 보기 ({preview.items.length}줄)</summary>
                <div className="scroll">
                  <table className="table">
                    <thead><tr><th>항목</th><th className="num">총액</th><th className="num">본인</th><th className="num">공단</th><th className="num">전액본인</th><th className="num">비급여</th></tr></thead>
                    <tbody>
                      {preview.items.map((x) => (
                        <tr key={x.seq}>
                          <td>{x.name}<div className="muted">{x.unitPrice.toLocaleString("ko-KR")} × {x.qty} × {x.days}</div></td>
                          <td className="num">{x.total.toLocaleString("ko-KR")}</td>
                          <td className="num">{x.coveredSelf.toLocaleString("ko-KR")}</td>
                          <td className="num">{x.coveredInsurer.toLocaleString("ko-KR")}</td>
                          <td className="num">{x.fullSelf.toLocaleString("ko-KR")}</td>
                          <td className="num">{x.noncovered.toLocaleString("ko-KR")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </>
          )}

          <button className="btn primary big block" style={{ marginTop: 12 }} disabled={busy || calc || !preview}>
            {busy ? "등록하는 중…" : "수납 등록 · 서류 발급"}
          </button>
          {err && <p className="error" role="alert">{err}</p>}
          <p className="muted">등록하면 이 환자의 진료 기록이 생기고, 카드 결제였다면 청구이음의 ‘미청구 찾기’에 곧 잡힙니다.</p>
        </div>
      </div>
    </form>
  );
}
