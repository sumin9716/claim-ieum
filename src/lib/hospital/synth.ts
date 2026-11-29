/**
 * 가상 병원 목록과 인물별 진료 이력 생성기. DB 를 건드리지 않는 순수 함수다(schema.ts 의 시드가 결과를 넣는다).
 *
 * - 병원·의사·환자·금액은 모두 지어낸 것이다. 요양기관기호는 앞 2자리를 37 로 맞춘 가상 8자리.
 * - 날짜는 넘겨받은 '오늘'에서 거꾸로 센다. 난수는 시드 고정 Rng 만 쓰므로 같은 오늘이면 늘 같은 데이터가 나온다.
 * - 인물마다 "이야기 닻"(anchor)을 심는다. 미청구 찾기·기한 임박·보상 제외·전산/종이 경로가 고루 시연되도록
 *   날짜와 병원을 일부러 골랐다. 닻의 이름(K1, L1 …)은 테스트와 문서에서 그 건을 가리킬 때 쓴다.
 */
import { addDays, ageOn } from "../dates";
import { PERSONAS } from "../personas";
import { hashSeed, Rng } from "../prng";
import type { Hospital, RxDrug, Visit, VisitItem, VisitKind } from "../types";
import { bill, type BillLine } from "./billing";
import { catalogItem, catalogOf, diagnosisOf, dispensingFeeCodes, drugAsItem, drugByCode } from "./catalog";
import { issueChartNo, issueReceiptNo, issueRxNo, visitIdOf } from "./numbering";

// ───────────────────────── 병원 ─────────────────────────

export interface HospitalDef extends Hospital {
  /** 이 기관이 보는 진료과 (첫 번째가 대표 진료과) */
  depts: string[];
  /** 진료과별 의사 (약국은 약사) */
  doctors: Record<string, string[]>;
}

type HRow = [
  id: string, name: string, type: Hospital["type"], depts: string[], doctors: string[][],
  link: Hospital["linkStatus"], linkedSince: string | null, hasApp: number, receiptForm: Hospital["receiptForm"],
  bizNo: string, ceo: string, phone: string, address: string, emrVendor: string,
];

// 사업자번호 앞자리 9xx, 도로명은 모두 지어낸 것 — 실제 기관과 겹치지 않게 했다.
// 전화는 국번이 0으로 시작하는 배정되지 않는 번호대(053-000-xxxx)를 쓴다 — 견본 서류(docs/fixtures.ts)와 같은 기준.
// 예전의 053-555 는 대구의 보통 국번 모양이라 실제로 개통된 번호일 수 있었다 (v3 검토 fidelity-12).
const H_ROWS: HRow[] = [
  ["37100011", "달구벌대학교병원", "tertiary", ["안과", "정형외과", "재활의학과", "내과"], [["윤태경"], ["기현우"], ["모지안"], ["석동훈"]],
    "linked", "2024-10-25", 1, "standard", "901-82-00011", "제갈윤", "053-000-0100", "대구광역시 중구 달구벌가온로 100", "자체 개발 병원정보시스템"],
  ["37100029", "대구시민종합병원", "general", ["호흡기내과", "내분비내과", "내과", "건강검진"], [["반성민"], ["채윤서"], ["길상우"], ["옥지현"]],
    "linked", "2024-10-25", 1, "standard", "902-82-00029", "선우명", "053-000-0200", "대구광역시 북구 시민한마당로 45", "A사 EMR"],
  ["37200018", "서구중앙병원", "hospital", ["신경과", "내과"], [["탁민재"], ["봉수아"]],
    "linked", "2024-10-25", 1, "standard", "903-91-00018", "탁민재", "053-000-0300", "대구광역시 서구 중앙마루길 12", "A사 EMR"],
  ["37200026", "칠곡효사랑병원", "hospital", ["내과", "건강검진"], [["편동욱"], ["편동욱"]],
    "unlinked", null, 0, "standard", "904-91-00026", "편동욱", "053-000-0400", "대구광역시 북구 칠곡효자길 8", "B사 EMR"],
  ["37300015", "수성튼튼정형외과의원", "clinic", ["정형외과"], [["마준혁"]],
    "linked", "2025-11-10", 1, "standard", "905-90-00015", "마준혁", "053-000-0510", "대구광역시 수성구 튼튼마을로 21, 2층", "B사 EMR"],
  ["37300023", "범어든든내과의원", "clinic", ["내과"], [["금나래"]],
    "linked", "2026-02-01", 0, "simple", "906-90-00023", "금나래", "053-000-0520", "대구광역시 수성구 범어숲길 7, 3층", "C사 전자차트"],
  ["37300031", "내당내과의원", "clinic", ["내과"], [["복영수"]],
    "linked", "2025-10-25", 0, "simple", "907-90-00031", "복영수", "053-000-0530", "대구광역시 서구 내당샘길 30", "C사 전자차트"],
  ["37500014", "미소가득치과의원", "clinic", ["치과"], [["설하은"]],
    "in_progress", null, 0, "standard", "908-90-00014", "설하은", "053-000-0540", "대구광역시 수성구 미소공원로 15, 4층", "D사 치과차트"],
  ["37300049", "수성맑은빛안과의원", "clinic", ["안과"], [["진소라"]],
    "unlinked", null, 0, "simple", "909-90-00049", "진소라", "053-000-0550", "대구광역시 수성구 밝은빛길 3, 2층", "C사 전자차트"],
  ["37300057", "평리비뇨의학과의원", "clinic", ["비뇨의학과"], [["도경환"]],
    "unlinked", null, 0, "standard", "910-90-00057", "도경환", "053-000-0560", "대구광역시 서구 평리들길 18", "B사 EMR"],
  ["37300065", "달서바른재활의학과의원", "clinic", ["재활의학과"], [["함지우"]],
    "unlinked", null, 1, "standard", "911-90-00065", "함지우", "053-000-0570", "대구광역시 달서구 바른걸음로 52, 5층", "B사 EMR"],
  ["37300073", "동성로맑은피부과의원", "clinic", ["피부과"], [["소예린"]],
    "unlinked", null, 0, "simple", "912-90-00073", "소예린", "053-000-0580", "대구광역시 중구 동성맑은길 9, 6층", "C사 전자차트"],
  ["37800017", "대학로새봄약국", "pharmacy", ["약국"], [["변주희"]],
    "linked", "2025-10-25", 0, "standard", "913-90-00017", "변주희", "053-000-0610", "대구광역시 중구 달구벌가온로 104", "약국 청구프로그램 P"],
  ["37800025", "내당약국", "pharmacy", ["약국"], [["엄태식"]],
    "linked", "2025-12-01", 0, "standard", "914-90-00025", "엄태식", "053-000-0620", "대구광역시 서구 내당샘길 32", "약국 청구프로그램 P"],
  ["37800033", "범어한마음약국", "pharmacy", ["약국"], [["여다은"]],
    "unlinked", null, 0, "standard", "915-90-00033", "여다은", "053-000-0630", "대구광역시 수성구 범어숲길 9", "약국 청구프로그램 Q"],
];

export const HOSPITAL_DEFS: HospitalDef[] = H_ROWS.map(
  ([id, name, type, depts, doctors, linkStatus, linkedSince, hasApp, receiptForm, bizNo, ceo, phone, address, emrVendor]) => ({
    id, name, type, dept: depts[0], bizNo, ceo, phone, address, emrVendor, linkStatus, linkedSince, receiptForm, hasApp, online: 1,
    depts, doctors: Object.fromEntries(depts.map((dp, i) => [dp, doctors[i]])),
  }),
);

const DEF_BY_ID = new Map(HOSPITAL_DEFS.map((h) => [h.id, h]));
const DEF_BY_NAME = new Map(HOSPITAL_DEFS.map((h) => [h.name, h]));
export const hospitalDef = (id: string): HospitalDef | undefined => DEF_BY_ID.get(id);

/** 계약의 Hospital 모양만 남긴다 */
export function toHospital(h: HospitalDef): Hospital {
  const { depts: _depts, doctors: _doctors, ...rest } = h;
  return rest;
}

/** 그 환자를 보는 의사 — 같은 병원·같은 과에서는 늘 같은 의사 */
export function doctorFor(h: HospitalDef, dept: string, patientName: string): string {
  const list = h.doctors[dept] ?? h.doctors[h.dept] ?? [h.ceo];
  return list[hashSeed(`${h.id}|${dept}|${patientName}`) % list.length];
}

/** 진찰료 코드는 종별·과에 따라 다르다 */
export function examCode(h: Pick<HospitalDef, "type" | "depts">, first: boolean): string {
  if (h.depts[0] === "치과") return first ? "UA010" : "UA020";
  const table: Record<string, [string, string]> = {
    clinic: ["AA154", "AA254"], hospital: ["AA155", "AA255"], general: ["AA156", "AA256"], tertiary: ["AA157", "AA257"],
  };
  const pair = table[h.type];
  if (!pair) throw new Error("약국에는 진찰료가 없다");
  return first ? pair[0] : pair[1];
}

/** 입원료(일반병실) 코드 */
export function wardCode(type: Hospital["type"]): string {
  const code = { hospital: "AB100", general: "AB200", tertiary: "AB300" }[type as "hospital" | "general" | "tertiary"];
  if (!code) throw new Error("입원 병동이 없는 기관이다");
  return code;
}

// ───────────────────────── 생성 결과 ─────────────────────────

export interface PatientId { name: string; birth: string }

export interface SynthVisit {
  visit: Visit;
  items: VisitItem[];
  drugs: RxDrug[];
  /** 시드 전용: 예전에 이미 청구한 것으로 심어 둔 진료 */
  seedClaimed: boolean;
  /** 이야기 닻 이름 (없으면 null) */
  anchor: string | null;
}

export interface SynthPatient { hospitalId: string; name: string; birth: string; chartNo: string }

export interface SynthResult {
  hospitals: Hospital[];
  patients: SynthPatient[];
  visits: SynthVisit[];
}

// ───────────────────────── 진료 한 건을 적는 말 ─────────────────────────

/** 카탈로그 코드. "초진"·"재진"·"입원료"는 종별에 맞는 코드로 바뀐다. [코드, 횟수, 일수, 입원일로부터 며칠째] */
type Pick_ = string | [code: string, qty: number, days?: number, dayOffset?: number];

interface RxSpec {
  drug: string;
  /** 총 투약일수 */
  days: number;
  perDay?: number;
  /** 1회에 먹는 알 수 (알약) 또는 주는 통 수 (점안액·연고) */
  n?: number;
}

interface Enc {
  who: PatientId;
  /** 병원 이름 */
  at: string;
  /** 오늘로부터 며칠 전 (입원은 입원일) */
  ago: number;
  /** true: 날짜를 그대로 쓴다. false 면 일요일·공휴일·겹치는 날을 피해 하루씩 앞당긴다 */
  exact?: boolean;
  /** 있으면 입원 (박 수) */
  nights?: number;
  dept?: string;
  /** 질병분류기호 */
  dx: string;
  picks: Pick_[];
  rx?: RxSpec[];
  /** 처방전을 들고 간 약국 이름 */
  pharmacy?: string;
  paidBy?: "card" | "cash";
  claimed?: boolean;
  anchor?: string;
}

interface Draft {
  order: number;
  h: HospitalDef;
  who: PatientId;
  date: string;
  endDate: string;
  kind: VisitKind;
  dept: string;
  doctor: string;
  kcd: string;
  diagnosis: string;
  lines: BillLine[];
  drugs: Omit<RxDrug, "visitId">[];
  paidBy: "card" | "cash";
  claimed: boolean;
  anchor: string | null;
  /** 같은 처방전을 쓰는 외래-약국 쌍의 번호 */
  rxGroup: number | null;
}

/** 날짜가 고정된 공휴일 (설·추석 같은 음력 명절은 다루지 않는다) */
const HOLIDAYS = new Set(["01-01", "03-01", "05-05", "06-06", "08-15", "10-03", "10-09", "12-25"]);
/** 외래를 보지 않는 날: 일요일과 공휴일 */
const isClosed = (iso: string) => new Date(iso + "T00:00:00Z").getUTCDay() === 0 || HOLIDAYS.has(iso.slice(5));

/** 처방 한 줄 → 처방전에 찍히는 모양 */
export function rxLine(seq: number, spec: RxSpec): Omit<RxDrug, "visitId"> {
  const drug = drugByCode(spec.drug);
  if (!drug) throw new Error(`의약품 카탈로그에 없는 코드: ${spec.drug}`);
  return {
    seq,
    name: drug.name,
    dose: drug.pack ? drug.dose : `${spec.n ?? 1}${drug.unit}`,
    perDay: spec.perDay ?? drug.perDay,
    days: spec.days,
    usage: drug.usage,
  };
}

/** 처방 → 약국의 수납 줄: 약마다 약품비 한 줄 + 조제기본료·복약지도료·조제료·관리료 */
export function pharmacyLines(rx: RxSpec[], date: string): BillLine[] {
  const lines: BillLine[] = rx.map((spec) => {
    const drug = drugByCode(spec.drug);
    if (!drug) throw new Error(`의약품 카탈로그에 없는 코드: ${spec.drug}`);
    return drug.pack
      ? { item: drugAsItem(drug), date, qty: spec.n ?? 1, days: 1 }
      : { item: drugAsItem(drug), date, qty: (spec.n ?? 1) * (spec.perDay ?? drug.perDay), days: spec.days };
  });
  const longest = Math.max(...rx.map((s) => s.days));
  for (const code of dispensingFeeCodes(longest)) lines.push({ item: catalogItem(code)!, date });
  return lines;
}

class Book {
  private drafts: Draft[] = [];
  private taken = new Set<string>();
  private rxGroups = 0;

  constructor(readonly today: string) {}

  private pickDate(e: Enc, h: HospitalDef, kind: VisitKind): string {
    let ago = Math.max(e.ago, e.nights ?? 0);
    const key = (date: string) => `${h.id}|${e.who.name}|${e.who.birth}|${date}|${kind}`;
    let date = addDays(this.today, -ago);
    if (!e.exact) {
      // 일요일·공휴일에는 외래가 없다. 같은 사람이 같은 날 같은 곳을 두 번 가는 일도 없게 한다
      while ((kind !== "inpatient" && isClosed(date)) || this.taken.has(key(date))) date = addDays(this.today, -++ago);
    } else if (this.taken.has(key(date))) {
      throw new Error(`닻 진료의 날짜가 겹친다: ${e.anchor ?? ""} ${h.name} ${date}`);
    }
    this.taken.add(key(date));
    return date;
  }

  add(e: Enc): void {
    const h = DEF_BY_NAME.get(e.at);
    if (!h) throw new Error(`없는 병원: ${e.at}`);
    const kind: VisitKind = e.nights ? "inpatient" : "outpatient";
    const date = this.pickDate(e, h, kind);
    const endDate = addDays(date, e.nights ?? 0);
    const dx = diagnosisOf(e.dx);
    if (!dx) throw new Error(`상병 목록에 없는 기호: ${e.dx}`);
    const allowed = new Set(catalogOf(h.type, h.depts, kind).map((i) => i.code));
    const lines: BillLine[] = e.picks.map((p) => {
      const raw = typeof p === "string" ? p : p[0];
      const qty = typeof p === "string" ? 1 : p[1];
      const days = typeof p === "string" ? 1 : p[2] ?? 1;
      const offset = typeof p === "string" ? 0 : p[3] ?? 0;
      const code = raw === "초진" ? examCode(h, true) : raw === "재진" ? examCode(h, false) : raw === "입원료" ? wardCode(h.type) : raw;
      const item = catalogItem(code);
      if (!item || !allowed.has(code)) throw new Error(`${h.name} 의 ${kind} 카탈로그에 없는 항목: ${code}`);
      return { item, date: addDays(date, offset), qty, days };
    });
    const dept = e.dept ?? dx.dept;
    const pharmacyDef = e.pharmacy ? DEF_BY_NAME.get(e.pharmacy) : undefined;
    if (e.pharmacy && (!pharmacyDef || pharmacyDef.type !== "pharmacy")) throw new Error(`없는 약국: ${e.pharmacy}`);
    const rxGroup = e.rx?.length ? ++this.rxGroups : null;
    const drugs = (e.rx ?? []).map((s, i) => rxLine(i + 1, s));
    const base = {
      who: e.who, date, kcd: dx.kcd, diagnosis: dx.name, drugs,
      paidBy: e.paidBy ?? "card", claimed: e.claimed ?? false, rxGroup,
    };
    this.drafts.push({
      ...base, order: this.drafts.length, h, endDate, kind, dept,
      doctor: doctorFor(h, dept, e.who.name), lines, anchor: e.anchor ?? null,
    });
    if (e.rx?.length && pharmacyDef) {
      // 처방전을 받은 날 바로 약국에 간 것으로 본다
      this.taken.add(`${pharmacyDef.id}|${e.who.name}|${e.who.birth}|${date}|pharmacy`);
      this.drafts.push({
        ...base, order: this.drafts.length, h: pharmacyDef, endDate: date, kind: "pharmacy", dept: "약국",
        doctor: doctorFor(pharmacyDef, "약국", e.who.name), lines: pharmacyLines(e.rx, date),
        anchor: e.anchor ? `${e.anchor}p` : null,
      });
    }
  }

  /** 날짜순으로 줄 세워 id·영수증번호·등록번호·교부번호를 붙이고 금액을 계산한다 */
  finish(): Pick<SynthResult, "patients" | "visits"> {
    const drafts = [...this.drafts].sort((a, b) =>
      a.date.localeCompare(b.date) || a.h.id.localeCompare(b.h.id) || a.order - b.order);

    const receipts = new Set<string>();
    const charts = new Map<string, string>();
    const chartTaken = new Set<string>();
    const rxNos = new Map<number, string>();
    const rxTaken = new Set<string>();
    const patients: SynthPatient[] = [];

    // 교부번호는 처방한 병원이 붙인다 — 외래 쪽에서 먼저 정해 두고 약국 건이 같은 번호를 쓴다
    for (const dr of drafts) {
      if (dr.rxGroup === null || dr.kind === "pharmacy") continue;
      const no = issueRxNo(dr.h.id, dr.h.type, dr.date, (x) => rxTaken.has(x));
      rxTaken.add(no);
      rxNos.set(dr.rxGroup, no);
    }

    const visits = drafts.map((dr, i): SynthVisit => {
      const id = visitIdOf(i + 1);
      const receiptNo = issueReceiptNo(dr.h.id, dr.h.type, dr.endDate, (x) => receipts.has(`${dr.h.id}|${x}`));
      receipts.add(`${dr.h.id}|${receiptNo}`);
      const who = `${dr.h.id}|${dr.who.name}|${dr.who.birth}`;
      let chartNo = charts.get(who);
      if (!chartNo) {
        chartNo = issueChartNo(dr.h.id, dr.h.type, dr.who.name, dr.who.birth, (x) => chartTaken.has(`${dr.h.id}|${x}`));
        chartTaken.add(`${dr.h.id}|${chartNo}`);
        charts.set(who, chartNo);
        patients.push({ hospitalId: dr.h.id, name: dr.who.name, birth: dr.who.birth, chartNo });
      }
      const b = bill({ hospitalType: dr.h.type, kind: dr.kind, age: ageOn(dr.who.birth, dr.date) }, dr.lines);
      const visit: Visit = {
        id, hospitalId: dr.h.id, receiptNo, chartNo,
        patientName: dr.who.name, patientBirth: dr.who.birth,
        date: dr.date, endDate: dr.endDate, kind: dr.kind, dept: dr.dept, doctor: dr.doctor,
        kcd: dr.kcd, diagnosis: dr.diagnosis,
        coveredSelf: b.coveredSelf, coveredInsurer: b.coveredInsurer, fullSelf: b.fullSelf, noncovered: b.noncovered,
        paidBy: dr.paidBy,
        rxNo: dr.rxGroup === null ? null : rxNos.get(dr.rxGroup) ?? null,
      };
      return {
        visit,
        items: b.items.map((it) => ({ visitId: id, ...it })),
        drugs: dr.drugs.map((d) => ({ visitId: id, ...d })),
        seedClaimed: dr.claimed,
        anchor: dr.anchor,
      };
    });
    return { patients, visits };
  }
}

// ───────────────────────── 이름표 ─────────────────────────

const DGU = "달구벌대학교병원", CITY = "대구시민종합병원", SEOGU = "서구중앙병원", CHILGOK = "칠곡효사랑병원";
const OS = "수성튼튼정형외과의원", BEOM = "범어든든내과의원", NAEDANG = "내당내과의원", DENT = "미소가득치과의원";
const EYE = "수성맑은빛안과의원", URO = "평리비뇨의학과의원", REHAB = "달서바른재활의학과의원", SKIN = "동성로맑은피부과의원";
const P_UNIV = "대학로새봄약국", P_NAEDANG = "내당약국", P_BEOM = "범어한마음약국";

/** 의약품 코드의 별명 */
const RX = {
  hctz: "640100010", amlo: "640100020", losartan: "640100030",
  metformin: "640200010", glimepiride: "640200020", atorva: "640200030",
  tamsulosin: "640300010", donepezil: "640400010", betahistine: "640400020", levothyroxine: "640500010",
  apap: "640600010", ambroxol: "640600020", chlorphen: "640600030", erdosteine: "640600040", levofloxacin: "640600050",
  aceclofenac: "640700010", rebamipide: "640700020", eperisone: "640700030",
  amoxicillin: "640800010", ibuprofen: "640800020",
  eyeLevo: "640900010", eyeFml: "640900020", eyeHyal: "640900030",
  mupirocin: "641000010", terbinafine: "641000020",
};

const COLD_RX: RxSpec[] = [{ drug: RX.apap, days: 3 }, { drug: RX.ambroxol, days: 3 }, { drug: RX.chlorphen, days: 3 }];
const NSAID_RX: RxSpec[] = [{ drug: RX.aceclofenac, days: 14 }, { drug: RX.rebamipide, days: 14 }];

function personaId(id: string): PatientId {
  const p = PERSONAS.find((x) => x.id === id);
  if (!p) throw new Error(`없는 인물: ${id}`);
  return { name: p.name, birth: p.birth };
}

// ───────────────────────── 인물별 이야기 ─────────────────────────

/**
 * 김영자 (1948년생, 2012년 가입 2세대 초기).
 * 혼자 병원에 다니고 청구는 거의 안 했다. 기한이 한 달 반 남은 도수치료(K1)와 현금으로 낸 안과 검사(K5)가 핵심.
 */
function kim(b: Book) {
  const who = personaId("u_kim");

  // 3년이 지나 청구 기한을 놓친 건 (인물마다 1~3건: 여기 한 건과 정기 진료의 가장 오래된 한 번)
  b.add({ who, at: OS, ago: 1150, dx: "M17.9", picks: ["초진", "GA410", "MM015", "MM070", "ZR122"], anchor: "K0" });

  // K1: 기한이 약 45일 남았다. 의원의 실손24 시행(2025-10-25) 전 진료라 전산 청구가 안 돼 서류를 직접 받아야 한다
  b.add({
    who, at: OS, ago: 1050, exact: true, dx: "M17.9", anchor: "K1",
    picks: ["초진", "GA410", "KK090", "KK091", "MM015", "MM070", "ZR122"],
    rx: NSAID_RX, pharmacy: P_BEOM,
  });
  b.add({ who, at: OS, ago: 1036, dx: "M17.9", picks: ["재진", "MM015", "MM070"] });

  // K2: 예전에 창구에서 이미 청구한 건 — 미청구 목록에서 빠져야 한다
  b.add({ who, at: OS, ago: 700, exact: true, dx: "M54.5", claimed: true, anchor: "K2", picks: ["재진", "GA420", "MM015", "MM070"] });
  b.add({ who, at: OS, ago: 693, dx: "M54.5", claimed: true, picks: ["재진", "MM015", "MM070"] });

  // K3: 백내장 — 수술 전 검사, 1박 입원 수술, 경과 관찰 + 약국
  b.add({
    who, at: DGU, ago: 225, dx: "H25.9", anchor: "K3a",
    picks: ["초진", "EC210", "EC220", "EC230", "EC250", "ZU306"],
  });
  b.add({
    who, at: DGU, ago: 211, exact: true, nights: 1, dx: "H25.9", anchor: "K3",
    picks: [
      ["입원료", 1, 1], ["AZ010", 3, 1], ["SA511", 1, 1, 0], "LA310", "TA120", "FA910", "ZT121",
      "EC250", "KK160", ["AJ010", 1, 1], ["AJ020", 1, 1],
    ],
  });
  b.add({
    who, at: DGU, ago: 203, exact: true, dx: "H25.9", anchor: "K3b",
    picks: ["재진", "EC210", "EC220"],
    rx: [{ drug: RX.eyeLevo, days: 14 }, { drug: RX.eyeFml, days: 14 }], pharmacy: P_UNIV,
  });

  // K5: 집 근처 안과에서 현금으로 냈다 — 카드 내역에도, 실손24(미연계)에도 안 나와 종이 영수증으로만 찾을 수 있다
  b.add({
    who, at: EYE, ago: 30, exact: true, dx: "H25.9", paidBy: "cash", anchor: "K5",
    picks: ["초진", "EC210", "EC220", "ZE401"],
  });

  // K6: 고혈압 정기 진료. 65세 이상 정액제라 의원 1,500원·약국 1,000원 — 공제금액에 못 미치는 소액 다건
  [20, 108, 196, 287, 375, 466, 553, 645, 733, 822, 913, 1004, 1101].forEach((ago, i) => {
    b.add({
      who, at: BEOM, ago, dx: "I10", anchor: i === 0 ? "K6" : undefined,
      // 1년에 한 번쯤 피검사를 같이 한다
      picks: i % 4 === 2 ? ["재진", "DA226", "DA220"] : ["재진"],
      rx: [{ drug: RX.hctz, days: 90 }], pharmacy: P_BEOM,
    });
  });

  // K7·K8: 영양주사와 예방접종 — 표준약관이 보상하지 않는 항목
  b.add({ who, at: BEOM, ago: 120, dx: "R53", picks: ["재진", "ZN101"], anchor: "K7" });
  b.add({ who, at: BEOM, ago: 400, dx: "Z25.1", picks: ["ZV201"], anchor: "K8" });

  // K9: 잇몸 치료 — 급여는 보상, 치과 비급여는 제외. 연계 절차가 진행 중인 치과
  b.add({ who, at: DENT, ago: 95, exact: true, dx: "K05.3", picks: ["초진", "GU120", "UA210"], anchor: "K9a" });
  b.add({
    who, at: DENT, ago: 88, exact: true, dx: "K05.3", anchor: "K9b",
    picks: ["재진", ["LU010", 2], "UA220", "ZD101"],
    rx: [{ drug: RX.amoxicillin, days: 3 }, { drug: RX.ibuprofen, days: 3 }], pharmacy: P_BEOM,
  });

  // K10: 감기
  b.add({ who, at: BEOM, ago: 250, dx: "J00", picks: ["재진", "KK010"], rx: COLD_RX, pharmacy: P_BEOM, anchor: "K10" });
}

/**
 * 이순돌 (1944년생, 노후실손). 딸이 청구서 작성을 돕는다.
 * 기한이 2주 남짓 남은 MRI(L1)와 폐렴 입원(L2), 실손24 시행 전후에 걸친 당뇨 정기 진료(L4)가 핵심.
 */
function lee(b: Book) {
  const who = personaId("u_lee");

  // 기한이 지난 건
  b.add({ who, at: URO, ago: 1210, dx: "N40", picks: ["초진", "DA330", "DA253", "ZU301"], anchor: "L0" });

  // L1: 기한 약 16일. 병원급 실손24 시행(2024-10-25) 전 진료라 종이 경로. 10만원을 넘어 진단명 확인 서류도 필요하다
  b.add({
    who, at: SEOGU, ago: 1080, exact: true, dx: "R42", anchor: "L1",
    picks: ["초진", "EB110", "EB120", "ZM401"],
    rx: [{ drug: RX.betahistine, days: 14 }], pharmacy: P_NAEDANG,
  });
  b.add({ who, at: SEOGU, ago: 1066, dx: "R42", picks: ["재진"] });

  // 예전에 딸이 청구해 준 건
  b.add({
    who, at: CITY, ago: 640, dx: "J20.9", claimed: true, anchor: "L6",
    picks: ["초진", "GA210", "DA310", "HA451"],
    rx: [{ drug: RX.erdosteine, days: 7 }, { drug: RX.apap, days: 7 }], pharmacy: P_UNIV,
  });

  // L2: 폐렴 입원 6박 — 연계 병원이라 영수증·세부내역은 전산으로 가지만 입·퇴원확인서는 사진으로 붙여야 한다.
  //   노후실손은 입원 30만원을 먼저 빼므로, 낸 돈이 그보다 넉넉히 많아야 받을 돈이 있는 시연 건이 된다(v3 검토 money-9).
  //   호흡기 바이러스 검사를 한 번 더 하고, 배가 아프다고 해 복부 초음파(비급여)를 찍었다.
  //   → 낸 돈 435,820원(비급여 240,000원) · 예상 보험금 95,070원. 찾은 직후의 어림(95,070~108,650원) 안에 든다.
  //   시연의 핵심 건이라 보상 제외 항목을 넣지 않는다 (v3 2차 검토 R2-9 — 1차에서 넣은 1인실 차액·확인서 발급 수수료 78,000원 때문에
  //   확정액이 어림 범위 아래로 떨어졌다). 입·퇴원확인서 발급 수수료는 퇴원 뒤 따로 냈다고 본다(이 진료비 영수증에 넣지 않음).
  //   '서류를 읽어 보니 보상 제외 항목이 있어 어림보다 적다'는 예는 핵심이 아닌 건에 있다:
  //   박말순 P1(대퇴골 골절 입원 — 진단서 발급 수수료 보상 제외)과 김영자 K7(영양주사).
  b.add({
    who, at: CITY, ago: 526, exact: true, nights: 6, dx: "J18.9", anchor: "L2",
    picks: [
      ["입원료", 1, 6], ["AZ010", 3, 6], ["KK052", 1, 6], ["KK160", 2, 6], ["AJ010", 1, 6], ["AJ020", 1, 6],
      ["DA001", 3], ["DA310", 3], ["DA220", 2], "DB410", ["DB420", 2], ["GA210", 3], ["HA451", 1, 1, 1],
      ["MA301", 1, 3], ["MA310", 2, 5], ["ZE501", 2], "ZU303",
    ],
  });
  b.add({
    who, at: CITY, ago: 505, dx: "J18.9", anchor: "L2b",
    picks: ["재진", "GA210", "DA310", "DA001"],
    rx: [{ drug: RX.erdosteine, days: 7 }], pharmacy: P_UNIV,
  });

  // L3: 전립선 — 미연계 의원, 비급여 초음파
  b.add({
    who, at: URO, ago: 150, exact: true, dx: "N40", anchor: "L3",
    picks: ["초진", "DA330", "EA720", "DA253", "ZU301"],
    rx: [{ drug: RX.tamsulosin, days: 30 }], pharmacy: P_NAEDANG,
  });

  // L4: 당뇨 정기 진료 두 달마다. 의원 연계일(2025-10-25)·약국 연계일(2025-12-01) 앞뒤에 걸쳐 있다
  [36, 96, 157, 216, 277, 331, 384, 446, 507, 566, 627, 688, 748, 809, 870, 930, 991, 1052, 1113].forEach((ago, i) => {
    b.add({
      who, at: NAEDANG, ago, dx: "E11.9", anchor: i === 0 ? "L4" : undefined,
      // 세 번에 한 번은 피·소변 검사를 더 한다. 그 가운데 가끔 급여 기준을 넘는 검사가 낀다
      picks: i % 3 === 1
        ? ["재진", "DA228", "DA261", "DA226", "DA220", "DA253", ...(i % 6 === 1 ? ["FA901"] : [])]
        : ["재진", "DA228", "DA261"],
      rx: [{ drug: RX.metformin, days: 60 }, { drug: RX.glimepiride, days: 60 }, { drug: RX.atorva, days: 60 }],
      pharmacy: P_NAEDANG,
    });
  });

  // L5: 건강검진 — 보상 제외. 미연계 병원
  b.add({ who, at: CHILGOK, ago: 300, dx: "Z00.0", picks: ["ZK101", "ZK110"], anchor: "L5" });
}

/**
 * 정만복 (1953년생, 3세대 선택형, 특약은 도수·MRI 만).
 * 도수치료를 자주 받는다. 비급여 주사는 특약이 없어 보상되지 않는다.
 */
function jung(b: Book, rng: Rng) {
  const who = personaId("u_jung");
  const MANUAL = ["ZR121", "ZR122", "ZR123"];

  // 기한이 지난 도수치료
  b.add({ who, at: OS, ago: 1120, dx: "M54.5", picks: ["초진", "GA420", "MM015", "MM070", "ZR122"], anchor: "J0" });

  // 도수치료 12회 — 처음 세 번은 이미 청구했다
  [300, 288, 276, 263, 251, 238, 226, 213, 200, 188, 175, 160].forEach((ago, i) => {
    b.add({
      who, at: OS, ago, dx: "M54.5", claimed: i < 3, anchor: `JM${i + 1}`,
      picks: [...(i === 0 ? ["초진", "GA420"] : ["재진"]), "MM015", "MM070", rng.pick(MANUAL)],
    });
  });

  // 비급여 주사 3회 — 주사 특약이 없어 보상 제외(rider_missing)
  [118, 104, 90].forEach((ago, i) => {
    b.add({ who, at: OS, ago, dx: "M17.9", picks: ["재진", "ZJ301"], anchor: `JI${i + 1}` });
  });

  // 어깨 체외충격파 3회 — 미연계 의원이지만 자체 앱이 있다
  [140, 133, 126].forEach((ago, i) => {
    b.add({
      who, at: REHAB, ago, dx: "M75.1", anchor: `JS${i + 1}`,
      picks: i === 0 ? ["초진", "GA440", "MM015", "ZR211"] : ["재진", "MM015", "ZR211"],
    });
  });

  // MRI — 특약 가입
  b.add({
    who, at: SEOGU, ago: 330, dx: "R42", anchor: "JR",
    picks: ["초진", "EB110", "ZM402"],
    rx: [{ drug: RX.betahistine, days: 14 }], pharmacy: P_UNIV,
  });

  // 영양주사 2회
  b.add({ who, at: BEOM, ago: 97, dx: "R53", picks: ["재진", "ZN102"], anchor: "JN1" });
  b.add({ who, at: BEOM, ago: 432, dx: "R53", picks: ["재진", "ZN103"], anchor: "JN2" });

  // 고혈압 정기 진료
  [28, 115, 205, 296, 387, 476, 566, 655, 747, 836, 927, 1016, 1108].forEach((ago) => {
    b.add({ who, at: BEOM, ago, dx: "I10", picks: ["재진"], rx: [{ drug: RX.amlo, days: 90 }], pharmacy: P_BEOM });
  });
}

/** 한옥분 (1957년생, 2022년 가입 4세대). 보상 제외 항목(미용·검진·접종)과 급여·비급여가 섞인 건이 고루 있다. */
function han(b: Book) {
  const who = personaId("u_han");
  const levo: RxSpec[] = [{ drug: RX.levothyroxine, days: 120 }];

  // 기한이 지난 건
  b.add({ who, at: OS, ago: 1205, dx: "M17.9", picks: ["초진", "GA410", "MM015", "MM070", "ZR121"], anchor: "H0" });
  b.add({ who, at: BEOM, ago: 1110, dx: "J00", picks: ["초진", "KK010"], rx: COLD_RX, pharmacy: P_BEOM });

  // 갑상선 외래 3회 — 첫 번째는 이미 청구했다
  b.add({ who, at: CITY, ago: 330, dx: "E03.9", claimed: true, anchor: "HT1", picks: ["초진", "DA320", "ZU302"], rx: levo, pharmacy: P_UNIV });
  b.add({ who, at: CITY, ago: 210, dx: "E03.9", anchor: "HT2", picks: ["재진", "DA320"], rx: levo, pharmacy: P_UNIV });
  b.add({ who, at: CITY, ago: 90, dx: "E03.9", anchor: "HT3", picks: ["재진", "DA320", "ZU302"], rx: levo, pharmacy: P_UNIV });

  // 미용 시술 2회 · 건강검진 · 독감 접종 — 모두 보상 제외
  b.add({ who, at: SKIN, ago: 200, dx: "Z41.1", picks: ["ZA900", "ZS201"], anchor: "HC1" });
  b.add({ who, at: SKIN, ago: 75, dx: "Z41.1", picks: ["ZS201", "ZS203"], anchor: "HC2" });
  b.add({ who, at: CITY, ago: 280, dx: "Z00.0", picks: ["ZK102", "ZK130"], anchor: "HK" });
  b.add({ who, at: BEOM, ago: 395, dx: "Z25.1", picks: ["ZV201"], anchor: "HV" });

  // 무릎 4회 (도수치료 포함)
  [185, 178, 171, 164].forEach((ago, i) => {
    b.add({
      who, at: OS, ago, dx: "M17.9", anchor: `HM${i + 1}`,
      picks: i === 0 ? ["초진", "GA410", "MM015", "MM070", "ZR122"] : ["재진", "MM015", "MM070", i === 2 ? "ZR122" : "ZR121"],
      ...(i === 0 ? { rx: NSAID_RX, pharmacy: P_BEOM } : {}),
    });
  });

  // 감기 2회
  b.add({ who, at: BEOM, ago: 130, dx: "J00", picks: ["재진", "KK010"], rx: COLD_RX, pharmacy: P_BEOM, anchor: "HJ1" });
  b.add({ who, at: BEOM, ago: 425, dx: "J00", picks: ["재진"], rx: COLD_RX, pharmacy: P_BEOM, anchor: "HJ2" });
}

/**
 * 박말순 (1941년생, 간편실손). 휴대전화가 어려워 손녀가 지정대리청구인이다.
 * 고액 입원(대퇴골 골절)과, 간편실손이 보장하지 않는 약국 조제가 핵심.
 */
function parkms(b: Book) {
  const who = personaId("u_parkms");

  // 대퇴골 골절 수술 입원 14박
  b.add({
    who, at: DGU, ago: 250, exact: true, nights: 14, dept: "정형외과", dx: "S72.00", anchor: "P1",
    picks: [
      ["입원료", 1, 14], ["AZ010", 3, 14], ["NA601", 1, 1, 1], ["LA210", 1, 1, 1], ["TA610", 1, 1, 1], ["FA910", 1, 1, 1], ["ZT611", 1, 1, 1],
      ["DA001", 4], ["DA220", 3], "DA340", "DA350", "EA541", ["GA430", 4], "HA472",
      ["KK052", 1, 10], ["KK160", 2, 5], ["AJ010", 1, 14], ["AJ020", 1, 14], ["MM302", 1, 10, 4],
      ["ZU304", 1, 1, 3], ["ZT620", 1, 1, 12], ["ZC001", 1, 1, 14],
    ],
  });
  // 재활 외래 3회
  [222, 208, 187].forEach((ago, i) => {
    b.add({
      who, at: DGU, ago, dept: "재활의학과", dx: "S72.00", anchor: `P2${"abc"[i]}`,
      picks: i === 1 ? ["재진", "MM302"] : ["재진", "MM302", "GA430"],
    });
  });

  // 치매 초기: 신경과 외래 분기마다 + 약국 (간편실손은 처방조제비를 보장하지 않는다)
  [45, 135, 226, 318, 409, 500, 590, 680, 772, 860, 952, 1043, 1135].forEach((ago, i, all) => {
    const first = i === all.length - 1;
    b.add({
      who, at: SEOGU, ago, dx: "F00.1", anchor: i === 0 ? "P3" : undefined,
      picks: first ? ["초진", "EB130", "EB140"] : i % 4 === 0 ? ["재진", "EB130"] : ["재진"],
      rx: [{ drug: RX.donepezil, days: 90 }], pharmacy: P_NAEDANG,
    });
  });

  // 고혈압 정기 진료
  [25, 116, 207, 298, 388, 478, 569, 660, 750, 841, 932, 1022].forEach((ago) => {
    b.add({ who, at: NAEDANG, ago, dx: "I10", picks: ["재진"], rx: [{ drug: RX.amlo, days: 90 }], pharmacy: P_NAEDANG });
  });
}

// ───────────────────────── 다른 환자 (병원 화면이 비어 보이지 않게) ─────────────────────────

/** 청구이음에 가입하지 않은 가상의 환자들 */
const OTHERS: (PatientId & { sex: "M" | "F" })[] = [
  { name: "권도윤", birth: "1985-04-02", sex: "M" }, { name: "서미경", birth: "1972-09-14", sex: "F" },
  { name: "배정희", birth: "1961-12-01", sex: "F" }, { name: "임태수", birth: "1950-06-23", sex: "M" },
  { name: "조말자", birth: "1939-02-11", sex: "F" }, { name: "문성호", birth: "1994-07-30", sex: "M" },
  { name: "신혜원", birth: "2001-03-08", sex: "F" }, { name: "장덕팔", birth: "1946-10-17", sex: "M" },
  { name: "안금순", birth: "1955-05-05", sex: "F" }, { name: "곽민준", birth: "1991-08-19", sex: "M" },
  { name: "표은지", birth: "1989-01-27", sex: "F" }, { name: "우상철", birth: "1968-11-11", sex: "M" },
  { name: "천옥자", birth: "1943-04-29", sex: "F" }, { name: "남궁석", birth: "1979-02-15", sex: "M" },
  { name: "황보람", birth: "1998-06-06", sex: "F" }, { name: "석진호", birth: "1958-12-24", sex: "M" },
];

/** 흔한 외래 한 가지. minAge·sex 는 그 병이 어울리는 환자를 고르기 위한 것 (스무 살 백내장 같은 어색한 기록을 피한다) */
interface Tpl { dx: string; picks: Pick_[]; rx?: RxSpec[]; minAge?: number; sex?: "M" | "F" }

/** 진료과별 흔한 외래 */
const TEMPLATES: Record<string, Tpl[]> = {
  내과: [
    { dx: "J00", picks: ["초진", "KK010"], rx: COLD_RX },
    { dx: "K29.7", picks: ["초진", "DA001"], rx: [{ drug: RX.rebamipide, days: 14 }] },
    { dx: "I10", picks: ["재진"], rx: [{ drug: RX.amlo, days: 30 }, { drug: RX.losartan, days: 30 }], minAge: 45 },
    { dx: "R53", picks: ["재진", "ZN101"], minAge: 30 },
    { dx: "E11.9", picks: ["재진", "DA228", "DA261"], minAge: 45 },
    { dx: "K29.7", picks: ["재진", "DA001", "DA220"] },
    { dx: "J00", picks: ["재진", "KK010"] },
  ],
  내분비내과: [
    { dx: "E03.9", picks: ["재진", "DA320"], rx: [{ drug: RX.levothyroxine, days: 60 }], minAge: 30 },
    { dx: "E03.9", picks: ["초진", "DA320", "ZU302"], minAge: 30 },
    { dx: "E03.9", picks: ["재진", "DA320", "DA226"], minAge: 30 },
  ],
  호흡기내과: [
    { dx: "J20.9", picks: ["초진", "GA210", "DA310"], rx: [{ drug: RX.erdosteine, days: 7 }, { drug: RX.apap, days: 7 }] },
    { dx: "J20.9", picks: ["재진", "EA610"] },
    { dx: "J20.9", picks: ["재진", "GA210", "MA310"] },
  ],
  신경과: [
    { dx: "G44.2", picks: ["초진", "EB110"], rx: [{ drug: RX.apap, days: 7 }, { drug: RX.eperisone, days: 7 }] },
    { dx: "R42", picks: ["재진", "EB120"] },
    { dx: "G44.2", picks: ["재진"] },
  ],
  정형외과: [
    { dx: "M54.5", picks: ["초진", "GA420", "MM015", "MM070"], rx: NSAID_RX },
    { dx: "M17.9", picks: ["재진", "MM015", "MM070", "ZR121"], minAge: 45 },
    { dx: "M17.9", picks: ["재진", "KK090", "KK091"], minAge: 45 },
    { dx: "M54.5", picks: ["재진", "MM015", "MM080", "ZU305"] },
  ],
  재활의학과: [
    { dx: "Z50.1", picks: ["재진", "MM015", "MM070", "MM301"] },
    { dx: "M75.1", picks: ["초진", "GA440", "MM015", "ZR211"], minAge: 35 },
    { dx: "M75.1", picks: ["재진", "MM010", "MM080"], minAge: 35 },
  ],
  안과: [
    { dx: "H10.9", picks: ["초진", "EC210"], rx: [{ drug: RX.eyeLevo, days: 7 }] },
    { dx: "H04.1", picks: ["재진", "EC210", "EC220"], rx: [{ drug: RX.eyeHyal, days: 30, n: 2 }] },
    { dx: "H25.9", picks: ["재진", "EC210", "EC230", "ZE401"], minAge: 60 },
    { dx: "H04.1", picks: ["초진", "EC210", "EC240"] },
    { dx: "H10.9", picks: ["재진", "EC210"] },
  ],
  치과: [
    { dx: "K05.3", picks: ["초진", "GU110", "UA210"], minAge: 30 },
    { dx: "K05.3", picks: ["재진", "LU010", "UA230"], minAge: 30 },
    { dx: "K02.1", picks: ["초진", "GU120", "ZD201"] },
  ],
  비뇨의학과: [
    { dx: "N30.0", picks: ["초진", "DA253"], rx: [{ drug: RX.levofloxacin, days: 3 }] },
    { dx: "N40", picks: ["재진", "DA330", "EA720"], minAge: 50, sex: "M" },
    { dx: "N30.0", picks: ["재진", "DA253"] },
  ],
  피부과: [
    { dx: "B35.1", picks: ["초진", "DC510"], rx: [{ drug: RX.terbinafine, days: 28 }, { drug: RX.mupirocin, days: 14 }] },
    { dx: "B07", picks: ["초진", "NS120"] },
    { dx: "Z41.1", picks: ["ZA900", "ZS202"] },
  ],
  건강검진: [
    { dx: "Z00.0", picks: ["ZK101"], minAge: 40 },
    { dx: "Z00.0", picks: ["ZK101", "ZK110"], minAge: 40 },
  ],
};

/** 약국마다 처방전이 오는 병원 */
const FEEDERS: Record<string, string[]> = {
  [P_UNIV]: [DGU, CITY, SEOGU],
  [P_NAEDANG]: [NAEDANG, URO],
  [P_BEOM]: [BEOM, OS, EYE],
};

function others(b: Book, rng: Rng) {
  const count = new Map<string, number>();
  const bump = (name: string) => count.set(name, (count.get(name) ?? 0) + 1);
  const tplsOf = (h: HospitalDef, withRx: boolean) =>
    h.depts.flatMap((dp) => (TEMPLATES[dp] ?? []).filter((t) => !!t.rx === withRx).map((t) => ({ ...t, dept: dp })));
  /** 그 병에 어울리는 사람 가운데 한 명 */
  const someone = (ago: number, t?: Tpl): PatientId => {
    const on = addDays(b.today, -ago);
    const { name, birth } = rng.pick(OTHERS.filter((p) => (!t?.sex || p.sex === t.sex) && ageOn(p.birth, on) >= (t?.minAge ?? 0)));
    return { name, birth };
  };

  // 약국: 처방전이 있는 외래와 짝지어 3~5건
  for (const [pharmacy, feeders] of Object.entries(FEEDERS)) {
    const n = rng.int(3, 5);
    for (let i = 0; i < n; i++) {
      const h = DEF_BY_NAME.get(feeders[i % feeders.length])!;
      const t = rng.pick(tplsOf(h, true));
      const ago = rng.int(3, 1000);
      b.add({
        who: someone(ago, t), at: h.name, ago, dept: t.dept, dx: t.dx, picks: t.picks,
        rx: t.rx, pharmacy, paidBy: rng.chance(0.8) ? "card" : "cash",
      });
      bump(h.name);
    }
  }

  for (const h of HOSPITAL_DEFS) {
    if (h.type === "pharmacy") continue;
    const target = rng.int(3, 6);
    // 병상이 있는 곳은 입원 환자도 한 명 둔다
    if (h.type !== "clinic") {
      const nights = rng.int(2, 4);
      const general = h.type === "general";
      const ago = rng.int(20, 900);
      b.add({
        who: someone(ago), at: h.name, ago, nights, dept: "내과", dx: "A09.9",
        paidBy: rng.chance(0.8) ? "card" : "cash",
        picks: [
          ["입원료", 1, nights], ["AZ010", 3, nights], ["KK052", 1, nights], ["AJ010", 1, nights], ["AJ020", 1, nights],
          ["DA001", 2], "DA220", "GA210",
          // 종합병원의 한 명은 1인실을 썼다 — 상급병실료 차액
          ...(general ? ([["ZB190", 1, Math.min(2, nights)], ["ZC003", 1, 1, nights]] as Pick_[]) : []),
        ],
      });
      bump(h.name);
    }
    while ((count.get(h.name) ?? 0) < target) {
      const t = rng.pick(tplsOf(h, false));
      const ago = rng.int(2, 1000);
      b.add({
        who: someone(ago, t), at: h.name, ago, dept: t.dept, dx: t.dx, picks: t.picks,
        paidBy: rng.chance(0.75) ? "card" : "cash",
      });
      bump(h.name);
    }
  }
}

// ───────────────────────── 생성 ─────────────────────────

/** 시드 문자열을 바꾸면 '다른 환자'와 도수치료 시간 같은 잔가지가 달라진다. 닻은 그대로다 */
const SEED = "claim-ieum-v3/hospital";

/** today(YYYY-MM-DD)를 기준으로 가상 병원과 진료 이력을 만든다. 같은 today 면 결과가 같다 */
export function synthesize(today: string): SynthResult {
  const rng = new Rng(SEED);
  const book = new Book(today);
  kim(book);
  lee(book);
  jung(book, rng.fork("jung"));
  han(book);
  parkms(book);
  others(book, rng.fork("others"));
  return { hospitals: HOSPITAL_DEFS.map(toHospital), ...book.finish() };
}
