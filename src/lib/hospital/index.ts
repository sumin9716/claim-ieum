/**
 * 병원 자체 시스템(가상)의 공개 함수. 다른 모듈은 병원 테이블을 직접 읽지 않고 이 함수들만 쓴다.
 * 병원·환자·금액은 모두 지어낸 것이다(hospital/synth.ts).
 */
import { all, get, run, today, tx } from "../db";
import { addDays, ageOn, daysBetween } from "../dates";
import { docTypesFor, makeDocModel } from "../docs/model";
import { patientTotal, type DocModel, type DocType, type Hospital, type LinkStatus, type RxDrug, type Visit, type VisitItem, type VisitKind } from "../types";
import { bill, coveredCopay, type BillLine } from "./billing";
import {
  CATALOG, DIAGNOSES, DRUGS, catalogItem, catalogOf, defaultDiagnosis, diagnosisOf, dispensingFeeCodes,
  drugAsItem, drugByCode, drugByName, type CatalogItem, type Diagnosis, type Drug,
} from "./catalog";
import { issueChartNo, issueReceiptNo, issueRxNo, visitIdOf } from "./numbering";
import { INSERT_DRUG, INSERT_ITEM, INSERT_PATIENT, INSERT_VISIT } from "./schema";
import { doctorFor, hospitalDef } from "./synth";

export type { CatalogItem, Coverage, Diagnosis, Drug } from "./catalog";
export type { Bill, BillContext, BillLine, BilledItem } from "./billing";
export { bill, coveredCopay } from "./billing";

// Visit 에는 시드 전용 열(seedClaimed)을 싣지 않으려고 열을 하나씩 적는다
const V = "id,hospitalId,receiptNo,chartNo,patientName,patientBirth,date,endDate,kind,dept,doctor,kcd,diagnosis,"
  + "coveredSelf,coveredInsurer,fullSelf,noncovered,paidBy,rxNo";
const RECENT_FIRST = "ORDER BY date DESC, endDate DESC, id DESC";

// ───────────────────────── 병원 ─────────────────────────

/**
 * 연계를 끊어도 처음 연계한 날은 DB 에 남겨 두었다가 다시 연계하면 되살린다(시연에서 껐다 켜도 이력이 유지되게).
 * 밖으로는 계약대로 '연계 완료가 아니면 linkedSince 는 null' 로만 보인다.
 */
const shown = (h: Hospital): Hospital => (h.linkStatus === "linked" ? h : { ...h, linkedSince: null });

export function listHospitals(): Hospital[] {
  // 큰 병원 → 의원 → 약국 순, 같은 종별 안에서는 요양기관기호 순
  return all<Hospital>(
    `SELECT * FROM hosp_hospitals
      ORDER BY CASE type WHEN 'tertiary' THEN 0 WHEN 'general' THEN 1 WHEN 'hospital' THEN 2 WHEN 'clinic' THEN 3 ELSE 4 END, id`,
  ).map(shown);
}

export function getHospital(id?: string | null): Hospital | undefined {
  if (!id) return undefined;
  const h = get<Hospital>("SELECT * FROM hosp_hospitals WHERE id = ?", id);
  return h && shown(h);
}

/** 상호로 요양기관 찾기 — 카드 가맹점명과 맞춰 볼 때 쓴다 (공백 무시, 완전 일치) */
export function findHospitalByName(name: string): Hospital | undefined {
  const key = (name ?? "").replace(/\s+/g, "");
  if (!key) return undefined;
  const h = get<Hospital>("SELECT * FROM hosp_hospitals WHERE REPLACE(name, ' ', '') = ?", key);
  return h && shown(h);
}

/** 그 기관이 보는 진료과 (첫 번째가 대표 진료과) */
export function deptsOf(hospitalId: string): string[] {
  const def = hospitalDef(hospitalId);
  if (def) return [...def.depts];
  const h = getHospital(hospitalId);
  return h ? [h.dept] : [];
}

/**
 * 실손24 연계 상태를 바꾼다 (시연용 스위치).
 * linked 로 바꾸면 연계일은 예전에 연계했던 날 → 없으면 오늘. linkedSince 를 주면 그 날로 정한다.
 * 연계일 전 진료분은 전산 청구가 안 되므로, 오늘 연계한 병원의 지난 진료는 여전히 종이 경로다.
 */
export function setLinkStatus(hospitalId: string, status: LinkStatus, linkedSince?: string): void {
  if (status !== "linked" && status !== "in_progress" && status !== "unlinked") throw new Error("알 수 없는 연계 상태");
  if (status === "linked") {
    const since = linkedSince && isDate(linkedSince) ? linkedSince : null;
    run("UPDATE hosp_hospitals SET linkStatus = 'linked', linkedSince = COALESCE(?, linkedSince, ?) WHERE id = ?", since, today(), hospitalId);
  } else {
    run("UPDATE hosp_hospitals SET linkStatus = ? WHERE id = ?", status, hospitalId);
  }
}

/** 운영시간 외·점검 중 흉내: false 면 실손24 조회·전송에 응답하지 않는다 */
export function setOnline(hospitalId: string, online: boolean): void {
  run("UPDATE hosp_hospitals SET online = ? WHERE id = ?", online ? 1 : 0, hospitalId);
}

// ───────────────────────── 진료 기록 ─────────────────────────

/** 그 병원의 수납 내역, 최근 것부터 */
export function visitsAt(hospitalId: string): Visit[] {
  return all<Visit>(`SELECT ${V} FROM hosp_visits WHERE hospitalId = ? ${RECENT_FIRST}`, hospitalId);
}

export function getVisit(id: string): Visit | undefined {
  return id ? get<Visit>(`SELECT ${V} FROM hosp_visits WHERE id = ?`, id) : undefined;
}

export function itemsOf(visitId: string): VisitItem[] {
  return all<VisitItem>("SELECT * FROM hosp_items WHERE visitId = ? ORDER BY seq", visitId);
}

export function drugsOf(visitId: string): RxDrug[] {
  return all<RxDrug>("SELECT * FROM hosp_drugs WHERE visitId = ? ORDER BY seq", visitId);
}

/** 병원 창구 본인확인의 대역: 이름과 생년월일이 같은 환자의 모든 병원 기록, 최근 것부터 */
export function visitsOfPatient(p: { name: string; birth: string }): Visit[] {
  return all<Visit>(`SELECT ${V} FROM hosp_visits WHERE patientName = ? AND patientBirth = ? ${RECENT_FIRST}`, p.name, p.birth);
}

/** 시드 전용: 이 환자의 기록 가운데 "예전에 이미 청구한 것"으로 심어 둔 진료. mydata 시드만 쓴다 */
export function seededClaimedVisits(p: { name: string; birth: string }): Visit[] {
  return all<Visit>(
    `SELECT ${V} FROM hosp_visits WHERE patientName = ? AND patientBirth = ? AND seedClaimed = 1 ${RECENT_FIRST}`,
    p.name, p.birth,
  );
}

/** 같은 처방전(교부번호)으로 묶이는 진료 — 처방한 외래와 조제한 약국 */
export function visitsByRxNo(rxNo: string): Visit[] {
  return rxNo ? all<Visit>(`SELECT ${V} FROM hosp_visits WHERE rxNo = ? ORDER BY CASE kind WHEN 'pharmacy' THEN 1 ELSE 0 END, id`, rxNo) : [];
}

// ───────────────────────── 서류 ─────────────────────────

/** 이 진료에서 뗄 수 있는 서류 종류 */
export function docTypesOf(visitId: string): DocType[] {
  const visit = getVisit(visitId);
  const hospital = visit && getHospital(visit.hospitalId);
  return visit && hospital ? docTypesFor(visit, hospital) : [];
}

/** 서류 한 장의 모델 (docs/model.ts 의 makeDocModel 로 만든다). 뗄 수 없는 서류면 null */
export function buildDoc(visitId: string, docType: DocType): DocModel | null {
  const visit = getVisit(visitId);
  if (!visit) return null;
  const hospital = getHospital(visit.hospitalId);
  if (!hospital || !docTypesFor(visit, hospital).includes(docType)) return null;
  return makeDocModel(docType, hospital, visit, itemsOf(visitId), drugsOf(visitId));
}

// ───────────────────────── 카탈로그 · 화면용 요약 ─────────────────────────

/** 그 기관에서 수납 등록에 쓸 수 있는 수가 항목. kind 를 주면 그 진료 종류에 맞는 것만 */
export function catalogFor(hospitalId: string, kind?: VisitKind): CatalogItem[] {
  const h = getHospital(hospitalId);
  return h ? catalogOf(h.type, deptsOf(hospitalId), kind) : [];
}

/** 처방·조제할 수 있는 의약품 목록 (수납 등록의 picks 에 의약품 코드를 넣을 수 있다) */
export function drugCatalog(): Drug[] {
  return DRUGS.map((d) => ({ ...d }));
}

/** 그 기관의 진료과에서 고를 수 있는 상병 */
export function diagnosesFor(hospitalId: string): Diagnosis[] {
  const depts = deptsOf(hospitalId);
  if (depts.includes("약국")) return [];
  return DIAGNOSES.filter((d) => depts.includes(d.dept));
}

export interface HospitalSummary {
  hospital: Hospital;
  depts: string[];
  visits: number;
  patients: number;
  lastVisit: string | null;
  /** 환자가 낸 돈의 합 */
  patientTotal: number;
}
/** 병원 목록 화면용: 병원마다 수납 건수·환자 수·마지막 수납일 */
export function hospitalSummaries(): HospitalSummary[] {
  const rows = all<{ hospitalId: string; visits: number; patients: number; lastVisit: string | null; patientTotal: number }>(
    `SELECT hospitalId, COUNT(*) AS visits, COUNT(DISTINCT chartNo) AS patients, MAX(endDate) AS lastVisit,
            SUM(coveredSelf + fullSelf + noncovered) AS patientTotal
       FROM hosp_visits GROUP BY hospitalId`,
  );
  const by = new Map(rows.map((r) => [r.hospitalId, r]));
  return listHospitals().map((hospital) => {
    const r = by.get(hospital.id);
    return {
      hospital, depts: deptsOf(hospital.id),
      visits: r?.visits ?? 0, patients: r?.patients ?? 0, lastVisit: r?.lastVisit ?? null, patientTotal: r?.patientTotal ?? 0,
    };
  });
}

export interface PatientSummary { chartNo: string; name: string; birth: string; visits: number; lastVisit: string | null }
/** 그 병원의 환자 목록, 최근에 온 사람부터 */
export function patientsAt(hospitalId: string): PatientSummary[] {
  return all<PatientSummary>(
    `SELECT p.chartNo, p.name, p.birth, COUNT(v.id) AS visits, MAX(v.endDate) AS lastVisit
       FROM hosp_patients p LEFT JOIN hosp_visits v ON v.hospitalId = p.hospitalId AND v.chartNo = p.chartNo
      WHERE p.hospitalId = ? GROUP BY p.chartNo, p.name, p.birth ORDER BY lastVisit DESC, p.chartNo`,
    hospitalId,
  );
}

/** 이 수납에 적용된 급여 본인부담 규칙을 말로 (예: "65세 이상 의원 외래 정액 1,500원") */
export function copayRuleOf(visitId: string): string | null {
  const visit = getVisit(visitId);
  const hospital = visit && getHospital(visit.hospitalId);
  if (!visit || !hospital) return null;
  return coveredCopay(
    { hospitalType: hospital.type, kind: visit.kind, age: ageOn(visit.patientBirth, visit.date) },
    visit.coveredSelf + visit.coveredInsurer,
  ).rule;
}

/** 약국 수납 화면의 미리 채우기: 그 처방전의 약과 조제료 줄을 createVisit 의 picks 모양으로 */
export function pharmacyPicksFor(rxNo: string): { code: string; qty: number; days: number }[] {
  const source = visitsByRxNo(rxNo).find((v) => v.kind !== "pharmacy");
  if (!source) return [];
  const drugs = drugsOf(source.id);
  if (!drugs.length) return [];
  const picks = drugs.flatMap((x) => {
    const drug = drugByName(x.name);
    return drug ? [{ code: drug.code, qty: drug.pack ? 1 : x.perDay, days: x.days }] : [];
  });
  const longest = Math.max(...drugs.map((x) => x.days));
  return [...picks, ...dispensingFeeCodes(longest).map((code) => ({ code, qty: 1, days: 1 }))];
}

// ───────────────────────── 수납 등록 ─────────────────────────

export interface NewVisitInput {
  hospitalId: string;
  patientName: string;
  patientBirth: string;
  date: string;
  /** 입원이면 퇴원일. 생략하면 date */
  endDate?: string;
  kind: "outpatient" | "inpatient" | "pharmacy";
  paidBy: "card" | "cash";
  /**
   * 카탈로그에서 고른 항목들 (catalogFor 의 코드).
   * 의약품 코드(drugCatalog)도 넣을 수 있다 — qty 는 1일 투여횟수(통 단위 약은 통 수), days 는 총 투약일수.
   * 외래에서는 원외처방전의 약이 되고(수납액 없음, 교부번호 발급), 약국에서는 약품비 줄이 된다.
   */
  picks: { code: string; qty?: number; days?: number }[];
  /** 진료과. 생략하면 고른 항목에 가장 잘 맞는 과 (계약에 덧붙인 선택 항목) */
  dept?: string;
  /** 질병분류기호. 생략하면 그 과의 대표 상병 (계약에 덧붙인 선택 항목) */
  kcd?: string;
  /** 약국 수납: 조제한 처방전의 교부번호. 생략하면 그 환자의 최근 3일 안 미조제 처방전을 찾아 잇는다 (계약에 덧붙인 선택 항목) */
  rxNo?: string;
}

/** 수납 한 건의 진료비 총액 상한 — 잘못 입력한 값(횟수 99 × 일수 365 따위)을 막는 모의 한도 */
export const MAX_VISIT_TOTAL = 50_000_000;
/** 처방전 사용기간(모의 규칙): 교부일 포함 3일 */
const RX_VALID_DAYS = 3;

const isDate = (s: unknown): s is string =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"))
  && new Date(s + "T00:00:00Z").toISOString().slice(0, 10) === s;

const fail = (error: string) => ({ error });

/** 등록하면 만들어질 수납 한 건 (아직 저장하지 않은 것) */
interface VisitPlan {
  visit: Visit;
  items: VisitItem[];
  drugs: RxDrug[];
  /** 처음 온 환자면 새로 발급할 환자등록번호를 저장해야 한다 */
  newChart: boolean;
}

/** 수납 등록: 카탈로그 항목으로 본인부담을 계산해 진료 기록과 세부 항목을 만든다 */
export function createVisit(input: NewVisitInput): Visit | { error: string } {
  // 번호를 고르는 것(읽기)과 저장(쓰기)을 한 트랜잭션에 묶어 같은 번호가 두 번 나가지 않게 한다
  return tx((): Visit | { error: string } => {
    const plan = planVisit(input);
    if ("error" in plan) return plan;
    const v = plan.visit;
    if (plan.newChart) run(INSERT_PATIENT, v.hospitalId, v.patientName, v.patientBirth, v.chartNo);
    run(
      INSERT_VISIT,
      v.id, v.hospitalId, v.receiptNo, v.chartNo, v.patientName, v.patientBirth, v.date, v.endDate, v.kind, v.dept, v.doctor, v.kcd, v.diagnosis,
      v.coveredSelf, v.coveredInsurer, v.fullSelf, v.noncovered, v.paidBy, v.rxNo, 0,
    );
    for (const i of plan.items) {
      run(INSERT_ITEM, v.id, i.seq, i.date, i.category, i.code, i.name, i.unitPrice, i.qty, i.days, i.total, i.coveredSelf, i.coveredInsurer, i.fullSelf, i.noncovered, i.tag);
    }
    for (const x of plan.drugs) run(INSERT_DRUG, v.id, x.seq, x.name, x.dose, x.perDay, x.days, x.usage);
    return getVisit(v.id)!;
  });
}

export interface VisitPreview {
  /** 등록하면 만들어질 수납 기록 (영수증번호·진료과·상병·의사·교부번호가 채워져 있다 — 지금 등록하면 받을 번호) */
  visit: Visit;
  items: VisitItem[];
  drugs: RxDrug[];
  /** 적용된 급여 본인부담 규칙 */
  rule: string | null;
  docTypes: DocType[];
  /** 진료비 총액 · 환자부담 총액 */
  total: number;
  patientTotal: number;
}

/**
 * 수납 미리 계산: createVisit 과 같은 계산(planVisit)을 하되 아무것도 저장하지 않는다.
 * (예전에는 API 쪽에서 실제로 등록한 뒤 ROLLBACK 했다 — 다른 트랜잭션 안에서 부르면 깨지고, 병원 모듈 밖에서 DB 를 직접 다뤘다)
 */
export function previewVisit(input: NewVisitInput): VisitPreview | { error: string } {
  const plan = planVisit(input);
  if ("error" in plan) return plan;
  const { visit, items, drugs } = plan;
  const hospital = getHospital(visit.hospitalId)!;
  return {
    visit, items, drugs,
    rule: coveredCopay({ hospitalType: hospital.type, kind: visit.kind, age: ageOn(visit.patientBirth, visit.date) }, visit.coveredSelf + visit.coveredInsurer).rule,
    docTypes: docTypesFor(visit, hospital),
    total: visit.coveredSelf + visit.coveredInsurer + visit.fullSelf + visit.noncovered,
    patientTotal: patientTotal(visit),
  };
}

/** 입력을 확인하고 본인부담·진료과·상병·번호를 정한다. DB 는 읽기만 한다 */
function planVisit(input: NewVisitInput): VisitPlan | { error: string } {
  const hospital = getHospital(input?.hospitalId);
  if (!hospital) return fail("병원을 찾지 못했어요.");
  const name = (input.patientName ?? "").trim();
  if (!/^[가-힣]{2,5}$/.test(name)) return fail("환자 이름은 한글 2~5자로 적어 주세요.");
  const now = today();
  const birth = input.patientBirth;
  if (!isDate(birth) || birth < "1900-01-01" || birth > now) return fail("생년월일을 YYYY-MM-DD 로 정확히 적어 주세요.");
  const date = input.date;
  if (!isDate(date)) return fail("진료일을 YYYY-MM-DD 로 정확히 적어 주세요.");
  if (date > now) return fail("앞날의 진료는 등록할 수 없어요.");
  if (date < birth) return fail("진료일이 생년월일보다 앞설 수 없어요.");
  const kind = input.kind;
  if (kind !== "outpatient" && kind !== "inpatient" && kind !== "pharmacy") return fail("진료 종류가 올바르지 않아요.");
  if (input.paidBy !== "card" && input.paidBy !== "cash") return fail("결제 수단은 카드나 현금이어야 해요.");
  if ((kind === "pharmacy") !== (hospital.type === "pharmacy")) {
    return fail(hospital.type === "pharmacy" ? "약국에서는 조제 수납만 등록할 수 있어요." : "조제 수납은 약국에서만 등록할 수 있어요.");
  }
  if (kind === "inpatient" && hospital.type === "clinic") return fail("이 의원에는 입원 병동이 없어요.");
  const endDate = input.endDate ?? date;
  if (!isDate(endDate)) return fail("퇴원일을 YYYY-MM-DD 로 정확히 적어 주세요.");
  if (endDate > now) return fail("앞날의 퇴원일은 등록할 수 없어요.");
  if (endDate < date) return fail("퇴원일이 입원일보다 앞설 수 없어요.");
  if (kind !== "inpatient" && endDate !== date) return fail("통원·조제는 하루짜리 수납이에요. 퇴원일을 비워 주세요.");
  const nights = daysBetween(date, endDate);

  if (!Array.isArray(input.picks) || input.picks.length === 0) return fail("진료 항목을 하나 이상 골라 주세요.");
  if (input.picks.length > 60) return fail("항목이 너무 많아요. 60줄까지 넣을 수 있어요.");

  const depts = deptsOf(hospital.id);
  const allowed = new Map(catalogOf(hospital.type, depts, kind).map((i) => [i.code, i]));
  const lines: BillLine[] = [];
  const drugs: Omit<RxDrug, "visitId">[] = [];
  for (const pick of input.picks) {
    const code = String(pick?.code ?? "").trim();
    const qty = pick?.qty ?? 1;
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) return fail(`횟수는 1~99 사이의 정수여야 해요. (${code})`);
    if (pick?.days !== undefined && (!Number.isInteger(pick.days) || pick.days < 1 || pick.days > 365)) {
      return fail(`일수는 1~365 사이의 정수여야 해요. (${code})`);
    }
    const item = allowed.get(code);
    if (item) {
      // 입원료·식대는 일수를 비우면 입원 일수만큼 센다
      const perNight = kind === "inpatient" && (item.category === "입원료" || item.category === "식대");
      const days = pick.days ?? (perNight ? Math.max(1, nights) : 1);
      if (kind === "inpatient" && days > nights + 1) return fail(`일수가 입원 기간보다 길어요. (${item.name})`);
      lines.push({ item, date, qty, days });
      continue;
    }
    const drug = drugByCode(code);
    if (drug) {
      if (kind === "inpatient") return fail("입원 수납에는 처방 의약품 대신 입원 투약 항목을 골라 주세요.");
      const days = pick.days ?? (drug.pack ? 7 : 3);
      const perDay = drug.pack ? drug.perDay : qty;
      if (perDay > 6) return fail(`1일 투여횟수는 6회까지예요. (${drug.name})`);
      drugs.push({ seq: drugs.length + 1, name: drug.name, dose: drug.dose, perDay, days, usage: drug.usage });
      if (kind === "pharmacy") lines.push({ item: drugAsItem(drug), date, qty: drug.pack ? qty : perDay, days: drug.pack ? 1 : days });
      continue;
    }
    return fail(catalogItem(code) ? `이 기관의 ${KIND_LABEL[kind]} 수납에는 쓸 수 없는 항목이에요: ${code}` : `카탈로그에 없는 항목이에요: ${code}`);
  }

  {
    // 약국: 어느 처방전을 조제한 것인지 잇는다
    let rx: Visit | undefined;
    if (kind === "pharmacy") {
      if (input.rxNo) {
        const found = visitsByRxNo(input.rxNo);
        rx = found.find((v) => v.kind !== "pharmacy");
        if (!rx) return fail("그 교부번호의 처방전을 찾지 못했어요.");
        if (rx.patientName !== name || rx.patientBirth !== birth) return fail("다른 환자의 처방전이에요.");
        if (found.some((v) => v.kind === "pharmacy")) return fail("이미 조제한 처방전이에요.");
        if (date < rx.date) return fail("조제일이 처방전 교부일보다 앞설 수 없어요.");
      } else {
        rx = get<Visit>(
          `SELECT ${V} FROM hosp_visits o
            WHERE o.patientName = ? AND o.patientBirth = ? AND o.kind <> 'pharmacy' AND o.rxNo IS NOT NULL
              AND o.date BETWEEN ? AND ?
              AND NOT EXISTS (SELECT 1 FROM hosp_visits p WHERE p.rxNo = o.rxNo AND p.kind = 'pharmacy')
            ORDER BY o.date DESC, o.id DESC LIMIT 1`,
          name, birth, addDays(date, -(RX_VALID_DAYS - 1)), date,
        );
      }
      // 약을 따로 고르지 않았으면 처방전대로 약품비를 넣는다
      if (rx && drugs.length === 0) {
        for (const x of drugsOf(rx.id)) {
          const drug = drugByName(x.name);
          if (!drug) continue;
          drugs.push({ seq: drugs.length + 1, name: x.name, dose: x.dose, perDay: x.perDay, days: x.days, usage: x.usage });
          lines.push(drug.pack
            ? { item: drugAsItem(drug), date, qty: 1, days: 1 }
            : { item: drugAsItem(drug), date, qty: (parseInt(x.dose, 10) || 1) * x.perDay, days: x.days });
        }
      }
    }
    if (lines.length === 0) return fail("수납할 진료 항목이 없어요. 처방 의약품만으로는 외래 수납을 만들 수 없어요.");

    const b = bill({ hospitalType: hospital.type, kind, age: ageOn(birth, date) }, lines);
    if (b.total <= 0) return fail("진료비 합계가 0원이에요.");
    if (b.total > MAX_VISIT_TOTAL) return fail(`진료비 합계가 한도(${MAX_VISIT_TOTAL.toLocaleString("ko-KR")}원)를 넘어요. 횟수와 일수를 확인해 주세요.`);

    // 진료과 · 상병 · 의사
    let dept: string;
    if (kind === "pharmacy") dept = "약국";
    else if (input.dept) {
      if (!depts.includes(input.dept)) return fail("이 기관에 없는 진료과예요.");
      dept = input.dept;
    } else {
      const score = (dp: string) => lines.filter((l) => l.item.depts.includes(dp)).length;
      dept = depts.reduce((best, dp) => (score(dp) > score(best) ? dp : best), depts[0] ?? hospital.dept);
    }
    let dx: { kcd: string; name: string } | undefined;
    if (kind === "pharmacy") dx = rx ? { kcd: rx.kcd, name: rx.diagnosis } : { kcd: "", name: "" };
    else if (input.kcd) {
      dx = diagnosisOf(input.kcd.trim());
      if (!dx) return fail("상병 목록에 없는 질병분류기호예요.");
    } else dx = defaultDiagnosis(dept) ?? defaultDiagnosis(hospital.dept);
    if (!dx) return fail("이 진료과의 상병을 정하지 못했어요. 질병분류기호를 골라 주세요.");
    const def = hospitalDef(hospital.id);
    const doctor = def ? doctorFor(def, dept, name) : hospital.ceo;

    // 번호 발급: 환자등록번호(있으면 그대로) · 영수증번호 · 처방전 교부번호 · 기록 id
    let chartNo = get<{ chartNo: string }>("SELECT chartNo FROM hosp_patients WHERE hospitalId = ? AND name = ? AND birth = ?", hospital.id, name, birth)?.chartNo;
    const newChart = !chartNo;
    if (!chartNo) {
      chartNo = issueChartNo(hospital.id, hospital.type, name, birth,
        (x) => !!get("SELECT 1 AS x FROM hosp_patients WHERE hospitalId = ? AND chartNo = ?", hospital.id, x));
    }
    const receiptNo = issueReceiptNo(hospital.id, hospital.type, endDate,
      (x) => !!get("SELECT 1 AS x FROM hosp_visits WHERE hospitalId = ? AND receiptNo = ?", hospital.id, x));
    let rxNo: string | null = null;
    if (kind === "pharmacy") rxNo = rx?.rxNo ?? null;
    else if (drugs.length) rxNo = issueRxNo(hospital.id, hospital.type, date, (x) => !!get("SELECT 1 AS x FROM hosp_visits WHERE rxNo = ?", x));
    const last = get<{ n: number | null }>("SELECT MAX(CAST(SUBSTR(id, 2) AS INTEGER)) AS n FROM hosp_visits")?.n ?? 0;
    const id = visitIdOf(last + 1);

    const visit: Visit = {
      id, hospitalId: hospital.id, receiptNo, chartNo, patientName: name, patientBirth: birth, date, endDate, kind, dept, doctor,
      kcd: dx.kcd, diagnosis: dx.name, coveredSelf: b.coveredSelf, coveredInsurer: b.coveredInsurer, fullSelf: b.fullSelf,
      noncovered: b.noncovered, paidBy: input.paidBy, rxNo,
    };
    return {
      visit,
      items: b.items.map((i) => ({ visitId: id, ...i })),
      drugs: drugs.map((x) => ({ visitId: id, ...x })),
      newChart,
    };
  }
}

const KIND_LABEL: Record<VisitKind, string> = { outpatient: "외래", inpatient: "입원", pharmacy: "조제" };

/** 카탈로그 전체 (종별·진료과를 가리지 않은 원본). 화면에서는 보통 catalogFor 를 쓴다 */
export function fullCatalog(): CatalogItem[] {
  return CATALOG.map((i) => ({ ...i }));
}
