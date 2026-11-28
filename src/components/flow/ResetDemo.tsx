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
