import { describe, expect, it } from "vitest";
import { activeDelegation, age, getUser, listUsers, policiesOf } from "@/lib/core";
import { addYears, daysBetween } from "@/lib/dates";
import { resetDemo, today } from "@/lib/db";
import { PERSONAS } from "@/lib/personas";
import { Rng } from "@/lib/prng";

describe("바탕 데이터", () => {
  it("가상 인물과 계약이 시드된다", () => {
    expect(today()).toBe("2026-11-27");
    expect(listUsers()).toHaveLength(PERSONAS.length);
    expect(age(getUser("u_kim")!)).toBe(78);
    expect(policiesOf("u_kim")[0]).toMatchObject({ plan: "gen2a", status: "active" });
    expect(policiesOf("u_jung")[0]).toMatchObject({ plan: "gen3", riderManual: 1, riderInjection: 0, riderMri: 1 });
  });
  it("처음부터 연결된 가족과 지정대리청구인", () => {
    expect(activeDelegation("u_lee", "u_choi")).toMatchObject({ scope: "claim", status: "active" });
    expect(activeDelegation("u_kim", "u_park")).toBeUndefined();
    expect(getUser("u_parkms")!.designatedProxyId).toBe("u_yoon");
  });
  it("처음으로 되돌려도 같은 상태가 된다", () => {
    resetDemo();
    expect(listUsers()).toHaveLength(PERSONAS.length);
  });
});

describe("날짜·난수", () => {
  it("청구 기한은 3년 뒤 같은 날이다 (윤일 포함)", () => {
    expect(addYears("2023-12-13", 3)).toBe("2026-12-13");
    expect(addYears("2024-02-29", 3)).toBe("2027-02-28");
    expect(daysBetween("2026-11-27", "2026-12-13")).toBe(16);
  });
  it("같은 시드는 같은 수열을 낸다", () => {
    const a = new Rng("x"), b = new Rng("x");
    expect([a.int(1, 100), a.amount(1000, 9000), a.pick(["p", "q", "r"])]).toEqual([b.int(1, 100), b.amount(1000, 9000), b.pick(["p", "q", "r"])]);
  });
});
