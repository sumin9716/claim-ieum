import Link from "next/link";
import { redirect } from "next/navigation";
import { PrintButton } from "@/components/cases/PrintButton";
import {
  DOC_WHERE, INPATIENT_DEADLINE, KIND_LABEL, MAY_NOT_PAY_TITLE, estimateText, periodText, rangeWon, shownName, suspectOf,
} from "@/components/cases/text";
import { casesOf, summaryFor, type CaseView } from "@/lib/claims";
import { today } from "@/lib/db";
import { koDate } from "@/lib/format";
import { requireCtx } from "@/lib/session";

/**
 * (6차 A06) 한 장 요약 — 가족이 뽑아 병원 창구에 가져갈 수 있게. 받을 돈 목록을 기한이 가까운 순서로, 건마다 필요한 서류와 받는 곳.
 * 모두 가상 자료라는 것을 위·아래에 밝힌다. 화면(360px)과 A4 인쇄에서 넘치지 않게 표 대신 칸을 쌓는다(globals.css .print-*).
 */
function docsOf(c: CaseView): { where: string | null; docs: { label: string; where: string | null }[] } {
  // 창구에서 처음부터 달라고 할 서류(본체 CaseView.counterDocs) — 받는 곳은 그 병원·약국 창구 한 곳
  if (c.counterDocs.length) {
    // (FIX-2 · 재검증 ADV-01) 사람이 고친 이름(등록되지 않은 병원)은 받는 곳 줄에 다시 옮기지 않는다 — 제목 줄에 꼬리표와 함께 한 번만
    const where = c.kind === "pharmacy"
      ? `${c.nameEdited ? "그" : c.hospitalName} 약국 창구`
      : `${c.nameEdited ? "그 병원" : c.hospitalName} 원무과(수납 창구)`;
    return { where, docs: c.counterDocs.map((d) => ({ label: d.label, where: null })) };
  }
  return { where: null, docs: c.missing.map((m) => ({ label: m.label, where: DOC_WHERE[m.anyOf[0]] })) };
}

function todo(c: CaseView): string {
  // (6차 검증 ADV-02) 같은 진료로 보이는 건이 하나 더 있는 건(중복 의심)은 '보내기만 하면 돼요'라고 하지 않는다
  if (c.nextAction === "send" && suspectOf(c)) return "같은 진료로 보이는 건이 하나 더 있어요 — 청구이음에서 먼저 확인해 주세요.";
  if (c.nextAction === "send" && !c.waitMate) {
    return c.route === "s24" ? "병원이 실손24로 서류를 보내요 — 청구이음에서 청구서를 만들고 본인이 '보내기'만 누르면 돼요." : "서류가 다 있어요 — 청구서를 만들고 본인이 '보내기'를 누르면 돼요.";
  }
  if (c.waitMate) return c.waitMate;
  if (c.nextAction === "review") return "올린 서류의 읽은 값을 청구이음에서 확인해 주세요.";
  if (c.mayNotPay) return `${MAY_NOT_PAY_TITLE} — ${c.mayNotPay.askFirst ?? c.mayNotPay.why}`;
  return "아래 서류를 창구에서 받아 청구이음에 사진으로 올려 주세요.";
}

export default async function PrintPage() {
  const ctx = await requireCtx();
  const s = ctx.subject;
  if (s.role !== "senior") redirect("/family");
  if (!s.linked) redirect("/home");
  const sum = summaryFor(s.id)!;
  // 기한이 가까운 것부터 (같으면 목록의 우선순위 순)
  const open = casesOf(s.id).filter((c) => c.open).sort((a, b) => a.daysLeft - b.daysLeft || b.priority.score - a.priority.score);

  return (
    <article className="print-sheet" aria-labelledby="print-h">
      <Link href="/gaps" className="back no-print">‹ 받을 돈 목록</Link>
      <div className="print-head">
        <h1 id="print-h">{s.name} 님 받을 돈 한 장 요약</h1>
        <span className="print-mock">가상 · 모의</span>
      </div>
      <p className="muted">청구이음(모의)에서 {koDate(today())}에 뽑았어요. 기한이 가까운 것부터 적었어요.</p>
      <p>
        청구하지 않은 진료 <strong>{open.length}건</strong> · 모두 받으면 <strong>{rangeWon(sum.low, sum.high)}</strong>
        {!sum.exact && <span className="muted"> (서류를 읽기 전의 어림)</span>}
      </p>
      <div className="no-print">
        <PrintButton />
        <p className="muted">가족이 뽑아 병원 창구에 가져가면, 건마다 무엇을 받아 오면 되는지 한눈에 볼 수 있어요.</p>
      </div>

      {open.length === 0 ? (
        <p className="big ok">✓ 지금은 청구할 진료가 없어요</p>
      ) : (
        <ol className="print-list">
          {open.map((c, i) => {
            const { where, docs } = docsOf(c);
            return (
              <li key={c.id} className="print-item">
                {/* (FIX-2 · 재검증 ADV-01) 사람이 고친 이름은 다른 화면처럼 '(직접 고친 이름 — 확인 전)'과 함께 */}
                <h2>{i + 1}. {shownName(c)} <span className="muted">({KIND_LABEL[c.kind]})</span></h2>
                <dl>
                  <dt>진료</dt><dd>{periodText(c.date, c.endDate, koDate)}{c.dept ? ` · ${c.dept}` : ""}</dd>
                  <dt>기한</dt>
                  <dd>
                    <strong>{koDate(c.deadline)}까지</strong> ({c.daysLeft < 0 ? "지남" : `${c.daysLeft}일 남음`})
                    {c.kind === "inpatient" && <><br /><span className="muted">{INPATIENT_DEADLINE}</span></>}
                  </dd>
                  <dt>{c.estimate.exact ? "예상" : "예상(어림)"}</dt><dd>{estimateText(c.estimate)}</dd>
                  <dt>할 일</dt><dd>{todo(c)}</dd>
                </dl>
                {docs.length > 0 && (
                  <>
                    <p>
                      <strong>받아 올 서류</strong>
                      {where && <> — 받는 곳: {where}</>}
                      {c.hospital && <span className="muted"> · {c.hospital.phone} (가상 번호)</span>}
                    </p>
                    <ul className="print-docs">
                      {docs.map((d) => (
                        <li key={d.label}><span className="tick" aria-hidden />{d.label}{d.where && <span className="muted"> — {d.where}</span>}</li>
                      ))}
                    </ul>
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}

      <p className="print-foot">
        이 종이는 청구이음 모의 시연의 <strong>가상 자료</strong>예요. 실제 병원·보험사와 관계없고, 실제 보험금 청구에 쓸 수 없어요.
        예상 금액은 약관을 단순하게 옮긴 모의 산식이에요. 청구 기한은 진료받은 날부터 3년이에요(입원은 퇴원한 날로 센 모의 규칙).
      </p>
    </article>
  );
}
