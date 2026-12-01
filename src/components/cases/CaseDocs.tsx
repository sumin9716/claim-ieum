"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DocDetail, UploadResult } from "@/lib/claims";
import { DocCard, type PaidReasonOption } from "./DocCard";
import { CaseDemo, type DemoType } from "./DemoBox";
import { Reading, ResultNote, Uploader, useDocJob, type DocJob } from "./Uploader";

/**
 * 건 상세의 서류 구역: 올리기 → 판독 진행 → 결과, 서류마다 읽은 값과 확인, 시연 도우미.
 * 서류 목록은 서버가 그려 준 것(docs)을 쓰고, 올리거나 고친 뒤에는 화면을 새로 그린다.
 */
export function CaseDocs({ caseId, subjectName, docs, canDraft, lockedWhy, demo, upload = true, paidReasons = [], confirmable = [], showNext = false }: {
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
  /** 영수증 금액이 찾을 때의 낸 돈과 다를 때 고를 까닭 (본체의 PAID_MISMATCH_REASONS — 서버 화면이 넘겨준다) */
  paidReasons?: readonly PaidReasonOption[];
  /**
   * 건은 고칠 수 없어도(보낸 청구) 읽은 값을 확인할 수 있는 서류 — 보험사가 확인을 기다리는 실손24 서류 (R3-2).
   * 서버 화면이 본체(claimView.waitingForReview.confirmDocs)를 보고 넘겨준다
   */
  confirmable?: readonly string[];
  /** 판독 결과 상자 안에 다음 단추를 둘지 (청구 대상인 건 화면 — 6차 A03 S5) */
  showNext?: boolean;
}) {
  const router = useRouter();
  const refresh = useCallback(() => router.refresh(), [router]);
  const { busy, ticket, result, err, cooldown, run, clear } = useDocJob(refresh);
  // 확인·지우기의 결과도 같은 자리에 알린다
  const [changed, setChanged] = useState<UploadResult | null>(null);
  const shown = changed ?? result;

  const live = docs.filter((d) => d.status !== "rejected");
  const rejected = docs.filter((d) => d.status === "rejected");
  // 읽은 값을 확인해야 하는 서류는 올리기 단추와 시연 도우미보다 앞에 둔다 — '읽은 값 확인하러 가기'(#review)가
  // 필요한 서류 목록이 아니라 확인할 서류에 바로 닿게 (v3 검토 ux-3)
  // 고친 금액 때문에 보험사 담당자에게 넘긴 영수증(held)은 본인이 더 확인할 것이 없다 — '확인할 서류'로 세지 않는다 (R3-1)
  const toCheck = live.filter((d) => d.status === "review" && d.readState === "done" && !d.held);
  const others = live.filter((d) => !toCheck.includes(d));
  const reviewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const go = () => {
      // (6차 A15) 다른 화면에서 '#upload'(서류 올리기)로 들어왔을 때: 머리말 높이(가족 띠가 붙으면 더 높다)를 ChromeSize 가 다시 잰 뒤
      // 한 번 더 맞춰 '사진 찍기'가 머리말 밑에 숨지 않게 한다 — 화면을 옮기는 순간의 이동은 앞 화면의 머리말 높이로 계산됐다
      if (window.location.hash === "#upload") {
        requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById("upload")?.scrollIntoView({ block: "start" })));
        return;
      }
      if (window.location.hash !== "#review") return;
      const el = reviewRef.current ?? document.getElementById("docs");
      el?.scrollIntoView({ block: "start" });
      el?.focus({ preventScroll: true });
    };
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, []);
  const start = (label: string, job: DocJob) => { setChanged(null); run(label, job); };
  const onChanged = (r: UploadResult | null) => { clear(); setChanged(r); router.refresh(); };

  const card = (d: DocDetail) => (
    <li key={d.id}>
      <DocCard doc={d} subjectName={subjectName} canEdit={canDraft || confirmable.includes(d.id)} lockedWhy={lockedWhy} onChanged={onChanged} paidReasons={paidReasons} />
    </li>
  );

  return (
    <>
      {toCheck.length > 0 && (
        <div id="review" ref={reviewRef} tabIndex={-1} className="review-first" aria-labelledby="review-h">
          <h3 id="review-h">⚠ 읽은 값을 확인할 서류 {toCheck.length}장</h3>
          <ul className="list">{toCheck.map(card)}</ul>
        </div>
      )}
      {upload && <Uploader caseId={caseId} disabled={!canDraft || !!busy} disabledWhy={canDraft ? null : lockedWhy} run={start} cooldown={cooldown} />}
      {busy && <Reading label={busy} ticket={ticket} />}
      {err && <p className="error" role="alert">{err}</p>}
      {/* 확인할 서류는 이 알림 위('읽은 값을 확인할 서류')에 있다 — '아래 서류에서'라고 하지 않는다 (D5-1) */}
      {shown && !busy && <ResultNote result={shown} subjectName={subjectName} reviewAt="above" next={showNext && canDraft} onChanged={onChanged} onClose={() => { clear(); setChanged(null); }} />}

      {demo && canDraft && <CaseDemo caseId={caseId} hasApp={demo.hasApp} types={demo.types} busy={!!busy || cooldown > 0} run={start} />}

      {others.length > 0 && (
        <>
          <h3>{toCheck.length ? "그 밖의 서류" : others.every((d) => d.source === "s24") ? "병원이 보낸 서류" : "올린 서류"} {others.length}장</h3>
          <ul className="list">{others.map(card)}</ul>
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
