"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import type { DocDetail, UnlistedVisit, UploadResult } from "@/lib/claims";
import { api } from "@/components/client";
import { koDate, won } from "@/lib/format";
import { DOC_LABEL, type DocType } from "@/lib/types";
import { DemoFrame, LevelPicker, demoPhotoJob, type Level } from "./DemoBox";
import { DocCard } from "./DocCard";
import { Reading, ResultNote, Uploader, useDocJob } from "./Uploader";
import { KIND_LABEL, periodText } from "./text";

/** 시연에서 올려 볼 서류의 순서: 영수증 먼저 (영수증이 있어야 새 건이 생긴다) */
const ORDER: readonly DocType[] = ["receipt", "simple_receipt", "pharmacy_receipt", "detail", "prescription", "visit_cert", "admission_cert"];
const RECEIPTS: readonly DocType[] = ["receipt", "simple_receipt", "pharmacy_receipt"];

/**
 * 목록에 없는 진료의 서류 올리기.
 * 읽기에 성공해 건에 붙으면(새 건이 생기거나 있던 건을 찾으면) 그 건의 상세로 옮겨 가 읽은 값과 더 필요한 서류를 이어서 보게 한다.
 * 쓸 수 없는 서류면 이 화면에 남아 사유와 '이렇게 하세요'를 보여 준다.
 * 읽기는 됐지만 병원 이름·진료일을 확인해야 해서 아직 어느 진료에도 붙지 못한 서류(loose)는 이 화면에 '확인을 기다리는 서류'로
 * 남는다 — 여기서 값을 확인해 확정하면 진료 건이 생기거나 있던 건에 붙고, 그 건 화면으로 옮겨 간다 (v3 5차 검토 D5-1.
 * 전에는 '아래 서류에서 확정을 눌러 주세요'라고만 하고 그 서류를 어디에서도 볼 수 없었다).
 */
export function UploadFlow({ canDraft, lockedWhy, unlisted, loose = [], subjectName = "", demo = true }: {
  canDraft: boolean;
  lockedWhy: string | null;
  /** [시연 도우미] 찾기에 나오지 않은 가상 진료 (현금 + 연결 안 된 병원) */
  unlisted: UnlistedVisit[];
  /** 아직 어느 진료에도 붙지 못한 '확인 필요' 서류 (본체 looseDocs — 서버 화면이 넘겨준다) */
  loose?: DocDetail[];
  subjectName?: string;
  /** 시연 도우미 상자를 보일지 (DEMO_CONSOLES=off 면 서버 화면이 false 로 넘긴다 — 그 API 도 404) */
  demo?: boolean;
}) {
  const router = useRouter();
  const [moving, setMoving] = useState(false);
  const [level, setLevel] = useState<Level>(1);
  // 확인·지우기의 결과도 올린 결과와 같은 자리에 알린다
  const [changed, setChanged] = useState<UploadResult | null>(null);
  const onDone = useCallback((r: UploadResult) => {
    if (r.case && r.doc.status !== "rejected") {
      setMoving(true);
      router.push(`/gaps/${r.case.id}?up=${r.createdCase ? "new" : "added"}#docs`);
    } else router.refresh();
  }, [router]);
  const { busy, ticket, result, err, cooldown, run, clear } = useDocJob(onDone);
  const off = !canDraft || !!busy || moving || cooldown > 0;
  const start: typeof run = (label, job) => { setChanged(null); return run(label, job); };
  // 확인을 기다리는 서류를 확정했거나 지웠다: 건에 붙었으면 올렸을 때와 같이 그 건으로 옮겨 가고, 아니면 이 화면에 결과를 알린다
  const onChanged = (r: UploadResult | null) => {
    clear();
    setChanged(r);
    if (r) onDone(r);
    else router.refresh();
  };
  const shown = changed ?? result;

  return (
    <>
      <Uploader caseId={null} disabled={off} disabledWhy={canDraft ? null : lockedWhy} run={start} cooldown={cooldown} />
      {busy && <Reading label={busy} ticket={ticket} />}
      {err && <p className="error" role="alert">{err}</p>}
      {moving && shown?.case && (
        <div className="result ok" role="status">
          <p className="result-h"><span aria-hidden>✓</span> {changed ? "서류를 확인했어요" : "서류를 읽었어요"}</p>
          <p>{shown.createdCase ? "새 진료를 찾았어요. " : ""}{shown.case.hospitalName} 진료 화면으로 가고 있어요…</p>
        </div>
      )}
      {shown && !busy && !moving && <ResultNote result={shown} caseLink thumb reviewAt="loose-below" onClose={() => { clear(); setChanged(null); }} />}

      {loose.length > 0 && !moving && (
        <div id="loose" className="review-first" aria-labelledby="loose-h">
          <h3 id="loose-h">⚠ 확인을 기다리는 서류 {loose.length}장</h3>
          <p className="muted">
            읽기는 했지만 아직 어느 진료에도 붙지 못한 서류예요. {canDraft
              ? "병원 이름·진료일처럼 표시된 값을 서류와 맞춰 보고 ‘확정’을 누르면 진료 건으로 정리해 드려요. 잘못 올린 서류는 지울 수 있어요."
              : "병원 이름·진료일처럼 표시된 값을 확인해야 진료 건으로 정리돼요."}
          </p>
          <ul className="list">
            {loose.map((d) => (
              <li key={d.id}>
                <DocCard doc={d} subjectName={subjectName} canEdit={canDraft} lockedWhy={lockedWhy} onChanged={onChanged} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {canDraft && demo && (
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
                          onClick={() => start(`${DOC_LABEL[t]} — 종이 사진을 읽고 있어요`, demoPhotoJob({ visitId: v.visitId }, t, level))}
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
              onClick={() => start("카드 전표 — 종이 사진을 읽고 있어요", () => api<UploadResult>("/api/demo/wrong-doc", "POST", { kind: "card_slip" }))}
            >
              💳 카드 전표 올려 보기(시연)
            </button>
            <button
              type="button" className="btn ghost" disabled={off}
              onClick={() => start("다른 사람의 영수증 — 읽고 있어요", () => api<UploadResult>("/api/demo/wrong-doc", "POST", { kind: "other_person" }))}
            >
              👤 다른 사람의 영수증 올려 보기(시연)
            </button>
          </div>
        </DemoFrame>
      )}
    </>
  );
}
