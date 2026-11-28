"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { api } from "./client";

export interface Persona {
  id: string;
  name: string;
  age: number;
  role: "senior" | "family";
  /** 한 줄 소개 (어르신: 사정 / 가족: 누구의 가족이고 무슨 권한인지) */
  note: string;
}

/** 모의 본인확인: 인물을 고르면 그 사람으로 들어간다 */
async function enter(userId: string): Promise<string> {
  const r = await api<{ role: string }>("/api/session", "POST", { userId });
  return r.role === "family" ? "/family" : "/home";
}

/** 인물 고르기 목록 */
export function Login({ people, label }: { people: Persona[]; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  return (
    <>
      <ul className="list" aria-label={label}>
        {people.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              className="card persona"
              disabled={!!busy}
              onClick={async () => {
                setBusy(p.id);
                setErr("");
                try {
                  router.push(await enter(p.id));
                } catch (e) {
                  setErr((e as Error).message);
                  setBusy("");
                }
              }}
            >
              <span className="avatar" aria-hidden>{p.name[0]}</span>
              <span className="f-ptext">
                <strong>{p.name}</strong> <span className="muted">{p.age}세 · {p.role === "senior" ? "계약자" : "가족"}</span>
                <br />
                <span className="muted">{busy === p.id ? "들어가고 있어요…" : p.note}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {err && <p className="error" role="alert">{err}</p>}
    </>
  );
}

/** 시연 순서 안내에서 쓰는 '○○ 님으로 시작하기' 단추 */
export function EnterAs({ userId, children, className = "btn secondary" }: { userId: string; children: ReactNode; className?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setErr("");
          try {
            router.push(await enter(userId));
          } catch (e) {
            setErr((e as Error).message);
            setBusy(false);
          }
        }}
      >
        {busy ? "들어가고 있어요…" : children}
      </button>
      {err && <p className="error" role="alert">{err}</p>}
    </>
  );
}
