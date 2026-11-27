"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "./client";

export interface Persona {
  id: string; name: string; age: number; role: string; note: string;
}

export function Login({ people }: { people: Persona[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  return (
    <>
      <ul className="list">
        {people.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              className="card persona"
              disabled={!!busy}
              onClick={async () => {
                setBusy(p.id);
                try {
                  const r = await api<{ role: string }>("/api/session", "POST", { userId: p.id });
                  router.push(r.role === "family" ? "/family" : "/home");
                } catch (e) {
                  setErr((e as Error).message);
                  setBusy("");
                }
              }}
            >
              <span className="avatar" aria-hidden>{p.name[0]}</span>
              <span>
                <strong>{p.name}</strong> <span className="muted">{p.age}세 · {p.role === "senior" ? "계약자" : "가족"}</span>
                <br />
                <span className="muted">{p.note}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {err && <p className="error" role="alert">{err}</p>}
      <button
        type="button"
        className="btn ghost small"
        onClick={async () => {
          if (!window.confirm("시연 데이터를 처음 상태로 되돌릴까요?")) return;
          await api("/api/demo/reset", "POST");
          router.refresh();
        }}
      >
        시연 데이터 처음으로
      </button>
    </>
  );
}
