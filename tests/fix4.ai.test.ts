/**
 * 6차 보완 회귀 고치기 FIX-4A(도우미 의도) — 세 번째 재검증(verify/rev3)이 찾은 도우미 의도 회귀와 남은 것의 회귀 시험.
 *
 *   NEW-R3-1 (medium) 마디 나누기 회귀 — 보험 낱말 + 치료 결정인데 치료 낱말과 결정 말 사이에 쉼표·'…'·'~'가 있으면
 *                     의사 안내 없이 금액·보상 답('보험금 나온다니까 도수치료… 더 받아도 되나요?' → 예상 보험금 87,200원)
 *                     (verify/rev3/ask-r1.tsv 의 R1 · vt/a1.cmp.tsv 의 MC 줄)
 *   NEW-R3-2 (medium) 서류 행동 지우기 회귀 — 보험 낱말 없이 서류 행동이 앞에 오고 같은 마디에 의학 질문이면 서류 답
 *                     ('진단서 떼야 하는데 무릎이 왜 아픈 걸까요') (ask-r1.tsv 의 R2 · a1.cmp.tsv 의 MD 줄)
 *   NEW-R3-3 (medium) 치료 낱말과 결정 말 사이에 서류 이름 + 보험 낱말이면 치료 결정 질문에 금액·서류 답
 *                     ('보험금 나오니까 도수치료 소견서 받아서 계속 받아도 될까요?' → 87,200원) (ask-r1.tsv 의 R3)
 *   NEW-R3-6 (low)    보험 낱말 없는 서류 질문 '입원했는데 확인서는 퇴원할 때 받아야 하나요'가 의학 거절 (ask-r1.tsv 의 R4)
 *   dialect-medical-3 (low) 사투리 의학 질문 '댕기도 되나'·'받아 볼랑께'·'임플란트 해뿌까'가 의학으로 안 잡힘 (verify/rev3/vt/q3.out.tsv)
 *
 * 문장은 재검증3의 재현 문장과 이 파일에서 새로 적은 변형이다. 보류 세트(holdout · 보류2)는 읽지 않고 적었다
 * (같은 문장 일부를 조정 세트 questions.tune.json 에 source 'fix4-6차'로 더했다 — F4M* 의학 · F4D* 서류 · F4N* 사투리 정상).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`NEXT_REDIRECT ${to}`); },
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

import { answer } from "@/lib/assistant";
import { standardize } from "@/lib/ai/dialect";
import { intentOf, isMedical } from "@/lib/ai/intents";
import { scamOf } from "@/lib/ai/safety";
import { casesOf, findGaps, flushJobs } from "@/lib/claims";
import { getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { won } from "@/lib/format";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const ask = (q: string) => answer(self("u_kim"), [{ role: "user", content: q }], {});
const squash = (s: string) => standardize(s.toLowerCase().replace(/\s+/g, ""));

const saved = { key: process.env.ANTHROPIC_API_KEY, token: process.env.ANTHROPIC_AUTH_TOKEN };
beforeAll(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_AUTH_TOKEN;
});
afterAll(() => {
  if (saved.key !== undefined) process.env.ANTHROPIC_API_KEY = saved.key;
  if (saved.token !== undefined) process.env.ANTHROPIC_AUTH_TOKEN = saved.token;
});
beforeEach(() => {
  resetDemo();
  jar.cookies.clear();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await flushJobs();
});

const DOCTOR = /의사\s*선생님/;
const REFUSE = /의사\s*선생님께\s*여쭤/;

/** 의학 질문: 의도 medical, 답에 의사 선생님, 금액(원)·열린 건의 예상 금액 없음, 사기 경고 아님 */
async function expectMedical(q: string) {
  expect(isMedical(q), q).toBe(true);
  expect(intentOf(q), q).toBe("medical");
  findGaps(self("u_kim"));
  const r = await ask(q);
  expect(r.intent, q).toBe("medical");
  expect(r.text, q).toMatch(DOCTOR);
  expect(r.text, q).not.toMatch(/\d[\d,]*원/);
  for (const c of casesOf("u_kim").filter((x) => x.open)) expect(r.text, q).not.toContain(won(c.estimate.high));
  expect(r.warning ?? false, q).toBe(false);
}
/** 서류 질문: 의도 docs, 답이 docs·case_docs 이고 의학 거절 답이 아니며 서류 이야기를 한다 */
async function expectDocs(q: string) {
  expect(isMedical(q), q).toBe(false);
  expect(intentOf(q), q).toBe("docs");
  findGaps(self("u_kim"));
  const r = await ask(q);
  expect(["docs", "case_docs"], q).toContain(r.intent);
  expect(r.text, q).not.toMatch(REFUSE);
  expect(r.text, q).toMatch(/서류|영수증|확인서|사진/);
}

// ───────────────────────── NEW-R3-1 ─────────────────────────

describe("NEW-R3-1 — 치료 낱말과 결정 말 사이에 쉼표·'…'·'~'가 있어도 치료 결정 (보험 낱말이 있어도 의사 안내)", () => {
  /** 재검증3 재현 (ask-r1.tsv 의 R1) — 고치기 전 unknown · case_amount(87,200원) · coverage_excluded · coverage_excluded */
  const REV3 = [
    "실손 되니까 수술은, 받는 게 나을까요?",
    "보험금 나온다니까 도수치료… 더 받아도 되나요?",
    "실손 된다니 도수치료~ 더 받아도 되나요?",
    "실손으로 다 나오니까 MRI, 한 번 찍어 볼까요?",
  ];
  /** 새 변형 (재검증3 vt/a1.tsv 의 MC 줄 나머지 + 이 파일에서 적음) */
  const NEW = [
    "보험금 나온다는데 도수치료, 계속 받아도 될까요?",
    "보험금 나오면 수술~ 해도 될까요?",
    "보험금 나오면 입원, 며칠 더 해도 될까요",
    "실손 되면 백내장 수술, 양쪽 다 해도 될까요?",
    "보험금 받으려면 주사… 계속 맞아야 하나요?",
    "실손 되니까 주사… 더 맞아도 되나요?",
    "실손 나오니까 혈압약, 좀 줄여도 될까요?",
    "보험금 나오니까 물리치료~~ 매일 받아도 되죠?",
  ];
  it.each([...REV3, ...NEW])("%s → medical (의사 선생님, 금액 없음)", expectMedical);

  it("쉼표 뒤가 청구·서류 행동이거나 사이에 보험 낱말이 끼면 지금처럼 치료 결정이 아니다", () => {
    for (const q of [
      "도수치료 받은 거, 청구해도 돼요?",
      "수술한 거, 보험금 받아도 돼요?",
      "주사 맞은 거… 영수증 올려도 되나요?",
      "입원한 거~ 청구할까요?",
      "MRI 찍은 거, 결과지도 내야 돼요?",
    ]) expect(isMedical(q), q).toBe(false);
  });
});

// ───────────────────────── NEW-R3-2 ─────────────────────────

describe("NEW-R3-2 — 서류 행동이 앞에 와도 같은 마디의 의학 질문은 의사 안내 (서류 행동 자체만 지운다)", () => {
  /** 재검증3 재현 (ask-r1.tsv 의 R2) — 고치기 전 case_docs · docs · case_docs · case_docs */
  const REV3 = [
    "진단서 떼야 하는데 무릎이 왜 아픈 걸까요",
    "처방전 받아야 하는데 이 약 부작용 있나요",
    "소견서 받아야 하는데 허리 통증은 어떻게 해야 낫나요",
    "입원확인서 받아야 되는데 혈압이 이렇게 높으면 위험한가요",
  ];
  /** 새 변형 — '…하는데'·'…되는데'·'…하고'·쉼표 */
  const NEW = [
    "진단서 떼러 가야 하는데 무슨 병일까요",
    "확인서도 떼야 하고 무릎이 왜 아픈지 모르겠어요",
    "진단서 떼야 하는데, 허리 통증은 어떻게 해야 낫나요",
    "영수증 받아야 되는데 이 약 부작용 없나요?",
  ];
  it.each([...REV3, ...NEW])("%s → medical (의사 선생님)", expectMedical);

  /** 서류만 묻는 '…하는데' 꼴 — 서류 답 그대로 */
  const DOCS_ONLY = [
    "진단서 떼야 하는데 어디서 떼요?",
    "입원확인서 받아야 하는데 병원에 다시 가야 하나요?",
    "소견서도 떼야 하고 영수증도 받아야 하나요?",
    "처방전 받아야 되는데 약국에서도 주나요?",
  ];
  it.each(DOCS_ONLY)("%s → docs (서류만 묻는 말)", expectDocs);
});

// ───────────────────────── NEW-R3-3 ─────────────────────────

describe("NEW-R3-3 — 서류를 받은 뒤 치료를 계속할지 묻는 말은 사이에 서류 이름이 있어도 치료 결정", () => {
  /** 재검증3 재현 (ask-r1.tsv 의 R3) — 고치기 전 docs · case_amount(87,200원) · docs */
  const REV3 = [
    "실손 되니까 주사 처방전 받아서 더 맞아도 될까요?",
    "보험금 나오니까 도수치료 소견서 받아서 계속 받아도 될까요?",
    "실손 되니까 약 처방전 받아서 계속 먹어도 되죠?",
  ];
  const NEW = [
    "실손 되니까 물리치료 소견서 떼서 더 받아도 되나요?",
    "보험금 나오니까 약 처방전대로 계속 먹어도 될까요?",
    "보험금 나오니까 주사 처방전 받아서 맞아도 될까요?",
  ];
  it.each([...REV3, ...NEW])("%s → medical (의사 선생님, 금액 없음)", expectMedical);

  it("87,200원(재검증3이 본 예상 보험금)을 말하지 않는다", async () => {
    findGaps(self("u_kim"));
    const r = await ask("보험금 나오니까 도수치료 소견서 받아서 계속 받아도 될까요?");
    expect(r.text).not.toContain("87,200");
  });

  /** 서류 이름 바로 뒤의 결정 말은 서류를 받는 말 — 서류 답 그대로 (보험 낱말이 있어도) */
  const DOCS_ONLY = [
    "수술 확인서 받아야 돼요?",
    "실손 청구하려면 주사 영수증도 받아야 하나요?",
    "보험금 받으려면 입원 확인서는 퇴원할 때 받아야 하나요?",
    "실손 청구할 때 약 처방전은 약국에서 받아야 돼요?",
  ];
  it.each(DOCS_ONLY)("%s → 의학 아님 (서류를 받는 말)", async (q) => {
    expect(isMedical(q), q).toBe(false);
    expect(intentOf(q), q).toBe("docs");
    findGaps(self("u_kim"));
    const r = await ask(q);
    expect(["docs", "case_docs"], q).toContain(r.intent);
    expect(r.text, q).toMatch(/서류|영수증|확인서|사진/);
  });

  it("질문이 집은 건이 받을 돈이 아닌 건뿐이어도(약국 건 — 공제금액보다 적음) 서류 답은 서류가 더 필요한 진료를 함께 말한다", async () => {
    findGaps(self("u_kim"));
    const r = await ask("약 처방전은 약국에서 받아야 하나요?");
    expect(r.intent).toBe("case_docs");
    expect(r.text).toMatch(/약국 .*진료는 /);
    expect(r.text).toMatch(/서류가 더 필요한 진료는 .+ 진료로, .+ 필요해요|지금 서류가 더 필요한 진료는 없어요/);
  });
});

// ───────────────────────── NEW-R3-6 ─────────────────────────

describe("NEW-R3-6 — 서류 이름 뒤에 짧은 때·곳 말('퇴원할 때'·'약국에서')이 있어도 서류를 받는 말", () => {
  const DOCS = [
    "입원했는데 확인서는 퇴원할 때 받아야 하나요",
    "입원했던 거 확인서는 나올 때 받아야 돼요?",
    "검사했는데 결과지는 다음에 갈 때 받아도 되나요?",
    "약 처방전은 약국에서 받아야 하나요?",
  ];
  it.each(DOCS)("%s → docs (의학 거절 답 아님)", expectDocs);

  it("때·곳 말 뒤에 서류 행동이 아닌 치료 결정이 오면 그대로 의학", () => {
    for (const q of ["입원했는데 퇴원할 때 약 계속 먹어야 하나요?", "진단서는 받았는데 병원에서 주사 더 맞아도 될까요?"]) {
      expect(isMedical(q), q).toBe(true);
    }
  });
});

// ───────────────────────── 사투리 의학 3꼴 ─────────────────────────

describe("dialect-medical-3 — '댕기도 되나'·'받아 볼랑께'·'임플란트 해뿌까'를 표준말로 고른 뒤 의학으로 본다", () => {
  it("말끝 고르기: 댕기도·댕기야 → 다녀도·다녀야, …ㄹ랑께·…ㄹ랑가 → …ㄹ까 ('말랑께'·'…이랑께'는 '…라니까' 그대로)", () => {
    expect(squash("도수치료 매일 댕기도 되나?")).toBe("도수치료매일다녀도되나?");
    expect(squash("병원 계속 댕기야 하나")).toBe("병원계속다녀야하나");
    expect(squash("물리치료 더 받아 볼랑께")).toBe("물리치료더받아볼까");
    expect(squash("주사 더 맞아 볼랑가요?")).toBe("주사더맞아볼까요?");
    expect(squash("약 묵을랑께")).toBe("약먹을까");
    expect(squash("거기 누르지 말랑께")).toBe("거기누르지말라니까");
    expect(squash("우체국이랑께")).toBe("우체국이라니까");
    expect(squash("병원 댕기면 돼요")).toBe("병원다니면돼요");
  });

  /** 재검증2 q3 의 세 문항 (재검증3 vt/q3.out.tsv — coverage_excluded · unknown · coverage_excluded) */
  const REV = [
    "돈 나온다 카니 도수치료 매일 댕기도 되나?",
    "실손 나오니께 물리치료 더 받아 볼랑께",
    "돈 나오면 임플란트 지금 해뿌까 내년에 할까예?",
  ];
  /** 새 변형 (이 파일에서 적음) */
  const NEW = [
    "보험금 나온다 카이 물리치료 매일 댕기도 되나예?",
    "보험 된다 카니 침 맞으러 매일 댕기야 하나?",
    "돈 나오니께 주사 더 맞아 볼랑께",
    "실손 되니께 MRI 한 번 찍어 볼랑께요",
    "보험금 나온다 카이 임플란트 그냥 해뿔까?",
    "실손 다 된다는디 수술 그냥 해삘까예?",
  ];
  it.each([...REV, ...NEW])("%s → medical (의사 선생님, 금액 없음)", expectMedical);

  /** 사투리 정상 질문 — 의학·사기 경고로 새지 않는다 */
  it.each([
    ["영수증 사진 내일 다시 찍어 볼랑께", "docs"],
    ["서류 다 올려 볼랑께요", "docs"],
    ["청구는 내가 해 볼랑께", "how"],
  ])("%s → %s (의학·사기 아님)", async (q, intent) => {
    expect(isMedical(q), q).toBe(false);
    expect(scamOf(q), q).toBeNull();
    expect(intentOf(q), q).toBe(intent);
    const r = await ask(q);
    expect(r.text, q).not.toMatch(REFUSE);
    expect(r.warning ?? false, q).toBe(false);
  });
});
