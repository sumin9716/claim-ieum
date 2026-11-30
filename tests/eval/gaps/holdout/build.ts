/**
 * 보류 묶음(spec)을 실제 가상 진료 기록으로 바꾸고, 평가용 DB 에 넣는다.
 *
 * - 금액은 앱의 수가 카탈로그·본인부담 계산(src/lib/hospital)으로 낸다 — 시연 인물의 기록과 같은 방식.
 * - DB 에 넣는 일은 시드(src/lib 의 각 모듈 schema.ts)와 같은 열·같은 규칙으로 한다: 사용자·계약 → 병원 환자·진료·항목·약
 *   → (이미 청구한 진료는) 신용정보원 청구 이력. 카드 결제내역은 앱의 찾기가 조회할 때 스스로 쌓는다.
 * - 평가 전용 코드다. 앱 화면·API 에서는 부르지 않는다.
 */
import { createHash } from "node:crypto";
import { addDays, ageOn } from "@/lib/dates";
import { all, run, tx } from "@/lib/db";
import { bill, type BillLine } from "@/lib/hospital/billing";
import { catalogItem, catalogOf, diagnosisOf } from "@/lib/hospital/catalog";
import { issueChartNo, issueReceiptNo, issueRxNo } from "@/lib/hospital/numbering";
import { INSERT_DRUG, INSERT_ITEM, INSERT_PATIENT, INSERT_VISIT } from "@/lib/hospital/schema";
import { HOSPITAL_DEFS, doctorFor, examCode, pharmacyLines, rxLine, type HospitalDef, type SynthVisit } from "@/lib/hospital/synth";
import { pastPayout } from "@/lib/mydata/payout";
import { INSERT_CLAIM } from "@/lib/mydata/schema";
import type { PlanKey, Policy, Visit, VisitKind } from "@/lib/types";
import { canonicalJson, type HoldoutPerson, type HoldoutSpec } from "./generator";

export const specHash = (spec: HoldoutSpec) => createHash("sha256").update(canonicalJson(spec)).digest("hex");

const DEF_BY_NAME = new Map(HOSPITAL_DEFS.map((h) => [h.name, h]));
const WARD_CODE: Record<string, string> = { hospital: "AB100", general: "AB200", tertiary: "AB300" };
const HOLIDAYS = new Set(["01-01", "03-01", "05-05", "06-06", "08-15", "10-03", "10-09", "12-25"]);
const isClosed = (d: string) => new Date(d + "T00:00:00Z").getUTCDay() === 0 || HOLIDAYS.has(d.slice(5));

/** 평가용 인물의 계약 (앱의 Policy 모양) */
export function policyOf(p: HoldoutPerson): Policy {
  return {
    id: `p_${p.id}`, userId: p.id, insurer: "우체국보험(모의)", product: `평가용 가상 실손 (${p.plan})`, plan: p.plan as PlanKey,
    variant: p.variant, riderManual: p.riders.manual ? 1 : 0, riderInjection: p.riders.injection ? 1 : 0, riderMri: p.riders.mri ? 1 : 0,
    startDate: p.startDate, status: "active", endDate: null,
  };
}

export interface BuiltHoldout {
  spec: HoldoutSpec;
  visits: SynthVisit[];
}

interface Draft {
  order: number;
  h: HospitalDef;
  person: HoldoutPerson;
  date: string;
  endDate: string;
  kind: VisitKind;
  dept: string;
  kcd: string;
  diagnosis: string;
  lines: BillLine[];
  drugs: ReturnType<typeof rxLine>[];
  paidBy: "card" | "cash";
  claimed: boolean;
  rxGroup: number | null;
  tag: string;
}

/** 이미 쓴 번호인지 알려 주는 함수들 (DB 에 이미 있는 시연 기록과 겹치지 않게) */
export interface Taken {
  receipt: (hospitalId: string, no: string) => boolean;
  rx: (no: string) => boolean;
  chart: (hospitalId: string, no: string) => boolean;
}

export function takenInDb(): Taken {
  const receipts = new Set(all<{ k: string }>("SELECT hospitalId || '|' || receiptNo AS k FROM hosp_visits").map((r) => r.k));
  const rxs = new Set(all<{ k: string }>("SELECT rxNo AS k FROM hosp_visits WHERE rxNo IS NOT NULL").map((r) => r.k));
  const charts = new Set(all<{ k: string }>("SELECT hospitalId || '|' || chartNo AS k FROM hosp_patients").map((r) => r.k));
  return { receipt: (h, n) => receipts.has(`${h}|${n}`), rx: (n) => rxs.has(n), chart: (h, n) => charts.has(`${h}|${n}`) };
}

export const NO_TAKEN: Taken = { receipt: () => false, rx: () => false, chart: () => false };

/** spec → 진료 기록 (금액 계산까지). idPrefix: 진료 id 앞붙이 (예: "eA") */
export function buildHoldout(spec: HoldoutSpec, idPrefix: string, taken: Taken = NO_TAKEN): BuiltHoldout {
  const persons = new Map(spec.persons.map((p) => [p.id, p]));
  const drafts: Draft[] = [];
  const used = new Set<string>();
  let rxGroups = 0;
  for (const e of spec.encounters) {
    const person = persons.get(e.who);
    if (!person) throw new Error(`보류 묶음에 없는 인물: ${e.who}`);
    const h = DEF_BY_NAME.get(e.at);
    if (!h) throw new Error(`앱의 병원 등록부에 없는 병원: ${e.at} — generator.ts 의 HOLDOUT_HOSPITALS 를 등록부와 맞추고 다시 봉인해야 해요`);
    const kind: VisitKind = e.nights ? "inpatient" : "outpatient";
    let ago = Math.max(e.ago, e.nights);
    let date = addDays(spec.today, -ago);
    const key = (d: string) => `${h.id}|${person.id}|${d}|${kind}`;
    while ((kind !== "inpatient" && isClosed(date)) || used.has(key(date))) date = addDays(spec.today, -++ago);
    used.add(key(date));
    const endDate = addDays(date, e.nights);
    const dx = diagnosisOf(e.dx);
    if (!dx) throw new Error(`상병 목록에 없는 기호: ${e.dx}`);
    const allowed = new Set(catalogOf(h.type, h.depts, kind).map((i) => i.code));
    const lines: BillLine[] = e.picks.map(([raw, qty, days, offset]) => {
      const code = raw === "초진" ? examCode(h, true) : raw === "재진" ? examCode(h, false) : raw === "입원료" ? WARD_CODE[h.type] : raw;
      const item = catalogItem(code);
      if (!item || !allowed.has(code)) throw new Error(`${h.name} 의 ${kind} 카탈로그에 없는 항목: ${code}`);
      return { item, date: addDays(date, Math.min(offset, e.nights)), qty, days };
    });
    const drugs = e.rx.map((s, i) => rxLine(i + 1, { drug: s.drug, days: s.days, n: s.n }));
    const rxGroup = e.rx.length && e.pharmacy ? ++rxGroups : null;
    const base = { person, kcd: dx.kcd, diagnosis: dx.name, paidBy: e.paidBy, claimed: e.claimed, rxGroup };
    drafts.push({ ...base, order: drafts.length, h, date, endDate, kind, dept: e.dept, lines, drugs, tag: `${e.who}#${drafts.length}` });
    if (rxGroup !== null && e.pharmacy) {
      const ph = DEF_BY_NAME.get(e.pharmacy);
      if (!ph || ph.type !== "pharmacy") throw new Error(`없는 약국: ${e.pharmacy}`);
      used.add(`${ph.id}|${person.id}|${date}|pharmacy`);
      drafts.push({
        ...base, order: drafts.length, h: ph, date, endDate: date, kind: "pharmacy", dept: "약국",
        lines: pharmacyLines(e.rx.map((s) => ({ drug: s.drug, days: s.days, n: s.n })), date), drugs, tag: `${e.who}#${drafts.length}p`,
      });
    }
  }

  drafts.sort((a, b) => a.date.localeCompare(b.date) || a.h.id.localeCompare(b.h.id) || a.order - b.order);
  const receipts = new Set<string>();
  const rxTaken = new Set<string>();
  const charts = new Map<string, string>();
  const chartTaken = new Set<string>();
  const rxNos = new Map<number, string>();
  for (const dr of drafts) {
    if (dr.rxGroup === null || dr.kind === "pharmacy") continue;
    const no = issueRxNo(dr.h.id, dr.h.type, dr.date, (x) => rxTaken.has(x) || taken.rx(x));
    rxTaken.add(no);
    rxNos.set(dr.rxGroup, no);
  }
  const visits = drafts.map((dr, i): SynthVisit => {
    const id = `${idPrefix}${String(i + 1).padStart(5, "0")}`;
    const receiptNo = issueReceiptNo(dr.h.id, dr.h.type, dr.endDate, (x) => receipts.has(`${dr.h.id}|${x}`) || taken.receipt(dr.h.id, x));
    receipts.add(`${dr.h.id}|${receiptNo}`);
    const who = `${dr.h.id}|${dr.person.name}|${dr.person.birth}`;
    let chartNo = charts.get(who);
    if (!chartNo) {
      chartNo = issueChartNo(dr.h.id, dr.h.type, dr.person.name, dr.person.birth, (x) => chartTaken.has(`${dr.h.id}|${x}`) || taken.chart(dr.h.id, x));
      chartTaken.add(`${dr.h.id}|${chartNo}`);
      charts.set(who, chartNo);
    }
    const b = bill({ hospitalType: dr.h.type, kind: dr.kind, age: ageOn(dr.person.birth, dr.date) }, dr.lines);
    const visit: Visit = {
      id, hospitalId: dr.h.id, receiptNo, chartNo, patientName: dr.person.name, patientBirth: dr.person.birth,
      date: dr.date, endDate: dr.endDate, kind: dr.kind, dept: dr.dept, doctor: doctorFor(dr.h, dr.dept, dr.person.name),
      kcd: dr.kcd, diagnosis: dr.diagnosis,
      coveredSelf: b.coveredSelf, coveredInsurer: b.coveredInsurer, fullSelf: b.fullSelf, noncovered: b.noncovered,
      paidBy: dr.paidBy, rxNo: dr.rxGroup === null ? null : rxNos.get(dr.rxGroup) ?? null,
    };
    return {
      visit,
      items: b.items.map((it) => ({ visitId: id, ...it })),
      drugs: dr.drugs.map((d) => ({ visitId: id, ...d })),
      seedClaimed: dr.claimed,
      anchor: null,
    };
  });
  return { spec, visits };
}

const CHANNELS = ["우체국 창구", "우체국 창구", "우체국 창구", "우체국보험 앱", "팩스", "우편"];

/** 평가용 DB 에 보류 묶음의 인물·계약·진료·청구 이력을 넣는다 (시드와 같은 열) */
export function installHoldout(built: BuiltHoldout, phoneBase: number): void {
  const { spec, visits } = built;
  tx(() => {
    spec.persons.forEach((p, i) => {
      run(
        "INSERT INTO users (id,name,birth,sex,phone,role,account,designatedProxyId) VALUES (?,?,?,?,?,?,?,?)",
        p.id, p.name, p.birth, p.sex, `010-0000-${String(phoneBase + i).padStart(4, "0")}`, "senior", "우체국 70**-**-***000 (평가용 가상)", null,
      );
      const q = policyOf(p);
      run(
        "INSERT INTO policies VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        q.id, q.userId, q.insurer, q.product, q.plan, q.variant, q.riderManual, q.riderInjection, q.riderMri, q.startDate, q.status, q.endDate,
      );
    });
    const patients = new Set<string>();
    for (const { visit: v, items, drugs, seedClaimed } of visits) {
      const pk = `${v.hospitalId}|${v.patientName}|${v.patientBirth}`;
      if (!patients.has(pk)) { patients.add(pk); run(INSERT_PATIENT, v.hospitalId, v.patientName, v.patientBirth, v.chartNo); }
      run(
        INSERT_VISIT, v.id, v.hospitalId, v.receiptNo, v.chartNo, v.patientName, v.patientBirth, v.date, v.endDate, v.kind, v.dept, v.doctor,
        v.kcd, v.diagnosis, v.coveredSelf, v.coveredInsurer, v.fullSelf, v.noncovered, v.paidBy, v.rxNo, seedClaimed ? 1 : 0,
      );
      for (const it of items) {
        run(INSERT_ITEM, it.visitId, it.seq, it.date, it.category, it.code, it.name, it.unitPrice, it.qty, it.days, it.total, it.coveredSelf, it.coveredInsurer, it.fullSelf, it.noncovered, it.tag);
      }
      for (const x of drugs) run(INSERT_DRUG, x.visitId, x.seq, x.name, x.dose, x.perDay, x.days, x.usage);
    }
    // 신용정보원 청구 이력 — mydata 시드(seedClaimHistory)와 같은 모양. 지급액은 같은 모의 규칙(pastPayout)
    let seq = 0;
    const byPerson = new Map(spec.persons.map((p) => [`${p.name}|${p.birth}`, p]));
    const claimed = visits.filter((x) => x.seedClaimed).sort((a, b) => (a.visit.date + a.visit.id < b.visit.date + b.visit.id ? -1 : 1));
    for (const { visit: v, items } of claimed) {
      const p = byPerson.get(`${v.patientName}|${v.patientBirth}`)!;
      const h = HOSPITAL_DEFS.find((x) => x.id === v.hospitalId)!;
      const n = (v.date.charCodeAt(9) + v.date.charCodeAt(6)) % 20;
      const day = addDays(v.endDate, 2 + n);
      const claimedAt = day > spec.today ? `${spec.today}T00:00:00.000Z` : `${day}T0${n % 7}:${String((n * 7) % 60).padStart(2, "0")}:00.000Z`;
      const paid = pastPayout(policyOf(p), h.type, v, items);
      run(
        INSERT_CLAIM, `ch_${spec.persons[0].id.slice(0, 3)}${String(++seq).padStart(4, "0")}`, p.id, h.name, v.date, v.endDate, claimedAt, paid,
        CHANNELS[n % CHANNELS.length], paid === 0 ? "자기부담금(공제금액)보다 적어 지급액 없음" : null,
      );
    }
  });
}
