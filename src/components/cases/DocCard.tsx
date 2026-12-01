"use client";

import { useMemo, useState } from "react";
import type { DocDetail, UploadResult } from "@/lib/claims";
import { ApiError, api } from "@/components/client";
import { koDate, won } from "@/lib/format";
import type { FieldKey, VisitKind } from "@/lib/types";
import { DocViewer, fieldValueText } from "./DocViewer";
import {
  DATE_FIELDS, FIELD_LABEL, FIELD_ORDER, KIND_LABEL, MONEY_FIELDS, SOURCE_LABEL, checkText, docTerm, fixJosa, nextStepFor,
} from "./text";

/** 이 확신도보다 낮게 읽힌 값은 사람이 봐야 한다 (계약: OcrField.confidence 60 미만) */
const LOW = 60;
/** 금액이 얽힌 검산 — 이것이 틀리면 금액을 모두 다시 보게 한다 */
const MONEY_CHECKS = ["sum_total", "sum_patient", "rows_sum", "row_split", "columns", "totals_row"];

const STATUS = {
  ok: { icon: "✓", label: "통과", cls: "ok" },
  review: { icon: "⚠", label: "확인 필요", cls: "review" },
  rejected: { icon: "✕", label: "쓸 수 없음", cls: "bad" },
} as const;

/**
 * (R3-1) 본인 확인은 끝났고 보험사 담당자 확인만 남은 영수증 — 고친 금액이 카드 결제액과 달라서. '확인 필요'로 막지 않는다:
 * 청구서에 담아 보낼 수 있고, 보험사가 저절로 지급하지 않을 뿐이다 (가상 우체국보험 규칙이라 '모의')
 */
const HELD = { icon: "🧑‍💼", label: "보험사 담당자가 확인 (모의)", cls: "review" } as const;

const ORIGIN_NOTE: Record<string, string> = {
  repaired: "합계로 바로잡은 값",
  derived: "다른 값에서 계산한 값",
  user: "사람이 확인한 값",
};

/** 영수증 금액이 찾을 때의 낸 돈과 다를 때 고를 까닭 하나 (본체의 PAID_MISMATCH_REASONS 와 같은 모양) */
export type PaidReasonOption = { readonly id: string; readonly label: string };
/** '잘 모르겠어요' — 골라도 통과시키지 않는다 (본체 규칙) */
const UNSURE = "unsure";

function inputValue(key: FieldKey, v: string | number | null | undefined): string {
  return v === null || v === undefined ? "" : String(v);
}

/**
 * (R3-1) 사람이 고치기 전에 서류에서 읽은 금액. 본인부담금·전액본인부담·비급여는 본체가 남긴 parsed.ocrMoney 에서,
 * 나머지 금액 칸은 판독 때의 글자(raw — 고쳐도 본체가 그대로 둔다)에서 숫자를 꺼낸다. 알 수 없는 칸은 빼고 돌려준다.
 */
export function ocrMoneyValues(p: NonNullable<DocDetail["parsed"]>): Partial<Record<FieldKey, number>> {
  const out: Partial<Record<FieldKey, number>> = {};
  const kept = (p as { ocrMoney?: Partial<Record<"coveredSelf" | "fullSelf" | "noncovered", number | null>> }).ocrMoney ?? {};
  for (const k of MONEY_FIELDS) {
    const f = p.fields[k];
    if (!f) continue;
    const fromKept = (kept as Record<string, number | null | undefined>)[k];
    if (typeof fromKept === "number") { out[k] = fromKept; continue; }
    if (f.origin !== "user") { if (typeof f.value === "number") out[k] = f.value; continue; }
    const digits = (f.raw ?? "").replace(/[^\d]/g, "");
    if (digits) out[k] = Number(digits);
  }
  return out;
}

/** (6차 A09) 읽은 칸 하나의 자리만 잘라 크게 보인 사진 (/api/docs/{id}/image?crop=키). 불러오지 못하면 그리지 않는다 */
function CropImage({ docId, field, alt }: { docId: string; field: FieldKey; alt: string }) {
  const [gone, setGone] = useState(false);
  if (gone) return null;
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="fix-crop" src={`/api/docs/${docId}/image?crop=${field}`} alt={alt} loading="lazy" onError={() => setGone(true)} />;
}

/** (6차 A09) "혹시 '○○의원'인가요? [네, 맞아요][아니요, 고칠게요]" — 서류의 번호로 찾은 등록 이름과 견주는 부담을 예/아니요 하나로 */
function RegisteredQuestion({ doc, name, crop, busy = false, onShow, onYes, onNo }: {
  doc: DocDetail; name: string; crop: boolean; busy?: boolean; onShow: () => void; onYes: () => void; onNo: () => void;
}) {
  const h = `${doc.id}-reg-q`;
  return (
    <div className="ask-one" role="group" aria-labelledby={h}>
      <p id={h} className="ask-q">혹시 &lsquo;{name}&rsquo;인가요?</p>
      {crop && <CropImage docId={doc.id} field="hospitalName" alt="서류의 병원 이름 자리를 잘라 크게 보인 사진" />}
      <p className="muted">
        서류에 적힌 번호(사업자등록번호·요양기관기호)로 찾은 등록 병원이에요. 사진의 병원 이름이 흐려 한 번 여쭤봐요.
        {crop ? " 위 사진 조각과 같은 이름인지 봐 주세요." : ""}
      </p>
      <div className="ask-btns">
        <button type="button" className="btn primary" disabled={busy} onClick={onYes}>{busy ? "확인하고 있어요…" : "네, 맞아요"}</button>
        <button type="button" className="btn secondary" disabled={busy} onClick={onNo}>아니요, 고칠게요</button>
      </div>
      {crop && <button type="button" className="btn ghost small" onClick={onShow}>서류에서 이 자리 보기</button>}
    </div>
  );
}

/**
 * (6차 A09) 확인할 값이 하나뿐인 서류의 한 번 누르기 확인 — 병원 이름(등록 이름 예/아니요) 또는 환자 이름('○○ 님 서류가 맞나요?').
 * 저절로 넘기지 않는다(형제·자매 서류 위험). '아니요'를 누르면 원래의 확인 칸(ConfirmForm)을 연다
 */
function OneTap({ doc, subjectName, onShow, onDone, onOpenForm, onRemove }: {
  doc: DocDetail; subjectName: string; onShow: (k: FieldKey | null) => void; onDone: (r: UploadResult) => void;
  onOpenForm: () => void; onRemove: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [notMine, setNotMine] = useState(false);
  const p = doc.parsed!;
  async function send(body: { acceptRegistered: true } | { nameConfirmed: true }) {
    setBusy(true); setErr("");
    try {
      onDone(await api<UploadResult>(`/api/docs/${doc.id}`, "PATCH", body));
    } catch (x) {
      setErr((x as Error).message);
      // 본체가 한 번 누르기를 받지 않으면(다른 칸도 확인해야 함 — 409) 확인 칸을 연다
      if (x instanceof ApiError && x.status === 409) onOpenForm();
    } finally {
      setBusy(false);
    }
  }
  if (doc.registeredName) {
    return (
      <div className="confirm one-tap" aria-label={`${doc.label} 병원 이름 확인`}>
        <RegisteredQuestion
          doc={doc} name={doc.registeredName} crop={!!p.fields.hospitalName?.bbox} busy={busy} onShow={() => onShow("hospitalName")}
          onYes={() => void send({ acceptRegistered: true })} onNo={onOpenForm}
        />
        {err && <p className="error" role="alert">{err}</p>}
      </div>
    );
  }
  const h = `${doc.id}-name-q`;
  const crop = !!p.fields.patientName?.bbox;
  return (
    <div className="confirm one-tap" aria-label={`${doc.label} 본인 서류 확인`}>
      <div className="ask-one" role="group" aria-labelledby={h}>
        <p id={h} className="ask-q">{subjectName} 님 서류가 맞나요?</p>
        {crop
          ? <CropImage docId={doc.id} field="patientName" alt="서류의 환자 이름 자리를 잘라 크게 보인 사진" />
          : <p className="muted">사진에서 이름을 읽지 못했어요. 아래 &lsquo;서류 크게 보기&rsquo;로 환자 이름을 봐 주세요.</p>}
        <p className="muted">
          서류에 적힌 환자 이름을 봐 주세요. 이름이 비슷한 가족(형제·자매)의 서류일 수 있어서, 저절로 넘기지 않고 한 번 여쭤봐요.
        </p>
        {!notMine ? (
          <div className="ask-btns">
            <button type="button" className="btn primary" disabled={busy} onClick={() => void send({ nameConfirmed: true })}>{busy ? "확인하고 있어요…" : "맞아요"}</button>
            <button type="button" className="btn secondary" disabled={busy} onClick={() => setNotMine(true)}>아니에요</button>
          </div>
        ) : (
          <div className="notice" role="note">
            <p><strong>다른 분의 서류라면 지워 주세요.</strong> 가족의 서류는 그 가족의 화면에서 올려야 해요.</p>
            <div className="ask-btns">
              <button type="button" className="btn secondary" onClick={onRemove}>이 서류 지우기</button>
              <button type="button" className="btn ghost" onClick={onOpenForm}>이름을 잘못 읽은 거예요 — 고쳐 적기</button>
            </div>
          </div>
        )}
        <button type="button" className="btn ghost small" onClick={() => onShow(crop ? "patientName" : null)}>{crop ? "서류에서 이 자리 보기" : "서류 크게 보기"}</button>
      </div>
      {err && <p className="error" role="alert">{err}</p>}
    </div>
  );
}

/** '확인 필요'인 서류의 값을 사람이 확인하고 고치는 폼 */
function ConfirmForm({ doc, subjectName, onShow, onDone, paidReasons, startOpen = false }: {
  doc: DocDetail; subjectName: string; onShow: (k: FieldKey) => void; onDone: (r: UploadResult) => void;
  paidReasons: readonly PaidReasonOption[];
  /** 한 번 누르기에서 '아니요, 고칠게요'를 눌러 연 확인 칸 — 등록 이름 질문을 다시 묻지 않고 칸을 바로 보인다 */
  startOpen?: boolean;
}) {
  const p = doc.parsed!;
  const present = useMemo(() => FIELD_ORDER.filter((k) => p.fields[k]), [p]);
  const ask = useMemo(() => {
    const set = new Set<FieldKey>(doc.reviewFields);
    // 금액 검산이 틀렸으면 어느 금액이 틀렸는지 알 수 없으니 금액을 모두 보여 준다
    if (p.checks.some((c) => !c.ok && MONEY_CHECKS.includes(c.id))) for (const k of MONEY_FIELDS) if (p.fields[k]) set.add(k);
    for (const k of present) {
      const f = p.fields[k]!;
      if (f.value === null || f.confidence < LOW) set.add(k);
    }
    const list = FIELD_ORDER.filter((k) => set.has(k));
    return list.length ? list : present;
  }, [doc.reviewFields, p, present]);
  const rest = present.filter((k) => !ask.includes(k));
  const askKind = p.checks.some((c) => c.id === "kind" && !c.ok);

  const initial = useMemo(() => Object.fromEntries(present.map((k) => [k, inputValue(k, p.fields[k]?.value)])) as Record<string, string>, [p, present]);
  const [values, setValues] = useState(initial);
  const [kind, setKind] = useState<VisitKind | "">(askKind ? "" : p.kind ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // 영수증 금액이 카드 결제(또는 실손24 진료내역)와 다르면 까닭을 묻는다 (v3 2차 검토 R2-3)
  const mismatch = doc.paidMismatch;
  // 실손24 로 받은 서류의 '찾은 금액'은 같은 병원의 진료 기록이라 정당하게 다를 수 없다 — 다르면 오독이니 까닭을 고르게 하지 않는다.
  // 본체도 그 까닭을 받지 않는다(400). 3차에는 고르기가 나왔지만 아무 효과가 없었다 (v3 4차 검토 R4-4)
  const fixOnly = !!mismatch && mismatch.reasonAllowed === false;
  const reasons = mismatch && !fixOnly ? paidReasons : [];
  const [reason, setReason] = useState("");
  const set = (k: FieldKey, v: string) => setValues((s) => ({ ...s, [k]: v }));
  // 고친 금액 때문에 담당자 확인으로 넘긴 영수증: 서류에서 읽은 금액으로 되돌려 다시 확정할 수 있다 (R3-1)
  const asRead = doc.amountHold ? ocrMoneyValues(p) : null;
  const restore = () => {
    if (!asRead) return;
    setValues((s) => ({ ...s, ...Object.fromEntries(Object.entries(asRead).map(([k, v]) => [k, String(v)])) }));
    setReason("");
  };
  const nameOff = ask.includes("patientName") && values.patientName !== subjectName;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    const corrections: Record<string, string | number | null> = {};
    for (const k of present) {
      const now = (values[k] ?? "").trim();
      if (now === initial[k]) continue;
      if (MONEY_FIELDS.includes(k)) {
        const n = Number(now.replace(/[,\s원]/g, ""));
        if (now === "" || !Number.isInteger(n) || n < 0) { setErr(`${FIELD_LABEL[k]}은 0 이상의 숫자로 적어 주세요.`); return; }
        corrections[k] = n;
      } else corrections[k] = now === "" ? null : now;
    }
    if (askKind && !kind) { setErr("외래인지 입원인지 골라 주세요."); return; }
    if (kind && kind !== p.kind) corrections.kind = kind;
    // 금액을 고치지 않았는데 까닭도 고르지 않았으면 그대로 '확인 필요'에 남는다 — 보내기 전에 먼저 알린다
    const moneyChanged = MONEY_FIELDS.some((k) => k in corrections);
    if (fixOnly && !moneyChanged) {
      setErr(`금액이 ${mismatch!.how}(${won(mismatch!.found)})과 달라요. 서류를 보고 금액을 바르게 고쳐 적어 주세요.`);
      return;
    }
    if (reasons.length && !reason && !moneyChanged) {
      setErr("금액이 다른 까닭을 하나 골라 주세요. 영수증 금액을 잘못 읽었으면 금액을 고쳐 적어 주세요.");
      return;
    }
    setBusy(true);
    try {
      onDone(await api<UploadResult>(`/api/docs/${doc.id}`, "PATCH", { corrections, ...(reason ? { paidReason: reason } : {}) }));
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // (6차 A09) "혹시 '○○의원'인가요?" — 병원 이름이 확인 대상이고 서류의 번호로 등록 기관이 정해졌을 때. '네'는 칸에 등록 이름을 넣는다
  const regAsk = !!doc.registeredName && ask.includes("hospitalName");
  const [regAnswer, setRegAnswer] = useState<"yes" | "no" | null>(startOpen ? "no" : null);
  const field = (k: FieldKey, flagged: boolean) => {
    const f = p.fields[k]!;
    const money = MONEY_FIELDS.includes(k), date = DATE_FIELDS.includes(k);
    const why = f.value === null ? "읽지 못했어요. 서류를 보고 적어 주세요." : f.confidence < LOW ? "글자가 흐릿해요. 서류와 같은지 봐 주세요." : "서류와 같은지 봐 주세요.";
    if (k === "hospitalName" && flagged && regAsk && regAnswer !== "no") {
      return (
        <div key={k} className="fix flagged">
          {regAnswer === "yes" ? (
            <p className="ok-line">
              <span aria-hidden>✓ </span>{fixJosa(`병원 이름을 등록된 이름 ‘${doc.registeredName}’으로(로) 맞췄어요.`)}{" "}
              <button type="button" className="btn ghost small" onClick={() => { set(k, initial[k] ?? ""); setRegAnswer("no"); }}>직접 고쳐 적기</button>
            </p>
          ) : (
            <RegisteredQuestion
              doc={doc} name={doc.registeredName!} crop={!!f.bbox} onShow={() => onShow(k)}
              onYes={() => { set(k, doc.registeredName!); setRegAnswer("yes"); }} onNo={() => setRegAnswer("no")}
            />
          )}
        </div>
      );
    }
    // 긴 값(병원 이름·진단명)은 여러 줄 칸 — 한 줄 칸에서는 '수성튼톤정형외.'까지만 보였다 (T3b)
    const long = k === "hospitalName" || k === "diagnosis";
    const common = {
      id: `${doc.id}-${k}`,
      value: values[k] ?? "",
      "aria-describedby": flagged ? `${doc.id}-${k}-why` : undefined,
      autoComplete: "off",
    };
    return (
      <div key={k} className={`fix${flagged ? " flagged" : ""}`}>
        <label htmlFor={`${doc.id}-${k}`}>{FIELD_LABEL[k]}{flagged && <span className="flag"> ⚠ 확인</span>}</label>
        {flagged && f.bbox && <CropImage docId={doc.id} field={k} alt={`서류의 ${FIELD_LABEL[k]} 자리를 잘라 크게 보인 사진`} />}
        {long
          ? <textarea {...common} rows={2} onChange={(e) => set(k, e.target.value)} />
          : <input {...common} type={date ? "date" : "text"} inputMode={money ? "numeric" : undefined} onChange={(e) => set(k, e.target.value)} />}
        {flagged && <p id={`${doc.id}-${k}-why`} className="muted">{why}{money && " 숫자만 적으면 돼요."}</p>}
        {f.bbox && <button type="button" className="btn ghost small" onClick={() => onShow(k)}>서류에서 이 자리 보기</button>}
        {k === "patientName" && flagged && nameOff && (
          <button type="button" className="btn secondary small" onClick={() => set(k, subjectName)}>
            {fixJosa(`서류의 이름이 ‘${subjectName}’이(가) 맞아요`)}
          </button>
        )}
      </div>
    );
  };

  return (
    <form className="confirm" onSubmit={submit} aria-label={`${doc.label} 읽은 값 확인`}>
      <h4>읽은 값을 확인해 주세요</h4>
      <p className="muted">서류를 보면서 아래 값이 맞는지 봐 주세요. 틀린 곳은 고쳐 적고, 맞으면 그대로 두고 확정을 누르면 돼요.</p>
      {asRead && Object.keys(asRead).length > 0 && (
        <div className="notice" role="note">
          <p>
            {/* 견줄 결제 기록이 없거나 급여·비급여 나눔만 옮긴 경우(v3 5차 L5-1)에는 '…(금액)과 달라'가 맞지 않는다 — 본체의 글을 그대로 쓴다 */}
            {doc.amountHold!.kind === "mismatch"
              ? <>고친 금액이 {doc.amountHold!.how}({won(doc.amountHold!.found)})과 달라 보험사 담당자가 확인하게 돼요(모의).</>
              : <>{doc.amountHold!.text}{/[.요)]$/.test(doc.amountHold!.text) ? "" : "."}</>}
            {doc.amountHold!.ocrReceipt !== null && <> 서류에서 읽은 금액은 <strong>{won(doc.amountHold!.ocrReceipt)}</strong>이에요.</>}
          </p>
          <button type="button" className="btn secondary small" onClick={restore}>금액을 서류에서 읽은 대로 되돌리기</button>
          <p className="muted">되돌린 뒤 &lsquo;확정&rsquo;을 누르면 담당자 확인 표시가 풀려요.</p>
        </div>
      )}
      {ask.map((k) => field(k, true))}
      {askKind && (
        <div className="fix flagged">
          <label htmlFor={`${doc.id}-kind`}>외래인가요, 입원인가요?<span className="flag"> ⚠ 확인</span></label>
          <select id={`${doc.id}-kind`} value={kind} onChange={(e) => setKind(e.target.value as VisitKind | "")}>
            <option value="">골라 주세요</option>
            <option value="outpatient">{KIND_LABEL.outpatient} (입원하지 않고 다녀옴)</option>
            <option value="inpatient">{KIND_LABEL.inpatient}</option>
          </select>
        </div>
      )}
      {fixOnly && (
        <p className="notice" role="note">
          {/* 다르다는 말(금액 두 개)은 위 사유 목록에 본체의 글로 이미 있다 — 여기서는 할 일만 */}
          {mismatch!.how}은 같은 병원의 기록이라 영수증 금액과 같아야 해요. 위의 금액을 서류와 다시 맞춰 고쳐 적어 주세요.
          실손24로 받은 서류는 까닭을 골라 넘길 수 없어요.
        </p>
      )}
      {mismatch && reasons.length > 0 && (
        <fieldset className="reason-pick" aria-describedby={`${doc.id}-reason-why`}>
          <legend>영수증 금액({won(mismatch.receipt)})이 {mismatch.how}({won(mismatch.found)})과 달라요. 왜 다른가요?</legend>
          <p id={`${doc.id}-reason-why`} className="muted">
            금액이 맞으면 까닭을 골라 주세요. 고른 까닭은 서류 확인 기록에 남아요. 영수증을 잘못 읽었으면 위의 금액을 고쳐 적어 주세요.
          </p>
          {reasons.map((r) => (
            <label key={r.id} className={`reason${reason === r.id ? " on" : ""}`}>
              <input type="radio" name={`${doc.id}-reason`} value={r.id} checked={reason === r.id} onChange={() => setReason(r.id)} />
              <span>{r.label}</span>
            </label>
          ))}
          {reason === UNSURE && <p className="notice" role="note">잘 모르시면 확인 필요로 남겨 둘게요. 병원이나 카드 내역에서 금액을 확인한 뒤 다시 골라 주세요.</p>}
        </fieldset>
      )}
      {rest.length > 0 && (
        <details>
          <summary>다른 값도 고치기 ({rest.length}개)</summary>
          {rest.map((k) => field(k, false))}
        </details>
      )}
      {err && <p className="error" role="alert">{err}</p>}
      <button type="submit" className="btn primary" disabled={busy}>{busy ? "확인하고 있어요…" : "확인했어요, 이 값으로 확정"}</button>
    </form>
  );
}

/**
 * 서류 한 장: 작은 그림(누르면 크게), 판정과 사유, 읽은 값(누르면 그림에서 그 자리), 검산 결과, 고쳐서 확정, 지우기.
 */
export function DocCard({ doc, subjectName, canEdit, lockedWhy, onChanged, paidReasons = [] }: {
  doc: DocDetail;
  subjectName: string;
  /** 고치거나 지울 수 있는가 (권한과 건의 단계) */
  canEdit: boolean;
  lockedWhy: string | null;
  /** 값이 바뀌어 화면을 새로 그려야 할 때 */
  onChanged: (r: UploadResult | null) => void;
  /** 영수증 금액이 찾을 때의 낸 돈과 다를 때 고를 까닭 (R2-3). 없으면 묻지 않는다 */
  paidReasons?: readonly PaidReasonOption[];
}) {
  const [view, setView] = useState(false);
  // 다른 분의 서류로 거부된 사진은 보관하지 않는다(그림 주소가 404) — 깨진 그림 대신 까닭을 보여 준다
  const [noImage, setNoImage] = useState(false);
  const [focus, setFocus] = useState<FieldKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // (6차 A09) 확인할 값이 한 칸뿐이면 한 번 누르기로 묻는다 — '아니요'를 누르면 확인 칸을 연다
  const [formOpen, setFormOpen] = useState(false);
  const oneTap = !doc.held && (doc.nameOnly || (!!doc.registeredName && doc.reviewFields.length === 1 && doc.reviewFields[0] === "hospitalName"))
    && !doc.paidMismatch && !doc.amountHold && !(doc.parsed?.checks ?? []).some((c) => !c.ok && (MONEY_CHECKS.includes(c.id) || c.id === "kind"));
  // 실손24 로 받은 서류는 접수 뒤에 읽는다 — 아직 읽는 중이거나 읽지 못한 서류는 판정 대신 그 상태를 보여 준다
  const st = doc.readState === "pending" ? { icon: "⏳", label: "읽는 중", cls: "review" }
    : doc.readState === "failed" ? { icon: "⚠", label: "읽지 못함", cls: "bad" }
      : doc.held ? HELD : STATUS[doc.status];
  const p = doc.parsed;
  const rejected = doc.status === "rejected";
  const show = (k: FieldKey | null) => { setFocus(k); setView(true); };

  const rows = p ? FIELD_ORDER.filter((k) => p.fields[k]).filter((k) => !(k === "periodEnd" && p.fields.periodEnd?.value === p.fields.periodStart?.value)) : [];
  const oneDay = !!p && p.fields.periodEnd?.value === p.fields.periodStart?.value;
  const flagOf = (k: FieldKey): string | null => {
    const f = p!.fields[k]!;
    if (f.value === null) return "읽지 못함";
    if (doc.status === "review" && doc.reviewFields.includes(k)) return "확인 필요";
    if (f.confidence < LOW) return "흐릿함";
    return null;
  };
  const failed = p ? p.checks.filter((c) => !c.ok) : [];
  // 읽은 값을 접어 둘까: 통과한 서류, 확인할 것이 있는(확인 칸이 위에 있는) 서류
  const fold = doc.status === "ok" || (doc.status === "review" && doc.readState === "done");
  const passed = p ? p.checks.filter((c) => c.ok && c.id !== "note" && c.id !== "kind_mark") : [];

  async function remove() {
    if (!window.confirm(fixJosa(`이 서류(${doc.label})을(를) 지울까요? 지우면 이 서류로 읽은 금액도 빠져요.`))) return;
    setBusy(true); setErr("");
    try {
      await api(`/api/docs/${doc.id}`, "DELETE");
      onChanged(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className={`card doc ${st.cls}`} aria-label={`${doc.label} — ${st.label}`}>
      <div className="doc-head">
        {noImage ? (
          <p className="doc-thumb doc-noimg">{rejected ? "다른 분의 서류이거나 쓸 수 없는 사진이라 보관하지 않았어요" : "사진을 불러오지 못했어요"}</p>
        ) : (
          <button type="button" className="doc-thumb" onClick={() => show(null)} aria-label={`${doc.label} 크게 보기`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/docs/${doc.id}/image?w=240`} alt="" loading="lazy" onError={() => setNoImage(true)} />
            <span className="doc-zoom" aria-hidden>🔍 크게</span>
          </button>
        )}
        <div className="doc-meta">
          <strong>{doc.label}</strong>
          <span className={`verdict ${st.cls}`}><span aria-hidden>{st.icon}</span> {st.label}</span>
          <span className="muted">{SOURCE_LABEL[doc.source]}{p ? ` · 읽기 확신도 ${doc.confidence}/100` : ""}</span>
          {/* 누가 올리고 누가 값을 확인했는지 — 가족이 대신 한 일도 서류마다 보이게 (v3 검토 access-3) */}
          {doc.source !== "s24" && doc.uploadedByName && doc.uploadedByName !== subjectName && <span className="muted">{doc.uploadedByName} 님이 올림</span>}
          {doc.confirmedByName && doc.confirmedByName !== subjectName && <span className="muted">가족({doc.confirmedByName} 님)이 읽은 값을 확인함</span>}
        </div>
      </div>
      {/* 금액이 찾을 때와 달랐던 까닭을 누가 골랐는지 — 서류 확인 기록 (v3 2차 검토 R2-3) */}
      {doc.paidReason && (
        <p className="notice" role="note">
          금액이 다른 까닭: {doc.paidReason.label}
          <br /><span className="muted">{doc.paidReason.byName ?? "누군가"} 님이 골랐어요 · {koDate(doc.paidReason.at)} · 영수증 {won(doc.paidReason.receipt)} / 찾을 때 {won(doc.paidReason.found)}</span>
        </p>
      )}

      {doc.issues.length > 0 && (
        <ul className="issues">
          {doc.issues.map((i) => <li key={i}>{rejected ? "✕" : doc.readState === "pending" ? "⏳" : "⚠"} {fixJosa(docTerm(i))}{/[.!?요]$/.test(i) ? "" : "."}</li>)}
        </ul>
      )}
      {rejected && nextStepFor(doc.issues[0] ?? "") && <p><strong>이렇게 하세요:</strong> {nextStepFor(doc.issues[0] ?? "")}</p>}

      {doc.held && (
        <p className="notice" role="note">
          <strong>이대로 청구서에 담아 보낼 수 있어요.</strong> 다만 고친 금액은 보험사 담당자가 병원 기록과 맞춰 본 뒤 지급해요(모의) — 저절로 지급되지 않아요.
        </p>
      )}
      {doc.status === "review" && doc.readState === "done" && p && (
        canEdit
          ? doc.held
            ? (
              <details className="held-fix">
                <summary>금액을 다시 고치기 (서류에서 읽은 대로 되돌리기)</summary>
                <ConfirmForm key={`${doc.id}:${doc.reviewFields.join(",")}:${doc.issues.length}`} doc={doc} subjectName={subjectName} onShow={show} onDone={onChanged} paidReasons={paidReasons} />
              </details>
            )
            : oneTap && !formOpen
              ? <OneTap doc={doc} subjectName={subjectName} onShow={show} onDone={onChanged} onOpenForm={() => setFormOpen(true)} onRemove={() => void remove()} />
              : <ConfirmForm key={`${doc.id}:${doc.reviewFields.join(",")}:${doc.issues.length}`} doc={doc} subjectName={subjectName} onShow={show} onDone={onChanged} paidReasons={paidReasons} startOpen={formOpen} />
          : doc.held ? null : <p className="notice" role="note">{lockedWhy ?? "읽은 값을 확인할 수 없어요."}</p>
      )}

      {p && !rejected && (
        // (6차 A09·A03) 읽은 값과 검산 결과는 접어 둔다 — 확인할 서류는 질문·확인 칸이 맨 위에, 통과한 서류는 한 줄로 (T2·T3b: 서류 카드 글이 가장 길었다)
        <details className="doc-more" open={!fold}>
          <summary>{doc.status === "ok" && !failed.length ? <><span className="ok">✓ 맞게 읽었어요</span> — 읽은 값 보기</> : "읽은 값과 계산 결과 보기"}</summary>
          <h4>읽은 값 <span className="muted">— 누르면 서류에서 그 자리를 보여 줘요</span></h4>
          <ul className="read">
            {rows.map((k) => {
              const f = p.fields[k]!;
              const flag = flagOf(k);
              const note = ORIGIN_NOTE[f.origin];
              return (
                <li key={k}>
                  <button type="button" className={`read-row${flag ? " flagged" : ""}`} onClick={() => show(k)}>
                    <span className="read-k">{k === "periodStart" && oneDay ? "진료받은 날" : FIELD_LABEL[k]}</span>
                    <span className="read-v">
                      {fieldValueText(k, f.value)}
                      {flag && <span className="flag"> ⚠ {flag}</span>}
                      {!flag && note && <small className="muted"> ({note})</small>}
                    </span>
                  </button>
                </li>
              );
            })}
            {p.kind && <li><div className="read-row plain-row"><span className="read-k">진료 구분</span><span className="read-v">{KIND_LABEL[p.kind]}</span></div></li>}
            {p.rows.length > 0 && <li><div className="read-row plain-row"><span className="read-k">세부내역서 줄 수</span><span className="read-v">{p.rows.length}줄</span></div></li>}
            {p.drugs.length > 0 && <li><div className="read-row plain-row"><span className="read-k">처방한 약</span><span className="read-v">{p.drugs.length}가지</span></div></li>}
          </ul>

          {(failed.length > 0 || passed.length > 0) && (
            <div className="checks">
              <h4>계산이 맞는지 확인한 결과</h4>
              <ul>
                {failed.map((c, i) => (
                  <li key={`${c.id}-${i}`} className="bad"><span aria-hidden>⚠</span> {checkText(c)}{c.detail ? <small> — {fixJosa(docTerm(c.detail))}</small> : null}</li>
                ))}
                {passed.map((c, i) => (
                  <li key={`${c.id}-${i}`} className="ok"><span aria-hidden>✓</span> {checkText(c)}{(/^sum_|rows_sum/.test(c.id) || c.id === "confirm_by") && c.detail ? <small> — {fixJosa(docTerm(c.detail))}</small> : null}</li>
                ))}
              </ul>
            </div>
          )}
        </details>
      )}

      {err && <p className="error" role="alert">{err}</p>}
      {!rejected && doc.source !== "s24" && (
        canEdit
          ? <button type="button" className="btn ghost small" disabled={busy} onClick={remove}>{busy ? "지우는 중…" : "이 서류 지우기"}</button>
          : null
      )}

      {view && !noImage && <DocViewer doc={doc} focus={focus} onFocus={setFocus} onClose={() => setView(false)} />}
    </article>
  );
}
