"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { api } from "@/components/client";

/**
 * 알림 한 줄. 누르면 그 알림만 읽음으로 하고(전에는 '모두 읽음'만 있었다) 관련 화면으로 간다.
 * 가족이 다른 분의 화면에 들어가 있는 동안에는 내 알림의 '/claims' 같은 주소가 그분의 청구 내역으로 열렸다 —
 * 그런 알림은 먼저 내 화면으로 돌아간 뒤 연다 (leaveActing).
 */
export function AlertLink({ id, href, read, leaveActing, className, children }: {
  id: number; href: string; read: boolean; leaveActing: boolean; className: string; children: ReactNode;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Link
      href={href}
      className={className}
      aria-busy={busy || undefined}
      onClick={async (e) => {
        // 새 탭으로 열기(가운데 단추·Ctrl)는 브라우저에 맡긴다
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        try {
          if (!read) await api("/api/notifications", "POST", { id });
          if (leaveActing) await api("/api/acting", "POST", { seniorId: null });
        } catch {
          // 읽음 표시가 실패해도 화면은 연다 (다음에 다시 읽음으로 할 수 있다)
        }
        router.push(href);
        router.refresh();
      }}
    >
      {children}
    </Link>
  );
}
