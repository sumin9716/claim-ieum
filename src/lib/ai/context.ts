/**
 * 도우미가 질문과 관련된 진료 건을 고르는 일 — 순수 함수 (오늘 날짜는 인자로 받는다).
 *
 * 6차 A01(AI 검토 A8): 전에는 <자료>에 '위험도 상위 12건'만 실어, 정만복의 자료 12건 가운데 7건이 3,500원 약국 건이었고
 * 도수치료 9건(정답 525,000원)은 '싣지 않은 건수'로만 들어갔다. 이제 질문의 병원 이름·진료과(또는 몸 부위·치료 이름)·진료 구분·
 * 날짜(재작년 1월 …)·금액으로 건을 골라 먼저 싣고, 남은 자리는 기한이 가장 이른 건과 금액이 큰 건으로 채우며,
 * 싣지 못한 건은 병원별 합계로 요약한다. 규칙 답(특정 건 질문)도 같은 함수로 건을 찾는다.
 *
 * ※ 낱말 → 진료과 표는 모의 규칙이다(예: '무릎' → 정형외과·재활의학과). 실제 진료과 분류와 다를 수 있다.
 */

export type VisitKindLike = "outpatient" | "inpatient" | "pharmacy";

/** 고르는 데 쓰는 건의 모양 (CaseView 의 일부) */
export interface CaseLike {
  id: string;
  hospitalName: string;
  dept: string | null;
  kind: VisitKindLike;
  date: string;
  endDate: string;
  daysLeft: number;
  paid: number;
  estimate: { low: number; high: number };
}

interface Topic {
  re: RegExp;
  label: string;
  depts: string[];
}

/** 몸 부위·치료 이름·진료과 → 진료과 (모의 규칙) */
const TOPICS: Topic[] = [
  { re: /(도수|물리치료|체외충격파|증식치료|재활)/, label: "도수치료·물리치료", depts: ["정형외과", "재활의학과", "마취통증의학과", "신경외과"] },
  { re: /(정형외과|정형|무릎|허리|어깨|관절|뼈|골절|디스크|인대|발목|손목|목디스크|척추|오십견|연골)/, label: "정형외과", depts: ["정형외과", "재활의학과", "신경외과", "마취통증의학과"] },
  { re: /(안과|백내장|녹내장|눈이|눈을|눈수술|시력|망막|안구)/, label: "안과", depts: ["안과"] },
  { re: /(치과|이빨|치아|잇몸|임플란트|틀니|스케일링|충치|사랑니|보철)/, label: "치과", depts: ["치과"] },
  { re: /(피부|여드름|레이저|점빼|점을|미용|보톡스|필러)/, label: "피부과", depts: ["피부과"] },
  { re: /(검진|건강검진|종합검진)/, label: "건강검진", depts: ["건강검진"] },
  { re: /(비뇨|전립선|소변|방광)/, label: "비뇨의학과", depts: ["비뇨의학과"] },
  { re: /(신경과|두통|어지러|치매|뇌|파킨슨|저림)/, label: "신경과", depts: ["신경과", "신경외과"] },
  { re: /(폐|호흡기|천식|폐렴|기관지)/, label: "호흡기내과", depts: ["호흡기내과", "내과"] },
  { re: /(갑상선|내분비)/, label: "내분비내과", depts: ["내분비내과", "내과"] },
  { re: /(내과|감기|혈압|당뇨|위장|위내시경|내시경|소화|장염|독감|영양주사|수액|콜레스테롤)/, label: "내과", depts: ["내과", "가정의학과", "내분비내과", "소화기내과", "순환기내과", "호흡기내과"] },
  { re: /(이비인후|코막|콧물|귀가|귀에|목감기|비염|중이염)/, label: "이비인후과", depts: ["이비인후과"] },
  { re: /(한의원|한방|침맞|한약)/, label: "한의원", depts: ["한방", "한의원"] },
];

/** 병원 이름에서 종별 꼬리를 떼고 남은 '부르는 이름' 후보 */
function nameTokens(name: string): string[] {
  const core = name.replace(/\s+/g, "").replace(/(대학교병원|대학병원|종합병원|요양병원|치과의원|한의원|의학과의원|의원|병원|약국|센터)$/, "");
  const out = new Set<string>();
  if (core.length >= 2) out.add(core);
  if (core.length >= 4) out.add(core.slice(0, 4));
  if (core.length >= 3) out.add(core.slice(0, 3));
  return [...out];
}

export interface QueryHints {
  /** 질문에 나온 병원 이름 (건의 병원 이름 그대로) */
  hospitals: string[];
  topics: Topic[];
  kinds: { kind: VisitKindLike; points: number }[];
  year: number | null;
  months: number[] | null;
  day: number | null;
  amount: number | null;
  /** 무엇이라도 건을 가리키는 말이 있었나 */
  any: boolean;
}

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, "");

/** 질문에서 건을 가리키는 말을 뽑는다. today 는 YYYY-MM-DD, names 는 그 사람의 건에 나오는 병원 이름들 */
export function hintsOf(question: string, today: string, names: readonly string[]): QueryHints {
  const s = squash(question);
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const hospitals = [...new Set(names)].filter((n) => nameTokens(n).some((t) => s.includes(t)));
  // 진료과 낱말: 병원 이름 안에 든 진료과(수성튼튼'정형외과'의원)는 병원 이름으로 이미 셌다
  const rest = hospitals.reduce((acc, n) => nameTokens(n).reduce((a, t) => a.split(t).join(" "), acc), s);
  const topics = TOPICS.filter((t) => t.re.test(rest));
  const kinds: QueryHints["kinds"] = [];
  if (/약국|약값|약국비/.test(s)) kinds.push({ kind: "pharmacy", points: 3 });
  else if (/(약(을|이|은|만)?(타|받|산|샀|지어)|처방약)/.test(s)) kinds.push({ kind: "pharmacy", points: 2 });
  if (/입원/.test(s)) kinds.push({ kind: "inpatient", points: 3 });
  else if (/수술/.test(s)) kinds.push({ kind: "inpatient", points: 2 });
  if (/(통원|외래)/.test(s)) kinds.push({ kind: "outpatient", points: 2 });

  let year: number | null = null;
  const y4 = /(20\d\d)년/.exec(s);
  const y2 = /(?<![\d])(\d\d)년(?!(안|이내|지나|넘|전|후|동안|만|이|째|까지))/.exec(s);
  if (y4) year = Number(y4[1]);
  else if (y2 && Number(y2[1]) >= 10) year = 2000 + Number(y2[1]);
  else if (/(재작년|그러께|2년전|이년전)/.test(s)) year = y - 2;
  else if (/(작년|지난해|일년전|1년전)/.test(s)) year = y - 1;
  else if (/(올해|금년|올초|올봄|올여름|올가을)/.test(s)) year = y;

  let months: number[] | null = null;
  let day: number | null = null;
  const md = /(?<![\d])(\d{1,2})월(\d{1,2})일/.exec(s);
  const mo = /(?<![\d])(\d{1,2})월/.exec(s);
  if (md) { months = [Number(md[1])]; day = Number(md[2]); }
  else if (mo && Number(mo[1]) >= 1 && Number(mo[1]) <= 12) months = [Number(mo[1])];
  else if (/지난달/.test(s)) { months = [m === 1 ? 12 : m - 1]; if (year === null) year = m === 1 ? y - 1 : y; }
  else if (/이번달/.test(s)) { months = [m]; if (year === null) year = y; }
  else if (/봄/.test(s)) months = [3, 4, 5];
  else if (/여름/.test(s)) months = [6, 7, 8];
  else if (/가을/.test(s)) months = [9, 10, 11];
  else if (/겨울/.test(s)) months = [12, 1, 2];

  let amount: number | null = null;
  const man = /(\d+)만(\d{1,4})?원?/.exec(s);
  const won = /(\d{1,3}(,\d{3})+|\d{4,})원/.exec(s);
  if (man) amount = Number(man[1]) * 10000 + (man[2] ? Number(man[2]) : 0);
  else if (won) amount = Number(won[1].replace(/,/g, ""));

  const any = hospitals.length > 0 || topics.length > 0 || kinds.length > 0 || year !== null || months !== null || amount !== null;
  return { hospitals, topics, kinds, year, months, day, amount, any };
}

/** 건 하나가 질문과 얼마나 맞는가. 질문에 날짜가 있는데 다르면 -1 (빼야 할 건) */
export function scoreCase(c: CaseLike, h: QueryHints): number {
  let score = 0;
  const dates = [c.date, c.endDate];
  if (h.year !== null) {
    if (!dates.some((d) => Number(d.slice(0, 4)) === h.year)) return -1;
    score += 2;
  }
  if (h.months) {
    if (!dates.some((d) => h.months!.includes(Number(d.slice(5, 7))))) return -1;
    score += 2;
  }
  if (h.day !== null) {
    if (!dates.some((d) => Number(d.slice(8, 10)) === h.day)) return -1;
    score += 2;
  }
  if (h.hospitals.includes(c.hospitalName)) score += 6;
  const deptOf = c.dept ?? "";
  if (h.topics.some((t) => t.depts.some((d) => deptOf === d || deptOf.includes(d) || c.hospitalName.includes(d)))) score += 4;
  for (const k of h.kinds) if (c.kind === k.kind) score += k.points;
  if (h.amount !== null && h.amount > 0 && Math.abs(c.paid - h.amount) / h.amount <= 0.15) score += 2;
  return score;
}

/** 질문과 맞는 건 (점수 3 이상, 높은 점수 → 큰 금액 순). 질문에 건을 가리키는 말이 없으면 빈 목록 */
export function matchCases<T extends CaseLike>(cases: readonly T[], question: string, today: string): { hints: QueryHints; matched: T[]; scores: number[] } {
  const hints = hintsOf(question, today, cases.map((c) => c.hospitalName));
  if (!hints.any) return { hints, matched: [], scores: [] };
  const scored = cases.map((c) => ({ c, s: scoreCase(c, hints) })).filter((x) => x.s >= 3);
  scored.sort((a, b) => b.s - a.s || b.c.estimate.high - a.c.estimate.high || a.c.daysLeft - b.c.daysLeft || a.c.id.localeCompare(b.c.id));
  return { hints, matched: scored.map((x) => x.c), scores: scored.map((x) => x.s) };
}

/** 자료에 질문과 맞는 건을 많아야 이만큼 먼저 싣는다 */
export const MAX_MATCHED = 10;

/**
 * <자료>에 실을 건 고르기. 질문이 없으면 목록 순서대로 max 건(기한이 가장 이른 건은 언제나 넣는다 — v3 fidelity-2).
 * 질문이 있으면: 질문과 맞는 건(많아야 MAX_MATCHED) → 기한이 가장 이른 건 → 기한 임박(90일 이하) → 어림 가운데값이 큰 건.
 */
export function pickForFacts<T extends CaseLike>(open: readonly T[], question: string | null, today: string, max = 12): { picked: T[]; rest: T[]; matched: T[] } {
  const earliest = [...open].sort((a, b) => a.daysLeft - b.daysLeft || a.id.localeCompare(b.id))[0];
  if (!question) {
    const top = open.slice(0, max);
    if (earliest && !top.includes(earliest)) top[top.length - 1] = earliest;
    return { picked: top, rest: open.filter((c) => !top.includes(c)), matched: [] };
  }
  const { matched } = matchCases(open, question, today);
  const picked: T[] = [];
  const add = (c: T | undefined) => { if (c && picked.length < max && !picked.includes(c)) picked.push(c); };
  matched.slice(0, MAX_MATCHED).forEach(add);
  add(earliest);
  open.filter((c) => c.daysLeft <= 90).forEach(add);
  [...open].sort((a, b) => (b.estimate.low + b.estimate.high) - (a.estimate.low + a.estimate.high) || a.daysLeft - b.daysLeft).forEach(add);
  // 화면의 목록 순서를 지킨다
  const order = new Map(open.map((c, i) => [c.id, i]));
  picked.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  return { picked, rest: open.filter((c) => !picked.includes(c)), matched };
}

/** 고른 진료과·치료 이름을 사람이 읽는 말로 ('도수치료·물리치료') */
export const topicLabel = (h: QueryHints) => h.topics.map((t) => t.label)[0] ?? null;
