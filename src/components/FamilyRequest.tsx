"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "./client";

const RELATIONS = ["아들", "딸", "배우자", "며느리", "사위", "손주", "그 밖의 가족"];

/** 가족이 어르신께 연결을 요청한다 (전화번호로 찾는다). 요청만으로는 아무것도 볼 수 없고, 어르신이 허락해야 연결된다 */
export function FamilyRequest({ samples = [] }: { samples?: { name: string; phone: string }[] }) {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [relation, setRelation] = useState("아들");
  const [scope, setScope] = useState<"view" | "claim">("claim");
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
          setMsg({ ok: true, text: "✓ 요청을 보냈어요. 그분이 본인 휴대전화의 ‘가족’ 화면에서 허락하시면 연결돼요." });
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
        <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="010-0000-0000" inputMode="tel" autoComplete="off" maxLength={13} required />
      </label>
      <label>
        나는 그분의
        <select value={relation} onChange={(e) => setRelation(e.target.value)}>
          {RELATIONS.map((r) => <option key={r}>{r}</option>)}
        </select>
      </label>
      <fieldset>
        <legend>어디까지 도와드릴까요?</legend>
        <label className="check">
          <input type="radio" name="scope" checked={scope === "claim"} onChange={() => setScope("claim")} />
          <span><strong>청구서 준비까지</strong><br /><span className="f-sub">서류를 올리고 청구서를 대신 준비해요. 마지막 보내기는 그분이 직접 해요.</span></span>
        </label>
        <label className="check">
          <input type="radio" name="scope" checked={scope === "view"} onChange={() => setScope("view")} />
          <span><strong>보기만</strong><br /><span className="f-sub">받을 돈과 청구 진행을 함께 보기만 해요.</span></span>
        </label>
      </fieldset>
      <button className="btn primary" disabled={busy}>{busy ? "보내는 중…" : "허락 요청 보내기"}</button>
      {msg && <p className={msg.ok ? "ok" : "error"} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
      {samples.length > 0 && (
        <div className="f-demo">
          <span className="f-demo-title">시연 도우미</span>
          <p>시연용 번호예요. 누르면 위 칸에 들어가요.</p>
          <div className="chips">
            {samples.map((s) => (
              <button key={s.phone} type="button" className="chip" onClick={() => { setPhone(s.phone); setMsg(null); }}>{s.name} {s.phone}</button>
            ))}
          </div>
        </div>
      )}
    </form>
  );
}
