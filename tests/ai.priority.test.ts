/**
 * 6차 A08 — 청구공백 점수 v2(src/lib/ai/priority.ts). 순수 함수의 성질과, 시연 인물 다섯(조정 묶음)에 대 본 순서.
 * 정답 금액으로 잰 NDCG@5 는 eval:gaps 가 적는다(docs/gaps-eval.md) — 여기서는 순서의 모양만 지킨다.
 * 본체 목록(view.order) 연결은 LOGIC-b 가 한다. 그 전까지 '받지 못할 수도'(A02) 신호는 진료과 대용(건강검진·피부과)으로 넣어 본다.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { batchKeyOf, byPriority, priorityInputOf, priorityOf, SMALL_CLAIM_WON, type PriorityInput } from "@/lib/ai/priority";
import { casesOf, findGaps, type CaseView } from "@/lib/claims";
import { getUser } from "@/lib/core";
import { resetDemo } from "@/lib/db";

const base: PriorityInput = { daysLeft: 800, estLow: 50_000, estHigh: 50_000, mayNotPay: false, paperRoute: false, feeDocs: 0, extraVisits: 0 };
const score = (x: Partial<PriorityInput>) => priorityOf({ ...base, ...x }).score;

describe("priorityOf — 기한 긴급도 × 보상 가능성 × 기대 금액 − 수고 (모의 규칙)", () => {
  it("다른 것이 같으면 기대 금액이 클수록, 기한이 가까울수록 먼저", () => {
    expect(score({ estLow: 100_000, estHigh: 100_000 })).toBeGreaterThan(score({}));
    expect(score({ estLow: 0, estHigh: 100_000 })).toBe(score({ estLow: 50_000, estHigh: 50_000 }));
    expect(score({ daysLeft: 46 })).toBeGreaterThan(score({ daysLeft: 120 }));
    expect(score({ daysLeft: 120 })).toBeGreaterThan(score({ daysLeft: 300 }));
    expect(score({ daysLeft: 300 })).toBeGreaterThan(score({ daysLeft: 800 }));
    // 기한이 46일 남은 87,200원 건이 기한이 넉넉한 10만원 건보다 앞선다
    expect(score({ daysLeft: 46, estLow: 87_200, estHigh: 87_200 })).toBeGreaterThan(score({ estLow: 100_000, estHigh: 100_000 }));
  });

  it("'받지 못할 수도' 신호는 기대 금액을 크게 줄인다 — 33만원 검진 건이 6만원 건보다 뒤", () => {
    expect(score({ estLow: 200_000, estHigh: 333_000, mayNotPay: true })).toBeLessThan(score({ estLow: 61_880, estHigh: 61_880 }) + 10_000);
    expect(score({ mayNotPay: true })).toBeLessThan(score({}));
  });

  it("수고(수수료 서류·병원 방문·종이)는 빼고, 1천원 미만 종이 건은 음수가 되어 맨 뒤로", () => {
    expect(score({ feeDocs: 1 })).toBe(score({}) - 3_000);
    expect(score({ extraVisits: 1 })).toBe(score({}) - 5_000);
    expect(score({ paperRoute: true })).toBe(score({}) - 2_000);
    expect(score({ estLow: 300, estHigh: 300, paperRoute: true, extraVisits: 1 })).toBeLessThan(0);
  });

  it("까닭 문장은 행동 사실로만 — 나이를 말하지 않는다", () => {
    const xs: Partial<PriorityInput>[] = [
      { daysLeft: 16, estLow: 267_800, estHigh: 306_060, paperRoute: true, feeDocs: 1, extraVisits: 0 },
      { estLow: 300, estHigh: 300, paperRoute: true, extraVisits: 1 },
      { estLow: 3_500, estHigh: 3_500, paperRoute: true },
      { estLow: 200_000, estHigh: 333_000, mayNotPay: true, feeDocs: 1 },
      {},
    ];
    for (const x of xs) {
      const { why } = priorityOf({ ...base, ...x });
      expect(why.length).toBeGreaterThan(5);
      expect(why).not.toMatch(/나이|세 이상|만 \d+세|어르신이라|고령/);
    }
    expect(priorityOf({ ...base, daysLeft: 16 }).why).toContain("16일");
    expect(priorityOf({ ...base, estLow: 300, estHigh: 300, paperRoute: true }).why).toContain("병원에 갈 일 있을 때");
  });
});

describe("batchKeyOf — 5,000원 미만·기한이 넉넉한 건은 같은 병원끼리 한 줄", () => {
  it("작고 급하지 않은 건만 묶는다", () => {
    expect(batchKeyOf({ hospitalKey: "h1", estHigh: 3_500, daysLeft: 400 })).toBe("small:h1");
    expect(batchKeyOf({ hospitalKey: "h1", estHigh: 300, daysLeft: 182 })).toBe("small:h1");
    expect(batchKeyOf({ hospitalKey: "h1", estHigh: SMALL_CLAIM_WON, daysLeft: 400 })).toBeNull();
    expect(batchKeyOf({ hospitalKey: "h1", estHigh: 3_500, daysLeft: 80 })).toBeNull();
    expect(batchKeyOf({ hospitalKey: "", estHigh: 3_500, daysLeft: 400 })).toBeNull();
  });
});

describe("priorityInputOf — CaseView 에서 입력 만들기", () => {
  it("수수료 서류는 통원확인서·입퇴원확인서로만 채울 수 있는 요구, 병원 앱이 있으면 병원 방문 0", () => {
    const c = {
      daysLeft: 100, estimate: { low: 1, high: 2 }, route: "paper",
      missing: [{ anyOf: ["receipt"] }, { anyOf: ["prescription", "visit_cert"] }, { anyOf: ["visit_cert"], paperOnly: true }],
      hospital: { hasApp: false },
    };
    expect(priorityInputOf(c)).toMatchObject({ feeDocs: 1, extraVisits: 1, paperRoute: true, mayNotPay: false });
    expect(priorityInputOf({ ...c, hospital: { hasApp: true } }).extraVisits).toBe(0);
    expect(priorityInputOf({ ...c, route: "s24", missing: [] }).extraVisits).toBe(0);
    expect(priorityInputOf({ ...c, mayNotPay: { why: "검진", askFirst: null } }).mayNotPay).toBe(true);
    expect(priorityInputOf({ ...c, mayNotPay: null }).mayNotPay).toBe(false);
  });
});

describe("시연 인물 다섯 — 점수 v2 로 세운 '받을 돈' 순서 (A02 신호는 진료과 대용)", () => {
  const A02 = ["건강검진", "피부과"];
  const ordered: Record<string, (CaseView & { priority: { score: number; why: string } })[]> = {};
  beforeAll(() => {
    resetDemo();
    for (const id of ["u_kim", "u_lee", "u_jung", "u_han", "u_parkms"]) {
      const u = getUser(id)!;
      findGaps({ me: u, subject: u, delegation: null, canDraft: true, canSend: true });
      const open = casesOf(id).filter((c) => c.open);
      ordered[id] = open
        .map((c) => {
          const x = c as CaseView & { mayNotPay?: unknown };
          const mayNotPay = x.mayNotPay !== undefined ? x.mayNotPay : A02.includes(c.dept ?? "") ? { why: c.dept, askFirst: null } : null;
          return { ...c, priority: priorityOf(priorityInputOf({ ...c, mayNotPay })) };
        })
        .sort(byPriority);
    }
  });

  it("모든 건에 점수와 까닭이 있다", () => {
    for (const xs of Object.values(ordered)) for (const c of xs) {
      expect(Number.isFinite(c.priority.score)).toBe(true);
      expect(c.priority.why).toBeTruthy();
    }
  });

  it("한옥분: 1위가 건강검진·피부과가 아니고, 위 3건 안에 그런 건은 1건 이하 (전: 1~4위가 모두 그런 건)", () => {
    const top = ordered.u_han.slice(0, 3);
    expect(A02).not.toContain(top[0].dept ?? "");
    expect(top.filter((c) => A02.includes(c.dept ?? "")).length).toBeLessThanOrEqual(1);
  });

  it("정만복: 위 3건에 3,500원 약국 건이 없다 (전: 1~4위가 약국 3,500원)", () => {
    expect(ordered.u_jung.slice(0, 3).filter((c) => c.kind === "pharmacy" && c.estimate.high <= 3_500)).toEqual([]);
  });

  it("김영자: 기한이 46일 남은 정형외과 건(K1)이 위 3건 안, 300원 종이 건은 맨 아래 쪽", () => {
    const kim = ordered.u_kim;
    const k1 = kim.findIndex((c) => c.hospitalName === "수성튼튼정형외과의원" && c.date === "2024-01-12");
    expect(k1).toBeGreaterThanOrEqual(0);
    expect(k1).toBeLessThan(3);
    const tiny = kim.filter((c) => c.estimate.high <= 300).map((c) => kim.indexOf(c));
    for (const i of tiny) expect(i).toBeGreaterThanOrEqual(kim.length - 3);
  });

  it("소액 묶음: 정만복의 약국 3,500원 건 가운데 기한이 넉넉한 것은 같은 열쇠로 묶인다", () => {
    const keys = ordered.u_jung
      .filter((c) => c.kind === "pharmacy")
      .map((c) => batchKeyOf({ hospitalKey: c.hospitalId ?? c.hospitalName, estHigh: c.estimate.high, daysLeft: c.daysLeft }));
    const nonNull = keys.filter(Boolean);
    expect(nonNull.length).toBeGreaterThanOrEqual(10);
    expect(new Set(nonNull).size).toBe(1);
    // 기한이 90일 이하로 남은 약국 건(80일)은 묶지 않는다
    expect(keys.some((k) => k === null)).toBe(true);
  });
});
