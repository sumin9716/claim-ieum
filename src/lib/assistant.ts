import Anthropic from "@anthropic-ai/sdk";
import { daysLeftText, koDate, won } from "./format";
import { claimsOf, detect, policiesOf, type Ctx } from "./service";
import { PLANS } from "./rules";

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

const STATUS = { received: "접수됨", reviewing: "심사 중", paid: "지급 완료" };

function facts(ctx: Ctx) {
  const d = detect(ctx.subject.id);
  return {
    계약자: ctx.subject.name,
    대화상대: ctx.delegation ? `${ctx.me.name} (${ctx.delegation.relation}, 대리인)` : "계약자 본인",
    진료내역_연결됨: Boolean(ctx.subject.linked),
    보험: policiesOf(ctx.subject.id).map((p) => ({ 상품: p.product, 구분: PLANS[p.gen].label, 가입일: p.startDate })),
    받지_못한_보험금: d.gaps.map((g) => ({
      병원: g.treatment.hospital,
      진료일: koDate(g.treatment.date),
      내용: g.treatment.diagnosis,
      낸_돈: won(g.estimate.paidByPatient),
      예상_보험금: won(g.estimate.amount),
      청구_기한: `${koDate(g.deadline)} (${daysLeftText(g.daysLeft)})`,
      서류: g.treatment.linked ? "병원이 실손24로 전자 전송" : "올리신 영수증 사진",
    })),
    예상_합계: won(d.total),
    청구_내역: claimsOf(ctx.subject.id).map((c) => ({
      병원: c.hospital, 금액: won(c.estAmount), 상태: STATUS[c.status], 접수번호: c.receiptNo,
    })),
  };
}

const SYSTEM = `당신은 우체국 '잇다' 앱(모의) 안의 보험금 청구 도우미 '이음이'입니다. 상대는 주로 70~80대 어르신이나 그 가족입니다.

말하는 방식:
- 존댓말로, 한 문장을 짧게, 한 번에 서너 문장 이내로 답합니다. 화면 글씨가 크기 때문에 긴 답은 읽기 어렵습니다.
- 보험·금융 전문용어는 쉬운 말로 바꿉니다(예: 소멸시효 → 청구할 수 있는 기한, 자기부담금 → 본인이 내는 몫).
- 목록 기호나 굵은 글씨 같은 서식 없이 평범한 문장으로 씁니다. 답이 음성으로 읽힐 수 있습니다.

지켜야 할 것:
- 금액·기한·병원 이름은 아래 <자료>에 있는 것만 말합니다. 자료에 없으면 모른다고 하고 우체국 창구나 우체국보험 고객센터 확인을 권합니다.
- 금액은 예상액이며 심사 결과에 따라 달라질 수 있다는 점을 금액을 말할 때 한 번 덧붙입니다.
- 청구는 화면 아래 '받을 돈' 메뉴에서 할 수 있다고 안내합니다. 목록에 없는 병원(실손24에 연결되지 않은 병원)은 처음 화면의 '영수증 사진 올리기'로 영수증을 찍어 올리면 된다고 안내합니다. 당신이 직접 청구를 대신 넣을 수는 없습니다.
- 계좌 비밀번호나 인증번호를 묻지 않습니다. 누군가 그런 것을 요구했다는 이야기가 나오면 사기일 수 있다고 알립니다.
- 진단이나 치료에 대한 의학적 판단은 하지 않습니다.`;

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

/** API 키가 없거나 호출에 실패했을 때 쓰는 규칙 기반 답변 */
function ruleAnswer(d: ReturnType<typeof facts>, q: string): string {
  const gaps = d.받지_못한_보험금;
  if (!d.진료내역_연결됨) {
    return "아직 병원 진료내역을 불러오지 않았어요. 처음 화면에서 '진료내역 불러오기'를 눌러 주시면 받지 못한 보험금을 찾아 드릴게요.";
  }
  if (/사기|비밀번호|인증번호|보이스/.test(q)) {
    return "저는 비밀번호나 인증번호를 절대 묻지 않아요. 누가 그런 것을 달라고 하면 사기일 수 있으니 알려 주지 마시고 우체국에 먼저 물어보세요.";
  }
  if (/기한|언제까지|늦|시효|급/.test(q)) {
    if (!gaps.length) return "지금은 기한이 걸려 있는 미청구 건이 없어요.";
    const g = gaps[0];
    return `가장 급한 것은 ${g.병원} ${g.진료일} 진료예요. ${g.청구_기한}까지 청구하셔야 해요. 보험금은 진료받은 날부터 3년 안에 청구해야 받을 수 있어요.`;
  }
  if (/가족|자녀|아들|딸|대신|대리/.test(q)) {
    return "가족이 대신 청구해 드릴 수 있어요. 화면 아래 '가족' 메뉴에서 가족의 요청을 허락하시면 돼요. 보험금은 누가 청구하든 본인 계좌로만 들어와요.";
  }
  if (/어떻게|방법|청구|서류|영수증/.test(q)) {
    return "화면 아래 '받을 돈'을 누르고 '청구하기'를 누르시면 돼요. 대부분 병원은 서류를 바로 보내 줘요. 연결이 안 된 병원은 처음 화면의 '영수증 사진 올리기'로 영수증을 찍어 올리시면 제가 읽어서 넣어 드려요.";
  }
  if (/진행|상태|들어왔|입금|지급/.test(q)) {
    if (!d.청구_내역.length) return "아직 청구하신 내역이 없어요.";
    const c = d.청구_내역[0];
    return `가장 최근에 청구하신 ${c.병원} 건은 지금 '${c.상태}' 상태예요. 금액은 ${c.금액}이에요.`;
  }
  if (!gaps.length) return "지금은 받지 못한 보험금이 없어요. 병원에 다녀오시면 제가 다시 살펴볼게요.";
  return `받지 못한 보험금이 ${gaps.length}건 있고, 모두 받으시면 약 ${d.예상_합계}이에요. 가장 큰 것은 ${[...gaps].sort((a, b) => num(b.예상_보험금) - num(a.예상_보험금))[0].병원} 건이에요. 예상 금액이라 심사 결과에 따라 조금 달라질 수 있어요.`;
}

const num = (s: string) => Number(s.replace(/[^0-9]/g, ""));
