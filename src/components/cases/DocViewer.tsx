"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { DocDetail } from "@/lib/claims";
import { koDate, won } from "@/lib/format";
import type { FieldKey } from "@/lib/types";
import { DATE_FIELDS, FIELD_ORDER, FIELD_SHORT, MONEY_FIELDS } from "./text";

/** 읽은 값을 보여 주는 글 */
export function fieldValueText(key: FieldKey, value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "읽지 못했어요";
  if (MONEY_FIELDS.includes(key) && typeof value === "number") return won(value);
  if (DATE_FIELDS.includes(key) && typeof value === "string") return koDate(value);
  return String(value);
}

interface Box { keys: FieldKey[]; left: number; top: number; width: number; height: number }

/**
 * 서류를 크게 보고, AI 가 어디를 읽었는지 네모로 보여 준다.
 * 네모의 좌표는 'AI 가 읽은 그림'(기울기를 바로잡고 종이만 잘라 낸 것) 기준이라, 그 그림을 받아 그 위에 그린다.
 * 그 그림을 받지 못하면 원본만 보여 주고 네모는 그리지 않는다(틀린 자리에 그리느니 그리지 않는다).
 */
export function DocViewer({ doc, focus, onFocus, onClose }: {
  doc: DocDetail;
  /** 강조할 항목 */
  focus: FieldKey | null;
  onFocus: (k: FieldKey | null) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<"read" | "orig">(doc.parsed ? "read" : "orig");
  const [zoom, setZoom] = useState(focus ? 2 : 1);
  const [loaded, setLoaded] = useState(false);
  const [noBoxes, setNoBoxes] = useState(false);
  const p = doc.parsed;

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);

  // 같은 칸을 가리키는 항목(예: 진료 시작일·끝난 날)은 네모 하나로 합친다
  const boxes = useMemo<Box[]>(() => {
    if (!p || !p.width || !p.height) return [];
    const out: Box[] = [];
    for (const key of FIELD_ORDER) {
      const b = p.fields[key]?.bbox;
      if (!b) continue;
      // 글자보다 조금 넉넉하게 그려, 작게 볼 때도 네모가 눈에 띄게 한다
      const padX = p.width * 0.006, padY = p.height * 0.004;
      const left = Math.max(0, b.x0 - padX) / p.width * 100, top = Math.max(0, b.y0 - padY) / p.height * 100;
      const width = Math.min(p.width, b.x1 + padX) / p.width * 100 - left, height = Math.min(p.height, b.y1 + padY) / p.height * 100 - top;
      const same = out.find((o) => Math.abs(o.left - left) < 0.2 && Math.abs(o.top - top) < 0.2 && Math.abs(o.width - width) < 0.2);
      if (same) same.keys.push(key);
      else out.push({ keys: [key], left, top, width, height });
    }
    return out;
  }, [p]);

  const showBoxes = mode === "read" && !noBoxes && loaded;
  const selRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (showBoxes && focus) selRef.current?.scrollIntoView({ block: "center", inline: "center", behavior: "auto" });
  }, [focus, showBoxes, zoom]);

  const listed = p ? FIELD_ORDER.filter((k) => p.fields[k]) : [];
  const src = mode === "read" ? `/api/docs/${doc.id}/image?view=read` : `/api/docs/${doc.id}/image`;

  return (
    <dialog ref={dialog} className="viewer" aria-label={`${doc.label} 크게 보기`} onClose={onClose}>
      <div className="viewer-bar">
        <strong>{doc.label}</strong>
        <button type="button" className="btn primary small" onClick={() => dialog.current?.close()} autoFocus>닫기</button>
      </div>
      <div className="viewer-tools">
        <button type="button" className="btn ghost small" onClick={() => setZoom((z) => (z >= 3 ? 1 : z + 1))} aria-label={`크기 바꾸기 (지금 ${zoom}배)`}>
          <span aria-hidden>🔍</span> {zoom}배
        </button>
        {p && (
          <button
            type="button" className="btn ghost small" aria-pressed={mode === "orig"}
            onClick={() => { setLoaded(false); setMode((m) => (m === "read" ? "orig" : "read")); }}
          >
            {mode === "read" ? "올린 원본 보기" : "AI가 읽은 그림 보기"}
          </button>
        )}
      </div>
      <p className="muted viewer-tip">
        {mode === "orig"
          ? "올린 그대로의 사진이에요."
          : noBoxes
            ? "이 서류는 읽은 위치를 표시할 수 없어 원본만 보여 드려요."
            : "AI가 기울기를 바로잡고 종이만 잘라 읽은 그림이에요. 네모가 읽은 자리예요. 아래에서 값을 누르면 그 자리를 찾아 줘요."}
      </p>
      <div className="viewer-scroll" tabIndex={0} aria-label="서류 그림 (움직여서 볼 수 있어요)">
        <div className="viewer-canvas" style={{ width: `${zoom * 100}%` }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={src}
            src={src}
            alt={`${doc.label} 그림`}
            onLoad={() => setLoaded(true)}
            onError={() => { if (mode === "read") { setNoBoxes(true); setMode("orig"); } }}
          />
          {showBoxes && boxes.map((b) => {
            const on = !!focus && b.keys.includes(focus);
            const f = p!.fields[b.keys[0]]!;
            return (
              <button
                key={b.keys.join("+")}
                ref={on ? selRef : undefined}
                type="button"
                className={`box${on ? " on" : ""}`}
                style={{ left: `${b.left}%`, top: `${b.top}%`, width: `${b.width}%`, height: `${b.height}%` }}
                aria-label={`${b.keys.map((k) => FIELD_SHORT[k]).join("·")}: ${fieldValueText(b.keys[0], f.value)}`}
                aria-pressed={on}
                onClick={() => onFocus(on ? null : b.keys[0])}
              >
                {on && <span className="box-tag">{b.keys.map((k) => FIELD_SHORT[k]).join("·")}</span>}
              </button>
            );
          })}
        </div>
      </div>
      {listed.length > 0 && (
        <div className="viewer-fields" role="group" aria-label="읽은 값 — 누르면 그림에서 자리를 찾아요">
          {listed.map((k) => {
            const f = p!.fields[k]!;
            const has = !!f.bbox && mode === "read" && !noBoxes;
            return (
              <button
                key={k} type="button" className="chip field-chip" aria-pressed={focus === k} disabled={!has}
                onClick={() => { if (zoom === 1) setZoom(2); onFocus(focus === k ? null : k); }}
              >
                <small>{FIELD_SHORT[k]}</small> {fieldValueText(k, f.value)}
              </button>
            );
          })}
        </div>
      )}
    </dialog>
  );
}
