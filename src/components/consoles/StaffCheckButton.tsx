"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/components/client";

/**
 * 우체국보험(가상) 접수 화면의 '담당자 확인 완료(모의)' 단추.
 * 받은 서류를 읽지 못한 청구를, 담당자가 원본 기록으로 확인했다고 치고 지급한다(시연용 — 실제 담당자 확인을 흉내 낸 것).
 */
export function StaffCheckButton({ receiptNo }: { receiptNo: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <div>
      <button
        type="button" className="btn" disabled={busy}
        onClick={async () => {
          setBusy(true);
          setErr("");
          try {
            await api("/api/insurer/staff-check", "POST", { receiptNo });
            router.refresh();
          } catch (e) {
            setErr((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "확인하는 중…" : "담당자 확인 완료(모의)"}
      </button>
      {err && <p className="notice bad" role="alert">{err}</p>}
    </div>
  );
}
