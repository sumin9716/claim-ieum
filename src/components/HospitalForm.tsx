"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "./client";

export interface Patient { name: string; birth: string }

/** 병원 창구의 수납 등록 화면(모의) — 가상 진료 기록을 만들어 영수증을 발급한다 */
export function VisitForm({ hospitalId, pharmacy, patients, today }: { hospitalId: string; pharmacy: boolean; patients: Patient[]; today: string }) {
  const router = useRouter();
  const [who, setWho] = useState(0);
  const [date, setDate] = useState(today);
  const [kind, setKind] = useState("outpatient");
  const [diagnosis, setDiagnosis] = useState("");
  const [covered, setCovered] = useState("20000");
  const [noncovered, setNoncovered] = useState("0");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="card stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true); setMsg(null);
        try {
          const r = await api<{ id: string }>("/api/hospital/visits", "POST", {
            hospitalId, patientName: patients[who].name, patientBirth: patients[who].birth, date, kind, diagnosis,
            covered: Number(covered), noncovered: Number(noncovered),
          });
          setMsg({ ok: true, text: `수납 완료 · 영수증 ${r.id} 발급` });
          setDiagnosis("");
          router.refresh();
        } catch (e) {
          setMsg({ ok: false, text: (e as Error).message });
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>환자
        <select value={who} onChange={(e) => setWho(Number(e.target.value))}>
          {patients.map((p, i) => <option key={p.name} value={i}>{p.name} ({p.birth})</option>)}
        </select>
      </label>
      <div className="grid2">
        <label>진료일<input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} required /></label>
        <label>구분
          <select value={pharmacy ? "pharmacy" : kind} disabled={pharmacy} onChange={(e) => setKind(e.target.value)}>
            {pharmacy ? <option value="pharmacy">약국</option> : <><option value="outpatient">외래</option><option value="inpatient">입원</option></>}
          </select>
        </label>
      </div>
      <label>진료 내용<input value={diagnosis} onChange={(e) => setDiagnosis(e.target.value)} placeholder="예: 감기 진료" maxLength={24} required /></label>
      <div className="grid2">
        <label>급여 본인부담금<input inputMode="numeric" value={covered} onChange={(e) => setCovered(e.target.value.replace(/\D/g, ""))} required /></label>
        <label>비급여<input inputMode="numeric" value={noncovered} onChange={(e) => setNoncovered(e.target.value.replace(/\D/g, ""))} required /></label>
      </div>
      <button className="btn primary" disabled={busy}>{busy ? "등록 중…" : "수납 등록 · 영수증 발급"}</button>
      {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
    </form>
  );
}

export function LinkToggle({ hospitalId, linked }: { hospitalId: string; linked: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button" className="btn secondary small" disabled={busy}
      onClick={async () => {
        setBusy(true);
        await api("/api/hospital/link", "POST", { hospitalId, linked: !linked }).catch(() => undefined);
        router.refresh();
        setBusy(false);
      }}
    >
      {linked ? "실손24 연계 끊기" : "실손24 연계하기"}
    </button>
  );
}
