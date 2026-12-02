/**
 * 청구서·청구 내역 화면이 함께 쓰는 작은 부품. 상태가 없어서 서버·브라우저 어디서나 그릴 수 있다.
 */
import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { CONSENT_TEXT, easyLine } from "./text";

const STEP_NAMES = ["진료 고르기", "내용 확인", "보내기"] as const;

/** 청구서 준비의 세 단계 가운데 지금 어디인지. 4 는 세 단계를 모두 마친 뒤(보냄) */
export function FlowSteps({ now }: { now: 1 | 2 | 3 | 4 }) {
  return (
    <ol className="steps" aria-label={now > 3 ? "세 단계를 모두 마쳤어요" : `전체 3단계 가운데 ${now}단계: ${STEP_NAMES[now - 1]}`}>
      {STEP_NAMES.map((name, i) => {
        const n = i + 1;
        return (
          <li key={name} className={n === now ? "now" : n < now ? "done" : ""} aria-current={n === now ? "step" : undefined}>
            <span aria-hidden>{n < now ? "✓" : n}</span>{name}
          </li>
        );
      })}
    </ol>
  );
}

const ICON = { info: "ℹ️", warn: "⚠️", bad: "✕", good: "✓", plain: "👉" } as const;

/** 그림 글자와 글이 함께 들어가는 안내 상자 — 색만으로 뜻을 전하지 않는다 */
export function Box({ kind = "info", icon, title, children, role }: {
  kind?: keyof typeof ICON; icon?: string; title?: ReactNode; children?: ReactNode; role?: "alert" | "status";
}) {
  return (
    <div className={`f-box f-${kind}`} role={role}>
      <span className="ico" aria-hidden>{icon ?? ICON[kind]}</span>
      <div>
        {title && <p className="f-strong">{title}</p>}
        {children}
      </div>
    </div>
  );
}

const STAGES = [["received", "접수"], ["reviewing", "심사 중"], ["paid", "지급 완료"]] as const;

/** 접수 → 심사 중 → 지급 완료. 지난 단계는 ✓, 지금 단계는 ▶ 로도 알린다 */
export function StatusProgress({ status }: { status: "received" | "reviewing" | "paid" }) {
  const at = STAGES.findIndex(([k]) => k === status);
  return (
    <ol className="progress f-prog" aria-label={`진행 상태: ${STAGES[at][1]}`}>
      {STAGES.map(([k, label], i) => (
        <li key={k} className={i < at || status === "paid" ? "done" : i === at ? "done now" : ""}>
          <span aria-hidden>{i < at || status === "paid" ? "✓ " : i === at ? "▶ " : ""}</span>{label}
        </li>
      ))}
    </ol>
  );
}

/** 서류 읽기 진행 막대 */
export function ReadMeter({ done, total }: { done: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return (
    <div className="f-meter" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={Math.min(done, total)} aria-label={`서류 ${total}장 가운데 ${done}장을 읽었어요`}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

/** 실제 서비스 기능이 아닌 시연 편의는 점선 상자 안에 따로 둔다 */
export function DemoBox({ children }: { children: ReactNode }) {
  return (
    <aside className="f-demo" aria-label="시연 도우미">
      <span className="f-demo-title">시연 도우미</span>
      {children}
    </aside>
  );
}

/** 가족이 자기 화면에서(어르신 화면으로 들어가지 않고) 청구 화면을 열었을 때 */
export function NeedSenior({ title }: { title: string }) {
  return (
    <>
      <h1>{title}</h1>
      <Box kind="info" title="도와드릴 분의 화면으로 먼저 들어가 주세요">
        <p>가족 화면에서 도와드릴 분을 고르면 그분의 받을 돈과 청구서를 볼 수 있어요.</p>
      </Box>
      <Link className="btn primary" href="/family">가족 화면으로 가기</Link>
    </>
  );
}

/** 막혔을 때 물어볼 곳. 번호는 조사 자료 기준(도우미와 같은 값). (FIX-3 · SRC-HOURS) 운영시간은 공식 자료로 확인하지 못해 적지 않는다(docs/SOURCES.md 11절) */
export function CallCenters({ post, s24 }: { post: string; s24: string }) {
  return (
    <section className="card" aria-label="물어볼 곳">
      <p className="f-strong">궁금하거나 잘 안 될 때</p>
      {/* (6차 A18) 실제 기관의 상담 번호다 — 이 모의 시연의 청구는 그곳에 없다는 것을 번호 바로 위에 밝힌다 */}
      <p className="tag f-grey">실제 상담 창구 — 이 시연의 청구 내역은 없어요</p>
      <div className="f-call">
        <p>우체국보험 고객센터 <a href={`tel:${post}`} aria-label={`${post} — 우체국보험 고객센터, 실제 상담 창구(이 시연의 청구 내역은 없어요)`}>{post}</a><br /><span className="f-sub">심사와 지급에 대한 것</span></p>
        <p>실손24 고객센터 <a href={`tel:${s24}`} aria-label={`${s24} — 실손24 고객센터, 실제 상담 창구(이 시연의 청구 내역은 없어요)`}>{s24}</a><br /><span className="f-sub">병원 서류 전송에 대한 것</span></p>
        <p className="f-sub">가까운 우체국 창구에서도 도와드려요. 이 화면은 모의라 실제 접수 내역은 없어요. 위 번호로 전화해도 이 시연의 청구는 찾을 수 없어요.</p>
      </div>
    </section>
  );
}

/** 계산 줄: 낸 돈 − 내가 내는 몫 = 받을 돈. 빼는 줄은 '−' 를 붙이고, 마지막 '예상 보험금' 줄은 굵게 */
export function CalcLines({ lines }: { lines: { label: string; amount: number }[] }) {
  const money = (n: number) => `${n < 0 ? "− " : ""}${Math.abs(n).toLocaleString("ko-KR")}원`;
  return (
    <ul className="f-calc">
      {lines.map((l, i) => {
        const total = i === lines.length - 1 && l.label.startsWith("예상 보험금");
        return (
          <li key={i} className={total ? "total" : ""}>
            <span>{total ? "= " : ""}{easyLine(l.label)}</span>
            <span>{money(l.amount)}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** 계좌·접수번호처럼 중간(붙임표)에서 줄이 갈리면 읽기 어려운 글: 띄어쓰기에서만 줄을 바꾼다 */
export function NoBreak({ text }: { text: string | null | undefined }) {
  const parts = String(text ?? "").split(" ").filter(Boolean);
  // 띄어쓰기는 묶음 밖에 둔다 (묶음 안 끝의 빈칸은 화면에서 사라진다)
  return <>{parts.map((t, i) => <Fragment key={i}>{i > 0 ? " " : ""}<span className="f-nb">{t}</span></Fragment>)}</>;
}

/**
 * 보내기 전 확인 요약 (6차 A03): 병원·건수·예상 금액·받는 계좌를 다음 단추 바로 위에 — 큰 글씨 좁은 화면에서도 첫 화면 안에 들게
 * 이름표와 값을 한 줄씩 붙여 쓴다. '자세히'로 접지 않는다(건마다의 내용은 단추 아래에 펼쳐 둔다).
 * (6차 검증 P2) 병원 칸은 한 줄 — 둘 이상이면 '첫 병원 외 N곳'(병원마다의 이름은 단추 아래 목록에 있다)
 */
export function ConfirmCard({ count, names, amountLabel, amount, account, ownerName }: {
  count: number; names: readonly string[]; amountLabel: string; amount: string; account: string; ownerName: string;
}) {
  // '외 N곳'은 줄이 갈려도 한 덩어리로 (첫 병원 이름 뒤에서만 줄을 바꾼다)
  const where = names.length > 1 ? <>{names[0]} <span className="f-nb">외 {names.length - 1}곳</span></> : names[0] ?? "";
  return (
    <section className="card f-confirm" aria-label="보낼 내용 요약">
      <p><span className="f-sub">청구할 진료</span> <strong>{where}</strong> {count}건</p>
      <p><span className="f-sub">{amountLabel}</span> <strong className="money">{amount}</strong></p>
      <p><span className="f-sub">받는 계좌({ownerName} 님 본인)</span> <strong><NoBreak text={account} /></strong></p>
    </section>
  );
}

/**
 * 동의하는 내용 전문 (6차 검증 P2·KNOWN-A03): 다음·보내기 단추 바로 아래에 접지 않고 둔다. 칸 옆의 짧은 이름표(CONSENT_TEXT.short)는
 * aria-describedby 로 이 문장을 가리킨다 — 화면 읽기는 칸에서 전문을 함께 읽는다
 */
export function ConsentFull({ s24 }: { s24: boolean }) {
  return (
    <section className="card f-consent-full" aria-label="동의하는 내용">
      <p className="f-strong">동의하는 내용</p>
      <ul className="plain">
        {s24 && <li id="consent-s24-full">· {CONSENT_TEXT.s24.full}</li>}
        <li id="consent-info-full">· {CONSENT_TEXT.info.full}</li>
      </ul>
      <p className="f-sub">{s24 ? "실손24는 서류를 전달만 하고 내용을 보관하지 않아요. 고른 진료의 서류만 가요." : "고른 진료에 올리신 서류만 가요."}</p>
    </section>
  );
}
