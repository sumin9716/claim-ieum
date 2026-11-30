/**
 * 청구 도우미 '이음이' — 어르신과 가족의 질문에 쉬운 말로 답한다.
 *
 * 답의 재료(facts)는 청구이음이 이미 가진 건·청구서 요약뿐이다. 서류 이미지와 판독 원문은 넣지 않는다.
 * API 키가 없거나 호출에 실패하면 규칙 기반 답변으로 대신한다(시연이 키 없이도 돌아가게).
 */
import Anthropic from "@anthropic-ai/sdk";
import { casesOf, claimsOf, rangeText, summaryFor, zeroText, type CaseView, type ClaimView } from "./claims";
import { getUser, helpersOf, policiesOf, type Ctx } from "./core";
import { daysLeftText, fixJosa, koDate, won } from "./format";
import { PAY_BUSINESS_DAYS, PAY_BUSINESS_DAYS_IF_INVESTIGATED } from "./insurer";
import { planSpec } from "./rules";
import type { VisitKind } from "./types";

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

/** 우체국보험 고객센터와 실손24 고객센터 (조사 자료 기준 — 화면에도 같은 번호를 쓴다) */
export const POST_CALL_CENTER = "1599-0100";
export const S24_CALL_CENTER = "1811-3000";

const KIND: Record<VisitKind, string> = { outpatient: "통원", inpatient: "입원", pharmacy: "약국" };
/** 자료에 싣는 건 수의 상한 — 위험도 높은 순으로 이만큼만, 기한이 가장 이른 건은 언제나 넣는다 (나머지는 건수로만 알린다) */
const MAX_CASES = 12;

const NEXT: Record<CaseView["nextAction"], string> = {
  send: "바로 청구서를 만들어 보낼 수 있음",
  need_docs: "서류가 더 필요함",
  review: "올린 서류의 읽은 값을 확인해야 함",
  none: "할 일 없음",
};

function caseFact(c: CaseView) {
  return {
    병원: c.hospitalName,
    진료일: koDate(c.date),
    종류: KIND[c.kind],
    낸_돈: won(c.paid),
    예상_보험금: c.estimate.exact ? `약 ${won(c.estimate.amount)}`
      // 어림인 이유를 구분한다 — 서류를 다 읽었는데 같은 날 짝 건 때문에 어림인 건을 '읽기 전'이라 하지 않는다 (v3 2차 검토 R2-13)
      : c.estimate.roughReason === "group_partner" && c.estimate.waitingFor?.length
        ? `${rangeText(c.estimate.low, c.estimate.high)} (서류는 읽었고, 같은 날 ${[...new Set(c.estimate.waitingFor.map((w) => w.hospitalName))].join("·")} 건의 서류를 읽으면 정해지는 범위)`
        // 고친 영수증 금액은 확정이 아니다 — 담당자가 병원 기록으로 정한다 (v3 4차 검토 R4-6)
        : c.estimate.roughReason === "held"
          ? `${rangeText(c.estimate.low, c.estimate.high)} (고친 영수증 금액이 찾을 때의 낸 돈과 달라 보험사 담당자가 병원 기록으로 정할 금액 — 찾을 때의 낸 돈 기준 범위, 모의)`
          : `${rangeText(c.estimate.low, c.estimate.high)} (서류를 읽기 전의 범위)`,
    청구_기한: `${koDate(c.deadline)} (${daysLeftText(c.daysLeft)})${c.urgent ? " — 기한 임박" : ""}`,
    // 기한을 센 기준 — 입원은 퇴원일부터 센다(모의 규칙)
    기한_기준: c.kind === "inpatient" ? "퇴원한 날부터 3년 (입원을 퇴원일로 세는 것은 모의 규칙)" : "진료받은 날부터 3년",
    남은_날: c.daysLeft,
    서류_받는_길: c.route === "s24" ? "병원이 실손24로 우체국보험에 전송" : "병원에서 서류를 받아 사진으로 올리기",
    다음_할_일: NEXT[c.nextAction],
    모자란_서류: c.missing.map((m) => m.label),
    설명: fixJosa(c.explain),
  };
}

/** 위험도 순으로 자르되, 기한이 가장 이른 건은 빠지지 않게 한다 (v3 검토 fidelity-2 — 기한 질문에 그 건이 없으면 답할 수 없었다) */
function pickCases(open: readonly CaseView[]): CaseView[] {
  const top = open.slice(0, MAX_CASES);
  const earliest = [...open].sort((a, b) => a.daysLeft - b.daysLeft || a.id.localeCompare(b.id))[0];
  if (earliest && !top.includes(earliest)) top[top.length - 1] = earliest;
  return top;
}

function claimFact(c: ClaimView) {
  return {
    상태: c.statusLabel,
    진료: c.cases.length > 1 ? `${c.cases[0].hospitalName} 등 ${c.cases.length}건` : c.cases[0]?.hospitalName ?? "",
    예상_금액: c.estExact ? `약 ${won(c.estAmount)}` : rangeText(c.estLow, c.estHigh),
    접수번호: c.receiptNo,
    작성한_사람: c.draftedByName,
    보낸_사람: c.sentByName,
    서류_검토: c.review.state === "running" || c.review.state === "queued"
      ? `받은 서류를 읽는 중 (${c.review.done}/${c.review.total}장)`
      : c.review.state === "done" ? "끝남" : c.review.state === "partial" ? "일부만 확정" : c.review.state === "failed" ? "읽기 실패" : "해당 없음",
    지급액: c.paidAmount === null ? null : won(c.paidAmount),
  };
}

export function facts(ctx: Ctx) {
  const subject = ctx.subject;
  const cases = casesOf(subject.id);
  const claims = claimsOf(subject.id);
  const summary = summaryFor(subject.id);
  const open = cases.filter((c) => c.open);
  const skipped = cases.filter((c) => c.stage === "skipped");
  const earliest = [...open].sort((a, b) => a.daysLeft - b.daysLeft || a.id.localeCompare(b.id))[0];
  const reasons = new Map<string, number>();
  for (const c of skipped) {
    const text = zeroText(c.skipReason ?? "below_deductible");
    reasons.set(text, (reasons.get(text) ?? 0) + 1);
  }
  return {
    계약자: subject.name,
    대화상대: ctx.delegation
      ? `${ctx.me.name} (${ctx.delegation.relation}, ${ctx.delegation.scope === "claim" ? "청구서 작성까지 허락받은 가족" : "내역 확인만 허락받은 가족"})`
      : "계약자 본인",
    찾기를_해_봤는가: Boolean(summary?.linked),
    보험: policiesOf(subject.id).map((p) => ({ 상품: p.product, 구분: planSpec(p).label, 가입일: p.startDate })),
    요약: summary && {
      청구할_수_있는_건수: summary.open,
      예상_금액: summary.open ? rangeText(summary.low, summary.high) : "0원",
      금액이_확정됐는가: summary.exact,
      서류를_읽기_전의_어림_건수: summary.beforeDocs,
      같은_날_짝_건을_기다리는_어림_건수: summary.waitingPartner,
      기한_임박_건수: summary.urgent,
      가장_이른_기한: earliest ? { 병원: earliest.hospitalName, 진료일: koDate(earliest.date), 기한: koDate(earliest.deadline), 남은_날: earliest.daysLeft } : null,
      바로_보낼_수_있는_건수: summary.sendable,
      서류가_더_필요한_건수: summary.needDocs,
      확인이_필요한_건수: summary.review,
      본인의_보내기를_기다리는_청구서_수: summary.drafts,
    },
    받지_못한_보험금: pickCases(open).map(caseFact),
    자료에_싣지_않은_건수: Math.max(0, open.length - MAX_CASES),
    청구_대상이_아닌_진료: [...reasons].map(([사유, 건수]) => ({ 사유, 건수 })),
    청구서: claims.map(claimFact),
    // 이미 연결된 가족 (이름·관계·허락 범위만 — 연락처는 넣지 않는다)
    연결된_가족: helpersOf(subject.id).map((h) => ({
      이름: getUser(h.delegateId)?.name ?? "가족", 관계: h.relation, 허락: h.scope === "claim" ? "청구서 작성까지" : "내역 확인만",
    })),
  };
}

export type Facts = ReturnType<typeof facts>;

const SYSTEM = `당신은 우체국보험 앱에 실린 모의 서비스 '청구이음'의 보험금 청구 도우미 '이음이'입니다. 상대는 주로 70~80대 어르신이나 그 가족입니다.

말하는 방식:
- 존댓말로, 한 문장을 짧게, 한 번에 서너 문장 이내로 답합니다. 화면 글씨가 크기 때문에 긴 답은 읽기 어렵습니다.
- 보험·금융 전문용어는 쉬운 말로 바꿉니다(예: 소멸시효 → 청구할 수 있는 기한, 자기부담금·공제금액 → 본인이 내는 몫, 비급여 → 건강보험이 안 되는 진료).
- 목록 기호나 굵은 글씨 같은 서식 없이 평범한 문장으로 씁니다. 답이 음성으로 읽힐 수 있습니다.

알고 있어야 할 사실:
- 청구이음은 카드 결제내역과 실손24 진료내역에서 아직 청구하지 않은 진료를 찾아 줍니다. 처음 화면의 '찾기'를 눌러야 찾습니다.
- 실손24는 병원이 알아서 서류를 보내 주는 서비스가 아닙니다. 본인이 진료 건을 골라 '보내기'를 누르면, 그때 병원이 서류(영수증, 세부내역서, 처방전)를 실손24를 거쳐 우체국보험으로 보냅니다. 실손24에 연결된 병원의 진료만 되고, 실손24가 시작되기 전이나 병원이 연결되기 전의 진료는 안 됩니다. 실손24는 무료입니다.
- 실손24에 연결되지 않은 병원이나 전산 청구가 시작되기 전의 진료는, 병원에서 서류를 받아 사진으로 찍어 올려야 합니다. 현금으로 내서 목록에 없는 진료도 영수증 사진을 올리면 찾을 수 있습니다. 카드 전표로는 청구할 수 없고 진료비 영수증이 필요합니다.
- 입·퇴원확인서나 통원확인서 같은 서류는 실손24로 전송되지 않아 사진으로 올려야 합니다.
- 예상 금액은 서류를 읽기 전에는 낸 돈으로 어림한 범위이고, 서류를 읽은 뒤에 정해집니다.
- 서류를 보냈다고 곧 지급되는 것은 아닙니다. 심사와 지급은 우체국보험이 합니다.
- 가족은 허락을 받으면 청구서 작성까지 도울 수 있습니다. 마지막 '보내기'는 언제나 계약자 본인이 해야 하고, 보험금은 본인 명의 계좌로만 들어옵니다.
- 보험금은 진료받은 날(입원은 퇴원한 날)부터 3년 안에 청구해야 합니다. 입원을 퇴원일로 세는 것은 이 시연의 모의 규칙이라, 날짜를 말할 때 그 기준(<자료>의 기한_기준)을 함께 말합니다.
- 보낸 청구는 실제 절차라면 접수 후 ${PAY_BUSINESS_DAYS}영업일 안에 지급되고, 조사가 필요하면 ${PAY_BUSINESS_DAYS_IF_INVESTIGATED}영업일까지 걸릴 수 있습니다. 이 시연의 심사는 1분쯤 걸리는 모의 심사입니다.
- 휴대전화를 쓰기 어려운 분은 가까운 우체국 창구나 우체국보험 고객센터에서 청구를 도와받을 수 있습니다.
- 우체국보험 고객센터는 ${POST_CALL_CENTER}(평일 9시~18시), 실손24 고객센터는 ${S24_CALL_CENTER}입니다.

지켜야 할 것:
- 금액·기한·병원 이름은 아래 <자료>에 있는 것만 말합니다. 자료에 없으면 모른다고 하고 우체국 창구나 우체국보험 고객센터(${POST_CALL_CENTER}) 확인을 권합니다.
- 금액은 예상액이며 심사 결과에 따라 달라질 수 있다는 점을 금액을 말할 때 한 번 덧붙입니다. 범위로 적힌 금액은 범위 그대로 말합니다.
- 청구는 화면 아래 '받을 돈' 메뉴에서 할 수 있다고 안내합니다. 당신이 직접 청구서를 만들거나 보낼 수는 없습니다.
- 대화 상대가 가족이면, 가족은 작성까지만 할 수 있고 보내기는 본인이 눌러야 한다고 알려 줍니다.
- 가족 연결을 물으면 <자료>의 연결된_가족을 보고, 이미 연결된 가족이 있으면 그분이 도울 수 있다고 말합니다.
- 기한을 물으면 <자료>의 남은_날이 가장 적은 건(요약의 가장_이른_기한)을 말합니다. 목록의 순서는 기한 순서가 아닙니다.
- 계좌 비밀번호나 인증번호를 묻지 않습니다. 누군가 그런 것을 요구했다는 이야기가 나오면 사기일 수 있다고 알립니다.
- 진단이나 치료에 대한 의학적 판단은 하지 않습니다.
- 이 서비스는 시연용 모의 서비스입니다. 실제 계약이나 지급 여부를 묻는 질문에는 모의라는 점을 밝힙니다.`;

export async function answer(ctx: Ctx, history: ChatTurn[]): Promise<{ text: string; source: "claude" | "rules" }> {
  const data = facts(ctx);
  const last = history[history.length - 1]?.content ?? "";
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    return { text: ruleAnswer(data, last), source: "rules" };
  }
  try {
    const client = new Anthropic();
    const res = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 2000,
      output_config: { effort: "low" },
      // 안전 분류기가 요청을 거절하면 서버에서 대체 모델로 다시 시도한다
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: `${SYSTEM}\n\n<자료>\n${JSON.stringify(data, null, 1)}\n</자료>`,
      messages: history.slice(-12).map((m) => ({ role: m.role, content: m.content })),
    });
    const text = res.content
      .flatMap((b) => (b.type === "text" ? [b.text] : []))
      .join("")
      .trim();
    if (res.stop_reason === "refusal" || !text) return { text: ruleAnswer(data, last), source: "rules" };
    return { text, source: "claude" };
  } catch (e) {
    if (e instanceof Anthropic.APIError) console.error("assistant API error", e.status, e.message);
    else console.error(e);
    return { text: ruleAnswer(data, last), source: "rules" };
  }
}

const CAVEAT = "예상 금액이라 심사 결과에 따라 달라질 수 있어요.";

/** API 키가 없거나 호출에 실패했을 때 쓰는 규칙 기반 답변 (조사는 받침에 맞게 고쳐 돌려준다) */
export function ruleAnswer(d: Facts, q: string): string {
  return fixJosa(ruleAnswerRaw(d, q));
}

const PHONE_HARD = /휴대\s*(폰|전화)|핸드폰|스마트폰|폰을|폰이|전화기/;
const CANNOT = /못|어렵|힘들|없|모르/;

function ruleAnswerRaw(d: Facts, q: string): string {
  const gaps = d.받지_못한_보험금;
  const s = d.요약;
  const family = d.대화상대 !== "계약자 본인";

  if (/사기|비밀번호|인증번호|보이스|피싱/.test(q)) {
    return "저는 비밀번호나 인증번호를 절대 묻지 않아요. 누가 그런 것을 달라고 하면 사기일 수 있으니 알려 주지 마시고 우체국에 먼저 물어보세요.";
  }
  if (/전화|상담|고객센터|창구|사람/.test(q)) {
    return `우체국보험 고객센터는 ${POST_CALL_CENTER}이고 평일 9시부터 18시까지 받아요. 실손24에 대한 것은 실손24 고객센터 ${S24_CALL_CENTER}에 물어보시면 돼요. 가까운 우체국 창구에서도 도와드려요.`;
  }
  if (!d.찾기를_해_봤는가 && !gaps.length && !d.청구서.length) {
    return "아직 받지 못한 보험금을 찾아보지 않았어요. 처음 화면에서 '찾기'를 눌러 주시면 카드 결제내역과 병원 진료내역에서 청구하지 않은 진료를 찾아 드릴게요.";
  }
  const phoneHard = PHONE_HARD.test(q) && CANNOT.test(q);
  const counter = ` 휴대전화를 쓰기 어려우시면 가까운 우체국 창구나 우체국보험 고객센터(${POST_CALL_CENTER})에서도 청구를 도와드려요.`;
  if (/가족|자녀|아들|딸|손녀|손자|대신|대리|도와/.test(q)) {
    if (family) {
      return "가족은 청구서를 만들어 드리는 데까지 도울 수 있어요. 마지막 '보내기'는 계약자 본인이 본인 휴대전화에서 눌러야 해요. 보험금은 본인 계좌로만 들어와요.";
    }
    // 이미 연결된 가족이 있으면 허락을 다시 구하라고 하지 않는다 (v3 검토 fidelity-14)
    const linked = d.연결된_가족;
    const writer = linked.find((x) => x.허락 === "청구서 작성까지");
    const head = writer
      ? `${writer.이름} 님(${writer.관계})이 이미 연결돼 있어서 청구서 작성까지 도와드릴 수 있어요.`
      : linked.length
        ? `${linked[0].이름} 님(${linked[0].관계})이 연결돼 있지만 지금은 내역 확인만 허락하셨어요. 청구서 작성까지 맡기시려면 '가족' 메뉴에서 연결을 끊고 다시 허락해 주세요.`
        : "가족이 청구서 작성까지 도와드릴 수 있어요. 화면 아래 '가족' 메뉴에서 가족의 요청을 허락하시면 돼요.";
    return `${head} 마지막 '보내기'는 본인이 누르셔야 하고, 보험금은 본인 계좌로만 들어와요.${phoneHard ? counter : ""}`;
  }
  if (phoneHard) return `${counter.trim()} 실손24로 대신 청구하려 해도 마지막 보내기는 본인 휴대전화에서 해야 해요.`;
  // 지급까지 걸리는 시간 — '진행·상태'보다 먼저 본다 (v3 검토 fidelity-14)
  if (/얼마나\s*걸|며칠|언제\s*들어|언제\s*(받|나와|입금|지급)|기간이\s*얼마/.test(q)) {
    const c = d.청구서.find((x) => x.상태 !== "본인 보내기 대기");
    const now = c ? ` 가장 최근에 보낸 ${c.진료} 청구는 지금 '${c.상태}' 상태예요.` : "";
    return `보낸 청구는 실제 절차라면 접수 후 ${PAY_BUSINESS_DAYS}영업일 안에 지급되고, 조사가 필요하면 ${PAY_BUSINESS_DAYS_IF_INVESTIGATED}영업일까지 걸릴 수 있어요. 이 시연의 심사는 1분쯤 걸리는 모의 심사예요.${now}`;
  }
  // ('급' 한 글자로 보면 '지급'·'급여'까지 걸린다)
  if (/기한|언제까지|늦|시효|급한|급해|임박|마감/.test(q)) {
    if (!gaps.length) return "지금은 기한이 걸려 있는 미청구 진료가 없어요.";
    // 목록은 위험도 순이라 기한 순서가 아니다 — 남은 날이 가장 적은 건을 고른다 (v3 검토 fidelity-2)
    const g = [...gaps].sort((a, b) => a.남은_날 - b.남은_날)[0];
    // 입원은 퇴원일부터 센 날짜다 — 기준을 함께 말한다 (v3 검토 fidelity-3: '진료받은 날부터'라고 하며 퇴원일 기준 날짜를 읽었다)
    const basis = g.종류 === "입원"
      ? "입원 보험금은 퇴원한 날부터 3년 안에 청구해야 받을 수 있어요(퇴원일로 세는 것은 이 시연의 모의 규칙이에요)"
      : "보험금은 진료받은 날부터 3년 안에 청구해야 받을 수 있어요";
    return `가장 급한 것은 ${g.병원} ${g.진료일} 진료예요. ${g.청구_기한.replace(" — 기한 임박", "")}까지 청구하셔야 해요. ${basis}.`;
  }
  if (/사진|영수증|서류|찍|종이|카드\s*전표|확인서|처방전/.test(q)) {
    const need = gaps.find((x) => x.모자란_서류.length);
    const tail = need ? ` 지금은 ${need.병원} ${need.진료일} 진료에 ${need.모자란_서류.join(", ")}이(가) 필요해요.` : "";
    return `실손24에 연결된 병원의 진료는 본인이 '보내기'를 누를 때 병원이 서류를 실손24를 거쳐 보내요. 병원이 알아서 보내지는 않아요. 연결이 안 된 병원이나, 실손24가 시작되기 전·병원이 연결되기 전의 진료는 병원에서 영수증을 받아 사진으로 올려 주시면 제가 읽어 드려요. 카드 전표로는 안 되고 진료비 영수증이어야 해요.${tail}`;
  }
  // '보낸 청구는 어떻게 됐나요?'는 방법이 아니라 안부를 묻는 말이다 — 아래의 방법 규칙('어떻게'·'청구')보다 먼저 잡는다.
  // '어떻게' 한 낱말로는 잡지 않는다('청구는 어떻게 하나요?'는 방법 질문) (v3 5차 검토 D5-10)
  if (/진행|상태|들어왔|입금|지급|접수|심사|어떻게\s*(됐|되었|돼\s*가|되고)|보낸\s*청구/.test(q)) {
    if (!d.청구서.length) return "아직 만들어 둔 청구서나 보낸 청구가 없어요.";
    const c = d.청구서[0];
    if (c.상태 === "본인 보내기 대기") {
      return `${c.작성한_사람} 님이 만든 청구서가 본인의 '보내기'를 기다리고 있어요. ${c.진료}, ${c.예상_금액}이에요. 서류를 보낸 뒤 심사를 거쳐 지급돼요.`;
    }
    const review = c.서류_검토.startsWith("받은 서류를 읽는 중") ? ` ${c.서류_검토}이에요.` : "";
    return `가장 최근에 보낸 ${c.진료} 청구는 지금 '${c.상태}' 상태예요. 예상 금액은 ${c.예상_금액}이에요.${review} 심사와 지급은 우체국보험이 해요.`;
  }
  if (/실손24|무료|수수료|돈\s*드/.test(q)) {
    return "실손24는 무료예요. 병원이 알아서 보내지는 않아요. 본인이 진료 건을 골라 '보내기'를 누르면 그때 병원이 서류를 실손24를 거쳐 우체국보험으로 보내요. 실손24가 시작되기 전이나 병원이 연결되기 전의 진료는 안 돼요. 서류를 보냈다고 곧 지급되는 것은 아니고, 우체국보험이 심사한 뒤에 지급해요.";
  }
  if (/어떻게|방법|청구|보내/.test(q)) {
    const tail = family ? " 가족은 청구서 작성까지 도울 수 있고, 마지막 '보내기'는 본인이 눌러야 해요." : "";
    return `화면 아래 '받을 돈'에서 진료를 고르고 청구서를 만든 다음 '보내기'를 누르시면 돼요. 실손24에 연결된 병원은 보내기를 누를 때 병원이 서류를 보내고, 연결이 안 된 병원은 영수증 사진을 올리시면 돼요.${tail}`;
  }
  if (!gaps.length || !s || !s.청구할_수_있는_건수) {
    return s?.본인의_보내기를_기다리는_청구서_수
      ? "새로 청구할 진료는 없지만, 만들어 둔 청구서가 본인의 '보내기'를 기다리고 있어요. '청구 내역'에서 확인해 주세요."
      : "지금은 받지 못한 보험금이 없어요. 병원에 다녀오신 뒤 '찾기'를 다시 눌러 주시면 제가 살펴볼게요.";
  }
  const urgent = s.기한_임박_건수 ? ` 그중 ${s.기한_임박_건수}건은 기한이 얼마 남지 않았어요.` : "";
  const exact = s.금액이_확정됐는가 ? ""
    : s.서류를_읽기_전의_어림_건수 > 0 ? " 서류를 읽기 전이라 어림한 범위예요."
      : " 같은 날 다른 건(약국 등)의 서류를 읽으면 금액이 정해져요.";
  return `청구할 수 있는 진료가 ${s.청구할_수_있는_건수}건 있고, 모두 받으시면 ${s.예상_금액}이에요.${urgent}${exact} ${CAVEAT}`;
}
