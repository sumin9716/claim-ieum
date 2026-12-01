"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/components/client";

/** 시연 자료를 처음 상태로 되돌린다 — 되돌릴 수 없으므로 한 번 더 묻는다 */
export function ResetDemo() {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [err, setErr] = useState("");
  return (
    <>
      <button
        type="button"
        className="btn ghost"
        disabled={state === "busy"}
        onClick={async () => {
          if (!window.confirm("시연 자료를 처음 상태로 되돌릴까요?\n찾은 진료, 올린 서류, 청구서, 가족 연결, 병원에서 새로 등록한 수납이 모두 처음으로 돌아가요.")) return;
          setState("busy");
          setErr("");
          try {
            await api("/api/demo/reset", "POST");
            setState("done");
            router.refresh();
          } catch (e) {
            setErr((e as Error).message);
            setState("idle");
          }
        }}
      >
        {state === "busy" ? "되돌리고 있어요…" : "↺ 시연 자료 처음으로 되돌리기"}
      </button>
      {state === "done" && <p className="ok" role="status">✓ 처음 상태로 되돌렸어요.</p>}
      {err && <p className="error" role="alert">{err}</p>}
    </>
  );
}

/**
 * (6차 A19) 시연 준비: 되돌린 뒤 이순돌·한옥분을 미리 찾아 둔다 — 대본의 '찾은 뒤' 장면을 바로 열 수 있게. 김영자는 처음 동의 장면을 위해 찾기 전으로 남긴다
 */
export function PrepareDemo() {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  return (
    <>
      <button
        type="button"
        className="btn secondary"
        disabled={state === "busy"}
        onClick={async () => {
          if (!window.confirm("시연을 준비할까요?\n시연 자료를 처음으로 되돌린 뒤 이순돌·한옥분 님의 놓친 보험금을 미리 찾아 둬요. 김영자 님은 찾기 전 상태로 남아요.")) return;
          setState("busy");
          setErr("");
          try {
            const r = await api<{ prepared: { name: string; open: number }[] }>("/api/demo/prepare", "POST");
            setDone(r.prepared.map((p) => `${p.name} 님 ${p.open}건`).join(" · "));
            setState("done");
            router.refresh();
          } catch (e) {
            setErr((e as Error).message);
            setState("idle");
          }
        }}
      >
        {state === "busy" ? "준비하고 있어요…" : "▶ 시연 준비 — 되돌리고 이순돌·한옥분 미리 찾기"}
      </button>
      {state === "done" && <p className="ok" role="status">✓ 시연을 준비했어요 — 미리 찾아 둔 건: {done}. 김영자 님은 찾기 전이에요.</p>}
      {err && <p className="error" role="alert">{err}</p>}
    </>
  );
}
