"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import type { DocDetail, UploadResult } from "@/lib/claims";
import { DocCard } from "./DocCard";
import { CaseDemo, type DemoType } from "./DemoBox";
import { Reading, ResultNote, Uploader, useDocJob } from "./Uploader";

/**
 * 건 상세의 서류 구역: 올리기 → 판독 진행 → 결과, 서류마다 읽은 값과 확인, 시연 도우미.
 * 서류 목록은 서버가 그려 준 것(docs)을 쓰고, 올리거나 고친 뒤에는 화면을 새로 그린다.
 */
export function CaseDocs({ caseId, subjectName, docs, canDraft, lockedWhy, demo, upload = true }: {
  caseId: string;
  subjectName: string;
  docs: DocDetail[];
  /** 서류를 올리고 고칠 수 있는가 (권한 + 건의 단계) */
  canDraft: boolean;
  lockedWhy: string | null;
  /** 시연 도우미에 보여 줄 서류 종류 (없으면 상자를 그리지 않는다) */
  demo: { hasApp: boolean; types: DemoType[] } | null;
  /** 올리기 단추를 보여 줄지 (청구 대상이 아닌 건·이미 보낸 건은 올린 서류만 보여 준다) */
  upload?: boolean;
}) {
  const router = useRouter();
  const refresh = useCallback(() => router.refresh(), [router]);
  const { busy, result, err, run, clear } = useDocJob(refresh);
  // 확인·지우기의 결과도 같은 자리에 알린다
  const [changed, setChanged] = useState<UploadResult | null>(null);
  const shown = changed ?? result;

  const live = docs.filter((d) => d.status !== "rejected");
  const rejected = docs.filter((d) => d.status === "rejected");
  const start = (label: string, job: () => Promise<UploadResult>) => { setChanged(null); run(label, job); };
  const onChanged = (r: UploadResult | null) => { clear(); setChanged(r); router.refresh(); };

  return (
    <>
      {upload && <Uploader caseId={caseId} disabled={!canDraft || !!busy} disabledWhy={canDraft ? null : lockedWhy} run={start} />}
      {busy && <Reading label={busy} />}
      {err && <p className="error" role="alert">{err}</p>}
      {shown && !busy && <ResultNote result={shown} onClose={() => { clear(); setChanged(null); }} />}

      {demo && canDraft && <CaseDemo caseId={caseId} hasApp={demo.hasApp} types={demo.types} busy={!!busy} run={start} />}

      {live.length > 0 && (
        <>
          <h3>{live.every((d) => d.source === "s24") ? "병원이 보낸 서류" : "올린 서류"} {live.length}장</h3>
          <ul className="list">
            {live.map((d) => (
              <li key={d.id}>
                <DocCard doc={d} subjectName={subjectName} canEdit={canDraft} lockedWhy={lockedWhy} onChanged={onChanged} />
              </li>
            ))}
          </ul>
        </>
      )}
      {rejected.length > 0 && (
        <details className="rejected">
          <summary>쓸 수 없었던 서류 {rejected.length}장 — 까닭 보기</summary>
          <ul className="list">
            {rejected.map((d) => (
              <li key={d.id}>
                <DocCard doc={d} subjectName={subjectName} canEdit={false} lockedWhy={null} onChanged={onChanged} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
