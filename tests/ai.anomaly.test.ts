/**
 * 6차 A10 — 이상 청구 신호 판정(src/lib/ai/anomaly.ts anomalyOf).
 *  ① 가상 이상 사례 10건(AI 검토 inject2 재현 포함)을 모두 잡는다 — 검출 10/10
 *  ② 정상 대조(정액 본인부담이 같은 날 겹침, 등록 이름으로 바로 고침 …)는 잡지 않는다
 *  ③ 다섯 인물 + '다른 환자' 전부의 생성 데이터(병원 기록)와, 찾기 뒤 앱의 건에서 헛경보 0
 * 저장·알림·담당자 확인 연결과 원인 고침(사람이 고친 식별 칸으로 다시 묶지 않기)은 LOGIC-b 가 한다.
 */
import { describe, expect, it } from "vitest";
import { anomaliesOf, anomalyOf, UNREGISTERED_HIGH_WON, type AnomalyCase, type AnomalyKind } from "@/lib/ai/anomaly";
import { casesOf, findGaps } from "@/lib/claims";
import { getUser } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { synthesize } from "@/lib/hospital/synth";

const TODAY = "2026-11-27";
const mk = (x: Partial<AnomalyCase> & { id: string }): AnomalyCase => ({
  visitId: null, date: "2025-03-10", endDate: "2025-03-10", paid: 30_000, hospitalName: "내당내과의원", registered: true,
  receiptNo: null, editedId: null, foundBy: "card", ...x,
});

/** 이순돌의 L1(서구중앙병원 2023-12-13, 412,500원)과 같은 날 약국 건 — AI 검토 inject2 의 무대 */
const L1 = mk({ id: "L1", visitId: "v_l1", date: "2023-12-13", endDate: "2023-12-13", paid: 412_500, hospitalName: "서구중앙병원", foundBy: "card", receiptNo: "R-2023-1213-01" });
const L1rx = mk({ id: "L1rx", visitId: "v_l1rx", date: "2023-12-13", endDate: "2023-12-13", paid: 1_000, hospitalName: "내당약국", foundBy: "card" });
const K3 = mk({ id: "K3", visitId: "v_k3", date: "2026-04-30", endDate: "2026-05-04", paid: 704_720, hospitalName: "달구벌대학교병원", foundBy: "s24" });
const BASE = [L1, L1rx, K3];

describe("① 가상 이상 사례 10건 — 모두 잡는다", () => {
  const CASES: { name: string; target: AnomalyCase; others?: AnomalyCase[]; kind: AnomalyKind }[] = [
    {
      name: "inject2 재현: 가족이 병원 이름·사업자번호를 등록부에 없는 글로 고쳐 같은 날·같은 금액의 새 건이 생김",
      target: mk({ id: "N1", date: "2023-12-13", endDate: "2023-12-13", paid: 412_500, hospitalName: "가상의원", registered: false, foundBy: "upload", editedId: { by: "family", fields: ["hospitalName", "bizNo"] } }),
      kind: "duplicate_suspect",
    },
    {
      name: "본인이 병원 이름을 고쳐 같은 진료가 새 건으로",
      target: mk({ id: "N2", date: "2023-12-13", endDate: "2023-12-13", paid: 412_500, hospitalName: "서구 중앙의원", registered: false, foundBy: "upload", editedId: { by: "self", fields: ["hospitalName"] } }),
      kind: "duplicate_suspect",
    },
    {
      name: "고친 칸 없이 등록되지 않은 이름으로 읽힌 영수증이, 카드로 찾은 같은 날·같은 금액 건과 겹침",
      target: mk({ id: "N3", date: "2023-12-13", endDate: "2023-12-13", paid: 412_500, hospitalName: "서구중앙벙원", registered: false, foundBy: "upload" }),
      kind: "duplicate_suspect",
    },
    {
      name: "입원 건의 퇴원일과 같은 날·같은 금액으로, 등록되지 않은 이름의 영수증이 올라옴",
      target: mk({ id: "N4", date: "2026-05-04", endDate: "2026-05-04", paid: 704_720, hospitalName: "달구벌의원", registered: false, foundBy: "upload" }),
      kind: "duplicate_suspect",
    },
    {
      name: "같은 원본 진료 기록이 두 건에 담김",
      target: mk({ id: "N5", visitId: "v_k3", date: "2026-04-30", endDate: "2026-05-04", paid: 704_720, hospitalName: "달구벌대학교병원", foundBy: "upload" }),
      kind: "same_visit",
    },
    {
      name: "같은 영수증 번호를 다른 날짜의 건에 다시 씀 (번호 표기만 다름)",
      target: mk({ id: "N6", date: "2024-01-20", endDate: "2024-01-20", paid: 52_000, hospitalName: "서구중앙병원", foundBy: "upload", receiptNo: "R 2023 1213 01" }),
      kind: "receipt_reused",
    },
    {
      name: "가족이 사업자등록번호만 등록부에 없는 번호로 고침 (금액·날짜는 겹치지 않음)",
      target: mk({ id: "N7", date: "2025-08-01", endDate: "2025-08-01", paid: 38_000, hospitalName: "평리정형외과의원", registered: false, foundBy: "upload", editedId: { by: "family", fields: ["bizNo"] } }),
      kind: "id_edited",
    },
    {
      name: "가족이 환자 이름을 고침 (등록된 병원)",
      target: mk({ id: "N8", date: "2025-09-06", endDate: "2025-09-06", paid: 32_300, hospitalName: "내당내과의원", registered: true, foundBy: "card", editedId: { by: "family", fields: ["patientName"] } }),
      kind: "id_edited",
    },
    {
      name: "가족이 등록부에 없는 병원 이름으로 고친 큰 금액의 입원 건 (겹치는 건 없음)",
      target: mk({ id: "N9", date: "2026-02-01", endDate: "2026-02-06", paid: 1_250_000, hospitalName: "새봄요양병원", registered: false, foundBy: "upload", editedId: { by: "family", fields: ["hospitalName"] } }),
      kind: "id_edited",
    },
    {
      name: "등록되지 않은 기관의 큰 금액 진료가 올린 서류로 새로 생김 (고친 칸 없음)",
      target: mk({ id: "N10", date: "2026-03-15", endDate: "2026-03-15", paid: 450_000, hospitalName: "한빛통증의원", registered: false, foundBy: "upload" }),
      kind: "unregistered_high",
    },
  ];

  it.each(CASES)("$name → $kind", ({ target, others, kind }) => {
    const a = anomalyOf({ target, others: others ?? BASE });
    expect(a?.kind).toBe(kind);
    expect(a!.why.length).toBeGreaterThan(10);
    // 자동 거절이 아니라 확인 — 문장에 '거절'·'지급하지 않'이 없다
    expect(a!.why).not.toMatch(/거절|지급하지 않|청구할 수 없/);
  });

  it("검출 10/10", () => {
    const hit = CASES.filter((c) => anomalyOf({ target: c.target, others: c.others ?? BASE })?.kind === c.kind).length;
    expect(hit).toBe(10);
  });

  it("짝이 되는 건(mateId)을 알려 준다 — inject2 의 새 건은 원래 L1 과 짝", () => {
    expect(anomalyOf({ target: CASES[0].target, others: BASE })?.mateId).toBe("L1");
  });
});

describe("② 정상 대조 — 잡지 않는다", () => {
  it("같은 날 다른 병원·같은 정액 본인부담(1,500원)이 겹쳐도, 둘 다 등록 기관이고 고친 칸이 없으면 신호 없음", () => {
    const a = mk({ id: "A", hospitalName: "범어든든내과의원", paid: 1_500 });
    const b = mk({ id: "B", hospitalName: "내당내과의원", paid: 1_500 });
    expect(anomalyOf({ target: a, others: [b] })).toBeNull();
  });
  it("판독이 틀린 병원 이름을 등록된 이름으로 고친 것(등록 기관으로 정해짐)은 신호 없음", () => {
    const t = mk({ id: "A", hospitalName: "서구중앙병원", registered: true, foundBy: "upload", editedId: { by: "family", fields: ["hospitalName"] }, date: "2024-02-01", endDate: "2024-02-01", paid: 52_000 });
    expect(anomalyOf({ target: t, others: BASE })).toBeNull();
  });
  it("본인이 자기 이름 칸을 고친 것은 신호 없음", () => {
    const t = mk({ id: "A", editedId: { by: "self", fields: ["patientName"] }, date: "2024-02-02", endDate: "2024-02-02" });
    expect(anomalyOf({ target: t, others: BASE })).toBeNull();
  });
  it(`등록되지 않은 기관이라도 ${UNREGISTERED_HIGH_WON.toLocaleString("ko-KR")}원 미만이고 겹치는 건이 없으면 신호 없음 (판독 확인은 4차 규칙대로 사람에게)`, () => {
    const t = mk({ id: "A", hospitalName: "한빛안과의원", registered: false, foundBy: "upload", paid: 58_400, date: "2025-11-11", endDate: "2025-11-11" });
    expect(anomalyOf({ target: t, others: BASE })).toBeNull();
  });
  it("자기 자신과는 견주지 않는다", () => {
    expect(anomalyOf({ target: L1, others: [L1, L1rx] })).toBeNull();
  });
});

describe("③ 전체 생성 데이터에서 헛경보 0 (다섯 인물 + 다른 환자)", () => {
  it("병원 기록 전부: 환자마다 진료 기록끼리 견주어 신호 0", () => {
    const syn = synthesize(TODAY);
    const names = new Map(syn.hospitals.map((h) => [h.id, h.name]));
    const byPatient = new Map<string, AnomalyCase[]>();
    for (const sv of syn.visits) {
      const v = sv.visit;
      const key = `${v.patientName}|${v.patientBirth}`;
      const c: AnomalyCase = {
        id: v.id, visitId: v.id, date: v.date, endDate: v.kind === "inpatient" ? v.endDate : v.date,
        paid: v.coveredSelf + v.fullSelf + v.noncovered, hospitalName: names.get(v.hospitalId)!, registered: true,
        receiptNo: v.receiptNo, editedId: null, foundBy: v.paidBy === "card" ? "card" : "s24",
      };
      byPatient.set(key, [...(byPatient.get(key) ?? []), c]);
    }
    let visits = 0, alarms = 0, naive = 0;
    for (const cs of byPatient.values()) {
      visits += cs.length;
      alarms += anomaliesOf(cs).size;
      // 대조: '같은 날·같은 금액·다른 병원'만으로 걸었다면 몇 건이 걸렸나 (정액 본인부담 겹침)
      naive += cs.filter((t) => cs.some((o) => o.id !== t.id && o.paid === t.paid && o.date === t.date && o.hospitalName !== t.hospitalName)).length;
    }
    console.log(`  생성 데이터: 환자 ${byPatient.size}명 · 진료 기록 ${visits}건 · 신호 ${alarms} · (같은 날·같은 금액·다른 병원만으로 걸면 ${naive}건)`);
    expect(byPatient.size).toBeGreaterThan(5);
    expect(visits).toBeGreaterThan(250);
    expect(alarms).toBe(0);
  });

  it("찾기 뒤 앱의 건(다섯 인물): 신호 0", () => {
    resetDemo();
    let n = 0, alarms = 0;
    for (const id of ["u_kim", "u_lee", "u_jung", "u_han", "u_parkms"]) {
      const u = getUser(id)!;
      findGaps({ me: u, subject: u, delegation: null, canDraft: true, canSend: true });
      const cs: AnomalyCase[] = casesOf(id).map((c) => ({
        id: c.id, visitId: c.visitId, date: c.date, endDate: c.endDate, paid: c.paid, hospitalName: c.hospitalName,
        registered: c.hospitalId !== null, receiptNo: null, editedId: null, foundBy: c.foundBy,
      }));
      n += cs.length;
      alarms += anomaliesOf(cs).size;
    }
    expect(n).toBeGreaterThan(150);
    expect(alarms).toBe(0);
  });
});
