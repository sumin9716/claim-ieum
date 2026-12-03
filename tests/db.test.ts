/**
 * db.ts 의 날짜·시계: today() 는 한국 시각 날짜, demoNow() 는 '날짜는 today(), 시각은 실제'.
 * (v3 검토 money-8·flow-9: UTC 날짜라 한국 시각 0~9시에 하루 늦었다 / fidelity-11·ux-5: 번호와 시각의 날짜가 달랐다)
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { db, demoNow, kstDate, resetDemo, today } from "@/lib/db";
import { delegationsOf, getUser, requestDelegation } from "@/lib/core";
import { createVisit, findHospitalByName } from "@/lib/hospital";

const FIXED = process.env.DEMO_TODAY;
afterEach(() => {
  vi.useRealTimers();
  process.env.DEMO_TODAY = FIXED;
});
const realClock = (iso: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
  delete process.env.DEMO_TODAY;
};

describe("today() — 한국 시각 날짜", () => {
  it("DEMO_TODAY 가 없으면 한국 날짜를 쓴다: UTC 11-27 23:30 = 한국 11-28 08:30 → 2026-11-28", () => {
    realClock("2026-11-27T23:30:00Z");
    expect(today()).toBe("2026-11-28");
    vi.setSystemTime(new Date("2026-11-27T14:59:59Z")); // 한국 11-27 23:59:59
    expect(today()).toBe("2026-11-27");
    vi.setSystemTime(new Date("2026-11-27T15:00:00Z")); // 한국 11-28 00:00
    expect(today()).toBe("2026-11-28");
    expect(kstDate(new Date("2026-12-31T15:00:00Z"))).toBe("2027-01-01");
  });

  it("DEMO_TODAY 가 있으면 그대로 쓴다", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-29T02:00:00Z"));
    process.env.DEMO_TODAY = "2026-11-27";
    expect(today()).toBe("2026-11-27");
    expect(today(new Date("2030-01-01T00:00:00Z"))).toBe("2026-11-27");
    process.env.DEMO_TODAY = "11/27"; // 모양이 틀리면 무시한다
    expect(today()).toBe("2026-11-29");
  });

  it("flow-9: 한국 시각 오전 8시 30분에 오늘 진료를 등록할 수 있다", () => {
    db(); // 시드는 DEMO_TODAY 기준으로 먼저 만들어 둔다
    const clinic = findHospitalByName("수성튼튼정형외과의원")!;
    realClock("2026-11-27T23:30:00Z"); // 한국 2026-11-28 08:30
    const made = createVisit({
      hospitalId: clinic.id, patientName: "정만복", patientBirth: "1953-07-19", date: "2026-11-28", kind: "outpatient", paidBy: "card",
      picks: [{ code: "AA254" }],
    });
    expect("error" in made ? made.error : made.date).toBe("2026-11-28");
    expect(createVisit({
      hospitalId: clinic.id, patientName: "정만복", patientBirth: "1953-07-19", date: "2026-11-29", kind: "outpatient", paidBy: "card",
      picks: [{ code: "AA254" }],
    })).toEqual({ error: "앞날의 진료는 등록할 수 없어요." });
  });
});

describe("demoNow() — 시연 시계", () => {
  it("날짜는 DEMO_TODAY, 하루 안의 시각은 실제 한국 시각", () => {
    process.env.DEMO_TODAY = "2026-11-27";
    // 실제: 한국 2026-11-29(일) 11:00 → 시연: 한국 2026-11-27(금) 11:00
    expect(demoNow(new Date("2026-11-29T02:00:00.123Z")).toISOString()).toBe("2026-11-27T02:00:00.123Z");
    // 한국 날짜 기준으로 바꾼다: 실제 UTC 11-29 20:00 = 한국 11-30 05:00 → 시연 한국 11-27 05:00 = UTC 11-26 20:00
    expect(demoNow(new Date("2026-11-29T20:00:00Z")).toISOString()).toBe("2026-11-26T20:00:00.000Z");
    expect(kstDate(demoNow(new Date("2026-11-29T20:00:00Z")))).toBe("2026-11-27");
  });

  it("DEMO_TODAY 가 없으면 실제 시각과 같다", () => {
    realClock("2026-11-29T02:00:00Z");
    expect(demoNow().toISOString()).toBe("2026-11-29T02:00:00.000Z");
    expect(demoNow(new Date("2026-11-27T23:30:00Z")).toISOString()).toBe("2026-11-27T23:30:00.000Z");
  });
});

describe("사용자 글의 NUL 문자 (검증 VDB-4 — 두 드라이버)", () => {
  it("글에 NUL(\\u0000)이 있어도 저장이 실패하지 않는다 (PostgreSQL 은 TEXT 에 NUL 을 받지 않아 드라이버가 지운다)", () => {
    resetDemo();
    expect(() => requestDelegation(getUser("u_park")!, "010-0000-0001", "아\u0000들", "view")).not.toThrow();
    const rel = delegationsOf("u_park").map((d) => d.relation).find((r) => r.startsWith("아"));
    expect(rel).toBeDefined();
    expect(rel).not.toContain("\u0000");
  });
});
