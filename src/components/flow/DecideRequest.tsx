"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/components/client";

/** 들어온 가족 요청에 답한다: 어디까지 허락할지 고르고 허락하거나, 거절한다 */
export function DecideRequest({ id, name, asked }: { id: string; name: string; asked: "view" | "claim" }) {
  const router = useRouter();
  const [scope, setScope] = useState<"view" | "claim">(asked);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");

  async function decide(action: "approve" | "reject") {
    if (action === "reject" && !window.confirm(`${name} 님의 요청을 거절할까요?`)) return;
    setBusy(action);
    setErr("");
    try {
      await api(`/api/delegations/${id}`, "PATCH", action === "approve" ? { action, scope } : { action });
      router.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="stack">
      <fieldset>
        <legend>어디까지 허락할까요?</legend>
        <label className="check">
          <input type="radio" name={`scope-${id}`} checked={scope === "view"} onChange={() => setScope("view")} />
          <span><strong>보기만</strong><br /><span className="f-sub">받을 돈과 청구 진행을 함께 봐요.</span></span>
        </label>
        <label className="check">
          <input type="radio" name={`scope-${id}`} checked={scope === "claim"} onChange={() => setScope("claim")} />
          <span><strong>청구서 준비까지</strong>{asked === "claim" ? " (요청한 권한)" : ""}<br /><span className="f-sub">서류를 올리고 청구서를 대신 준비해요. 보내기는 내가 눌러요.</span></span>
        </label>
      </fieldset>
      <button type="button" className="btn primary" disabled={!!busy} onClick={() => decide("approve")}>
        {busy === "approve" ? "잠시만요…" : `허락하기 (${scope === "claim" ? "청구서 준비까지" : "보기만"})`}
      </button>
      <button type="button" className="btn ghost" disabled={!!busy} onClick={() => decide("reject")}>
        {busy === "reject" ? "잠시만요…" : "거절하기"}
      </button>
      {err && <p className="error" role="alert">{err}</p>}
    </div>
  );
}
