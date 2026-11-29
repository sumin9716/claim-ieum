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
    let worst = 0;
    let ticks = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      worst = Math.max(worst, now - last);
      last = now;
      ticks++;
    }, 10);
    const started = performance.now();
    const pending = transmit(jung, jung, ids);
    // 부른 쪽으로 곧바로 돌아온다 (예전에는 다 그릴 때까지 돌아오지 않았다)
    expect(performance.now() - started).toBeLessThan(200);
    const { transmission, docs } = await pending;
    clearInterval(timer);
    expect(transmission.status).toBe("sent");
    expect(docs.length).toBeGreaterThanOrEqual(ids.length);
    expect(ticks).toBeGreaterThan(3);
    // 장 하나를 그리는 동안(0.3초 남짓) 루프를 붙잡지 않는다 — 여유를 두고 250ms
    expect(worst).toBeLessThan(250);
  });
});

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
