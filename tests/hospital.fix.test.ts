/**
 * 병원 자체 시스템(가상) — v3 검토에서 고친 것:
 *  money-9      시연 핵심 건 L2(이순돌 폐렴 입원)가 노후실손 입원 공제 30만원을 넘어 실제로 청구할 수 있는 건이다
 *  fidelity-12  가상 병원 전화번호는 배정되지 않는 번호대(053-000-xxxx)다
 *  (TODO)       previewVisit — 저장 없이 등록과 같은 결과를 미리 계산한다 (예전 API 쪽 dry-run 을 걷어 냄)
 */
import { beforeEach, describe, expect, it } from "vitest";
import { getUser, policiesOf } from "@/lib/core";
import { buildDoc, createVisit, docTypesOf, drugsOf, findHospitalByName, getVisit, itemsOf, listHospitals, previewVisit, visitsAt, visitsOfPatient } from "@/lib/hospital";
import { resetDemo, tx } from "@/lib/db";
import { estimateCase, requiredDocs, tagAmounts } from "@/lib/rules";
import { blockReason } from "@/lib/silson24";
import { patientTotal, type Visit } from "@/lib/types";

beforeEach(() => resetDemo());

describe("money-9 L2: 이순돌 폐렴 입원", () => {
  it("낸 돈이 노후실손 입원 공제(30만원)를 넉넉히 넘어 받을 돈이 있고, 영수증·세부내역은 전산, 입·퇴원확인서는 사진이다", () => {
    const lee = getUser("u_lee")!;
    const city = findHospitalByName("대구시민종합병원")!;
    const l2 = visitsOfPatient(lee).find((v) => v.hospitalId === city.id && v.kind === "inpatient")!;
    expect([l2.date, l2.endDate]).toEqual(["2025-06-19", "2025-06-25"]);
    expect(patientTotal(l2)).toBe(508_820);
    const items = itemsOf(l2.id);
    const t = tagAmounts(items.map((x) => ({ tag: x.tag, noncovered: x.noncovered, coveredSelf: x.coveredSelf, fullSelf: x.fullSelf, days: x.days })));
    const policy = policiesOf("u_lee")[0];
    expect(policy.plan).toBe("senior");
    const e = estimateCase({
      id: l2.id, kind: "inpatient", hospitalType: city.type, date: l2.date, endDate: l2.endDate, kcd: l2.kcd, groupKey: "",
      coveredSelf: l2.coveredSelf, fullSelf: l2.fullSelf, noncovered: l2.noncovered, ...t,
    }, policy);
    expect(e.skipReason).toBeNull();
    expect(e.estimate.amount).toBe(91_570);
    // 전산으로 보낼 수 있는 연계 병원의 연계일 이후 진료
    expect(blockReason(city, l2.date)).toBeNull();
    const req = requiredDocs({ kind: "inpatient", paid: patientTotal(l2), noncovered: l2.noncovered, dept: l2.dept });
    expect(req.required.map((r) => r.id)).toEqual(["receipt", "detail", "admission"]);
    expect(req.required.find((r) => r.id === "admission")!.paperOnly).toBe(true);
  });
});

describe("fidelity-12 가상 전화번호", () => {
  it("모든 가상 병원의 전화번호가 배정되지 않는 번호대(053-000-)이고 서류에도 그 번호가 찍힌다", () => {
    const hs = listHospitals();
    expect(hs.length).toBeGreaterThan(10);
    for (const h of hs) expect(h.phone, h.name).toMatch(/^053-000-\d{4}$/);
    const v = visitsAt(hs[0].id)[0];
    const model = buildDoc(v.id, docTypesOf(v.id)[0])!;
    expect(JSON.stringify(model)).not.toContain("053-555");
  });
});

describe("previewVisit — 저장 없는 미리 계산", () => {
  const clinic = () => findHospitalByName("수성튼튼정형외과의원")!;
  const input = () => ({
    hospitalId: clinic().id, patientName: "정만복", patientBirth: "1953-07-19", date: "2026-11-20", kind: "outpatient" as const,
    paidBy: "card" as const, picks: [{ code: "AA254" }, { code: "ZR121", qty: 1 }],
  });

  it("등록했을 때와 같은 수납 기록·항목·서류를 돌려주고 아무것도 남기지 않는다", () => {
    const before = visitsAt(clinic().id).length;
    const p = previewVisit(input());
    if ("error" in p) throw new Error(p.error);
    expect(visitsAt(clinic().id).length).toBe(before);
    expect(getVisit(p.visit.id)).toBeUndefined();
    const made = createVisit(input()) as Visit;
    expect("error" in made).toBe(false);
    expect(p.visit).toEqual(made);
    expect(p.items).toEqual(itemsOf(made.id));
    expect(p.drugs).toEqual(drugsOf(made.id));
    expect(p.docTypes).toEqual(docTypesOf(made.id));
    expect(p.patientTotal).toBe(patientTotal(made));
    expect(p.rule).toBeTruthy();
  });

  it("다른 트랜잭션 안에서 불러도 된다 (예전 dry-run 은 BEGIN 을 겹쳐 실패했다)", () => {
    const p = tx(() => previewVisit(input()));
    expect("error" in p).toBe(false);
  });

  it("규칙에 걸리는 입력은 createVisit 과 같은 사유를 돌려준다", () => {
    const bad = { ...input(), date: "2026-11-28" };
    expect(previewVisit(bad)).toEqual(createVisit(bad));
    expect(previewVisit({ ...input(), picks: [] })).toEqual({ error: "진료 항목을 하나 이상 골라 주세요." });
  });
});
