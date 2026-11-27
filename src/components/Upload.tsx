"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { koDate, won } from "@/lib/format";
import { api } from "./client";

interface Fields {
  hospitalCode: string | null; receiptNo: string | null; patientName: string | null; date: string | null;
  diagnosis: string | null; covered: number | null; noncovered: number | null; total: number | null;
}
interface Result {
  docId: string; status: string; confidence: number; fields: Fields; hospitalName: string | null; issues: string[];
}
interface Sample { id: string; hospital: string; date: string }

export function Upload() {
  const router = useRouter();
  const [samples, setSamples] = useState<Sample[]>([]);
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Result | null>(null);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);

  const loadSamples = () => api<Sample[]>("/api/hospital/mine").then(setSamples).catch(() => setSamples([]));
  useEffect(() => { loadSamples(); }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  async function read(file: Blob) {
    setBusy(true); setErr(""); setRes(null); setDone(false);
    setPreview(URL.createObjectURL(file));
    try {
      const form = new FormData();
      form.append("image", file, "receipt");
      const r = await fetch("/api/ocr", { method: "POST", body: form });
      const json = await r.json();
      if (!r.ok) throw new Error(json.error ?? "영수증을 읽지 못했어요.");
      setRes(json as Result);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!res) return;
    setBusy(true); setErr("");
    try {
      await api("/api/ocr/confirm", "POST", { docId: res.docId });
      setDone(true);
      loadSamples();
      router.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const f = res?.fields;
  return (
    <section>
      <h1>영수증 사진 올리기</h1>
      <p>실손24에 연결되지 않은 병원은 서류가 자동으로 오지 않아요. <strong>진료비 영수증</strong>을 찍어 올리시면 AI가 읽어서 넣어 드려요.</p>

      <div className="stack">
        <label className="btn primary">
          <span aria-hidden>📷</span> 영수증 사진 찍기 · 고르기
          <input type="file" accept="image/png,image/jpeg" capture="environment" hidden disabled={busy}
            onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) read(file); }} />
        </label>
      </div>

      {samples.length > 0 && (
        <div className="card">
          <strong>시연용: 병원 앱에서 받은 영수증</strong>
          <p className="muted">실손24 미연계 병원이 발급한 가상 영수증 이미지를 그대로 올려 봅니다.</p>
          <div className="stack">
            {samples.map((s) => (
              <button key={s.id} type="button" className="btn secondary" disabled={busy}
                onClick={async () => read(await (await fetch(`/api/hospital/receipts/${s.id}`)).blob())}>
                {s.hospital} · {koDate(s.date)}
              </button>
            ))}
          </div>
        </div>
      )}

      {preview && (
        <div className="card">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="receipt" src={preview} alt="올린 영수증" />
          {busy && !res && <p className="big center">AI가 영수증을 읽고 있어요…</p>}
        </div>
      )}

      {err && <p className="error" role="alert">{err}</p>}

      {res && f && !done && (
        <div className={`card ${res.issues.length ? "urgent" : ""}`}>
          <div className="row between">
            <strong>AI가 읽은 내용</strong>
            <span className="tag">정확도 {res.confidence}%</span>
          </div>
          <dl className="fields">
            <dt>병원</dt><dd>{res.hospitalName ?? "-"} <span className="muted">({f.hospitalCode ?? "기호 못 읽음"})</span></dd>
            <dt>환자</dt><dd>{f.patientName ?? "-"}</dd>
            <dt>진료일</dt><dd>{f.date ? koDate(f.date) : "-"}</dd>
            <dt>진료 내용</dt><dd>{f.diagnosis ?? "-"}</dd>
            <dt>급여 본인부담</dt><dd>{f.covered !== null ? won(f.covered) : "-"}</dd>
            <dt>비급여</dt><dd>{f.noncovered !== null ? won(f.noncovered) : "-"}</dd>
            <dt>낸 돈 합계</dt><dd><strong>{f.total !== null ? won(f.total) : "-"}</strong></dd>
            <dt>영수증번호</dt><dd>{f.receiptNo ?? "-"}</dd>
          </dl>
          {res.issues.length > 0 ? (
            <>
              {res.issues.map((i) => <p key={i} className="error">⚠ {i}</p>)}
              <p className="muted">이 영수증은 등록하지 않았어요.</p>
            </>
          ) : (
            <div className="stack">
              <p>영수증과 같은지 확인해 주세요.</p>
              <button type="button" className="btn primary" disabled={busy} onClick={confirm}>{busy ? "등록 중…" : "맞아요, 등록하기"}</button>
              <button type="button" className="btn ghost" onClick={() => { setRes(null); setPreview(""); }}>틀려요, 다시 찍을게요</button>
            </div>
          )}
        </div>
      )}

      {done && (
        <div className="card center stack">
          <p className="big ok">✓ 영수증을 등록했어요</p>
          <p className="muted">받을 수 있는 보험금이 있으면 '받을 돈'에 나타나요.</p>
          <Link className="btn primary" href="/gaps">받을 돈 보러 가기</Link>
        </div>
      )}
    </section>
  );
}
