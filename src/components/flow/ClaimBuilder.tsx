"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "@/components/client";
import { Speak } from "@/components/Speak";
import { ACCOUNT_SCAM } from "@/components/Safety";
import { daysLeftText, koDate, won } from "@/lib/format";
import type { VisitKind } from "@/lib/types";
import { Box, ConfirmCard, ConsentFull, FlowSteps, NoBreak } from "./Parts";
import { roughShort, roughTotalNote, type RoughInfo } from "@/components/cases/text";
import { CONSENT_TEXT, KIND, isUpTo, josa, rangeIs, rangeText } from "./text";

/** 고르기 목록의 한 건 — 서버가 본체의 CaseView 에서 화면에 필요한 것만 추려 준다 */
export interface PickCase {
  id: string;
  hospitalName: string;
  date: string;
  endDate: string;
  kind: VisitKind;
  route: "s24" | "paper";
  paid: number;
  low: number;
  high: number;
  exact: boolean;
  daysLeft: number;
  urgent: boolean;
  /** 지금 청구서에 담을 수 있는가 */
  selectable: boolean;
  /** 담을 수 없는 까닭 한 줄 */
  why: string | null;
  /** 모자란 서류 이름 */
  missing: string[];
  /** 병원이 보내 줄 서류 이름 (영수증·세부내역서·처방전) */
  s24Docs: string;
  /** 이미 올려 둔 서류 장수와 이름 */
  uploaded: number;
  uploadedNames: string;
  /** 지금 병원 전산이 응답하지 않는다 — 준비는 되지만 보내기는 나중에 */
  offline: boolean;
  /** 같은 날 묶음(진료 + 약국)의 다른 건 */
  mates: string[];
  /**
   * (v3 5차 K1) low·high 가 짝 건과 '한 청구서로 함께 보낼 때'의 금액인 건: 짝 없이 이 건만 보낼 때의 금액 (본체 CaseView.aloneEstimate).
   * 청구서의 예상액은 담긴 건만으로 계산하므로, 짝이 함께 담기지 않으면 이 금액으로 센다. 해당 없으면 null
   */
  alone: { low: number; high: number } | null;
  /** 어림의 까닭과 범위의 근거 (R2-11 · R2-13 · R4-6). 공통 안내는 합계 아래 한 번, 건 카드에는 짝 건 이름만 (R4-9) */
  rough: RoughInfo;
  /**
   * (6차 A12) 이 건이 이미 들어 있는 작성 중 청구서 번호 — '뒤로' 와서 고르기를 바꾸면 본체(draftClaim)가 새로 만들지 않고 그 청구서를 고친다.
   * 아니면 null
   */
  inDraft?: string | null;
}

interface Props {
  cases: PickCase[];
  preselected: string[];
  owner: { name: string; account: string; product: string | null };
  viewer: { isOwner: boolean; canDraft: boolean; name: string; relation: string | null };
}

interface DraftAnswer {
  ok: boolean;
  /** revised: 겹치는 작성 중 청구서를 고쳐 돌려줬다 (6차 A12 — ClaimView.revised). excluded: 빼고 담은 중복 의심 건 (6차 검증 ADV-02) */
  claim?: { id: string; revised?: boolean; excluded?: { caseId: string; why: string }[] };
  error?: string;
  missing?: { caseId: string; hospitalName: string; date: string; docs: { label: string }[] }[];
}

/** 따로 보낼 때의 계산이 모의 규칙임을 밝히는 말 — 본체(claims/board 의 SEPARATE_RULE)와 같다 */
const SEPARATE_RULE = "모의 규칙 — 실제로는 보험사가 합쳐 볼 수 있어요, 약관 확인 필요";

const period = (c: Pick<PickCase, "date" | "endDate">) => (c.endDate && c.endDate !== c.date ? `${koDate(c.date)} ~ ${koDate(c.endDate)}` : koDate(c.date));

/** 이 건의 서류가 어떻게 가는지 한 문장으로 */
function howSent(c: PickCase): string {
  if (c.route === "s24") {
    const extra = c.uploaded > 0 ? ` 올리신 ${c.uploadedNames} ${c.uploaded}장도 함께 보내요.` : "";
    const docs = c.s24Docs || "영수증";
    return `${c.hospitalName}에서 ${docs}${josa(docs, "을", "를")} 실손24를 거쳐 우체국보험으로 직접 보내요. ‘보내기’를 누르는 그 순간에만 보내요.${extra}`;
  }
  return `올리신 서류 ${c.uploaded}장(${c.uploadedNames})을 함께 보내요.`;
}

export function ClaimBuilder({ cases, preselected, owner, viewer }: Props) {
  const router = useRouter();
  const ready = useMemo(() => cases.filter((c) => c.selectable), [cases]);
  const notYet = useMemo(() => cases.filter((c) => !c.selectable), [cases]);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(preselected.filter((id) => ready.some((c) => c.id === id))));
  // 단계는 주소(?step=2)에 둔다. 두 단계가 화면 안의 상태로만 갈리면, 휴대전화의 '뒤로'가 1단계가 아니라
  // 청구서 준비 자체를 떠나 고른 것과 동의가 사라졌다 (v3 검토 ux-7)
  const params = useSearchParams();
  // (6차 A12) 단계는 주소(?step=2)를 따르되, 화면 안의 상태로도 들고 '뒤로·앞으로'(popstate) 때 주소를 다시 읽는다.
  // 다른 화면(보내기 화면)에서 뒤로 두 번 돌아온 뒤에는 useSearchParams 가 pushState 한 주소를 따라오지 않아, 주소는 step=2 인데
  // 화면은 1단계에 머물렀다(뒤로 → 해제 → 다음이 막힘). 주소가 진짜 기준이다
  const [wantStep2, setWantStep2] = useState(params.get("step") === "2");
  useEffect(() => {
    const read = () => setWantStep2(new URL(window.location.href).searchParams.get("step") === "2");
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, [params]);
  // 고른 진료는 주소(?cases=)에도 적어 둔다 — 다른 화면에 갔다가 '뒤로' 와서 화면을 새로 그려도 고른 것이 그대로다
  const pushed = useRef(false);
  const touched = useRef(false);
  // 하이드레이션이 끝나면 목록을 새로 그린다: 브라우저가 '뒤로' 때 되살린 체크 표시(자리 순서대로)를 React 가 그대로 두어,
  // 보이는 표시와 실제로 고른 진료가 어긋났다 (v3 검토 ux-1). 새로 그린 칸은 picked 를 따른다
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const [agreeSend, setAgreeSend] = useState(false);
  const [agreeInfo, setAgreeInfo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [missing, setMissing] = useState<DraftAnswer["missing"]>([]);
  // (6차 A12) 고른 진료가 다른 청구서와 겹쳐 고칠 수 없을 때 그 청구서 번호 — '그 청구서 열기'
  const [conflict, setConflict] = useState<string | null>(null);
  const top = useRef<HTMLHeadingElement>(null);
  const shown = useRef<1 | 2>(wantStep2 ? 2 : 1);

  const chosen = ready.filter((c) => picked.has(c.id));
  const step: 1 | 2 = wantStep2 && chosen.length > 0 ? 2 : 1;

  // 단계가 바뀌면 맨 위 제목으로 옮겨 준다 (화면 낭독기와 키보드 사용자가 길을 잃지 않게)
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    window.scrollTo({ top: 0 });
    top.current?.focus({ preventScroll: true });
  }, [step]);

  useEffect(() => {
    if (!touched.current || step !== 1) return;
    const u = new URL(window.location.href);
    u.searchParams.set("cases", [...picked].join(","));
    u.searchParams.delete("step");
    window.history.replaceState(null, "", `${u.pathname}${u.search}`);
  }, [picked, step]);

  const toStep2 = () => {
    const u = new URL(window.location.href);
    u.searchParams.set("cases", chosen.map((c) => c.id).join(","));
    u.searchParams.set("step", "2");
    pushed.current = true;
    window.history.pushState(null, "", `${u.pathname}${u.search}`);
    setWantStep2(true);
  };
  const toStep1 = () => {
    // 이 화면에서 2단계로 넘어왔으면 브라우저의 '뒤로'와 같게 한 칸 돌아간다 (기록이 쌓이지 않게)
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
      return;
    }
    const u = new URL(window.location.href);
    u.searchParams.delete("step");
    window.history.replaceState(null, "", `${u.pathname}${u.search}`);
    setWantStep2(false);
  };
  // (v3 5차 K1) 청구서의 예상액은 그 청구서에 담긴 건만으로 계산한다. 같은 날 짝 건이 함께 담기지 않으면 — 고르지도 않았고,
  // 서류가 모자라 청구서를 만들 때 저절로 담기지도 못하면 — 그 건은 '이 건만 보낼 때'의 금액으로 세고 까닭을 말한다.
  // (전에는 함께 보낼 때의 금액을 그대로 보였는데, 보험사는 그 건만으로 계산해 0원을 지급했다)
  const apart = (c: PickCase) => !!c.alone && !c.mates.some((id) => picked.has(id) || ready.some((m) => m.id === id));
  const amt = (c: PickCase) => (apart(c) ? { low: c.alone!.low, high: c.alone!.high, exact: c.exact || c.alone!.high === 0 } : { low: c.low, high: c.high, exact: c.exact });
  const apartNote = (c: PickCase): string | null => {
    if (!apart(c)) return null;
    const names = [...new Set(cases.filter((m) => c.mates.includes(m.id)).map((m) => m.hospitalName))].join("·");
    const alone = c.alone!.high === 0 ? "공제를 따로 빼서 0원이에요" : rangeIs(c.alone!.low, c.alone!.high);
    return `같은 날 ${names || "다른"} 건과 공제를 함께 나눠요. 함께 보내면 이 건은 ${rangeText(c.low, c.high)}, 이 건만 보내면 ${alone}(${SEPARATE_RULE}). `
      + (names ? `${names} 건은 서류가 더 있어야 함께 담을 수 있어요.` : "그 건은 지금 함께 담을 수 없어요.");
  };
  const low = chosen.reduce((s, c) => s + amt(c).low, 0);
  const high = chosen.reduce((s, c) => s + amt(c).high, 0);
  const exact = chosen.length > 0 && chosen.every((c) => amt(c).exact);
  // 어림의 까닭을 모아 한 문단으로 — 서류를 읽기 전 / 같은 날 짝 건 (R2-13) / 고친 금액 (R4-6). 작은 쪽 0원의 덧말도 여기서 한 번 (R4-9)
  const roughNote = roughTotalNote(chosen.map((c) => ({ estimate: { ...c.rough, exact: amt(c).exact }, route: c.route })), { stage: "draft", upTo: isUpTo(low, high) }) ?? "";
  const hasS24 = chosen.some((c) => c.route === "s24");
  const anyOffline = chosen.some((c) => c.offline);
  // 같은 날 다녀온 약국·병원이 있는데 하나만 골랐을 때 알려 준다 — 함께 내면 내가 내는 몫을 한 번만 뺀다
  const mateHint = chosen
    .flatMap((c) => c.mates.map((id) => ready.find((m) => m.id === id && !picked.has(id))))
    .find((m) => !!m);

  const choose = (next: Set<string>) => { touched.current = true; setPicked(next); };
  const toggle = (id: string) => {
    touched.current = true;
    setPicked((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setErr("");
  };

  async function make() {
    if (viewer.isOwner && ((hasS24 && !agreeSend) || !agreeInfo)) {
      setErr("동의 칸에 모두 표시해 주세요. 네모 칸을 누르면 표시돼요.");
      return;
    }
    setBusy(true);
    setErr("");
    setMissing([]);
    setConflict(null);
    try {
      const r = await api<DraftAnswer>("/api/claims", "POST", { caseIds: chosen.map((c) => c.id) });
      if (!r.ok || !r.claim) {
        setErr(r.error ?? "청구서를 만들지 못했어요.");
        setMissing(r.missing ?? []);
        setBusy(false);
        return;
      }
      // (6차 A12) 같은 사람의 작성 중 청구서와 겹치면 본체가 그 청구서를 고쳐 돌려준다 — 다음 화면이 '준비해 둔 청구서를 고쳤어요'라고 말한다
      // (6차 검증 ADV-02) 같은 진료로 보이는 건을 빼고 담았으면 다음 화면이 '…건은 빼고 담았어요 — 확인해 주세요'를 말한다
      const left = r.claim.excluded?.length ?? 0;
      router.push(`/claim/${r.claim.id}?${viewer.isOwner ? "agreed=1" : "made=1"}${r.claim.revised ? "&revised=1" : ""}${left ? `&excluded=${left}` : ""}`);
    } catch (e) {
      setErr((e as Error).message);
      // 고칠 수 없는 겹침(작성 중 청구서 둘에 나뉨 · 보내는 중 · 이미 보낸 진료)은 409 와 그 청구서 번호 — '그 청구서 열기'
      const id = e instanceof ApiError ? e.body.conflictClaimId : undefined;
      setConflict(typeof id === "string" && id ? id : null);
      setBusy(false);
    }
  }

  const who = viewer.isOwner ? "" : `${owner.name} 님의 `;
  const sumText = chosen.length ? rangeText(low, high) : "0원";

  // ───────────────────────── ① 진료 고르기 ─────────────────────────
  if (step === 1) {
    return (
      <>
        <FlowSteps now={1} />
        <h1 ref={top} tabIndex={-1} className="f-top">{viewer.isOwner ? "어떤 진료를 청구할까요?" : `${owner.name} 님의 청구서 준비`}</h1>

        {!viewer.canDraft && (
          <Box kind="warn" title="지금은 보기만 할 수 있어요">
            <p>{owner.name} 님이 ‘보기만’ 허락하셔서, 청구서를 대신 준비할 수는 없어요.</p>
            <p>준비까지 도와드리려면 {owner.name} 님께 ‘청구서 준비까지’ 허락해 달라고 말씀드려 주세요. 가족 화면에서 연결을 끊고 다시 요청하면 권한을 바꿀 수 있어요.</p>
            <p><Link className="f-link" href="/family">가족 화면에서 권한 보기</Link></p>
          </Box>
        )}

        {ready.length > 0 ? (
          <p className="lead">
            {viewer.canDraft
              ? <>지금 바로 보낼 수 있는 진료가 <strong>{ready.length}건</strong> 있어요. 청구할 진료의 네모 칸에 표시해 주세요.</>
              : <>지금 바로 보낼 수 있는 진료가 <strong>{ready.length}건</strong> 있어요.</>}
          </p>
        ) : (
          <Box kind="info" title="지금 바로 보낼 수 있는 진료가 없어요">
            <p>{viewer.canDraft ? "아래 진료는 서류가 더 있어야 보낼 수 있어요. 진료를 눌러 서류를 올려 주세요." : "아래 진료는 서류가 더 있어야 보낼 수 있어요."}</p>
          </Box>
        )}

        {viewer.canDraft && ready.length > 1 && (
          <div className="row" style={{ flexWrap: "wrap" }}>
            <button type="button" className="btn ghost small" onClick={() => choose(new Set(ready.map((c) => c.id)))}>모두 고르기</button>
            <button type="button" className="btn ghost small" onClick={() => choose(new Set())}>모두 빼기</button>
          </div>
        )}

        <ul className="list" key={hydrated ? "live" : "ssr"}>
          {ready.map((c) => (
            <li key={c.id}>
              <label className={`f-pick${viewer.canDraft ? "" : " readonly"}`}>
                {viewer.canDraft
                  ? <input type="checkbox" autoComplete="off" checked={picked.has(c.id)} onChange={() => toggle(c.id)} />
                  : <span className="f-mark" aria-hidden>·</span>}
                <div>
                  <div className="f-head">
                    <span className="f-title">{c.hospitalName}</span>
                    <span className="tag f-grey">{KIND[c.kind]}</span>
                  </div>
                  <p className="f-sub">{period(c)} · 낸 돈 {won(c.paid)}</p>
                  <p>{amt(c).exact ? "예상 보험금" : "예상 보험금 (어림)"} <strong className="money">{rangeText(amt(c).low, amt(c).high)}</strong></p>
                  {apartNote(c) && <p className="notice">⚠️ {apartNote(c)}</p>}
                  <div className="f-tags">
                    {c.route === "s24"
                      ? <span className="tag">🏥 병원이 서류를 바로 보내요</span>
                      : <span className="tag f-blue">📷 올린 서류 {c.uploaded}장으로 보내요</span>}
                    {c.urgent && <span className="tag red">⏰ 청구 기한 {daysLeftText(c.daysLeft)}</span>}
                    {c.inDraft && <span className="tag f-grey">📄 준비해 둔 청구서에 있어요</span>}
                  </div>
                  {c.offline && <p className="notice">⚠️ 지금은 이 병원 전산이 쉬고 있어요. 청구서 준비는 할 수 있지만, 보내기는 병원이 문을 연 시간에 돼요.</p>}
                </div>
              </label>
            </li>
          ))}
        </ul>

        {mateHint && (
          <Box kind="info" icon="💡" title="같은 날 다녀온 곳을 함께 고르면 더 받아요">
            <p>{mateHint.hospitalName}({koDate(mateHint.date)})도 함께 청구하면 ‘내가 내는 몫’을 한 번만 빼요.</p>
            {/* 본체는 청구할 수 있는 짝 건을 청구서에 저절로 함께 담는다 (R3-3 · v3 5차 L5-2) — 다음 화면에서 놀라지 않게 미리 말한다 */}
            <p className="f-sub">고르지 않아도 청구서를 만들 때 저절로 함께 담기고, 그 청구서에서 뺄 수 있어요.</p>
            <button type="button" className="btn secondary small" onClick={() => toggle(mateHint.id)}>함께 고르기</button>
          </Box>
        )}

        {/* (6차 검증 P3) 고를 수 없는 진료는 접어 둔다 — 이 화면에서 할 일은 '고르고 다음'이다. 바로 보낼 수 있는 진료가 없으면 펼쳐 둔다 */}
        {notYet.length > 0 && (
          <details className="not-yet" open={ready.length === 0}>
            <summary>아직 보낼 수 없는 진료 {notYet.length}건 — 서류가 모자라요</summary>
            <section aria-label="아직 보낼 수 없는 진료">
              <p className="f-sub">{viewer.canDraft ? "서류가 모자라서 지금은 고를 수 없어요. 눌러서 서류를 올리면 고를 수 있게 돼요." : "서류가 모자라서 아직 청구할 수 없는 진료예요. 눌러서 무엇이 필요한지 볼 수 있어요."}</p>
              <ul className="list">
                {notYet.map((c) => <NotYet key={c.id} c={c} canDraft={viewer.canDraft} />)}
              </ul>
            </section>
          </details>
        )}

        {viewer.canDraft ? (
          <div className="f-bar" role="region" aria-label="고른 진료 합계">
            <div className="f-line" aria-live="polite">
              <span>고른 진료 <strong>{chosen.length}건</strong></span>
              <span>{exact ? "예상 보험금" : "예상 보험금 (어림)"} <strong className="money">{sumText}</strong></span>
            </div>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                if (!chosen.length) { setErr("청구할 진료를 하나 이상 골라 주세요."); return; }
                setErr("");
                toStep2();
              }}
            >
              다음: 내용 확인하기
            </button>
            {err && <p className="error" role="alert">{err}</p>}
          </div>
        ) : (
          <Box kind="plain" icon="🔒" title="청구서 준비는 할 수 없어요">
            <p>‘보기만’ 허락받은 상태예요. 내용은 언제든 볼 수 있어요.</p>
          </Box>
        )}
        {viewer.canDraft && chosen.length > 0 && !exact && (
          <p className="f-sub">※ {roughNote}</p>
        )}
      </>
    );
  }

  // ───────────────────────── ② 내용 확인 ─────────────────────────
  const speakText = [
    `${who}청구할 진료는 ${chosen.length}건이에요.`,
    ...chosen.map((c) => `${c.hospitalName}, ${koDate(c.date)}, 낸 돈 ${won(c.paid)}.`),
    `예상 보험금은 ${sumText}이에요. 심사 결과에 따라 달라질 수 있어요.`,
    `보험금은 ${owner.name} 님 본인 이름의 계좌로만 들어와요.`,
    viewer.isOwner ? "맞으면 동의 칸에 표시하고 다음 단추를 눌러 주세요." : `준비를 끝내면 ${owner.name} 님께 알림이 가요. 마지막 보내기는 ${owner.name} 님이 직접 눌러요.`,
  ].join(" ");

  // (6차 A03) 확인 내용(병원·건수·예상 금액·받는 계좌)과 동의, 다음 단추를 첫 화면 안에 — 건마다의 자세한 내용은 단추 아래에 펼쳐 둔다(접지 않는다)
  const names = [...new Set(chosen.map((c) => c.hospitalName))];
  return (
    <>
      <FlowSteps now={2} />
      {/* 읽어 주기는 다음 단추 아래에 — 요약·동의·다음 단추가 큰 글씨에서도 첫 화면 안에 들게 (6차 A03) */}
      <h1 ref={top} tabIndex={-1} className="f-top">보낼 내용을 확인해 주세요</h1>

      <ConfirmCard
        count={chosen.length} names={names} amountLabel={exact ? "예상 보험금" : "예상 보험금 (어림)"} amount={sumText}
        account={owner.account} ownerName={owner.name}
      />

      {viewer.isOwner ? (
        // (6차 검증 P2·KNOWN-A03) 요약 → 동의 칸(짧은 이름표 — 무엇을·어디에, 기본으로 비어 있음) → 다음 단추 → 동의 전문(단추 바로 아래, 접지 않음).
        // 동의 묶음의 이름(legend)은 화면 읽기에만 — 칸마다의 이름표가 '…동의'로 이미 말한다. 다음 단추가 첫 화면 안에 들게 (6차 A03)
        <fieldset className="card f-consent">
          <legend className="sr">보내기 전에 동의해 주세요</legend>
          {hasS24 && (
            <label className="check">
              <input type="checkbox" checked={agreeSend} aria-describedby="consent-s24-full" onChange={(e) => { setAgreeSend(e.target.checked); setErr(""); }} />
              <span>{CONSENT_TEXT.s24.short}</span>
            </label>
          )}
          <label className="check">
            <input type="checkbox" checked={agreeInfo} aria-describedby="consent-info-full" onChange={(e) => { setAgreeInfo(e.target.checked); setErr(""); }} />
            <span>{CONSENT_TEXT.info.short}</span>
          </label>
        </fieldset>
      ) : (
        <Box kind="info" icon="✍️" title={`동의와 보내기는 ${owner.name} 님이 직접 해요`}>
          <p>{viewer.name} 님은 청구서를 준비해 두는 데까지 할 수 있어요. 준비를 끝내면 {owner.name} 님 휴대전화로 알림이 가요.</p>
        </Box>
      )}

      {anyOffline && (
        <Box kind="warn" title="쉬고 있는 병원이 들어 있어요">
          <p>병원 전산이 쉬는 동안에는 보내기가 안 돼요. 청구서는 만들어 두고, 병원이 문을 연 시간에 보내 주세요.</p>
        </Box>
      )}

      {chosen.some((c) => c.inDraft) && !err && (
        <Box kind="info" icon="📄" title="준비해 둔 청구서를 고쳐요">
          <p>새 청구서를 만들지 않고, 이미 준비해 둔 청구서를 지금 고른 대로 바꿔요. 뺀 진료는 &lsquo;받을 돈&rsquo;으로 돌아가요.</p>
        </Box>
      )}

      {err && (
        <Box kind="bad" role="alert" title={err}>
          {conflict && <p><Link className="btn secondary small" href={`/claim/${conflict}`}>그 청구서 열기</Link></p>}
          {missing && missing.length > 0 && (
            <ul className="plain">
              {missing.map((m) => (
                <li key={m.caseId}>
                  {m.hospitalName} {koDate(m.date)}: {m.docs.map((d) => d.label).join(", ")}{" "}
                  <Link className="f-link" href={`/gaps/${m.caseId}`}>서류 올리러 가기</Link>
                </li>
              ))}
            </ul>
          )}
        </Box>
      )}

      <div className="f-actions">
        <button type="button" className="btn primary" disabled={busy} onClick={make}>
          {busy ? <><span className="f-spin" aria-hidden /> 청구서를 만들고 있어요…</> : viewer.isOwner ? "다음: 보내기 화면으로" : "청구서 준비 끝내기"}
        </button>
        <button type="button" className="btn ghost" disabled={busy} onClick={() => { setErr(""); toStep1(); }}>← 진료 다시 고르기</button>
      </div>
      <p className="f-sub">{viewer.isOwner ? "아직 보내지는 않아요. 다음 화면에서 ‘보내기’를 눌러야 접수돼요." : `아직 접수되지 않아요. ${owner.name} 님이 ‘보내기’를 눌러야 접수돼요.`}</p>
      {/* 동의 전문 — 다음 단추 바로 아래, 접지 않고 (실손24 가 서류를 보관하지 않는다는 한 줄도 여기에) */}
      {viewer.isOwner && <ConsentFull s24={hasS24} />}
      <Speak text={speakText} label="소리로 듣기" />

      <h2 className="f-h2">청구할 진료 {chosen.length}건</h2>
      <ul className="list">
        {chosen.map((c) => (
          <li key={c.id} className="card">
            <div className="f-head">
              <span className="f-title">{c.hospitalName}</span>
              <span className="tag f-grey">{KIND[c.kind]}</span>
            </div>
            <p className="f-sub">{period(c)} · 낸 돈 {won(c.paid)}</p>
            <p>{amt(c).exact ? "예상 보험금" : "예상 보험금 (어림)"} <strong className="money">{rangeText(amt(c).low, amt(c).high)}</strong></p>
            {/* 건 카드에는 이 건만의 까닭(짝 건)만 — 공통 안내와 범위의 근거는 합계 아래에 한 번 (R4-9) */}
            {apartNote(c) ? <p className="notice">⚠️ {apartNote(c)}</p>
              : roughShort(c.rough) && <p className="f-sub">{roughShort(c.rough)!.text}</p>}
            <Box kind={c.route === "s24" ? "info" : "plain"} icon={c.route === "s24" ? "🏥" : "📷"} title="서류는 이렇게 가요">
              <p>{howSent(c)}</p>
            </Box>
            {c.offline && <p className="notice">⚠️ 지금은 이 병원 전산이 쉬고 있어요. 보내기는 병원이 문을 연 시간에 해 주세요.</p>}
          </li>
        ))}
      </ul>

      {/* (6차 검증 P3) 합계 금액은 단추 위 요약에 있다 — 여기서는 그 근거(어림 까닭)만 접어 둔다 */}
      <section className="card" aria-label="예상 보험금">
        <details>
          <summary>{exact ? "예상 보험금" : "예상 보험금 (어림)"} {sumText} — 어떻게 셌나요?</summary>
          <p className="f-sub">
            {exact
              ? "서류를 읽고 계산한 금액이에요."
              : roughNote}
            {" "}실제 보험금은 우체국보험의 심사 결과에 따라 달라질 수 있어요.
          </p>
        </details>
      </section>

      <section className="card" aria-label="보험금 받는 계좌와 보험">
        <dl className="f-kv">
          <dt>받는 계좌</dt><dd><NoBreak text={owner.account} /></dd>
          <dt>받는 분</dt><dd>{owner.name} 님 (본인)</dd>
          {owner.product && <><dt>보험</dt><dd>{owner.product}</dd></>}
        </dl>
        <p className="f-sub">🔒 보험금은 {owner.name} 님 본인 이름의 계좌로만 들어와요. 다른 계좌로는 바꿀 수 없어요.</p>
        <p className="f-sub"><strong>⚠ {ACCOUNT_SCAM}</strong></p>
      </section>
    </>
  );
}

function NotYet({ c, canDraft }: { c: PickCase; canDraft: boolean }) {
  return (
    <li>
      <div className="f-pick off">
        <span className="f-mark" aria-hidden>✕</span>
        <div>
          <div className="f-head">
            <span className="f-title">{c.hospitalName}</span>
            <span className="tag f-grey">{KIND[c.kind]}</span>
          </div>
          <p className="f-sub">{period(c)} · 낸 돈 {won(c.paid)} · 예상 {rangeText(c.low, c.high)}</p>
          <p><strong>{canDraft ? "고를 수 없는 까닭" : "아직 청구할 수 없는 까닭"}:</strong> {c.why}</p>
          {c.missing.length > 0 && <p>모자란 서류: <strong>{c.missing.join(", ")}</strong></p>}
          {c.urgent && <div className="f-tags"><span className="tag red">⏰ 청구 기한 {daysLeftText(c.daysLeft)}</span></div>}
          <Link className="btn secondary small" href={`/gaps/${c.id}`} style={{ marginTop: 8 }}>
            {canDraft && c.missing.length > 0 ? "서류 올리러 가기" : "이 진료 자세히 보기"}
          </Link>
        </div>
      </div>
    </li>
  );
}
