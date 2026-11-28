/**
 * 고정 표본 — 병원 DB 없이 서류를 만들어 보는 데 쓴다 (렌더 테스트, OCR 테스트·평가).
 *
 * 모두 지어낸 기관·사람·금액이다. 상호에 '가상'·'모의'를 넣고, 사업자번호·전화번호·요양기관기호는
 * 실제로 쓰이지 않는 번호대(999-99-…, 053-000-…, 99…)로 만든다.
 * 날짜는 today() 를 따르지 않고 고정한다: 언제 돌려도 같은 서류가 나와야 OCR 정확도를 견줄 수 있고,
 * 옛 서식(2024-12-31 이전 발급)과 새 서식 표본이 늘 함께 있어야 하기 때문이다.
 * 수가·본인부담 계산은 서류 모양을 채우기 위한 단순화다(실제 계산은 hospital 모듈의 몫).
 */
import { addDays, daysBetween } from "../dates";
import { Rng } from "../prng";
import type {
  DocModel, DocType, FeeCategory, Hospital, HospitalType, ItemTag, RxDrug, Visit, VisitItem, VisitKind,
} from "../types";
import { makeDocModel } from "./model";

// ───────────────────────── 요양기관 ─────────────────────────

const HOSPITALS: Hospital[] = [
  h("99310011", "가상수성내과의원", "clinic", "내과", 11, "simple", "대구광역시 가상구 모의로 12, 2층"),
  h("99310029", "모의달구벌정형외과의원", "clinic", "정형외과", 29, "standard", "대구광역시 가상구 시연대로 245"),
  h("99210035", "가상한빛병원", "hospital", "정형외과", 35, "standard", "대구광역시 모의구 가상중앙로 88"),
  h("99110042", "모의중앙종합병원", "general", "안과", 42, "standard", "대구광역시 모의구 시연로 301"),
  h("99010058", "가상새별대학교병원", "tertiary", "신경과", 58, "standard", "대구광역시 가상구 대학병원로 1"),
  h("99810064", "모의햇살약국", "pharmacy", "약국", 64, "standard", "대구광역시 가상구 모의로 14, 1층"),
  h("99810071", "가상큰길약국", "pharmacy", "약국", 71, "standard", "대구광역시 모의구 가상중앙로 90"),
];

function h(
  id: string, name: string, type: HospitalType, dept: string, n: number, receiptForm: "standard" | "simple", address: string,
): Hospital {
  const ceo = ["오가상", "민모의", "서시연", "남가온", "도한별", "표슬기", "금나래"][n % 7];
  return {
    id, name, type, dept,
    bizNo: `999-99-${String(10000 + n * 137).slice(0, 5)}`,
    ceo,
    phone: `053-000-${String(1000 + n * 53).slice(0, 4)}`,
    address,
    emrVendor: "가상EMR",
    linkStatus: "linked",
    linkedSince: "2024-10-25",
    receiptForm,
    hasApp: 1,
    online: 1,
  };
}

/** 종별의 고정 표본 기관. 같은 종별이 여럿이면 nth 로 고른다 */
export function fixtureHospital(type: HospitalType, nth = 0): Hospital {
  const list = HOSPITALS.filter((x) => x.type === type);
  return { ...list[nth % list.length] };
}

// ───────────────────────── 수가 표본 ─────────────────────────

interface Fee {
  category: FeeCategory;
  code: string;
  name: string;
  price: number;
  /** covered 급여 일부본인부담 / full 급여 전액본인부담 / non 비급여 */
  pay: "covered" | "full" | "non";
  tag?: ItemTag;
}

const f = (category: FeeCategory, code: string, name: string, price: number, pay: Fee["pay"] = "covered", tag?: ItemTag): Fee =>
  ({ category, code, name, price, pay, tag });

const VISIT_FEE = {
  first: f("진찰료", "AA154", "초진 진찰료", 17610),
  again: f("진찰료", "AA254", "재진 진찰료", 12590),
};

/** 통원에서 뽑는 항목들. 영수증의 여러 행과 급여·전액본인·비급여가 고루 나오게 골랐다 */
const OUTPATIENT: Fee[] = [
  f("주사료", "KK010", "피하 또는 근육내 주사", 1480),
  f("주사료", "KK054", "관절강내 주사", 9860),
  f("주사료", "QZ961", "비타민 수액 주사", 50000, "non", "nutrition"),
  f("투약 및 조제료", "J1010", "외래환자 조제·복약지도료", 590),
  f("검사료", "D0002", "일반혈액검사(CBC)", 3960),
  f("검사료", "D2280", "당화혈색소(HbA1c) 검사", 6980),
  f("검사료", "E6541", "심전도 검사", 6450),
  f("검사료", "C5970", "알레르기 선별검사(전액본인부담)", 18500, "full"),
  f("영상진단료", "G2101", "흉부 단순촬영(1매)", 7090),
  f("영상진단료", "G4302", "슬관절 단순촬영(2매)", 9820),
  f("처치 및 수술료", "M0031", "단순처치", 3870),
  f("처치 및 수술료", "N0494", "관절천자", 13240),
  f("치료재료대", "M2071", "탄력붕대", 2400),
  f("재활 및 물리치료료", "MM042", "경피적 전기신경자극치료(TENS)", 4130),
  f("재활 및 물리치료료", "MM015", "표층열치료", 1060),
  f("재활 및 물리치료료", "MX122", "도수치료(30분)", 120000, "non", "manual"),
  f("재활 및 물리치료료", "SZ084", "체외충격파치료(근골격계)", 70000, "non", "manual"),
  f("CT 진단료", "HA451", "뇌 CT(조영제 미사용)", 82370),
  f("MRI 진단료", "HE101", "뇌 MRI(비급여)", 550000, "non", "mri"),
  f("MRI 진단료", "HE115", "슬관절 MRI(비급여)", 450000, "non", "mri"),
  f("초음파 진단료", "EB411", "갑상선 초음파", 32180),
  f("초음파 진단료", "EZ945", "전립선 초음파(비급여)", 90000, "non"),
  f("보철·교정료", "UZ001", "도재전장관(크라운)", 450000, "non", "dental_noncovered"),
  f("제증명수수료", "PZ001", "일반진단서 발급", 20000, "non", "certificate"),
  f("제증명수수료", "PZ014", "통원확인서 발급", 3000, "non", "certificate"),
  f("기타", "ZZ900", "무릎 보호대", 25000, "non"),
];

/** 입원에서 뽑는 항목들 (입원료·식대는 따로 넣는다) */
const INPATIENT: Fee[] = [
  f("투약 및 조제료", "J2000", "입원환자 조제·복약지도료", 1860),
  f("투약 및 조제료", "641901", "세파졸린나트륨 주사 1g", 1245),
  f("주사료", "KK052", "정맥내 점적주사(500mL 이상)", 3480),
  f("주사료", "KK020", "정맥내 일시주사", 2210),
  f("마취료", "L1211", "전신마취(기관내삽관)", 186540),
  f("마취료", "L0101", "점안 및 구후 마취", 21300),
  f("처치 및 수술료", "S5119", "수정체 초음파 유화술 및 인공수정체 삽입술", 958400),
  f("처치 및 수술료", "N2072", "인공관절 치환술(고관절)", 2854700),
  f("처치 및 수술료", "M0111", "수술 후 처치(복잡)", 9870),
  f("검사료", "D0002", "일반혈액검사(CBC)", 3960),
  f("검사료", "D1850", "간기능검사(AST·ALT)", 3540),
  f("검사료", "D2510", "전해질검사", 4280),
  f("검사료", "E6541", "심전도 검사", 6450),
  f("검사료", "D4902", "혈액배양검사", 15830),
  f("영상진단료", "G2101", "흉부 단순촬영(1매)", 7090),
  f("영상진단료", "G6101", "고관절 단순촬영(2매)", 11260),
  f("치료재료대", "B0211", "인공수정체(단초점)", 283000),
  f("치료재료대", "E2001", "인공고관절 세트", 1952000),
  f("치료재료대", "M2032", "수액세트", 890),
  f("재활 및 물리치료료", "MM105", "보행 재활치료", 9450),
  f("CT 진단료", "HA475", "흉부 CT(조영제 사용)", 148930),
  f("MRI 진단료", "HE135", "고관절 MRI(비급여)", 620000, "non", "mri"),
  f("초음파 진단료", "EB456", "하지 정맥 초음파", 61240),
  f("주사료", "QZ962", "영양 수액(비급여)", 65000, "non", "nutrition"),
  f("제증명수수료", "PZ002", "입·퇴원확인서 발급", 3000, "non", "certificate"),
  f("기타", "ZZ910", "환자복·보호자 침구", 12000, "non"),
];

const BED = {
  general: f("입원료", "AB200", "입원료(4인실)", 46830),
  upper: f("입원료", "AB902", "상급병실료 차액(2인실)", 120000, "non", "upper_room"),
};
const MEAL = f("식대", "AB300", "일반식", 4830);

const PHARMACY_FIXED: Fee[] = [
  f("조제기본료", "Z1000", "약국관리료·조제기본료", 1720),
  f("복약지도료", "Z2000", "복약지도료", 1150),
  f("조제료", "Z4107", "내복약 조제료", 4580),
  f("관리료", "Z5000", "의약품관리료", 610),
];

/** 처방 의약품 표본 — 성분명으로 지은 가상 품목 (약가는 1정 값) */
const DRUGS: { name: string; code: string; price: number; dose: string; perDay: number; usage: string }[] = [
  { name: "암로디핀베실산염정 5mg", code: "644700", price: 362, dose: "1정", perDay: 1, usage: "아침 식후 30분" },
  { name: "메트포르민염산염서방정 500mg", code: "645102", price: 104, dose: "1정", perDay: 2, usage: "아침·저녁 식후" },
  { name: "아토르바스타틴칼슘정 10mg", code: "643505", price: 663, dose: "1정", perDay: 1, usage: "저녁 식후 30분" },
  { name: "아세트아미노펜정 500mg", code: "641601", price: 51, dose: "2정", perDay: 3, usage: "식후 30분" },
  { name: "록소프로펜나트륨정 60mg", code: "642203", price: 139, dose: "1정", perDay: 3, usage: "식후 30분" },
  { name: "레바미피드정 100mg", code: "642904", price: 103, dose: "1정", perDay: 3, usage: "식후 30분" },
  { name: "세티리진염산염정 10mg", code: "646305", price: 229, dose: "1정", perDay: 1, usage: "취침 전" },
  { name: "도네페질염산염정 5mg", code: "647208", price: 1180, dose: "1정", perDay: 1, usage: "취침 전" },
  { name: "탐스로신염산염서방캡슐 0.2mg", code: "648001", price: 577, dose: "1캡슐", perDay: 1, usage: "아침 식후 30분" },
  { name: "레보티록신나트륨정 0.05mg", code: "649106", price: 28, dose: "1정", perDay: 1, usage: "아침 식전 30분" },
];

const PATIENTS: [string, string][] = [
  ["김영자", "1948-03-12"], ["이순돌", "1944-09-02"], ["정만복", "1953-07-19"], ["한옥분", "1957-01-25"],
  ["박말순", "1941-11-08"], ["최복례", "1950-05-30"], ["윤태식", "1946-12-03"], ["장금순", "1955-08-21"],
];

const DIAGNOSES: [string, string, string][] = [
  ["I10", "본태성(원발성) 고혈압", "내과"],
  ["E11.9", "합병증을 동반하지 않은 2형 당뇨병", "내과"],
  ["M17.0", "양쪽 원발성 무릎관절증", "정형외과"],
  ["H25.1", "노년성 핵백내장", "안과"],
  ["J18.9", "상세불명의 폐렴", "호흡기내과"],
  ["S72.00", "대퇴골 경부의 골절, 폐쇄성", "정형외과"],
  ["R42", "어지럼증 및 어지럼", "신경과"],
  ["N40", "전립선증식증", "비뇨의학과"],
  ["M54.5", "요통", "정형외과"],
  ["J00", "급성 비인두염(감기)", "내과"],
];

/** 건강보험 본인부담률 (단순화, SPEC 5절): 외래 의원 30%·병원 40%·종합병원 50%·상급종합 60%, 입원 20%, 약국 30% */
function copayRate(type: HospitalType, kind: VisitKind): number {
  if (kind === "inpatient") return 0.2;
  return { clinic: 0.3, hospital: 0.4, general: 0.5, tertiary: 0.6, pharmacy: 0.3 }[type];
}

// ───────────────────────── 진료 한 건 만들기 ─────────────────────────

export interface FixtureOpts {
  /** 같은 seed 는 같은 서류. 기본 1 */
  seed?: number;
  /** receipt·detail·card_slip 에서 외래/입원을 고른다. 다른 서류는 종류에 맞춰 정해진다 */
  kind?: "outpatient" | "inpatient";
  /** 영수증 서식 판 — 진료일을 2024-12-31 앞뒤로 잡아 맞춘다. 기본 "2024" */
  formVersion?: "2020" | "2024";
  hospitalType?: HospitalType;
  /** 세부 항목 수(대략). 기본은 외래 5, 입원 14 */
  items?: number;
  /** 입원 일수. 기본 5 */
  stayDays?: number;
  /** 입원에서 상급병실료 차액(비급여)을 넣을지. 기본은 seed 가 정한다 */
  upperRoom?: boolean;
  /** 65세 이상 의원 외래 정액(1,500원) 표본으로 만든다 */
  seniorFlat?: boolean;
  font?: "gothic" | "myeongjo";
  stamp?: boolean;
  dense?: boolean;
}

export interface FixtureVisit { hospital: Hospital; visit: Visit; items: VisitItem[]; drugs: RxDrug[] }

const pad = (n: number, len: number) => String(n).padStart(len, "0");

/** 서류 종류에 맞는 가상 진료 한 건 */
export function fixtureVisit(kind: VisitKind, o: FixtureOpts = {}): FixtureVisit {
  const seed = o.seed ?? 1;
  const rng = new Rng(`docs-fixture:${kind}:${seed}`);
  const type: HospitalType = kind === "pharmacy" ? "pharmacy"
    : o.hospitalType && o.hospitalType !== "pharmacy" ? o.hospitalType
    : kind === "inpatient" ? (["hospital", "general", "tertiary"] as const)[seed % 3]
    : (["clinic", "hospital", "general", "tertiary"] as const)[seed % 4];
  if (kind === "inpatient" && type === "clinic") throw new Error("표본에는 의원 입원이 없습니다");
  const hospital = fixtureHospital(type, seed);
  const [patientName, patientBirth] = PATIENTS[seed % PATIENTS.length];
  const [kcd, diagnosis, dxDept] = DIAGNOSES[(seed * 3) % DIAGNOSES.length];

  // 옛 서식은 2024-12-31 이전, 새 서식은 그 뒤 진료
  const base = o.formVersion === "2020" ? "2024-03-04" : "2025-09-01";
  const stay = kind === "inpatient" ? Math.max(1, o.stayDays ?? 5) : 1;
  const endDate = addDays(base, rng.int(0, 240) + stay - 1);
  const date = addDays(endDate, -(stay - 1));
  const id = `fx-${kind[0]}${seed}-${date.replace(/-/g, "")}`;
  const rate = copayRate(type, kind);

  const items: VisitItem[] = [];
  const add = (fee: Fee, on: string, qty = 1, days = 1) => {
    const total = fee.price * qty * days;
    // 급여 일부본인부담은 10원 단위로 나눈다
    const self = fee.pay === "covered" ? Math.floor((total * rate) / 10) * 10 : 0;
    items.push({
      visitId: id, seq: items.length + 1, date: on, category: fee.category, code: fee.code, name: fee.name,
      unitPrice: fee.price, qty, days, total,
      coveredSelf: self,
      coveredInsurer: fee.pay === "covered" ? total - self : 0,
      fullSelf: fee.pay === "full" ? total : 0,
      noncovered: fee.pay === "non" ? total : 0,
      tag: fee.tag ?? null,
    });
  };
  const shuffled = <T,>(list: readonly T[]): T[] => {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) { const j = rng.int(0, i); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };

  const drugs: RxDrug[] = [];
  let rxNo: string | null = null;
  const rxDays = [3, 5, 7, 14, 30, 60, 90][seed % 7];
  const rxCount = 1 + (seed % 4);
  const rxPicked = shuffled(DRUGS).slice(0, rxCount);
  const makeDrugs = () => rxPicked.forEach((d, i) =>
    drugs.push({ visitId: id, seq: i + 1, name: d.name, dose: d.dose, perDay: d.perDay, days: rxDays, usage: d.usage }));

  if (kind === "pharmacy") {
    rxNo = `${date.replace(/-/g, "")}-${pad(rng.int(1, 899), 5)}`;
    makeDrugs();
    for (const d of rxPicked) add(f("약품비", d.code, d.name, d.price * Number.parseInt(d.dose, 10)), date, d.perDay, rxDays);
    for (const fee of PHARMACY_FIXED) add(fee, date);
    if (seed % 3 === 0) add(f("약품비", "A0999", "인공눈물 점안액(비급여)", 6000, "non"), date);
  } else if (kind === "outpatient") {
    const n = Math.max(1, o.items ?? 5);
    add(o.seniorFlat || seed % 2 === 0 ? VISIT_FEE.again : VISIT_FEE.first, date);
    if (o.seniorFlat) {
      add(OUTPATIENT[0], date);
    } else {
      for (const fee of shuffled(OUTPATIENT).slice(0, n - 1)) {
        add(fee, date, fee.tag === "manual" || fee.category === "재활 및 물리치료료" ? rng.int(1, 2) : 1);
      }
    }
    if (seed % 5 !== 0) { rxNo = `${date.replace(/-/g, "")}-${pad(rng.int(1, 899), 5)}`; makeDrugs(); }
  } else {
    const n = Math.max(3, o.items ?? 14);
    add(BED.general, date, 1, stay);
    if (o.upperRoom ?? seed % 2 === 0) add(BED.upper, date, 1, Math.max(1, stay - 1));
    add(MEAL, date, 3, stay);
    // 입원 기간에 고루 퍼진 처치·검사. 항목 수가 표본보다 많으면 같은 검사·주사가 다른 날 되풀이된다
    const pool = shuffled(INPATIENT);
    // 되풀이되는 것은 날마다 하는 값싼 급여 항목뿐이다 (수술·재료·증명서가 두 번 나오면 어색하다)
    const daily = pool.filter((fee) => fee.pay === "covered" && fee.price < 20000);
    Array.from({ length: Math.max(0, n - items.length) }, (_, i) => (i < pool.length ? pool[i] : daily[i % daily.length])).forEach((fee, i) => {
      const on = addDays(date, i % stay);
      const daily = fee.category === "주사료" || fee.category === "투약 및 조제료";
      add(fee, on, daily ? rng.int(1, 3) : 1, daily ? Math.min(stay, rng.int(1, 4)) : 1);
    });
    items.sort((a, b) => (a.date === b.date ? a.seq - b.seq : a.date < b.date ? -1 : 1));
    items.forEach((it, i) => { it.seq = i + 1; });
  }

  if (o.seniorFlat && kind === "outpatient") {
    // 노인외래정액제: 65세 이상 의원 외래, 총진료비 15,000원 이하면 본인부담 1,500원 (SPEC 5절)
    const total = items.reduce((s, i) => s + i.total, 0);
    if (total > 15000) throw new Error("정액 표본의 총진료비가 15,000원을 넘습니다");
    let left = 1500;
    items.forEach((it, i) => {
      const self = i === items.length - 1 ? left : Math.round((1500 * it.total) / total / 100) * 100;
      left -= self;
      it.coveredSelf = self;
      it.coveredInsurer = it.total - self;
    });
  }

  const sum = (k: "coveredSelf" | "coveredInsurer" | "fullSelf" | "noncovered") => items.reduce((s, i) => s + i[k], 0);
  const visit: Visit = {
    id,
    hospitalId: hospital.id,
    receiptNo: `${date.slice(0, 4)}${date.slice(5, 7)}-${pad(rng.int(1, 99999), 5)}`,
    chartNo: pad(rng.int(1, 99999999), 8),
    patientName, patientBirth,
    date, endDate,
    kind,
    dept: kind === "pharmacy" ? "약국" : type === "clinic" ? hospital.dept : dxDept,
    doctor: ["강모의", "문가상", "배시연", "신가람", "유다온"][seed % 5],
    kcd, diagnosis,
    coveredSelf: sum("coveredSelf"), coveredInsurer: sum("coveredInsurer"), fullSelf: sum("fullSelf"), noncovered: sum("noncovered"),
    paidBy: seed % 3 === 1 ? "cash" : "card",
    rxNo,
  };
  if (daysBetween(date, endDate) !== stay - 1) throw new Error("표본 진료기간 계산 오류");
  return { hospital, visit, items, drugs };
}

const KIND_OF: Record<DocType, VisitKind | null> = {
  receipt: null, detail: null, card_slip: null,
  simple_receipt: "outpatient", prescription: "outpatient", visit_cert: "outpatient",
  pharmacy_receipt: "pharmacy", admission_cert: "inpatient",
};

/**
 * 표본 서류 한 장. truth 는 makeDocModel 이 채운다.
 * 겉모습(style)은 병원마다 정해지지만, 조합을 고르게 만들 수 있게 opts 로 덮어쓸 수 있다.
 */
export function fixtureDoc(docType: DocType, o: FixtureOpts = {}): DocModel {
  const kind = KIND_OF[docType] ?? o.kind ?? "outpatient";
  const opts: FixtureOpts = { ...o };
  if (docType === "simple_receipt") opts.hospitalType = "clinic";
  if (docType === "prescription" && (opts.seed ?? 1) % 5 === 0) opts.seed = (opts.seed ?? 1) + 1; // 처방이 없는 표본은 건너뛴다
  const fx = fixtureVisit(kind, opts);
  if (docType === "card_slip") fx.visit.paidBy = "card";
  const model = makeDocModel(docType, fx.hospital, fx.visit, fx.items, fx.drugs);
  return {
    ...model,
    style: {
      font: o.font ?? model.style.font,
      stamp: o.stamp ?? model.style.stamp,
      dense: o.dense ?? model.style.dense,
    },
  };
}

/**
 * 서류 종류 × 서식 판 × 외래/입원 × 글꼴을 고르게 섞은 표본 묶음 (27장).
 * 금액은 천 원대(약국·정액)부터 천만 원대(수술 입원)까지, 세부 항목은 2줄부터 40줄까지 나온다.
 */
export function fixtureSet(): DocModel[] {
  const G = "gothic" as const, M = "myeongjo" as const;
  const specs: [DocType, FixtureOpts][] = [
    // 진료비 계산서·영수증: 2판 × 외래/입원 × 2글꼴
    ["receipt", { seed: 1, kind: "outpatient", formVersion: "2024", font: G, stamp: true, dense: false, hospitalType: "hospital", items: 5 }],
    ["receipt", { seed: 2, kind: "outpatient", formVersion: "2024", font: M, stamp: false, dense: false, hospitalType: "general", items: 8 }],
    ["receipt", { seed: 3, kind: "outpatient", formVersion: "2020", font: G, stamp: false, dense: true, hospitalType: "tertiary", items: 6 }],
    ["receipt", { seed: 4, kind: "outpatient", formVersion: "2020", font: M, stamp: true, dense: false, hospitalType: "clinic", items: 3 }],
    ["receipt", { seed: 5, kind: "inpatient", formVersion: "2024", font: G, stamp: true, dense: false, hospitalType: "general", items: 16, stayDays: 4 }],
    ["receipt", { seed: 6, kind: "inpatient", formVersion: "2024", font: M, stamp: true, dense: true, hospitalType: "tertiary", items: 24, stayDays: 12 }],
    ["receipt", { seed: 7, kind: "inpatient", formVersion: "2020", font: G, stamp: false, dense: false, hospitalType: "hospital", items: 12, stayDays: 7 }],
    ["receipt", { seed: 8, kind: "inpatient", formVersion: "2020", font: M, stamp: true, dense: false, hospitalType: "general", items: 20, stayDays: 30 }],
    // 간이 외래 영수증 (의원)
    ["simple_receipt", { seed: 9, font: G, stamp: true, dense: false, items: 3 }],
    ["simple_receipt", { seed: 10, font: M, stamp: false, dense: false, items: 5 }],
    ["simple_receipt", { seed: 11, font: G, stamp: false, dense: true, seniorFlat: true }],
    // 약제비 영수증
    ["pharmacy_receipt", { seed: 12, font: G, stamp: true, dense: false }],
    ["pharmacy_receipt", { seed: 13, font: M, stamp: true, dense: false }],
    ["pharmacy_receipt", { seed: 14, font: G, stamp: false, dense: true }],
    // 세부산정내역: 짧은 외래부터 40줄 입원까지
    ["detail", { seed: 15, kind: "outpatient", font: G, stamp: true, dense: false, hospitalType: "clinic", items: 2 }],
    ["detail", { seed: 16, kind: "outpatient", font: M, stamp: false, dense: false, hospitalType: "general", items: 9 }],
    ["detail", { seed: 17, kind: "inpatient", font: G, stamp: true, dense: true, hospitalType: "tertiary", items: 40, stayDays: 28, upperRoom: true }],
    ["detail", { seed: 18, kind: "inpatient", font: M, stamp: true, dense: false, hospitalType: "hospital", items: 26, stayDays: 5 }],
    // 처방전
    ["prescription", { seed: 19, font: G, stamp: true, dense: false, hospitalType: "clinic" }],
    ["prescription", { seed: 21, font: M, stamp: false, dense: false, hospitalType: "general" }],
    ["prescription", { seed: 22, font: G, stamp: false, dense: true, hospitalType: "tertiary" }],
    // 추가 서류 (실손24 로 전송되지 않는 것)
    ["admission_cert", { seed: 23, font: G, stamp: true, dense: false, stayDays: 6 }],
    ["admission_cert", { seed: 24, font: M, stamp: true, dense: false, stayDays: 15 }],
    ["visit_cert", { seed: 25, font: G, stamp: true, dense: false, hospitalType: "clinic" }],
    ["visit_cert", { seed: 26, font: M, stamp: false, dense: false, hospitalType: "hospital" }],
    // 청구에 쓸 수 없는 서류
    ["card_slip", { seed: 27, kind: "outpatient", font: G, stamp: false, dense: false }],
    ["card_slip", { seed: 28, kind: "inpatient", font: G, stamp: false, dense: true, stayDays: 3 }],
  ];
  return specs.map(([docType, o]) => fixtureDoc(docType, o));
}
