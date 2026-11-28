"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { HOSPITAL_TYPE_LABEL, KIND_LABEL, LEVEL_LABEL, type Level } from "@/app/lab/_lib/labels";
import type { LabReadResult } from "@/app/lab/_lib/read-types";
import type { FixtureInfo, HospitalVisits } from "@/app/lab/_lib/samples";
import { DOC_LABEL, type DocType } from "@/lib/types";
import { ReadResult } from "./ReadResult";

type Mode = "fixture" | "visit" | "upload";

/** 올리는 이미지의 한도 (서버도 같은 값으로 다시 본다) */
const MAX_UPLOAD = 10 * 1024 * 1024;

const LEVELS: Level[] = [0, 1, 2, 3];
const LEVEL_SHORT: Record<Level, string> = { 0: "깨끗함", 1: "사진 1", 2: "사진 2", 3: "사진 3" };

/**
 * 실험대 — 서류를 고르고(견본 · 가상 병원의 수납 건 · 내 이미지) 읽기를 눌러 결과를 본다.
 * 견본은 서버가 같은 값으로 늘 같은 이미지를 만들기 때문에, 미리보기와 읽는 이미지가 같다.
 */
export function LabBench({ fixtures, hospitals }: { fixtures: FixtureInfo[]; hospitals: HospitalVisits[] }) {
  const [mode, setMode] = useState<Mode>("fixture");
  const [index, setIndex] = useState(0);
  const [hospitalId, setHospitalId] = useState(hospitals[0]?.id ?? "");
  const [patient, setPatient] = useState("");
  const [visitId, setVisitId] = useState("");
  const [docType, setDocType] = useState<DocType | "">("");
  const [level, setLevel] = useState<Level>(1);
  const [seed, setSeed] = useState(1);
  const [file, setFile] = useState<File | null>(null);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ data: LabReadResult; original: string } | null>(null);
  const running = useRef<AbortController | null>(null);

  // ── 수납 건 고르기: 병원 → 환자 → 날짜 → 서류. 위를 바꾸면 아래는 첫 값으로 맞춘다 ──
  const hospital = hospitals.find((h) => h.id === hospitalId) ?? hospitals[0];
  const patients = useMemo(() => [...new Set((hospital?.visits ?? []).map((v) => v.patientName))].sort((a, b) => a.localeCompare(b, "ko")), [hospital]);
  const patientNow = patients.includes(patient) ? patient : patients[0] ?? "";
  const visits = useMemo(() => (hospital?.visits ?? []).filter((v) => v.patientName === patientNow), [hospital, patientNow]);
  const visit = visits.find((v) => v.id === visitId) ?? visits[0];
  const docTypeNow: DocType | "" = visit ? (visit.docTypes.includes(docType as DocType) ? (docType as DocType) : visit.docTypes[0] ?? "") : "";

  useEffect(() => {
    if (!file) { setFileUrl(null); return; }
    const url = URL.createObjectURL(file);
    setFileUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // 떠날 때 돌고 있던 요청을 거둔다
  useEffect(() => () => running.current?.abort(), []);

  /** 지금 고른 견본을 가리키는 값. 고를 수 없는 상태면 null */
  const sample = useMemo((): Record<string, string> | null => {
    const shot = { level: String(level), seed: String(level === 0 ? 1 : seed) };
    if (mode === "fixture") return { src: "fixture", index: String(index), ...shot };
    if (mode === "visit" && visit && docTypeNow) return { src: "visit", visitId: visit.id, docType: docTypeNow, ...shot };
    return null;
  }, [mode, index, visit, docTypeNow, level, seed]);

  const imageUrl = sample ? `/api/lab/image?${new URLSearchParams(sample).toString()}` : null;
  const previewUrl = mode === "upload" ? fileUrl : imageUrl ? `${imageUrl}&w=900` : null;
  const canRead = !busy && (mode === "upload" ? !!file : !!sample);

  function pickFile(f: File | null) {
    setError(null);
    if (f && f.size > MAX_UPLOAD) {
      setFile(null);
      setError(`이미지가 너무 커요 (${(f.size / 1024 / 1024).toFixed(1)}MB). 10MB 이하의 사진을 골라 주세요.`);
      return;
    }
    setFile(f);
  }

  async function read() {
    if (!canRead) return;
    running.current?.abort();
    const ctl = new AbortController();
    running.current = ctl;
    setBusy(true);
    setError(null);
    try {
      let res: Response;
      let original: string;
      if (mode === "upload" && file) {
        const form = new FormData();
        form.append("image", file);
        res = await fetch("/api/lab/read", { method: "POST", body: form, signal: ctl.signal });
        // 결과와 함께 보여 줄 원본: 고른 파일을 그대로 (다른 파일을 골라도 결과의 원본은 남게 따로 만든다)
        original = URL.createObjectURL(file);
      } else if (sample && imageUrl) {
        res = await fetch("/api/lab/read", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sample), signal: ctl.signal,
        });
        original = imageUrl;
      } else return;
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const message = body && typeof body === "object" && "error" in body ? String((body as { error: unknown }).error) : `읽지 못했어요 (오류 ${res.status})`;
        setError(message);
        return;
      }
      setResult({ data: body as LabReadResult, original });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setError("서버에 닿지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    } finally {
      if (running.current === ctl) { running.current = null; setBusy(false); }
    }
  }

  return (
    <div className="lab-bench">
      <div className="card lab-pick">
        <h2>1. 서류 고르기</h2>
        <div className="c-seg fill" role="group" aria-label="서류를 고르는 방법">
          {([["fixture", "서식 견본"], ["visit", "가상 병원의 수납 건"], ["upload", "내 이미지 올리기"]] as const).map(([m, label]) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => { setMode(m); setError(null); }}>{label}</button>
          ))}
        </div>

        {mode === "fixture" && (
          <div className="c-form lab-form">
            <label className="wide">
              서식 견본 ({fixtures.length}장 — 서류 8종 × 서식 판 · 글꼴 · 직인 · 촘촘함)
              <select value={index} onChange={(e) => setIndex(Number(e.target.value))}>
                {fixtures.map((f) => <option key={f.index} value={f.index}>{f.label}</option>)}
              </select>
            </label>
          </div>
        )}

        {mode === "visit" && (
          <div className="c-form lab-form">
            <label>
              병원·약국 (가상)
              <select value={hospital?.id ?? ""} onChange={(e) => setHospitalId(e.target.value)}>
                {hospitals.map((h) => <option key={h.id} value={h.id}>{h.name} · {HOSPITAL_TYPE_LABEL[h.type]} ({h.visits.length}건)</option>)}
              </select>
            </label>
            <label>
              환자 (가상 인물)
              <select value={patientNow} onChange={(e) => setPatient(e.target.value)}>
                {patients.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
            <label>
              수납한 날
              <select value={visit?.id ?? ""} onChange={(e) => setVisitId(e.target.value)}>
                {visits.map((v) => (
                  <option key={v.id} value={v.id}>{v.date}{v.endDate !== v.date ? ` ~ ${v.endDate}` : ""} · {KIND_LABEL[v.kind]}</option>
                ))}
              </select>
            </label>
            <label>
              서류
              <select value={docTypeNow} onChange={(e) => setDocType(e.target.value as DocType)}>
                {(visit?.docTypes ?? []).map((t) => <option key={t} value={t}>{DOC_LABEL[t]}</option>)}
              </select>
            </label>
          </div>
        )}

        {mode === "upload" && (
          <div className="lab-form">
            <label>
              이미지 파일 (PNG · JPEG · WebP, 10MB 이하)
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => pickFile(e.target.files?.[0] ?? null)} />
            </label>
            <p className="muted">
              올린 이미지는 읽는 동안 메모리에만 있고 저장하지 않습니다. 정답을 모르는 이미지라서 ‘일치 여부’는 나오지 않습니다.
              가상 병원 화면에서 내려받은 서류 이미지나, 그것을 화면에 띄워 찍은 사진으로 해 보세요. <strong>실제 진료 서류는 올리지 마세요.</strong>
            </p>
          </div>
        )}

        {mode !== "upload" && (
          <div className="lab-shot">
            <div>
              <span className="lab-label" id="lab-level">촬영 조건</span>
              <div className="c-seg" role="group" aria-labelledby="lab-level">
                {LEVELS.map((l) => (
                  <button key={l} type="button" aria-pressed={level === l} title={LEVEL_LABEL[l]} onClick={() => setLevel(l)}>{LEVEL_SHORT[l]}</button>
                ))}
              </div>
            </div>
            <label className="lab-seed">
              시드 (사진의 기울기·그림자 위치)
              <span className="row">
                <input type="number" min={0} max={99999} value={seed} disabled={level === 0}
                  onChange={(e) => setSeed(Math.max(0, Math.min(99999, Math.floor(Number(e.target.value) || 0))))} />
                <button type="button" className="btn ghost small" disabled={level === 0} onClick={() => setSeed((s) => (s + 1) % 100000)}>다른 사진</button>
              </span>
            </label>
            <p className="muted lab-shot-note">{LEVEL_LABEL[level]}{level === 0 ? " — 병원 앱에서 받은 이미지처럼 그대로 읽는다" : " — 종이를 휴대전화로 찍은 사진을 흉내 낸다. 같은 시드는 늘 같은 사진"}</p>
          </div>
        )}

        <div className="lab-go">
          <button type="button" className="btn primary big" disabled={!canRead} onClick={read}>{busy ? "읽는 중… (몇 초 걸려요)" : "읽기"}</button>
          <span aria-live="polite" className="muted">{busy ? "전처리 → 칸 나누기 → 글자 인식 → 검산을 하고 있어요." : ""}</span>
        </div>
        {error && <p className="notice bad" role="alert">{error}</p>}
      </div>

      <div className="card lab-preview">
        <h2>고른 서류</h2>
        {previewUrl ? (
          // 서버가 그때그때 만드는 가상 서류 그림이라 next/image 의 최적화를 쓰지 않는다
          // eslint-disable-next-line @next/next/no-img-element
          <img src={previewUrl} alt="고른 서류의 미리보기 (가상 서류)" />
        ) : (
          <p className="c-empty">{mode === "upload" ? "이미지를 고르면 여기에 보여요." : "서류를 골라 주세요."}</p>
        )}
      </div>

      <div className="lab-result" aria-busy={busy}>
        {result ? <ReadResult key={`${result.data.source.label}:${result.data.source.level}:${result.data.source.seed}:${result.data.totalMs}`} result={result.data} original={result.original} />
          : <p className="c-empty"><strong>2. 읽은 결과</strong>‘읽기’를 누르면 읽은 칸·값·확신도·검산·판정이 여기에 나와요.</p>}
      </div>
    </div>
  );
}
