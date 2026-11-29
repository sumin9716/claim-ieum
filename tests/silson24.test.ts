/**
 * 실손24 중계(가상) 테스트: 전산 청구 가능 판정, 진료내역 조회, 본인 전송 원칙, 봉투 암호화,
 * 그리고 "중계는 서류 내용을 보관하지 않는다"는 약속.
 */
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { AppError, getUser } from "@/lib/core";
import { addYears } from "@/lib/dates";
import { db, resetDemo, today } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import {
  buildDoc, docTypesOf, findHospitalByName, getHospital, getVisit, listHospitals, setLinkStatus, setOnline, visitsAt, visitsOfPatient,
} from "@/lib/hospital";
import {
  DEFAULT_CHANNEL, DEFAULT_INSURER, FAILURE_LABELS, LAUNCH_CLINIC, LAUNCH_HOSPITAL, blockReason, getTransmission, inquire, launchDateOf,
  linkStats, listInquiries, listTransmissions, maskName, transmissionDocs, transmit, transmittableDocs,
} from "@/lib/silson24";
import { open, seal, sha256Hex } from "@/lib/silson24/envelope";
import { TRANSMITTABLE, patientTotal, type Hospital, type HospitalType, type S24Block, type User, type Visit } from "@/lib/types";

const user = (id: string): User => getUser(id)!;
const SINCE = "2023-11-27";
const PNG_MAGIC = "89504e470d0a1a0a";

const hospitalOf = (v: Visit) => getHospital(v.hospitalId)!;
/** 지금 전산으로 보낼 수 있는 그 사람의 진료 */
const eligible = (u: User) => visitsOfPatient(u).filter((v) => v.endDate >= SINCE && blockReason(hospitalOf(v), v.date) === null);
const at = (u: User, hospitalName: string) => {
  const h = findHospitalByName(hospitalName)!;
  return visitsOfPatient(u).filter((v) => v.hospitalId === h.id);
};
const catchApp = async (fn: () => unknown): Promise<AppError> => {
  try {
    await fn();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("AppError 가 나지 않았다");
};
const s24Tables = () =>
  (db().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 's24\\_%' ESCAPE '\\'").all() as { name: string }[]).map((t) => t.name);
const count = (table: string) => (db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** 김영자의 백내장 경과 외래(처방전 있음)와 같은 날 약국 조제 — 둘 다 연계 기관의 연계일 이후 진료 */
function kimPair(): { outpatient: Visit; pharmacy: Visit } {
  const kim = user("u_kim");
  const outpatient = at(kim, "달구벌대학교병원").find((v) => v.kind === "outpatient" && v.rxNo && v.date >= "2025-10-25")!;
  const pharmacy = at(kim, "대학로새봄약국").find((v) => v.rxNo === outpatient.rxNo)!;
  return { outpatient, pharmacy };
}

beforeEach(() => resetDemo());

describe("blockReason — 전산 청구를 할 수 없는 사유", () => {
  const base: Hospital = {
    id: "37999999", name: "시험의원", type: "clinic", dept: "내과", bizNo: "000-00-00000", ceo: "시험", phone: "", address: "",
    emrVendor: "A사", linkStatus: "linked", linkedSince: "2025-11-10", receiptForm: "standard", hasApp: 0, online: 1,
  };
  const h = (over: Partial<Hospital>): Hospital => ({ ...base, ...over });

  it("시행일: 병원급 2024-10-25, 의원·약국 2025-10-25", () => {
    expect([LAUNCH_HOSPITAL, LAUNCH_CLINIC]).toEqual(["2024-10-25", "2025-10-25"]);
    const expected: Record<HospitalType, string> = {
      tertiary: "2024-10-25", general: "2024-10-25", hospital: "2024-10-25", clinic: "2025-10-25", pharmacy: "2025-10-25",
    };
    for (const [type, date] of Object.entries(expected)) expect(launchDateOf(type as HospitalType), type).toBe(date);
  });

  it("종별 × 진료일 × 연계 상태 × online 표", () => {
    const table: [Partial<Hospital>, string, S24Block | null][] = [
      // 병원급: 시행일 = 연계일
      [{ type: "tertiary", linkedSince: "2024-10-25" }, "2024-10-24", "BEFORE_LAUNCH"],
      [{ type: "tertiary", linkedSince: "2024-10-25" }, "2024-10-25", null],
      [{ type: "general", linkedSince: "2024-10-25" }, "2023-12-13", "BEFORE_LAUNCH"],
      [{ type: "general", linkedSince: "2024-10-25" }, "2026-11-27", null],
      [{ type: "hospital", linkedSince: "2025-03-01" }, "2024-10-24", "BEFORE_LAUNCH"],
      [{ type: "hospital", linkedSince: "2025-03-01" }, "2024-10-25", "BEFORE_LINK"],
      [{ type: "hospital", linkedSince: "2025-03-01" }, "2025-02-28", "BEFORE_LINK"],
      [{ type: "hospital", linkedSince: "2025-03-01" }, "2025-03-01", null],
      // 의원: 시행 2025-10-25, 연계 2025-11-10
      [{}, "2024-10-25", "BEFORE_LAUNCH"],
      [{}, "2025-10-24", "BEFORE_LAUNCH"],
      [{}, "2025-10-25", "BEFORE_LINK"],
      [{}, "2025-11-09", "BEFORE_LINK"],
      [{}, "2025-11-10", null],
      [{}, "2026-11-27", null],
      // 시행 전에 일찍 연계한 의원이라도 시행일 전 진료는 안 된다
      [{ linkedSince: "2025-03-01" }, "2025-06-01", "BEFORE_LAUNCH"],
      [{ linkedSince: "2025-03-01" }, "2025-10-25", null],
      // 약국
      [{ type: "pharmacy", linkedSince: "2025-12-01" }, "2025-10-24", "BEFORE_LAUNCH"],
      [{ type: "pharmacy", linkedSince: "2025-12-01" }, "2025-11-30", "BEFORE_LINK"],
      [{ type: "pharmacy", linkedSince: "2025-12-01" }, "2025-12-01", null],
      // 연계 상태가 먼저다 — 날짜·online 과 상관없이
      [{ linkStatus: "unlinked", linkedSince: null }, "2026-11-27", "NOT_LINKED"],
      [{ linkStatus: "unlinked", linkedSince: null }, "2020-01-01", "NOT_LINKED"],
      [{ linkStatus: "unlinked", linkedSince: null, online: 0 }, "2026-11-27", "NOT_LINKED"],
      [{ linkStatus: "in_progress", linkedSince: null }, "2026-11-27", "LINK_IN_PROGRESS"],
      [{ linkStatus: "in_progress", linkedSince: null, online: 0 }, "2020-01-01", "LINK_IN_PROGRESS"],
      // 병원이 응답하지 않으면: 날짜 사유가 먼저, 그다음 HOSPITAL_OFFLINE
      [{ online: 0 }, "2025-11-10", "HOSPITAL_OFFLINE"],
      [{ online: 0 }, "2025-11-09", "BEFORE_LINK"],
      [{ online: 0 }, "2025-10-24", "BEFORE_LAUNCH"],
      [{ type: "tertiary", linkedSince: "2024-10-25", online: 0 }, "2026-05-01", "HOSPITAL_OFFLINE"],
      // 연계 완료인데 연계일을 모르면 보낼 수 있다고 보지 않는다
      [{ linkedSince: null }, "2026-11-27", "BEFORE_LINK"],
    ];
    for (const [over, date, want] of table) expect(blockReason(h(over), date), `${JSON.stringify(over)} ${date}`).toBe(want);
  });

  it("순수 함수다 — 입력을 바꾸지 않고 DB 를 건드리지 않는다", () => {
    const frozen = Object.freeze(h({}));
    expect(blockReason(frozen, "2026-01-01")).toBeNull();
    expect(count("s24_inquiries") + count("s24_transmissions")).toBe(0);
  });

  it("시드 병원: 미연계·연계 중 기관의 진료는 모두 막히고, 연계 기관은 연계일부터 열린다", () => {
    for (const hosp of listHospitals()) {
      for (const v of visitsAt(hosp.id)) {
        const r = blockReason(hosp, v.date);
        if (hosp.linkStatus === "unlinked") expect(r).toBe("NOT_LINKED");
        else if (hosp.linkStatus === "in_progress") expect(r).toBe("LINK_IN_PROGRESS");
        else expect(r === null, `${hosp.name} ${v.date}`).toBe(v.date >= hosp.linkedSince! && v.date >= launchDateOf(hosp.type));
      }
    }
  });
});

describe("inquire — 진료내역 조회", () => {
  it("연계 기관의 3년 이내·전산 청구 가능한 진료만, 금액은 환자부담 총액만 돌려준다", () => {
    const kim = user("u_kim");
    expect(addYears(today(), -3)).toBe(SINCE);
    const groups = inquire(kim, kim);
    expect(groups.length).toBeGreaterThan(0);
    const refs = groups.flatMap((g) => g.visits);
    for (const g of groups) {
      const hosp = getHospital(g.hospitalId)!;
      expect(hosp.linkStatus).toBe("linked");
      expect(g).toMatchObject({ hospitalName: hosp.name, status: "ok" });
      expect(g.visits.length).toBeGreaterThan(0);
      // 최근 것부터
      for (let i = 1; i < g.visits.length; i++) expect(g.visits[i - 1].date >= g.visits[i].date).toBe(true);
      for (const r of g.visits) {
        const v = getVisit(r.visitId)!;
        expect([v.patientName, v.patientBirth]).toEqual([kim.name, kim.birth]);
        expect(v.endDate >= SINCE).toBe(true);
        expect(blockReason(hosp, v.date)).toBeNull();
        expect(r).toEqual({
          visitId: v.id, hospitalId: hosp.id, hospitalName: hosp.name, hospitalType: hosp.type, receiptNo: v.receiptNo,
          date: v.date, endDate: v.endDate, kind: v.kind, dept: v.dept, patientTotal: patientTotal(v),
          docTypes: docTypesOf(v.id).filter((t) => TRANSMITTABLE.includes(t)),
        });
        // 급여·비급여 구분, 진단명은 조회로 알 수 없다
        for (const k of ["coveredSelf", "noncovered", "fullSelf", "kcd", "diagnosis"]) expect(r).not.toHaveProperty(k);
        expect(r.docTypes.length).toBeGreaterThan(0);
        for (const t of r.docTypes) expect(["admission_cert", "visit_cert", "card_slip"]).not.toContain(t);
      }
    }
    // 빠짐없이: 보낼 수 있는 진료 전부가 나온다
    expect(refs.map((r) => r.visitId).sort()).toEqual(eligible(kim).map((v) => v.id).sort());
  });

  it("이야기 닻: 시행 전 진료(K1)·미연계 기관(K5)은 안 나오고, 백내장 입원(K3)은 영수증·세부내역만 전송 대상이다", () => {
    const kim = user("u_kim");
    const refs = inquire(kim, kim).flatMap((g) => g.visits);
    const k1 = at(kim, "수성튼튼정형외과의원").find((v) => v.date === "2024-01-12")!;
    const k5 = at(kim, "수성맑은빛안과의원")[0];
    const k3 = at(kim, "달구벌대학교병원").find((v) => v.kind === "inpatient")!;
    expect(refs.some((r) => r.visitId === k1.id)).toBe(false);
    expect(refs.some((r) => r.visitId === k5.id)).toBe(false);
    expect(refs.find((r) => r.visitId === k3.id)).toMatchObject({ kind: "inpatient", docTypes: ["receipt", "detail"], patientTotal: 704720 });
    // 범어든든내과의원은 2026-02-01 에 연계했다 — 그 전 진료는 나오지 않는다
    const beom = refs.filter((r) => r.hospitalName === "범어든든내과의원");
    expect(beom.length).toBeGreaterThan(0);
    for (const r of beom) expect(r.date >= "2026-02-01").toBe(true);
    expect(at(kim, "범어든든내과의원").some((v) => v.date >= "2025-10-25" && v.date < "2026-02-01")).toBe(true);
    // 처방전이 있는 외래는 처방전도, 약국은 약제비 영수증만
    const { outpatient, pharmacy } = kimPair();
    expect(refs.find((r) => r.visitId === outpatient.id)!.docTypes).toEqual(["receipt", "detail", "prescription"]);
    expect(refs.find((r) => r.visitId === pharmacy.id)!.docTypes).toEqual(["pharmacy_receipt"]);
  });

  it("병원이 응답하지 않으면 그 병원만 HOSPITAL_OFFLINE 과 빈 목록", () => {
    const kim = user("u_kim");
    const before = inquire(kim, kim);
    const dgu = findHospitalByName("달구벌대학교병원")!;
    setOnline(dgu.id, false);
    const after = inquire(kim, kim);
    expect(after.find((g) => g.hospitalId === dgu.id)).toEqual({ hospitalId: dgu.id, hospitalName: dgu.name, status: "HOSPITAL_OFFLINE", visits: [] });
    expect(after.filter((g) => g.hospitalId !== dgu.id)).toEqual(before.filter((g) => g.hospitalId !== dgu.id));
    // 기록이 없는 병원은 꺼져 있어도 결과에 나오지 않는다
    const seogu = findHospitalByName("서구중앙병원")!;
    expect(at(kim, seogu.name)).toHaveLength(0);
    setOnline(seogu.id, false);
    expect(inquire(kim, kim).some((g) => g.hospitalId === seogu.id)).toBe(false);
    // 다시 켜면 돌아온다
    setOnline(dgu.id, true);
    setOnline(seogu.id, true);
    expect(inquire(kim, kim)).toEqual(before);
  });

  it("기록이 없는 병원·전산 청구할 건이 없는 병원은 결과에서 빠진다", () => {
    const lee = user("u_lee");
    const groups = inquire(lee, lee);
    // 서구중앙병원은 연계 기관이지만 이순돌의 진료(L1)는 시행 전이다
    const seogu = findHospitalByName("서구중앙병원")!;
    const there = at(lee, seogu.name);
    expect(there.length).toBeGreaterThan(0);
    expect(there.map((v) => blockReason(seogu, v.date))).toEqual(there.map(() => "BEFORE_LAUNCH"));
    expect(groups.some((g) => g.hospitalId === seogu.id)).toBe(false);
    for (const g of groups) expect(at(lee, g.hospitalName).length).toBeGreaterThan(0);
    // 미연계 기관(평리비뇨의학과의원)은 묻지 않는다
    expect(groups.some((g) => g.hospitalName === "평리비뇨의학과의원")).toBe(false);
    // 진료 기록이 없는 사람
    expect(inquire(user("u_park"), user("u_park"))).toEqual([]);
  });

  it("연계 상태를 바꾸면 조회 결과가 따라 바뀐다 (연계일 전 진료는 여전히 안 된다)", () => {
    const kim = user("u_kim");
    const eye = findHospitalByName("수성맑은빛안과의원")!;
    const k5 = at(kim, eye.name)[0];
    setLinkStatus(eye.id, "linked");
    // 오늘 연계 → 지난 진료(2026-10-28)는 연계일 전
    expect(getHospital(eye.id)!.linkedSince).toBe(today());
    expect(inquire(kim, kim).some((g) => g.hospitalId === eye.id)).toBe(false);
    setLinkStatus(eye.id, "linked", "2026-10-01");
    expect(inquire(kim, kim).find((g) => g.hospitalId === eye.id)!.visits.map((r) => r.visitId)).toEqual([k5.id]);
    setLinkStatus(eye.id, "in_progress");
    expect(inquire(kim, kim).some((g) => g.hospitalId === eye.id)).toBe(false);
  });

  it("가족도 조회할 수 있고(작성 대행), 조회 사실이 이력에 남는다", () => {
    const kim = user("u_kim"), park = user("u_park");
    expect(listInquiries()).toEqual([]);
    const own = inquire(kim, kim);
    const byFamily = inquire(kim, park);
    expect(byFamily).toEqual(own);
    const dgu = findHospitalByName("달구벌대학교병원")!;
    setOnline(dgu.id, false);
    const third = inquire(kim, park);
    const logs = listInquiries();
    expect(logs).toHaveLength(3);
    // 최근 것부터
    expect(logs.map((l) => l.requesterId)).toEqual(["u_park", "u_park", "u_kim"]);
    expect(logs[2]).toMatchObject({
      requesterId: "u_kim", requesterName: "김영자", patientId: "u_kim", patientName: "김영자",
      hospitals: own.length, offline: 0, visits: own.reduce((n, g) => n + g.visits.length, 0),
    });
    expect(logs[0]).toMatchObject({
      requesterName: "박지훈", patientId: "u_kim", hospitals: third.filter((g) => g.status === "ok").length, offline: 1,
      visits: third.reduce((n, g) => n + g.visits.length, 0),
    });
    for (const l of logs) expect(Number.isNaN(Date.parse(l.at))).toBe(false);
    expect(listInquiries(1)).toHaveLength(1);
  });
});

describe("transmit — 서류 전송", () => {
  it("본인이 아니면 전송할 수 없다 (403) — 허락받은 가족, 지정대리청구인도", async () => {
    const { pharmacy } = kimPair();
    const kim = user("u_kim");
    for (const other of [user("u_park"), user("u_choi"), user("u_lee")]) {
      const e = await catchApp(() => transmit(kim, other, [pharmacy.id]));
      expect(e.status).toBe(403);
      expect(e.message).toBe("본인만 전송할 수 있어요");
    }
    // 작성까지 허락받은 딸(u_choi)도 이순돌의 것을 전송할 수 없다
    const lee = user("u_lee");
    expect((await catchApp(() => transmit(lee, user("u_choi"), [eligible(lee)[0].id]))).status).toBe(403);
    expect((await catchApp(() => transmit(user("u_parkms"), user("u_yoon"), [eligible(user("u_parkms"))[0].id]))).status).toBe(403);
    // 아무 기록도 남지 않는다
    expect(listTransmissions()).toEqual([]);
    expect(count("s24_transmission_docs")).toBe(0);
  });

  it("보낼 진료를 고르지 않았거나 너무 많으면 400", async () => {
    const kim = user("u_kim");
    expect((await catchApp(() => transmit(kim, kim, []))).status).toBe(400);
    expect((await catchApp(() => transmit(kim, kim, ["", "  "]))).status).toBe(400);
    expect((await catchApp(() => transmit(kim, kim, undefined as unknown as string[]))).status).toBe(400);
    expect((await catchApp(() => transmit(kim, kim, Array.from({ length: 41 }, (_, i) => `x${i}`)))).status).toBe(400);
    expect(listTransmissions()).toEqual([]);
  });

  it("남의 진료·없는 진료 → failed (본인 기록이 아님), 아무것도 전송되지 않는다", async () => {
    const kim = user("u_kim"), lee = user("u_lee");
    const { pharmacy } = kimPair();
    const others = eligible(lee)[0];
    for (const ids of [[others.id], ["v99999"], [pharmacy.id, others.id]]) {
      const { transmission: t, docs } = await transmit(kim, kim, ids);
      expect(docs).toEqual([]);
      expect(t).toMatchObject({ status: "failed", failure: null, failureCode: "NOT_PATIENT_VISIT", items: [], requested: ids.length });
      expect(t.blocked).toEqual([{ visitId: ids.at(-1), reason: "NOT_PATIENT_VISIT" }]);
      expect(t.failureDetail).toContain(FAILURE_LABELS.NOT_PATIENT_VISIT);
      // 남의 진료가 어느 병원 것인지 흘리지 않는다
      expect(t.failureDetail).not.toContain(hospitalOf(others).name);
    }
    expect(count("s24_transmission_docs")).toBe(0);
    expect(listTransmissions().every((t) => t.status === "failed")).toBe(true);
  });

  it("미연계·연계 중·시행 전·연계일 전·응답 없음 → failed + 사유, 아무것도 전송되지 않는다", async () => {
    const kim = user("u_kim");
    const { outpatient, pharmacy } = kimPair();
    const k5 = at(kim, "수성맑은빛안과의원")[0];
    const dental = at(kim, "미소가득치과의원")[0];
    const k1 = at(kim, "수성튼튼정형외과의원").find((v) => v.date === "2024-01-12")!;
    const beforeLink = at(kim, "범어든든내과의원").find((v) => v.date >= "2025-10-25" && v.date < "2026-02-01")!;
    const cases: [Visit, S24Block][] = [[k5, "NOT_LINKED"], [dental, "LINK_IN_PROGRESS"], [k1, "BEFORE_LAUNCH"], [beforeLink, "BEFORE_LINK"]];
    for (const [v, reason] of cases) {
      // 보낼 수 있는 건과 섞어 보내도 통째로 실패한다
      const { transmission: t, docs } = await transmit(kim, kim, [pharmacy.id, v.id]);
      expect(docs, reason).toEqual([]);
      expect(t).toMatchObject({ status: "failed", failure: reason, failureCode: reason, items: [], requested: 2 });
      expect(t.blocked).toEqual([{ visitId: v.id, reason }]);
      expect(t.failureDetail).toBe(`${hospitalOf(v).name} ${v.date} 진료: ${FAILURE_LABELS[reason]}`);
    }
    // 병원 전산이 꺼져 있을 때
    setOnline(outpatient.hospitalId, false);
    const off = await transmit(kim, kim, [outpatient.id, pharmacy.id]);
    expect(off.docs).toEqual([]);
    expect(off.transmission).toMatchObject({ status: "failed", failure: "HOSPITAL_OFFLINE", blocked: [{ visitId: outpatient.id, reason: "HOSPITAL_OFFLINE" }] });
    // 여러 건이 막히면 처음 것이 대표 사유가 되고 전부 목록에 남는다
    const many = (await transmit(kim, kim, [k1.id, k5.id, pharmacy.id])).transmission;
    expect(many).toMatchObject({ failure: "BEFORE_LAUNCH", requested: 3 });
    expect(many.blocked).toEqual([{ visitId: k1.id, reason: "BEFORE_LAUNCH" }, { visitId: k5.id, reason: "NOT_LINKED" }]);
    expect(many.failureDetail).toContain("보낼 수 없는 진료 2건");

    expect(count("s24_transmission_docs")).toBe(0);
    const all = listTransmissions();
    expect(all).toHaveLength(6);
    expect(all.every((t) => t.status === "failed" && t.items.length === 0)).toBe(true);
  });

  it("성공: 전송 가능 서류만 병원에서 받아 넘긴다 — 복호화한 이미지는 PNG, 지문은 이력과 일치", async () => {
    const kim = user("u_kim");
    const { outpatient, pharmacy } = kimPair();
    expect(docTypesOf(outpatient.id)).toEqual(["receipt", "detail", "prescription", "visit_cert", "card_slip"]);
    expect(transmittableDocs(outpatient.id)).toEqual(["receipt", "detail", "prescription"]);
    expect(transmittableDocs(pharmacy.id)).toEqual(["pharmacy_receipt"]);
    expect(transmittableDocs("없는id")).toEqual([]);

    // 같은 건을 두 번 적어도 한 번만 보낸다
    const { transmission: t, docs } = await transmit(kim, kim, [outpatient.id, pharmacy.id, outpatient.id]);
    expect(t).toMatchObject({
      status: "sent", failure: null, failureCode: null, failureDetail: null, blocked: [], requested: 2,
      patientId: "u_kim", patientName: "김영자", requesterName: "김영자", draftedByName: null,
      channel: DEFAULT_CHANNEL, insurer: DEFAULT_INSURER,
    });
    expect(t.id).toMatch(/^S24-20261127-\d{5}$/);
    expect(Number.isNaN(Date.parse(t.at))).toBe(false);

    // 서류 수 = 전송 가능 서류 수 (확인서·카드 전표는 가지 않는다)
    expect(docs.map((d) => [d.visitId, d.docType])).toEqual([
      [outpatient.id, "receipt"], [outpatient.id, "detail"], [outpatient.id, "prescription"], [pharmacy.id, "pharmacy_receipt"],
    ]);
    const logged = transmissionDocs(t.id);
    expect(logged).toHaveLength(docs.length);
    docs.forEach((d, i) => {
      expect(d.image.subarray(0, 8).toString("hex"), d.docType).toBe(PNG_MAGIC);
      // 병원이 발급한 바로 그 이미지다
      expect(d.image.equals(renderDoc(buildDoc(d.visitId, d.docType)!))).toBe(true);
      expect(d.imageSha256).toBe(createHash("sha256").update(d.image).digest("hex"));
      // 이력의 지문은 암호문의 것이다 — 이미지의 지문과 다르고, 받은 쪽이 가진 값과 같다
      expect(d.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(d.sha256).not.toBe(d.imageSha256);
      expect(logged[i]).toMatchObject({ transmissionId: t.id, seq: i + 1, visitId: d.visitId, docType: d.docType, sha256: d.sha256 });
      // 봉투 = IV 12 + 태그 16 + 암호문(평문과 같은 길이)
      expect(logged[i].bytes).toBe(d.image.length + 28);
    });
    expect(new Set(docs.map((d) => d.sha256)).size).toBe(docs.length);

    const dgu = getHospital(outpatient.hospitalId)!, pharm = getHospital(pharmacy.hospitalId)!;
    expect(t.items).toEqual([
      {
        visitId: outpatient.id, hospitalId: dgu.id, hospitalName: dgu.name, docTypes: ["receipt", "detail", "prescription"],
        bytes: logged.slice(0, 3).reduce((s, d) => s + d.bytes, 0),
      },
      { visitId: pharmacy.id, hospitalId: pharm.id, hospitalName: pharm.name, docTypes: ["pharmacy_receipt"], bytes: logged[3].bytes },
    ]);
    expect(getTransmission(t.id)).toEqual(t);
    expect(listTransmissions()).toEqual([t]);
  });

  it("s24_ 테이블 어디에도 서류 내용이 저장되지 않는다 (BLOB 열이 없고 평문·이미지가 없다)", async () => {
    const kim = user("u_kim");
    const { outpatient, pharmacy } = kimPair();
    inquire(kim, kim);
    const { docs } = await transmit(kim, kim, [pharmacy.id]);
    await transmit(kim, kim, [at(kim, "수성맑은빛안과의원")[0].id]);
    expect(docs).toHaveLength(1);

    const tables = s24Tables();
    expect(tables.sort()).toEqual(["s24_inquiries", "s24_transmission_docs", "s24_transmissions"]);
    const image = docs[0].image;
    const needles = [
      image.toString("base64").slice(0, 40), image.toString("hex").slice(0, 40), "iVBORw0KGgo", PNG_MAGIC,
      // 서류에 찍히는 값: 생년월일, 환자등록번호, 영수증번호, 처방전 교부번호, 진단
      kim.birth, pharmacy.chartNo, pharmacy.receiptNo, pharmacy.rxNo!, outpatient.kcd, outpatient.diagnosis,
    ];
    let cells = 0;
    for (const table of tables) {
      const cols = db().prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string }[];
      for (const c of cols) {
        expect(c.type.toUpperCase(), `${table}.${c.name}`).not.toContain("BLOB");
        expect(c.name).not.toMatch(/image|content|body|plain|png|cipher|envelope|amount|total|paid/i);
      }
      const rows = db().prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];
      expect(rows.length, table).toBeGreaterThan(0);
      for (const row of rows) {
        for (const [k, v] of Object.entries(row)) {
          cells++;
          // 바이너리가 들어간 칸이 없다
          expect(v === null || typeof v === "string" || typeof v === "number", `${table}.${k}`).toBe(true);
          if (typeof v !== "string") continue;
          expect(v.length, `${table}.${k}`).toBeLessThan(300);
          for (const n of needles) expect(v.includes(n), `${table}.${k} ⊃ ${n}`).toBe(false);
        }
      }
    }
    expect(cells).toBeGreaterThan(30);
    // 이력의 크기는 봉투 크기일 뿐, 이미지 자체는 DB 파일 어디에도 없다
    const totalText = tables
      .flatMap((t) => db().prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[])
      .reduce((n, row) => n + JSON.stringify(row).length, 0);
    expect(totalText).toBeLessThan(image.length / 4);
  });

  it("전송번호는 S24-YYYYMMDD-00001 부터 하나씩 늘어난다 (실패한 시도도 번호를 받는다)", async () => {
    const kim = user("u_kim");
    const { pharmacy } = kimPair();
    const k5 = at(kim, "수성맑은빛안과의원")[0];
    const a = (await transmit(kim, kim, [pharmacy.id])).transmission;
    const b = (await transmit(kim, kim, [k5.id])).transmission;
    const c = (await transmit(kim, kim, [pharmacy.id])).transmission;
    expect([a.id, b.id, c.id]).toEqual(["S24-20261127-00001", "S24-20261127-00002", "S24-20261127-00003"]);
    expect([a.status, b.status, c.status]).toEqual(["sent", "failed", "sent"]);
    // 최근 것부터, limit 과 가입자 필터
    expect(listTransmissions().map((t) => t.id)).toEqual([c.id, b.id, a.id]);
    expect(listTransmissions(2).map((t) => t.id)).toEqual([c.id, b.id]);
    expect(listTransmissions(50, "u_kim")).toHaveLength(3);
    expect(listTransmissions(50, "u_lee")).toEqual([]);
    expect(getTransmission("S24-00000000-00000")).toBeUndefined();
    // 처음으로 되돌리면 이력이 비고 번호도 다시 시작한다
    resetDemo();
    expect(listTransmissions()).toEqual([]);
    expect((await transmit(kim, kim, [pharmacy.id])).transmission.id).toBe("S24-20261127-00001");
  });

  it("가족이 작성해 둔 청구서를 본인이 전송하면 '대리 작성 후 본인 전송'으로 남는다", async () => {
    const lee = user("u_lee"), choi = user("u_choi");
    const v = eligible(lee).find((x) => x.kind === "pharmacy")!;
    const t = (await transmit(lee, lee, [v.id], { draftedBy: choi, channel: "우체국보험 앱", insurer: "우체국보험(모의)" })).transmission;
    expect(t).toMatchObject({ status: "sent", requesterName: "이순돌", draftedByName: "최은서", channel: "우체국보험 앱" });
    // 본인이 직접 작성했으면 대리 작성 표시가 없다
    expect((await transmit(lee, lee, [v.id], { draftedBy: lee })).transmission.draftedByName).toBeNull();
  });

  it("3년이 지난 진료는 조회에 나오지 않고 전송도 되지 않는다", async () => {
    const kim = user("u_kim");
    const k3 = at(kim, "달구벌대학교병원").find((v) => v.kind === "inpatient")!;
    expect(inquire(kim, kim).flatMap((g) => g.visits).some((r) => r.visitId === k3.id)).toBe(true);
    // 시연 기준일을 퇴원(2026-05-01) 3년 뒤로 옮긴다
    const saved = process.env.DEMO_TODAY;
    try {
      process.env.DEMO_TODAY = "2029-05-01";
      expect(inquire(kim, kim).flatMap((g) => g.visits).some((r) => r.visitId === k3.id)).toBe(true);
      process.env.DEMO_TODAY = "2029-05-02";
      const refs = inquire(kim, kim).flatMap((g) => g.visits);
      expect(refs.some((r) => r.visitId === k3.id)).toBe(false);
      for (const r of refs) expect(r.endDate >= "2026-05-02").toBe(true);
      const { transmission: t, docs } = await transmit(kim, kim, [k3.id]);
      expect(docs).toEqual([]);
      expect(t).toMatchObject({ id: "S24-20290502-00001", status: "failed", failure: null, failureCode: "OUT_OF_RANGE" });
      expect(t.failureDetail).toBe(`달구벌대학교병원 ${k3.date} 진료: ${FAILURE_LABELS.OUT_OF_RANGE}`);
    } finally {
      process.env.DEMO_TODAY = saved;
    }
    expect(today()).toBe("2026-11-27");
  });

  it("전송 사이에 병원이 꺼지면 그때부터 실패한다 (조회 때 보였던 건이라도)", async () => {
    const kim = user("u_kim");
    const ref = inquire(kim, kim).flatMap((g) => g.visits).find((r) => r.kind === "pharmacy")!;
    setOnline(ref.hospitalId, false);
    expect((await transmit(kim, kim, [ref.visitId])).transmission).toMatchObject({ status: "failed", failure: "HOSPITAL_OFFLINE" });
    setOnline(ref.hospitalId, true);
    expect((await transmit(kim, kim, [ref.visitId])).docs).toHaveLength(1);
  });
});

describe("전송 봉투 (AES-256-GCM)", () => {
  const label = { insurer: "우체국보험(모의)", hospitalId: "37100011", visitId: "v00001", docType: "receipt" };
  const plain = Buffer.from("시연용 가상 서류 — 봉투 시험", "utf8");

  it("봉한 것을 같은 꼬리표로 열면 원문이 나온다. 봉투마다 암호문이 다르다", () => {
    const a = seal(plain, label), b = seal(plain, label);
    expect(a.length).toBe(plain.length + 28);
    expect(a.equals(b)).toBe(false);
    expect(a.includes(plain)).toBe(false);
    expect(open(a, label).equals(plain)).toBe(true);
    expect(open(b, label).equals(plain)).toBe(true);
    expect(sha256Hex(a)).not.toBe(sha256Hex(b));
  });

  it("내용이 바뀌었거나, 다른 보험사·다른 진료의 봉투로 바꿔치기하면 열리지 않는다", () => {
    const sealed = seal(plain, label);
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] ^= 1;
    expect(() => open(tampered, label)).toThrow();
    expect(() => open(sealed, { ...label, insurer: "다른보험" })).toThrow();
    expect(() => open(sealed, { ...label, visitId: "v00002" })).toThrow();
    expect(() => open(sealed, { ...label, docType: "detail" })).toThrow();
    expect(() => open(sealed.subarray(0, 10), label)).toThrow();
  });
});

describe("화면용 요약", () => {
  it("linkStats: 종별 연계 수와 비율", () => {
    const { byType, all } = linkStats();
    const row = (type: string) => byType.find((s) => s.type === type)!;
    expect(byType.map((s) => s.type)).toEqual(["tertiary", "general", "hospital", "clinic", "pharmacy"]);
    expect(row("tertiary")).toMatchObject({ label: "상급종합병원", launch: "2024-10-25", total: 1, linked: 1, inProgress: 0, unlinked: 0, ratio: 1 });
    expect(row("hospital")).toMatchObject({ total: 2, linked: 1, unlinked: 1, ratio: 0.5 });
    expect(row("clinic")).toMatchObject({ launch: "2025-10-25", total: 8, linked: 3, inProgress: 1, unlinked: 4, ratio: 0.375 });
    expect(row("pharmacy")).toMatchObject({ total: 3, linked: 2, unlinked: 1, ratio: 0.667 });
    expect(all).toMatchObject({ type: "all", launch: null, total: 15, linked: 8, inProgress: 1, unlinked: 6, ratio: 0.533 });
    expect(byType.reduce((n, s) => n + s.total, 0)).toBe(all.total);
    // 연계 상태를 바꾸면 따라 바뀐다
    setLinkStatus(findHospitalByName("미소가득치과의원")!.id, "linked");
    expect(linkStats().byType.find((s) => s.type === "clinic")).toMatchObject({ linked: 4, inProgress: 0, ratio: 0.5 });
  });

  it("maskName: 이름 가운데를 가린다", () => {
    expect([maskName("김영자"), maskName("남궁민수"), maskName("이솔"), maskName("김")]).toEqual(["김*자", "남**수", "이*", "김"]);
  });
});
