/**
 * 미청구 탐지 평가의 보류(holdout) 데이터 — 평가용 무작위 인물 생성기.
 *
 * 왜 따로 두나: 가상 병원 이력 생성기(src/lib/hospital/synth.ts)의 다섯 인물은 손으로 적은 '이야기 닻'이라,
 * 시드나 기준일을 바꿔도 평가 대상 진료가 거의 그대로다(6차 계획 비판 검토 1절). 그 다섯 인물로 규칙을 맞추고
 * 같은 다섯 인물로 재면 보류가 아니다. 그래서 여기서는 인물·계약 세대·특약·진료과·항목(보상 제외 포함)·금액·결제 수단·
 * 날짜를 모두 시드 고정 난수로 뽑는다.
 *
 * - 이 파일은 앱 코드(src/**)를 하나도 import 하지 않는다. 난수기도 따로 둔다 — 앱의 prng·카탈로그가 바뀌어도
 *   '무엇을 뽑았는가'(spec)는 그대로다. spec 을 실제 진료 기록(금액)으로 바꾸는 일은 build.ts 가 앱의 수가·본인부담 계산으로 한다.
 * - spec 의 sha256 은 SEAL.json 에 봉인한다. scripts/eval-gaps.mts 가 돌 때마다 대조하고, 다르면 결과를 '보류'로 적지 않는다.
 * - 병원은 앱에 등록된 가상 병원 열두 곳(약국 셋은 처방전을 들고 가는 곳)을 그대로 쓴다. 병원 등록부는 환경이고,
 *   규칙을 병원 이름에 맞추면 이 묶음에서 드러나게 하려는 것이다.
 * - 모두 지어낸 사람·진료다. 이름은 성 + 두 글자를 뽑아 만들고, 시연 인물·'다른 환자' 이름과 겹치면 다시 뽑는다.
 *
 * ⚠ 규칙(찾기·어림·순서·신호)을 고치는 담당은 이 묶음의 결과를 보며 고치지 않는다. 판마다 마지막에 한 번만 잰다.
 */

/** 앱의 PlanKey 와 같은 값 (import 하지 않으려고 따로 적는다 — build.ts 가 타입으로 맞춘다) */
export type HoldoutPlan = "gen2a" | "gen2b" | "gen2c" | "gen3" | "gen4" | "senior" | "simple";

export interface HoldoutPerson {
  id: string;
  name: string;
  birth: string;
  sex: "F" | "M";
  plan: HoldoutPlan;
  variant: "standard" | "select" | null;
  riders: { manual: boolean; injection: boolean; mri: boolean };
  startDate: string;
}

/** [카탈로그 코드 또는 '초진'·'재진'·'입원료', 횟수, 일수, 입원일로부터 며칠째] */
export type HoldoutPick = [code: string, qty: number, days: number, dayOffset: number];

export interface HoldoutRx { drug: string; days: number; n: number }

export interface HoldoutEncounter {
  /** HoldoutPerson.id */
  who: string;
  /** 병원 이름 (앱의 가상 병원 등록부) */
  at: string;
  dept: string;
  /** 기준일로부터 며칠 전 (입원은 입원일) */
  ago: number;
  /** 0 이면 통원, 1 이상이면 입원 박 수 */
  nights: number;
  dx: string;
  picks: HoldoutPick[];
  rx: HoldoutRx[];
  /** 처방전을 들고 간 약국 이름 (rx 가 없으면 null) */
  pharmacy: string | null;
  paidBy: "card" | "cash";
  /** 예전에 이미 청구한 진료로 심는다 (신용정보원 이력에 들어간다) */
  claimed: boolean;
}

export interface HoldoutSpec {
  name: string;
  seed: string;
  /** 이 묶음의 기준일 (평가할 때 DEMO_TODAY 로 쓴다) */
  today: string;
  persons: HoldoutPerson[];
  encounters: HoldoutEncounter[];
}

// ───────────────────────── 난수 (앱의 prng 와 같은 방식이지만 따로 둔다) ─────────────────────────

function fnv(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

class R {
  private s: number;
  constructor(seed: string) { this.s = fnv(seed); }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(min: number, max: number): number { return min + Math.floor(this.next() * (max - min + 1)); }
  chance(p: number): boolean { return this.next() < p; }
  pick<T>(xs: readonly T[]): T { return xs[Math.floor(this.next() * xs.length)]; }
  weighted<T>(xs: readonly [T, number][]): T {
    const total = xs.reduce((s, [, w]) => s + w, 0);
    let r = this.next() * total;
    for (const [x, w] of xs) { r -= w; if (r < 0) return x; }
    return xs[xs.length - 1][0];
  }
  /** 서로 다른 k 개 */
  some<T>(xs: readonly T[], k: number): T[] {
    const pool = [...xs];
    const out: T[] = [];
    while (out.length < k && pool.length) out.push(pool.splice(Math.floor(this.next() * pool.length), 1)[0]);
    return out;
  }
}

// ───────────────────────── 병원 · 진료과 · 항목 묶음 ─────────────────────────

type HType = "tertiary" | "general" | "hospital" | "clinic";
/** 앱의 가상 병원 등록부(src/lib/hospital/synth.ts H_ROWS)에서 이름·종별·진료과만 옮긴 것. build.ts 가 등록부와 대조한다 */
export const HOLDOUT_HOSPITALS: { name: string; type: HType; depts: string[]; weight: number }[] = [
  { name: "달구벌대학교병원", type: "tertiary", depts: ["안과", "정형외과", "재활의학과", "내과"], weight: 0.5 },
  { name: "대구시민종합병원", type: "general", depts: ["호흡기내과", "내분비내과", "내과", "건강검진"], weight: 0.7 },
  { name: "서구중앙병원", type: "hospital", depts: ["신경과", "내과"], weight: 0.7 },
  { name: "칠곡효사랑병원", type: "hospital", depts: ["내과", "건강검진"], weight: 0.6 },
  { name: "수성튼튼정형외과의원", type: "clinic", depts: ["정형외과"], weight: 1 },
  { name: "범어든든내과의원", type: "clinic", depts: ["내과"], weight: 1 },
  { name: "내당내과의원", type: "clinic", depts: ["내과"], weight: 1 },
  { name: "미소가득치과의원", type: "clinic", depts: ["치과"], weight: 0.7 },
  { name: "수성맑은빛안과의원", type: "clinic", depts: ["안과"], weight: 0.8 },
  { name: "평리비뇨의학과의원", type: "clinic", depts: ["비뇨의학과"], weight: 0.6 },
  { name: "달서바른재활의학과의원", type: "clinic", depts: ["재활의학과"], weight: 0.8 },
  { name: "동성로맑은피부과의원", type: "clinic", depts: ["피부과"], weight: 0.7 },
];
export const HOLDOUT_PHARMACIES = ["대학로새봄약국", "내당약국", "범어한마음약국"];

const BEDS: HType[] = ["hospital", "general", "tertiary"];
/** 입원 병동이 있는 과 (카탈로그의 WARD 와 같다) */
const WARD = ["내과", "호흡기내과", "신경과", "정형외과", "안과"];
/** 진찰료를 받는 과 */
const EXAM = ["내과", "내분비내과", "호흡기내과", "신경과", "정형외과", "재활의학과", "안과", "비뇨의학과", "피부과", "치과"];

/** 진료과별 외래 항목 묶음. b: 병상이 있는 기관에서만 쓰는 항목 */
interface Pool { covered: string[]; coveredBeds?: string[]; noncovered?: string[]; noncoveredBeds?: string[]; dx: string[]; drugs?: string[] }
const POOL: Record<string, Pool> = {
  내과: {
    covered: ["DA001", "DA220", "DA226", "DA228", "DA261", "DA253", "DA310", "KK010", "KK052", "MA050", "MA310", "EA541", "GA210", "DA320", "FA901"],
    coveredBeds: ["HA451"],
    noncovered: ["ZU303", "ZE501"],
    dx: ["I10", "E11.9", "J00", "K29.7", "A09.9"],
    drugs: ["640100010", "640100020", "640100030", "640200010", "640200020", "640200030", "640600010", "640600020", "640600030", "640700020"],
  },
  내분비내과: { covered: ["DA320", "DA226", "DA228", "DA261", "DA001", "DA220", "FA901"], noncovered: ["ZU302"], dx: ["E03.9"], drugs: ["640500010"] },
  호흡기내과: {
    covered: ["GA210", "DA310", "DA001", "DA220", "EA610", "MA310", "DB410", "KK010", "KK052", "DA253"],
    coveredBeds: ["HA451"], noncovered: ["ZE501"], dx: ["J20.9", "J18.9"], drugs: ["640600040", "640600010", "640600050"],
  },
  신경과: { covered: ["EB110", "EB120", "EB130", "EB140", "GA210", "DA001", "EA541", "KK052"], noncoveredBeds: ["ZM401", "ZM402", "ZM410"], dx: ["R42", "F00.1", "G44.2"], drugs: ["640400010", "640400020", "640700030", "640600010"] },
  정형외과: {
    covered: ["GA410", "GA420", "GA430", "GA440", "MM010", "MM015", "MM070", "MM080", "MM301", "MM302", "KK090", "KK091", "KK010", "DA001", "DA310", "MA050"],
    coveredBeds: ["HA472"], noncovered: ["ZU305", "ZT630", "ZT620"], noncoveredBeds: ["ZM410"],
    dx: ["M17.9", "M54.5"], drugs: ["640700010", "640700020", "640700030"],
  },
  재활의학과: {
    covered: ["MM010", "MM015", "MM070", "MM080", "MM301", "MM302", "GA410", "GA420", "GA440", "KK090", "KK091"],
    noncovered: ["ZU305", "ZT620", "ZT630"], dx: ["M75.1", "Z50.1"], drugs: ["640700010", "640700020", "640700030"],
  },
  안과: { covered: ["EC210", "EC220", "EC230", "EC240", "EC250", "MA050"], noncovered: ["ZE401", "ZE402", "ZU306"], dx: ["H25.9", "H04.1", "H10.9"], drugs: ["640900010", "640900020", "640900030"] },
  치과: { covered: ["GU110", "GU120", "UA210", "UA220", "UA230", "LU010"], dx: ["K05.3", "K02.1"], drugs: ["640800010", "640800020"] },
  비뇨의학과: { covered: ["DA253", "DA330", "EA720", "DA001", "KK010"], noncovered: ["ZU301"], dx: ["N30.0", "N40"], drugs: ["640300010", "640600050"] },
  피부과: { covered: ["DC510", "NS120", "MA050"], dx: ["B35.1", "B07"], drugs: ["641000010", "641000020"] },
  건강검진: { covered: [], dx: ["Z00.0"] },
};
/** 3대 비급여(특약 항목) */
const MANUAL = ["ZR121", "ZR122", "ZR123", "ZR211", "ZP301"];
const INJECTION = ["ZJ301", "ZJ302"];
/** 보상하지 않는 항목 */
const NUTRITION = ["ZN101", "ZN102", "ZN103"];
const VACCINE = ["ZV201", "ZV202"];
const COSMETIC = ["ZS201", "ZS202", "ZS203", "ZS204"];
const CHECKUP = ["ZK101", "ZK102", "ZK110", "ZK120", "ZK130"];
const DENTAL_NON = ["ZD101", "ZD201", "ZD202"];
/** 통원확인서·진단서·진료확인서 발급 (제증명 — 보상 제외) */
const CERT_OUT = ["ZC002", "ZC001", "ZC004"];
/** 약은 통째로 주는 것 (점안액·연고) — 개수만 */
const PACK_DRUGS = new Set(["640900010", "640900020", "640900030", "641000010"]);

// ───────────────────────── 이름 ─────────────────────────

const SURNAMES = ["김", "이", "박", "최", "정", "강", "조", "윤", "장", "임", "한", "오", "서", "신", "권", "황", "안", "송", "류", "전",
  "홍", "고", "문", "양", "손", "배", "백", "허", "남", "심", "노", "하", "곽", "성", "차", "주", "우", "구", "민", "진"];
const GIVEN_F = ["순", "자", "옥", "분", "덕", "말", "영", "희", "정", "숙", "금", "례", "선", "애", "화", "임", "향", "련", "녀", "춘"];
const GIVEN_M = ["철", "수", "길", "동", "석", "춘", "봉", "섭", "갑", "남", "호", "식", "태", "칠", "팔", "만", "복", "용", "근", "기"];
/** 시연 인물·'다른 환자'·가족 이름 — 겹치지 않게 한다 */
const TAKEN_NAMES = new Set([
  "김영자", "이순돌", "정만복", "한옥분", "박말순", "박지훈", "최은서", "윤서연",
  "권도윤", "서미경", "배정희", "임태수", "조말자", "문성호", "신혜원", "장덕팔", "안금순", "곽민준", "표은지", "우상철", "천옥자", "남궁석", "황보람", "석진호",
]);

// ───────────────────────── 날짜 ─────────────────────────

const iso = (d: Date) => d.toISOString().slice(0, 10);
const shift = (date: string, days: number) => iso(new Date(Date.parse(date + "T00:00:00Z") + days * 86400000));

/** 판별 가입 기간 (모의 — 판이 팔리던 때에 맞춘 대략값) */
const PLAN_ERA: Record<HoldoutPlan, [string, string]> = {
  gen2a: ["2009-10-01", "2013-03-31"], gen2b: ["2013-04-01", "2015-08-31"], gen2c: ["2015-09-01", "2017-03-31"],
  gen3: ["2017-04-01", "2021-06-30"], gen4: ["2021-07-01", "2023-06-30"], senior: ["2014-08-01", "2021-12-31"], simple: ["2018-04-01", "2023-06-30"],
};

function dateBetween(r: R, from: string, to: string): string {
  const a = Date.parse(from + "T00:00:00Z"), b = Date.parse(to + "T00:00:00Z");
  return iso(new Date(a + Math.floor(r.next() * ((b - a) / 86400000 + 1)) * 86400000));
}

// ───────────────────────── 생성 ─────────────────────────

export interface HoldoutOptions {
  name: string;
  seed: string;
  today: string;
  persons: number;
  /** 인물 id 앞붙이 (예: "e_a") */
  idPrefix: string;
}

const ALL_PLANS: HoldoutPlan[] = ["gen2a", "gen2b", "gen2c", "gen3", "gen4", "senior", "simple"];

function makePerson(r: R, id: string, used: Set<string>, plan: HoldoutPlan): HoldoutPerson {
  const sex: "F" | "M" = r.chance(0.55) ? "F" : "M";
  let name = "";
  do {
    const g = sex === "F" ? GIVEN_F : GIVEN_M;
    name = r.pick(SURNAMES) + r.pick(g) + r.pick(g);
  } while (TAKEN_NAMES.has(name) || used.has(name) || name[1] === name[2]);
  used.add(name);
  const birth = `${r.int(1936, 1962)}-${String(r.int(1, 12)).padStart(2, "0")}-${String(r.int(1, 28)).padStart(2, "0")}`;
  const variant = plan === "gen2b" || plan === "gen3" ? (r.chance(0.5) ? "standard" : "select") : null;
  const riderPlan = plan === "gen3" || plan === "gen4";
  const riders = { manual: riderPlan && r.chance(0.6), injection: riderPlan && r.chance(0.4), mri: riderPlan && r.chance(0.6) };
  const [from, to] = PLAN_ERA[plan];
  return { id, name, birth, sex, plan, variant, riders, startDate: dateBetween(r, from, to) };
}

const pick = (code: string, qty = 1, days = 1, dayOffset = 0): HoldoutPick => [code, qty, days, dayOffset];

/** 통원 한 번 */
function outpatient(r: R, h: (typeof HOLDOUT_HOSPITALS)[number], dept: string): Pick<HoldoutEncounter, "dx" | "picks" | "rx"> {
  const beds = BEDS.includes(h.type);
  const pool = POOL[dept];
  // 보상하지 않는 진료만 받은 날 (영양주사·예방접종·미용·검진)
  if (dept === "건강검진") {
    return { dx: "Z00.0", picks: r.some(CHECKUP, r.int(1, 3)).map((c) => pick(c)), rx: [] };
  }
  if (dept === "내과" && r.chance(0.09)) return { dx: "R53", picks: [pick("재진"), pick(r.pick(NUTRITION))], rx: [] };
  if (dept === "내과" && r.chance(0.07)) return { dx: "Z25.1", picks: [pick(r.pick(VACCINE))], rx: [] };
  if (dept === "피부과" && r.chance(0.3)) {
    return { dx: "Z41.1", picks: [...(r.chance(0.5) ? [pick("ZA900")] : []), ...r.some(COSMETIC, r.int(1, 2)).map((c) => pick(c))], rx: [] };
  }
  const picks: HoldoutPick[] = [];
  if (EXAM.includes(dept)) picks.push(pick(r.chance(0.3) ? "초진" : "재진"));
  const covered = [...pool.covered, ...(beds ? pool.coveredBeds ?? [] : [])];
  for (const c of r.some(covered, r.int(0, 3))) picks.push(pick(c, c === "LU010" ? r.int(1, 2) : 1));
  const non = [...(pool.noncovered ?? []), ...(beds ? pool.noncoveredBeds ?? [] : [])];
  if (non.length && r.chance(dept === "신경과" ? 0.3 : 0.22)) picks.push(pick(r.pick(non)));
  if ((dept === "정형외과" || dept === "재활의학과") && r.chance(0.38)) picks.push(pick(r.pick(MANUAL)));
  if ((dept === "정형외과" || dept === "재활의학과") && r.chance(0.14)) picks.push(pick(r.pick(INJECTION)));
  if (dept === "치과" && r.chance(0.35)) picks.push(pick(r.pick(DENTAL_NON)));
  if (r.chance(0.05)) picks.push(pick(r.pick(CERT_OUT)));
  if (picks.length === 0) picks.push(pick("재진"));
  const drugs = pool.drugs ?? [];
  const rx: HoldoutRx[] = drugs.length && r.chance(dept === "치과" ? 0.3 : 0.45)
    ? r.some(drugs, r.int(1, Math.min(3, drugs.length))).map((drug) => ({
        drug, days: r.pick([3, 5, 7, 14, 30, 60, 90]), n: PACK_DRUGS.has(drug) ? r.int(1, 2) : 1,
      }))
    : [];
  return { dx: r.pick(pool.dx), picks, rx };
}

/** 입원 한 번 */
function inpatient(r: R, h: (typeof HOLDOUT_HOSPITALS)[number], dept: string, nights: number): Pick<HoldoutEncounter, "dx" | "picks" | "rx"> {
  const picks: HoldoutPick[] = [
    pick("입원료", 1, nights), pick("AZ010", 3, nights), pick("AJ010", 1, nights), pick("AJ020", 1, nights),
    pick("DA001", r.int(1, 3)), pick("DA220", r.int(1, 2)), pick("KK052", 1, r.int(1, nights)),
  ];
  let dx = r.pick(POOL[dept].dx);
  if (dept === "정형외과") {
    if (r.chance(0.5)) { dx = "S72.00"; picks.push(pick("LA210", 1, 1, 1), pick("NA601", 1, 1, 1), pick("TA610", 1, 1, 1), pick("FA910", 1, 1, 1)); }
    if (r.chance(0.4)) picks.push(pick("ZT611", 1, 1, 1));
    picks.push(pick("GA430", r.int(1, 3)));
  } else if (dept === "안과") {
    dx = "H25.9";
    picks.push(pick("SA511"), pick("LA310"), pick("TA120"), pick("FA910"));
    if (r.chance(0.5)) picks.push(pick("ZT121"));
  } else if (dept === "호흡기내과" || dept === "내과") {
    if (dept === "호흡기내과") dx = "J18.9";
    picks.push(pick("GA210", r.int(1, 3)), pick("MA301", 1, r.int(1, nights)));
    if (r.chance(0.5)) picks.push(pick("KK160", r.int(1, 2), nights));
    if (r.chance(0.35)) picks.push(pick("ZE501", r.int(1, 2)));
    if (r.chance(0.3)) picks.push(pick("ZU303"));
  } else if (dept === "신경과") {
    picks.push(pick("EB110"), pick("EA541"));
    if (r.chance(0.6)) picks.push(pick(r.pick(["ZM401", "ZM402"])));
  }
  if (h.type !== "hospital" && r.chance(0.25)) picks.push(pick("ZB190", 1, r.int(1, Math.min(3, nights))));
  if (r.chance(0.3)) picks.push(pick("ZC003", 1, 1, nights));
  if (r.chance(0.12)) picks.push(pick("ZC001", 1, 1, nights));
  return { dx, picks, rx: [] };
}

export function generateHoldout(o: HoldoutOptions): HoldoutSpec {
  const r = new R(o.seed);
  const used = new Set<string>();
  const persons: HoldoutPerson[] = [];
  const encounters: HoldoutEncounter[] = [];
  const hospitalChoices = HOLDOUT_HOSPITALS.map((h) => [h, h.weight] as [(typeof HOLDOUT_HOSPITALS)[number], number]);
  // 계약 세대는 일곱 판이 한 번씩은 나오게 섞어 두고, 남는 자리는 무작위로 뽑는다
  const plans = r.some(ALL_PLANS, ALL_PLANS.length);
  while (plans.length < o.persons) plans.push(r.weighted<HoldoutPlan>([["gen2a", 1], ["gen2b", 1], ["gen2c", 1], ["gen3", 1.4], ["gen4", 1.2], ["senior", 1], ["simple", 0.8]]));
  for (let i = 0; i < o.persons; i++) {
    const p = makePerson(r, `${o.idPrefix}${String(i + 1).padStart(2, "0")}`, used, plans[i]);
    persons.push(p);
    // 이 사람이 자주 다니는 병원 두세 곳 + 가끔 다른 곳
    const regulars = r.some(HOLDOUT_HOSPITALS, r.int(2, 3));
    const n = r.int(14, 30);
    for (let k = 0; k < n; k++) {
      const h = r.chance(0.6) ? r.pick(regulars) : r.weighted(hospitalChoices);
      // 건강검진은 한 해 한 번쯤이라 다른 과보다 덜 뽑는다
      const dept = r.weighted(h.depts.map((d) => [d, d === "건강검진" ? 0.35 : 1] as [string, number]));
      const canStay = BEDS.includes(h.type) && WARD.includes(dept);
      const nights = canStay && r.chance(0.1) ? r.int(1, 9) : 0;
      // 기한(3년)을 넘긴 진료도 조금 섞는다
      const ago = r.int(1, 1240);
      const body = nights ? inpatient(r, h, dept, nights) : outpatient(r, h, dept);
      encounters.push({
        who: p.id, at: h.name, dept, ago, nights, ...body,
        pharmacy: body.rx.length ? r.pick(HOLDOUT_PHARMACIES) : null,
        paidBy: r.chance(0.85) ? "card" : "cash",
        claimed: r.chance(0.1),
      });
    }
  }
  return { name: o.name, seed: o.seed, today: o.today, persons, encounters };
}

/** 봉인한 보류 묶음 두 개의 생성 조건. 바꾸면 SEAL.json 의 지문이 맞지 않게 된다 */
export const HOLDOUT_SETS: Record<"holdA" | "holdB", HoldoutOptions> = {
  holdA: { name: "보류 A", seed: "claim-ieum/eval-gaps/holdout-A/2026-11-30", today: "2026-11-27", persons: 8, idPrefix: "e_a" },
  holdB: { name: "보류 B", seed: "claim-ieum/eval-gaps/holdout-B/2026-11-30", today: "2027-05-20", persons: 8, idPrefix: "e_b" },
};

/** spec 의 지문 (sha256 은 node:crypto 로 — build 쪽에서 계산한다). 여기서는 키 순서를 고정한 JSON 만 만든다 */
export function canonicalJson(spec: HoldoutSpec): string {
  return JSON.stringify(spec);
}

export { shift as shiftDate };
