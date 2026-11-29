"use client";

import { useState, type ReactNode } from "react";
import type { UploadResult } from "@/lib/claims";
import { api } from "@/components/client";
import type { DocType } from "@/lib/types";

/** job 은 판독 대기표(ticket)를 받는다 — 요청에 함께 보내면 진행('차례를 기다려요')을 물을 수 있다 (Uploader 의 DocJob) */
export type Run = (label: string, job: (ticket: string) => Promise<UploadResult>) => void;

/**
 * 시연 단추의 올리기 요청. 실제 사진 올리기(/api/docs)처럼 판독 대기표를 본문에 넣는다 — 전에는 표가 없어
 * 앞 사진을 기다리는 동안 '차례를 기다려요'가 나오지 않았다 (v3 3차 검토 R3-4)
 */
export const demoPhotoJob = (target: { caseId: string } | { visitId: string }, docType: DocType, level: Level) =>
  (ticket: string) => api<UploadResult>("/api/demo/photo", "POST", { ...target, docType, level, ticket });
export const hospitalAppJob = (caseId: string, docType: DocType) =>
  (ticket: string) => api<UploadResult>("/api/demo/hospital-app", "POST", { caseId, docType, ticket });

const LEVELS = [
  { v: 0, label: "깨끗함", hint: "스캔한 것처럼 반듯해요" },
  { v: 1, label: "잘 찍음", hint: "조금 기울었어요" },
  { v: 2, label: "보통", hint: "기울고 그림자가 졌어요" },
  { v: 3, label: "어둡고 흐림", hint: "급히 찍어 읽기 어려워요" },
] as const;
export type Level = 0 | 1 | 2 | 3;

/** 점선 테두리의 '시연 도우미' 상자 — 실제 서비스 기능과 섞이지 않게 따로 둔다 */
export function DemoFrame({ children, intro }: { children: ReactNode; intro: string }) {
  return (
    <section className="demo-box" aria-label="시연 도우미 (실제 서비스에는 없는 기능)">
      <p className="demo-h"><span className="demo-tag">시연 도우미</span> 실제 서비스에는 없는 단추예요</p>
      <p className="muted">{intro}</p>
      {children}
    </section>
  );
}

/** 종이 사진의 상태 고르기 */
export function LevelPicker({ level, onChange, name }: { level: Level; onChange: (l: Level) => void; name: string }) {
  return (
    <fieldset className="levels">
      <legend>찍은 사진의 상태</legend>
      {/* fieldset 에는 격자 배치가 고르게 먹지 않아 안쪽 상자에 건다 */}
      <div className="level-grid">
        {LEVELS.map((l) => (
          <label key={l.v} className={`level${level === l.v ? " on" : ""}`}>
            <input type="radio" name={name} checked={level === l.v} onChange={() => onChange(l.v)} />
            <span><strong>{l.label}</strong><br /><small className="muted">{l.hint}</small></span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export interface DemoType {
  type: DocType; label: string; needed: boolean; have: boolean;
  /** 꼭 이 서류가 아니어도 되는 경우의 덧말 (예: 처방전이 없을 때 대신 내는 통원확인서) */
  alt?: string | null;
}

/** 건 상세의 시연 도우미: 병원 앱에서 받기(앱이 있는 병원) · 종이 사진 흉내 */
export function CaseDemo({ caseId, hasApp, types, busy, run }: {
  caseId: string; hasApp: boolean; types: DemoType[]; busy: boolean; run: Run;
}) {
  const [level, setLevel] = useState<Level>(1);
  return (
    <DemoFrame intro="병원에 다녀와 서류를 받은 것처럼, 이 진료의 가상 서류를 만들어 올려요. 올라간 뒤의 판독·확인은 실제 기능 그대로예요.">
      <LevelPicker level={level} onChange={setLevel} name={`level-${caseId}`} />
      <ul className="demo-docs">
        {types.map((t) => (
          <li key={t.type}>
            <p>
              <strong>{t.label}</strong>{" "}
              {t.have ? <span className="tag">✓ 올림</span> : t.needed ? <span className="tag red">필요</span> : <span className="muted">({t.alt ?? "없어도 돼요"})</span>}
            </p>
            <div className="demo-btns">
              <button
                type="button" className="btn ghost small" disabled={busy}
                onClick={() => run(`${t.label} — 종이 사진을 읽고 있어요`, demoPhotoJob({ caseId }, t.type, level))}
              >
                📷 종이 사진 흉내(시연)<span className="sr"> — {t.label}</span>
              </button>
              {hasApp && (
                <button
                  type="button" className="btn ghost small" disabled={busy}
                  onClick={() => run(`${t.label} — 병원 앱에서 받은 서류를 읽고 있어요`, hospitalAppJob(caseId, t.type))}
                >
                  📱 병원 앱에서 받기(시연)<span className="sr"> — {t.label}</span>
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {!hasApp && <p className="muted">이 병원은 환자용 앱이 없어서 종이 서류만 받을 수 있어요.</p>}
    </DemoFrame>
  );
}
