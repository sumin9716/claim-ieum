/**
 * 보장 산식 — v3 5차(최종) 검토 회귀 테스트.
 *   D5-9 어림이 한 값(low === high)이면 범위의 근거 글이 '범위가 넓어요'·'범위를 좁혔어요'라고 하지 않는다
 */
import { describe, expect, it } from "vitest";
import { roughEstimate, roughEstimateGroup } from "@/lib/rules";
import type { PlanKey, Policy } from "@/lib/types";

const pol = (plan: PlanKey, extra: Partial<Policy> = {}): Policy => ({
  id: `p_${plan}`, userId: "u", insurer: "우체국보험(가상)", product: "모의 실손", plan, variant: null,
  riderManual: 0, riderInjection: 0, riderMri: 0, startDate: "2012-03-05", status: "active", endDate: null, ...extra,
});

describe("D5-9 — 한 값으로 나온 어림은 '범위가 넓어요'라고 하지 않는다", () => {
  it("2세대 초기(정액 공제)의 통원: 급여든 비급여든 같은 값 — 근거 글에 '범위'가 없고, 출처(card·s24)의 낱말은 남는다", () => {
    const gen2a = pol("gen2a");
    for (const source of ["card", "s24"] as const) {
      const e = roughEstimate({ paid: 40_000, kind: "outpatient", hospitalType: "clinic", source }, gen2a);
      expect(e.low).toBe(e.high);
      expect(e.basis.source).toBe(source);
      expect(e.basis.text).not.toContain("범위");
      expect(e.basis.text).toContain(source === "card" ? "카드 결제" : "실손24");
    }
  });

  it("급여·비급여 나눔을 알아 한 값이 된 어림: '범위를 좁혔어요'가 아니라 '나눔을 알고 어림했어요'", () => {
    const e = roughEstimate({ paid: 71_900, kind: "outpatient", hospitalType: "clinic", source: "s24", split: { covered: 11_900, noncovered: 60_000 } }, pol("gen4"));
    expect([e.low, e.high]).toEqual([31_900, 31_900]);
    expect(e.basis.source).toBe("split");
    expect(e.basis.text).not.toContain("범위");
  });

  it("범위가 있는 어림(low < high)의 근거 글은 그대로다", () => {
    const gen4 = pol("gen4");
    const card = roughEstimate({ paid: 71_900, kind: "outpatient", hospitalType: "clinic" }, gen4);
    expect(card.low).toBeLessThan(card.high);
    expect(card.basis.text).toBe("카드 결제 금액만 알아서 범위가 넓어요. 진료 종류도 병원 이름으로 짐작했어요.");
    const s24 = roughEstimate({ paid: 71_900, kind: "outpatient", hospitalType: "clinic", source: "s24" }, gen4);
    expect(s24.basis.text).toBe("실손24 조회로 진료 종류는 알지만, 급여·비급여 나눔은 서류를 읽어야 알 수 있어 범위가 넓어요.");
  });

  it("묶음: 건마다 자기 범위로 고른다 (합계는 범위여도 한 값인 건은 한 값의 글)", () => {
    const g = roughEstimateGroup([
      { id: "a", paid: 40_000, kind: "outpatient", hospitalType: "clinic", source: "s24" },
    ], pol("gen2a"));
    for (const c of g.cases) if (c.estimate.low === c.estimate.high) expect(c.estimate.basis.text).not.toContain("범위");
    if (g.total.low === g.total.high) expect(g.total.basis.text).not.toContain("범위");
  });
});
