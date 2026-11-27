"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { daysLeftText, koDate, won } from "@/lib/format";
import { api } from "./client";
import { Speak } from "./Speak";

export interface WizardItem {
  id: string; hospital: string; date: string; diagnosis: string;
  paid: number; amount: number; daysLeft: number; linked: boolean;
}

const STEPS = ["내용 확인", "서류", "받을 계좌", "동의", "완료"];

export function ClaimWizard({
  items, subjectName, account, helperName,
}: {
  items: WizardItem[]; subjectName: string; account: string; helperName: string | null;
}) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [agree, setAgree] = useState([false, false]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [receipts, setReceipts] = useState<string[]>([]);

  const total = items.reduce((s, i) => s + i.amount, 0);
  const needPhoto = items.filter((i) => !i.linked);
  const photosReady = needPhoto.every((i) => photos[i.id]);

  const say = [
    `${subjectName} 님이 받을 수 있는 보험금 ${items.length}건을 청구합니다. 예상 금액은 모두 ${won(total)}입니다.`,
    needPhoto.length
      ? `${needPhoto.length}건은 병원 영수증 사진이 필요합니다. 사진 찍기 단추를 눌러 영수증을 찍어 주세요. 나머지는 병원에서 서류를 바로 보내 줍니다.`
      : "서류는 병원에서 바로 보내 줍니다. 따로 준비하실 것이 없습니다.",
    `보험금은 ${subjectName} 님 본인 계좌로 들어옵니다.`,
    "아래 두 가지에 동의하시면 청구를 보냅니다.",
    "청구를 보냈습니다. 진행 상황은 청구 내역에서 볼 수 있습니다.",
  ][step];

  async function submit() {
    setBusy(true);
    setErr("");
    try {
      const r = await api<{ receipts: string[] }>("/api/claims", "POST", {
        treatmentIds: items.map((i) => i.id), photos,
      });
      setReceipts(r.receipts);
      setStep(4);
      router.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <ol className="steps" aria-label="청구 단계">
        {STEPS.map((s, i) => (
          <li key={s} className={i === step ? "now" : i < step ? "done" : ""} aria-current={i === step ? "step" : undefined}>
            <span>{i + 1}</span>{s}
          </li>
        ))}
      </ol>

      <div className="row between">
        <h1>{STEPS[step]}</h1>
        <Speak text={say} />
      </div>

      {step === 0 && (
        <>
          <p>{say}</p>
          <ul className="list">
            {items.map((i) => (
              <li key={i.id} className="card">
                <strong>{i.hospital}</strong>
                <p className="muted">{koDate(i.date)} · {i.diagnosis}</p>
                <div className="row between">
                  <span>병원에 낸 돈 {won(i.paid)}</span>
                  <strong className="money">약 {won(i.amount)}</strong>
                </div>
                <p className="muted">청구 기한 {daysLeftText(i.daysLeft)}</p>
              </li>
            ))}
          </ul>
          <p className="muted">예상 금액은 모의 산식으로 계산한 값이며, 실제 지급액은 심사 결과에 따라 달라질 수 있습니다.</p>
        </>
      )}

      {step === 1 && (
        <ul className="list">
          {items.map((i) => (
            <li key={i.id} className="card">
              <strong>{i.hospital}</strong>
              {i.linked ? (
                <p className="ok">✓ 병원이 실손24(모의)로 서류를 바로 보냅니다<br />
                  <span className="muted">진료비 영수증 · 세부내역서{i.hospital.includes("약국") ? " · 처방전" : ""}</span>
                </p>
              ) : (
                <>
                  <p>이 병원은 전자 전송이 안 돼서 <strong>영수증 사진</strong>이 필요해요.</p>
                  <label className="btn secondary">
                    <span aria-hidden>📷</span> {photos[i.id] ? "다시 찍기" : "영수증 사진 찍기"}
                    <input
                      type="file" accept="image/*" capture="environment" hidden
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) setPhotos((p) => ({ ...p, [i.id]: f.name }));
                      }}
                    />
                  </label>
                  {photos[i.id] && <p className="ok">✓ 사진을 받았어요 ({photos[i.id]})</p>}
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {step === 2 && (
        <div className="card">
          <p className="muted">보험금 받을 계좌</p>
          <p className="big">{account}</p>
          <p>예금주 <strong>{subjectName}</strong> (계약자 본인)</p>
          {helperName && (
            <p className="notice">가족이 대신 청구해도 보험금은 계약자 본인 계좌로만 들어갑니다. 계좌는 바꿀 수 없어요.</p>
          )}
        </div>
      )}

      {step === 3 && (
        <>
          {["진료 정보를 보험금 심사에 쓰도록 우체국보험(모의)에 보내는 데 동의합니다.", "위 청구 내용이 사실과 같음을 확인했습니다."].map((t, i) => (
            <label key={t} className="card check">
              <input type="checkbox" checked={agree[i]} onChange={(e) => setAgree((a) => a.map((v, j) => (j === i ? e.target.checked : v)))} />
              <span>{t}</span>
            </label>
          ))}
          {helperName && <p className="notice">{helperName} 님이 대신 청구한 사실이 {subjectName} 님께 알림으로 전해집니다.</p>}
        </>
      )}

      {step === 4 && (
        <div className="card center">
          <p className="big ok">✓ 청구를 보냈어요</p>
          <p>{items.length}건 · 약 {won(total)}</p>
          <p className="muted">접수번호<br />{receipts.join(", ")}</p>
          <p className="muted">시연에서는 약 1분 뒤 지급 완료로 바뀝니다.</p>
        </div>
      )}

      {err && <p className="error" role="alert">{err}</p>}

      <div className="stack">
        {step < 3 && (
          <button type="button" className="btn primary" disabled={step === 1 && !photosReady} onClick={() => setStep(step + 1)}>
            {step === 1 && !photosReady ? "영수증 사진을 먼저 찍어 주세요" : "다음"}
          </button>
        )}
        {step === 3 && (
          <button type="button" className="btn primary" disabled={busy || !agree.every(Boolean)} onClick={submit}>
            {busy ? "보내는 중…" : `${won(total)} 청구 보내기`}
          </button>
        )}
        {step > 0 && step < 4 && (
          <button type="button" className="btn ghost" onClick={() => setStep(step - 1)}>이전</button>
        )}
        {step === 4 && <Link className="btn primary" href="/claims">진행 상황 보기</Link>}
        {step === 0 && <Link className="btn ghost" href="/gaps">돌아가기</Link>}
      </div>
    </section>
  );
}
