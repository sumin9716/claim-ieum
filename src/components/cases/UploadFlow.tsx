"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import type { UnlistedVisit, UploadResult } from "@/lib/claims";
import { api } from "@/components/client";
import { koDate, won } from "@/lib/format";
import { DOC_LABEL, type DocType } from "@/lib/types";
import { DemoFrame, LevelPicker, type Level } from "./DemoBox";
import { Reading, ResultNote, Uploader, useDocJob } from "./Uploader";
import { KIND_LABEL, periodText } from "./text";

/** 시연에서 올려 볼 서류의 순서: 영수증 먼저 (영수증이 있어야 새 건이 생긴다) */
const ORDER: readonly DocType[] = ["receipt", "simple_receipt", "pharmacy_receipt", "detail", "prescription", "visit_cert", "admission_cert"];
const RECEIPTS: readonly DocType[] = ["receipt", "simple_receipt", "pharmacy_receipt"];

/**
 * 목록에 없는 진료의 서류 올리기.
 * 읽기에 성공해 건에 붙으면(새 건이 생기거나 있던 건을 찾으면) 그 건의 상세로 옮겨 가 읽은 값과 더 필요한 서류를 이어서 보게 한다.
 * 쓸 수 없는 서류면 이 화면에 남아 사유와 '이렇게 하세요'를 보여 준다.
 */
export function UploadFlow({ canDraft, lockedWhy, unlisted }: {
  canDraft: boolean;
  lockedWhy: string | null;
  /** [시연 도우미] 찾기에 나오지 않은 가상 진료 (현금 + 연결 안 된 병원) */
  unlisted: UnlistedVisit[];
}) {
  const router = useRouter();
  const [moving, setMoving] = useState(false);
  const [level, setLevel] = useState<Level>(1);
  const onDone = useCallback((r: UploadResult) => {
    if (r.case && r.doc.status !== "rejected") {
      setMoving(true);
      router.push(`/gaps/${r.case.id}?up=${r.createdCase ? "new" : "added"}#docs`);
    } else router.refresh();
  }, [router]);
  const { busy, ticket, result, err, run, clear } = useDocJob(onDone);
  const off = !canDraft || !!busy || moving;

  return (
    <>
      <Uploader caseId={null} disabled={off} disabledWhy={canDraft ? null : lockedWhy} run={run} />
      {busy && <Reading label={busy} ticket={ticket} />}
      {err && <p className="error" role="alert">{err}</p>}
      {moving && result?.case && (
        <div className="result ok" role="status">
          <p className="result-h"><span aria-hidden>✓</span> 서류를 읽었어요</p>
          <p>{result.createdCase ? "새 진료를 찾았어요. " : ""}{result.case.hospitalName} 진료 화면으로 가고 있어요…</p>
        </div>
      )}
      {result && !busy && !moving && <ResultNote result={result} caseLink thumb onClose={clear} />}

      {canDraft && (
        <DemoFrame intro="서랍 속에 넣어 둔 종이 영수증을 찍어 올리는 것처럼, 찾기에 나오지 않은 가상 진료의 서류를 만들어 올려요. 올라간 뒤의 판독·확인은 실제 기능 그대로예요.">
          <h3>현금으로 냈고 연결 안 된 병원의 진료</h3>
          {unlisted.length === 0 && <p className="muted">지금은 찾기에 나오지 않은 가상 진료가 없어요. (이미 올렸거나, 이 인물에게는 그런 진료가 없어요.)</p>}
          {unlisted.length > 0 && (
            <>
              <LevelPicker level={level} onChange={setLevel} name="level-unlisted" />
              <ul className="demo-docs">
                {unlisted.map((v) => (
                  <li key={v.visitId}>
                    <p>
                      <strong>{v.hospitalName}</strong>
                      <br /><span className="muted">{periodText(v.date, v.endDate, koDate)} · {KIND_LABEL[v.kind]} · 현금으로 낸 돈 {won(v.paid)}</span>
                    </p>
                    <div className="demo-btns">
                      {ORDER.filter((t) => v.docTypes.includes(t)).map((t) => (
                        <button
                          key={t} type="button" className="btn ghost small" disabled={off}
                          onClick={() => run(`${DOC_LABEL[t]} — 종이 사진을 읽고 있어요`, () => api<UploadResult>("/api/demo/photo", "POST", { visitId: v.visitId, docType: t, level }))}
                        >
                          📷 {DOC_LABEL[t]} 사진 흉내(시연)
                        </button>
                      ))}
                    </div>
                    {v.docTypes.some((t) => RECEIPTS.includes(t)) && <p className="muted">영수증을 먼저 올리면 새 진료가 생겨요. 다른 서류는 그 진료 화면에서 이어서 올릴 수 있어요.</p>}
                  </li>
                ))}
              </ul>
            </>
          )}

          <h3>쓸 수 없는 서류를 올리면 어떻게 되나요?</h3>
          <p className="muted">잘못 올린 서류를 어떻게 걸러 내는지 볼 수 있어요. 같은 서류를 두 번 올리는 것은 진료 화면의 시연 단추를 한 번 더 누르면 돼요.</p>
          <div className="demo-pick">
            <button
              type="button" className="btn ghost" disabled={off}
              onClick={() => run("카드 전표 — 종이 사진을 읽고 있어요", () => api<UploadResult>("/api/demo/wrong-doc", "POST", { kind: "card_slip" }))}
            >
              💳 카드 전표 올려 보기(시연)
            </button>
            <button
              type="button" className="btn ghost" disabled={off}
              onClick={() => run("다른 사람의 영수증 — 읽고 있어요", () => api<UploadResult>("/api/demo/wrong-doc", "POST", { kind: "other_person" }))}
            >
              👤 다른 사람의 영수증 올려 보기(시연)
            </button>
          </div>
        </DemoFrame>
      )}
    </>
  );
}
