"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/components/client";

/**
 * [시연 도우미 — 실제 시간이 아님] 우체국보험(가상) 접수 화면의 '다음 단계로(시연)' (6차 A19).
 * 접수 → 심사 중 → 지급 완료를 기다리지 않고 한 단계 넘긴다. 지급 규칙(서류 검토 결과·담당자 확인)은 그대로다.
 */
export function AdvanceDemoButton({ receiptNo, next }: { receiptNo: string; next: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // 화면이 준비되기 전에 누른 것은 아무 일도 하지 않으므로 준비될 때까지 막아 둔다 (StaffCheckButton 과 같다)
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return (
    <div className="c-demo-next">
      <button
        type="button" className="btn ghost" disabled={busy || !ready}
        onClick={async () => {
          setBusy(true);
          setErr("");
          try {
            await api("/api/insurer/advance", "POST", { receiptNo });
            router.refresh();
          } catch (e) {
            setErr((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "넘기는 중…" : `다음 단계로(시연) — ‘${next}’`}
      </button>
      <p className="muted">시연을 위해 기다리는 시간을 건너뛰는 단추예요. 실제 시간이 아니에요(실제 지급은 접수 후 영업일 기준).</p>
      {err && <p className="notice bad" role="alert">{err}</p>}
    </div>
  );
}
