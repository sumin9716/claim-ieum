"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "./client";

export function FamilyRequest() {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [relation, setRelation] = useState("아들");
  const [scope, setScope] = useState("claim");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="card stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setMsg(null);
        try {
          await api("/api/delegations", "POST", { phone, relation, scope });
          setMsg({ ok: true, text: "요청을 보냈어요. 부모님이 앱에서 허락하시면 연결돼요." });
          setPhone("");
          router.refresh();
        } catch (e) {
          setMsg({ ok: false, text: (e as Error).message });
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        도와드릴 분의 휴대전화 번호
        <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="010-1111-0001" inputMode="tel" required />
      </label>
      <label>
        나는 그분의
        <select value={relation} onChange={(e) => setRelation(e.target.value)}>
          {["아들", "딸", "배우자", "며느리", "사위", "손주", "그 밖의 가족"].map((r) => <option key={r}>{r}</option>)}
        </select>
      </label>
      <fieldset>
        <legend>어디까지 도와드릴까요?</legend>
        <label className="check"><input type="radio" name="scope" checked={scope === "claim"} onChange={() => setScope("claim")} /> <span>내역 확인 + 대신 청구</span></label>
        <label className="check"><input type="radio" name="scope" checked={scope === "view"} onChange={() => setScope("view")} /> <span>내역 확인만</span></label>
      </fieldset>
      <button className="btn primary" disabled={busy}>{busy ? "보내는 중…" : "허락 요청 보내기"}</button>
      {msg && <p className={msg.ok ? "ok" : "error"} role="status">{msg.text}</p>}
      <p className="muted">시연용 번호: 김영자 010-1111-0001 · 이순돌 010-1111-0002</p>
    </form>
  );
}
