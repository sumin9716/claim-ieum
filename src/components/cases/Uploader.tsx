"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { UploadResult } from "@/lib/claims";
import { apiForm } from "@/components/client";
import { fixJosa, ieyo, nextStepFor } from "./text";

/** 화면에서 먼저 걸러 주는 한도 — 서버(/api/docs)도 같은 값으로 다시 확인한다 */
const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = ["image/png", "image/jpeg", "image/webp"];

/** 서류 한 장을 올리고 읽는 일. ticket 은 판독 대기 표 — 올리기 요청에 함께 보내면 진행(차례를 기다려요)을 물을 수 있다 */
export type DocJob = (ticket: string) => Promise<UploadResult>;

/** 판독 대기 표: 이 화면에서만 쓰는 무작위 글자 (서버 규칙: 8~64자의 영문·숫자·-·_). 자료가 아니라 요청 표시라 난수를 쓴다 */
function newTicket(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** 서류 한 장을 올리고 읽는 일의 진행 상태. 한 번에 한 장만 한다 */
export function useDocJob(onDone?: (r: UploadResult) => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const [ticket, setTicket] = useState<string | null>(null);
  const [result, setResult] = useState<UploadResult | null>(null);
  const [err, setErr] = useState("");
  const running = useRef(false);
  const run = useCallback(async (label: string, job: DocJob) => {
    if (running.current) return;
    running.current = true;
    const t = newTicket();
    setBusy(label); setTicket(t); setErr(""); setResult(null);
    try {
      const r = await job(t);
      setResult(r);
      onDone?.(r);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      running.current = false;
      setBusy(null);
      setTicket(null);
    }
  }, [onDone]);
  return { busy, ticket, result, err, run, clear: () => { setResult(null); setErr(""); } };
}

const READ_STEPS = ["사진을 올리고 있어요", "서류의 글자를 읽고 있어요", "금액이 맞는지 계산해 보고 있어요", "거의 다 됐어요"];

type Progress = { phase: "waiting" | "reading" | "done"; ahead: number; label: string } | null;

/**
 * 판독 진행 표시. 한 장에 2~4초쯤 걸리므로 화면이 멈춘 것처럼 보이지 않게 지금 하는 일과 흐른 시간을 알린다.
 * 서버는 동시에 읽는 사진 수를 제한한다 — 표(ticket)가 있으면 진행을 물어, 앞 사진을 기다리는 동안은
 * '차례를 기다려요 (앞에 N장)'를 보여 준다 (v3 2차 검토 R2-16). 기다리는 동안은 읽는 단계 글을 넘기지 않는다.
 */
export function Reading({ label, ticket }: { label: string; ticket?: string | null }) {
  const [sec, setSec] = useState(0);
  const [progress, setProgress] = useState<Progress>(null);
  const [readFrom, setReadFrom] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setSec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!ticket) return;
    let stop = false;
    const ask = async () => {
      try {
        const r = await fetch(`/api/docs/progress?ticket=${encodeURIComponent(ticket)}`);
        const j = (await r.json().catch(() => ({}))) as { progress?: Progress };
        if (!stop && r.ok) setProgress(j.progress ?? null);
      } catch { /* 진행을 묻지 못해도 올리기는 그대로 간다 */ }
    };
    void ask();
    const t = setInterval(ask, 800);
    return () => { stop = true; clearInterval(t); };
  }, [ticket]);
  const waiting = progress?.phase === "waiting";
  // 기다리다가 차례가 오면 그때부터 읽는 단계를 센다
  const wasWaiting = useRef(false);
  useEffect(() => {
    if (waiting) wasWaiting.current = true;
    else if (wasWaiting.current) { wasWaiting.current = false; setReadFrom(sec); }
  }, [waiting, sec]);
  const step = Math.min(READ_STEPS.length - 1, Math.floor(Math.max(0, sec - readFrom) / 1.5));
  // 시연 도우미처럼 아래쪽 단추를 눌렀으면 이 표시는 화면 위로 벗어나 있다 — 보이는 곳으로 데려온다 (v3 검토 ux-2)
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.scrollIntoView({ block: "nearest" }); }, []);
  return (
    <div className="reading" role="status" aria-live="polite" ref={ref}>
      <p><strong>{label}</strong></p>
      <div className="bar" aria-hidden><i /></div>
      {waiting ? (
        <p className="wait-turn">
          <span aria-hidden>⏳ </span><strong>{progress!.label}</strong>
          <br /><span className="muted">다른 서류를 먼저 읽고 있어요. 차례가 오면 바로 읽어요. ({sec}초째)</span>
        </p>
      ) : (
        <p>{READ_STEPS[step]}… <span className="muted">({sec}초째 · 보통 2~4초 걸려요)</span></p>
      )}
    </div>
  );
}

const STATUS = {
  ok: { icon: "✓", label: "읽기 성공", cls: "ok" },
  review: { icon: "⚠", label: "확인 필요", cls: "review" },
  rejected: { icon: "✕", label: "쓸 수 없는 서류", cls: "bad" },
} as const;

/** 고친 금액 때문에 보험사 담당자 확인으로 넘긴 영수증 (R3-1) — '확인 필요'로 보이지 않게 */
const HELD = { icon: "🧑‍💼", label: "보험사 담당자가 확인 (모의)", cls: "review" } as const;
/** 본체 message 앞의 '등록된 이름은 …이에요. 서류에 적힌 번호(…)로 찾은 기관이라 이 이름으로 정리했어요.' (R3-6) */
const REGISTERED_LEAD = /^등록된 이름은 [^.]*\. 서류에 적힌 번호[^.]*정리했어요\.\s*/;

/** 올린 결과를 알리는 상자: 판정, 사유, 다음에 할 일 */
export function ResultNote({ result, caseLink, thumb, reviewAt = "below", onClose }: {
  result: UploadResult;
  /** 올린 사진을 작게 함께 보여 줄지 (어느 사진의 결과인지 알 수 있게) */
  thumb?: boolean;
  /** 서류가 붙은 건으로 가는 링크를 보여 줄지 (/upload 화면에서) */
  caseLink?: boolean;
  /**
   * '확인 필요'인 서류의 확인 칸이 이 알림에서 보아 어디에 있는가 — '이렇게 하세요'가 실제로 있는 곳을 가리키게 (v3 5차 검토 D5-1).
   *   above: 건 화면 — 이 알림 위의 '읽은 값을 확인할 서류' / loose-below: /upload — 이 알림 아래의 '확인을 기다리는 서류' / below: 바로 아래
   * 서류가 어느 건에도 붙지 못했으면(case 가 null) 건 화면에는 그 서류가 없다 — '목록에 없는 진료 올리기' 화면으로 보낸다
   */
  reviewAt?: "above" | "below" | "loose-below";
  onClose?: () => void;
}) {
  const st = result.doc.held ? HELD : STATUS[result.doc.status];
  const issue = result.doc.issues[0] ?? "";
  // (R3-6) 사람이 확인한 기관 이름이 등록 이름과 달라, 서류의 번호로 찾은 등록 이름으로 정리했다 — 본체 message 의 첫 두 문장이다.
  // 그대로 두면 긴 문단 속에 묻혀 지나치기 쉬워, 따로 눈에 띄게 보이고 나머지 말만 아래에 쓴다
  const reg = result.registeredName;
  const lead = reg ? REGISTERED_LEAD.exec(result.message) : null;
  const message = lead ? result.message.slice(lead[0].length).trim() : result.message;
  const next = result.doc.status === "rejected" ? nextStepFor(issue) : "";
  const ref = useRef<HTMLDivElement>(null);
  // 다른 분의 서류로 거부된 사진은 보관하지 않는다(그림 주소가 404) — 깨진 그림을 보이지 않는다. 서류 카드(DocCard)와 같은 방식 (D5-6)
  const [noImage, setNoImage] = useState(false);
  useEffect(() => { setNoImage(false); ref.current?.focus(); }, [result]);
  const needsReview = result.doc.status === "review" && !result.doc.held;
  return (
    <div className={`result ${st.cls}`} role="status" tabIndex={-1} ref={ref}>
      <p className="result-h"><span aria-hidden>{st.icon}</span> {st.label} — {result.doc.label}</p>
      {thumb && !noImage && (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="result-thumb" src={`/api/docs/${result.doc.id}/image?w=240`} alt={`올린 사진 (${result.doc.label})`} onError={() => setNoImage(true)} />
      )}
      {reg && (
        <p className="reg-name">
          <span aria-hidden>🏥 </span><strong>등록된 이름은 {reg}{ieyo(reg)}</strong>
          <br /><span className="muted">서류에 적힌 번호(사업자등록번호·요양기관기호)로 찾은 기관이라, 진료 건과 서류의 병원 이름을 이 이름으로 정리했어요. 서류에서 읽은 이름이 한두 글자 달랐을 수 있어요.</span>
        </p>
      )}
      {message && <p>{fixJosa(message)}</p>}
      {next && <p><strong>이렇게 하세요:</strong> {next}</p>}
      {needsReview && (reviewAt === "loose-below" ? (
        <p><strong>이렇게 하세요:</strong> 바로 아래 &lsquo;확인을 기다리는 서류&rsquo;에서 표시된 값을 확인하고 &lsquo;확정&rsquo;을 눌러 주세요.</p>
      ) : !result.case ? (
        // 이 건에 붙지 못한 서류는 이 화면의 서류 목록에 없다 — 확인할 수 있는 화면으로 보낸다
        <p>
          <strong>이렇게 하세요:</strong> 아직 어느 진료에도 붙지 못한 서류예요. &lsquo;목록에 없는 진료 올리기&rsquo; 화면의 &lsquo;확인을 기다리는 서류&rsquo;에서 표시된 값을 확인하고 &lsquo;확정&rsquo;을 눌러 주세요.{" "}
          <Link className="btn secondary small" href="/upload#loose">확인하러 가기</Link>
        </p>
      ) : (
        <p><strong>이렇게 하세요:</strong> {reviewAt === "above" ? "위의 ‘읽은 값을 확인할 서류’에서" : "아래 서류에서"} 표시된 값을 확인하고 &lsquo;확정&rsquo;을 눌러 주세요.</p>
      ))}
      {caseLink && result.case && (
        <Link className="btn primary" href={`/gaps/${result.case.id}`}>
          {result.createdCase ? "새로 찾은 진료 보러 가기" : "이 진료 보러 가기"}
        </Link>
      )}
      {onClose && <button type="button" className="btn ghost small" onClick={onClose}>알림 닫기</button>}
    </div>
  );
}

/**
 * 서류 사진 올리기: 사진 찍기(휴대전화 카메라)와 파일 고르기.
 * 올리는 일 자체는 부모가 준 run 에 맡긴다(시연 도우미와 진행 표시를 함께 쓰려고).
 */
export function Uploader({ caseId, disabled, disabledWhy, run }: {
  caseId: string | null;
  disabled: boolean;
  disabledWhy: string | null;
  run: (label: string, job: DocJob) => void;
}) {
  const [err, setErr] = useState("");

  function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setErr("");
    if (!TYPES.includes(file.type)) { setErr("사진 파일(JPG·PNG·WebP)만 올릴 수 있어요. PDF 는 화면을 찍어 올려 주세요."); return; }
    if (file.size > MAX_BYTES) { setErr("사진이 너무 커요(10MB 초과). 카메라 화질을 낮추거나 다시 찍어 주세요."); return; }
    run("올린 사진을 읽고 있어요", (ticket) => {
      const form = new FormData();
      form.append("image", file, file.name || "photo");
      form.append("source", "photo");
      if (caseId) form.append("caseId", caseId);
      form.append("ticket", ticket);
      return apiForm<UploadResult>("/api/docs", form);
    });
  }

  return (
    <div className="uploader">
      <div className="upload-btns">
        <label className={`btn primary file-btn${disabled ? " off" : ""}`}>
          <span aria-hidden>📷</span> 사진 찍기
          <input type="file" accept="image/*" capture="environment" disabled={disabled} onChange={pick} aria-describedby="upload-tip" />
        </label>
        <label className={`btn secondary file-btn${disabled ? " off" : ""}`}>
          <span aria-hidden>🖼️</span> 찍어 둔 사진 고르기
          <input type="file" accept="image/png,image/jpeg,image/webp" disabled={disabled} onChange={pick} aria-describedby="upload-tip" />
        </label>
      </div>
      {disabled && disabledWhy
        ? <p id="upload-tip" className="notice" role="note">{disabledWhy}</p>
        : <p id="upload-tip" className="muted">서류 한 장이 화면에 다 들어오게, 밝은 곳에서 반듯하게 찍어 주세요. 한 번에 한 장씩 올려요.</p>}
      {err && <p className="error" role="alert">{err}</p>}
    </div>
  );
}
