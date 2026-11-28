"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/components/client";
import type { LinkStatus } from "@/lib/types";
import { LINK_LABEL, LINK_ORDER } from "../labels";

/**
 * 실손24 연계 설정 (시연용 스위치). 연계 상태와 병원 전산의 응답 여부를 바꾸면
 * 청구이음에서 이 병원 진료의 길(전산 전송 / 종이 서류)이 곧바로 달라진다.
 */
export function LinkPanel({ hospitalId, status, linkedSince, online, today }: {
  hospitalId: string; status: LinkStatus; linkedSince: string | null; online: boolean; today: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [since, setSince] = useState(linkedSince ?? "");
  // 서버에서 연계일이 바뀌면(연계를 끊으면 사라지고, 다시 이으면 되살아난다) 입력 칸도 따라간다
  useEffect(() => setSince(linkedSince ?? ""), [linkedSince]);

  const send = async (path: string, data: unknown) => {
    setBusy(true);
    setErr("");
    try {
      await api(path, "POST", data);
      router.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <h3>연계 상태 바꾸기 <span className="tag gray">시연용 스위치</span></h3>
      <div className="c-seg" role="group" aria-label="실손24 연계 상태">
        {LINK_ORDER.map((s) => (
          <button
            key={s} type="button" aria-pressed={status === s} disabled={busy}
            onClick={() => {
              if (s !== status) void send("/api/hospital/link", { hospitalId, status: s, linkedSince: s === "linked" && since ? since : undefined });
            }}
          >
            {LINK_LABEL[s]}
          </button>
        ))}
      </div>
      <div className="c-form" style={{ marginTop: 10 }}>
        <label>연계일
          <input type="date" value={since} min="2024-01-01" max={today} onChange={(e) => setSince(e.target.value)} disabled={busy} />
        </label>
        {status === "linked" && (
          <div style={{ alignSelf: "end" }}>
            <button
              type="button" className="btn secondary" disabled={busy || !since || since === linkedSince}
              onClick={() => void send("/api/hospital/link", { hospitalId, status: "linked", linkedSince: since })}
            >
              연계일 바꾸기
            </button>
          </div>
        )}
      </div>
      <p className="muted">
        연계 완료로 바꿀 때의 연계일입니다. 비워 두면 예전에 연계했던 날, 처음 연계하는 기관이면 오늘이 됩니다.
        연계일보다 앞선 진료분은 전산으로 청구할 수 없어 종이 서류로 청구해야 합니다.
      </p>

      <h3>병원 전산 응답 <span className="tag gray">시연용 스위치</span></h3>
      <label className="c-switch">
        <input
          type="checkbox" checked={online} disabled={busy}
          onChange={(e) => void send("/api/hospital/online", { hospitalId, online: e.target.checked })}
        />
        <i aria-hidden />
        <span>
          <b>{online ? "지금 응답함" : "운영시간 외 · 점검 중 (응답 안 함)"}</b><br />
          <span className="muted">실손24의 진료내역 조회와 서류 전송은 병원 전산에 그때그때 묻습니다. 끄면 운영시간이 끝난 병원처럼 조회·전송이 되지 않습니다.</span>
        </span>
      </label>
      {busy && <p className="muted" role="status">바꾸는 중…</p>}
      {err && <p className="error" role="alert">{err}</p>}
    </div>
  );
}
