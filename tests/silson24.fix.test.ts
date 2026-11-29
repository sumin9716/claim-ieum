/**
 * 실손24 중계(가상) — v3 검토에서 고친 것:
 *  flow-8      전송이 이벤트 루프를 막지 않는다 (서류를 작업 스레드에서 그리고 장 사이에 양보)
 *  ux-5 등     전송 시각·조회 시각이 시연 시계(날짜 = DEMO_TODAY)를 따라 전송번호의 날짜와 같다
 *  fidelity-8  실제 연계 현황의 비율과 대상 수가 서로 맞는다
 *  (TODO)      transmissionsOfVisit / sentVisitIds — 병원 화면이 전송 이력 전체를 읽지 않게
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUser } from "@/lib/core";
import { kstDate, resetDemo } from "@/lib/db";
import { findHospitalByName, getHospital, visitsOfPatient } from "@/lib/hospital";
import {
  REAL_LINK_STATUS, blockReason, inquire, listInquiries, sentVisitIds, transmissionsOfVisit, transmit,
} from "@/lib/silson24";
import type { User } from "@/lib/types";

const user = (id: string): User => getUser(id)!;
const eligible = (u: User) => visitsOfPatient(u).filter((v) => v.endDate >= "2023-11-27" && blockReason(getHospital(v.hospitalId)!, v.date) === null);

beforeEach(() => resetDemo());
afterEach(() => vi.useRealTimers());

describe("flow-8 전송이 서버를 막지 않는다", () => {
  it("정만복의 전산 청구 건을 한꺼번에 보내는 동안에도 10ms 타이머가 제때 돈다", async () => {
    const jung = user("u_jung");
    const ids = eligible(jung).slice(0, 13).map((v) => v.id);
    expect(ids.length).toBeGreaterThanOrEqual(10);
    let last = performance.now();
    const gaps: number[] = [];
    const timer = setInterval(() => {
      const now = performance.now();
      gaps.push(now - last);
      last = now;
    }, 10);
    const started = performance.now();
    const pending = transmit(jung, jung, ids);
    // 부른 쪽으로 곧바로 돌아온다 (예전에는 다 그릴 때까지 돌아오지 않았다)
    expect(performance.now() - started).toBeLessThan(200);
    const { transmission, docs } = await pending;
    clearInterval(timer);
    const total = performance.now() - started;
    expect(transmission.status).toBe("sent");
    expect(docs.length).toBeGreaterThanOrEqual(ids.length);
    const s = loopStats(gaps, total);
    const tag = JSON.stringify(s);
    // 지키려는 뜻: 서류 26장을 한 번에 동기로 그리면(고치기 전) 루프가 전송 시간 내내(6.8초) 멈췄다.
    // 그때는 타이머가 한 번도 돌지 못하거나, 돈다 해도 가장 긴 간격이 전송 시간의 거의 전부다.
    expect(s.ticks, tag).toBeGreaterThan(3);
    // ① 가장 긴 멈춤이 전송 시간의 일부일 뿐이다 — 부하로 전송이 느려지면 함께 늘어나는 상대 기준이라 부하에 덜 흔들린다.
    //    서류 한 장 분량(전송 시간 ÷ 장 수)의 몇 배 안에 들어야 한다: 동기로 되돌아가면 장 수 배가 된다.
    expect(s.worst, tag).toBeLessThan(Math.max(250, (3 * total) / docs.length));
    expect(s.worst, tag).toBeLessThan(total / 4);
    // ② 한 번의 긴 멈춤(가비지 수집·다른 테스트 작업자의 CPU 점유)이 아니라 루프가 대체로 제때 도는지는 중앙값·상위 10% 로 본다.
    //    전체 실행 부하에서 한 번 261ms 가 나와 예전의 '최댓값 < 250ms' 단언이 흔들렸다 (v3 2차 검토 R2-14)
    expect(s.median, tag).toBeLessThan(50);
    expect(s.p90, tag).toBeLessThan(120);
  });
});

/** 타이머 간격 통계: 몇 번 돌았나, 가장 긴 간격, 중앙값, 상위 10% 경계 */
function loopStats(gaps: readonly number[], total: number) {
  const sorted = [...gaps].sort((a, b) => a - b);
  const at = (q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : Infinity);
  const r = (n: number) => Math.round(n);
  return { ticks: gaps.length, worst: r(sorted.at(-1) ?? Infinity), median: r(at(0.5)), p90: r(at(0.9)), total: r(total) };
}

describe("시연 시계", () => {
  it("전송 시각과 조회 시각의 한국 날짜가 전송번호의 날짜(DEMO_TODAY)와 같다", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-29T02:00:00.000Z")); // 실제는 이틀 뒤 일요일 오전 11시
    const kim = user("u_kim");
    inquire(kim, kim);
    expect(kstDate(new Date(listInquiries(1)[0].at))).toBe("2026-11-27");
    const pharmacy = eligible(kim).find((v) => v.kind === "pharmacy")!;
    const { transmission: t } = await transmit(kim, kim, [pharmacy.id]);
    expect(t.id.startsWith("S24-20261127-")).toBe(true);
    expect(t.at).toBe("2026-11-27T02:00:00.000Z");
  });
});

describe("fidelity-8 실제 연계 현황", () => {
  it("연계 수 ÷ 대상 수가 적어 둔 비율과 맞고, 대상 수에는 기준일이 따로 있다", () => {
    const pct = (REAL_LINK_STATUS.linked / REAL_LINK_STATUS.target) * 100;
    expect(Math.abs(pct - REAL_LINK_STATUS.percent)).toBeLessThan(0.1);
    expect(REAL_LINK_STATUS.targetAsOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(REAL_LINK_STATUS.targetAsOf <= REAL_LINK_STATUS.asOf).toBe(true);
  });
});

describe("transmissionsOfVisit · sentVisitIds", () => {
  it("그 진료의 서류가 지나간 전송과 그 진료 때문에 막힌 전송만, 최근 것부터 돌려준다", async () => {
    const kim = user("u_kim");
    const ok = [...eligible(kim)].sort((x, y) => Number(y.kind === "pharmacy") - Number(x.kind === "pharmacy"));
    const [a, b] = ok;
    const k5 = visitsOfPatient(kim).find((v) => v.hospitalId === findHospitalByName("수성맑은빛안과의원")!.id)!;
    expect(transmissionsOfVisit(a.id)).toEqual([]);
    const first = (await transmit(kim, kim, [a.id])).transmission;
    const failed = (await transmit(kim, kim, [b.id, k5.id])).transmission;
    const second = (await transmit(kim, kim, [a.id, b.id])).transmission;
    expect(failed.status).toBe("failed");

    const ofA = transmissionsOfVisit(a.id);
    expect(ofA.map((x) => x.transmission.id)).toEqual([second.id, first.id]);
    expect(ofA.every((x) => x.item?.visitId === a.id && x.blocked === null)).toBe(true);
    // b 는 실패한 전송에서는 막힌 쪽이 아니라(막힌 것은 k5) 아무 기록이 없고, 성공한 전송에만 나온다
    expect(transmissionsOfVisit(b.id).map((x) => x.transmission.id)).toEqual([second.id]);
    const ofK5 = transmissionsOfVisit(k5.id);
    expect(ofK5).toHaveLength(1);
    expect(ofK5[0]).toMatchObject({ item: null, blocked: "NOT_LINKED" });
    expect(ofK5[0].transmission.id).toBe(failed.id);
    expect(transmissionsOfVisit("")).toEqual([]);

    expect([...sentVisitIds()].sort()).toEqual([a.id, b.id].sort());
    expect([...sentVisitIds([a.id, k5.id])]).toEqual([a.id]);
  });
});
