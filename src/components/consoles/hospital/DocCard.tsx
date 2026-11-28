"use client";

import { useState } from "react";

const LEVELS = [
  { level: 0, label: "원본", hint: "병원 전산이 내준 그대로의 이미지" },
  { level: 1, label: "사진 1", hint: "잘 찍은 사진: 조금 기울고 한쪽이 약간 어둡다" },
  { level: 2, label: "사진 2", hint: "흔한 사진: 그림자·흐림·노이즈가 있다" },
  { level: 3, label: "사진 3", hint: "어두운 곳에서 급히 찍은 사진: 많이 기울고 흐리다" },
] as const;

/**
 * 서류 한 장의 발급 카드: 작은 미리보기, 크게 보기(새 탭), 내려받기,
 * 그리고 '종이 사진처럼 보기' — 종이로 받아 휴대전화로 찍었을 때의 모습을 단계별로 흉내 낸다(시연용).
 * 그림은 서버가 요청받을 때 그리므로(API) 여기서는 주소만 바꾼다.
 */
export function DocCard({ visitId, docType, label, note, tag, tagClass }: {
  visitId: string; docType: string; label: string; note: string; tag: string; tagClass: string;
}) {
  const [level, setLevel] = useState(0);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const base = `/api/hospital/docs/${encodeURIComponent(visitId)}/${docType}`;
  const query = (extra: Record<string, string | number>) => {
    const p = new URLSearchParams();
    if (level) p.set("photo", String(level));
    for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
    const s = p.toString();
    return s ? `${base}?${s}` : base;
  };

  return (
    <article className="c-doc">
      <div className="c-tags">
        <h3>{label}</h3>
        <span className={tagClass}>{tag}</span>
      </div>
      <a className="c-thumb" href={query({})} target="_blank" rel="noreferrer" aria-label={`${label} 크게 보기 (새 탭)`}>
        {/* 서류는 요청할 때마다 그리는 이미지라 next/image 최적화 대상이 아니다 */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          key={level} src={query({ w: 520 })} alt={`${label} 미리보기${level ? ` (사진 흉내 ${level}단계)` : ""}`} loading="lazy"
          onLoad={() => setState("idle")} onError={() => setState("error")}
        />
        {state === "loading" && <span className="veil" role="status">그리는 중…</span>}
        {state === "error" && <span className="veil error" role="alert">이미지를 만들지 못했습니다. 새로 고쳐 다시 해 보세요.</span>}
      </a>
      <p className="muted" style={{ margin: 0 }}>{note}</p>
      <div className="links">
        <a className="btn secondary small" href={query({})} target="_blank" rel="noreferrer">크게 보기</a>
        <a className="btn ghost small" href={query({ download: 1 })}>내려받기</a>
      </div>
      <div>
        <div className="muted" id={`photo-${docType}`}>종이 사진처럼 보기 <span className="tag gray">시연용</span></div>
        <div className="c-seg fill" role="group" aria-labelledby={`photo-${docType}`} style={{ marginTop: 4 }}>
          {LEVELS.map((l) => (
            <button
              key={l.level} type="button" aria-pressed={level === l.level} title={l.hint}
              onClick={() => {
                if (l.level === level) return;
                setState("loading");
                setLevel(l.level);
              }}
            >
              {l.label}
            </button>
          ))}
        </div>
        <p className="muted" style={{ margin: "4px 0 0" }}>{LEVELS[level].hint}</p>
      </div>
    </article>
  );
}
