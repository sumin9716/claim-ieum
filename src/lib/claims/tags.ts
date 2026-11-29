/**
 * 세부산정내역의 줄 → 보상 판단용 꼬리표(ItemTag). 순수 함수.
 *
 * 청구이음은 병원의 수가 카탈로그를 모른다 — 서류에 인쇄된 '항목 분류'와 '명칭'만 보고 판단한다.
 * 그래서 꼬리표는 추정이다. 실손 표준약관의 '보상하지 않는 사항'과 3대 비급여 특약의 항목 이름에서 흔히 쓰는 말을 모은
 * 사전으로 견주며(모의 규칙), 결과는 화면에 사유로 드러내고 "치료 목적이면 보상될 수 있다"는 안내를 붙인다.
 *
 * OCR 은 받침·모음 하나를 흔히 틀리므로(도수치료 → 도수치로) 긴 낱말은 자모 한 개 차이까지 같은 말로 본다.
 * 다만 어림으로 맞은 '보상 제외' 꼬리표(영양제·검진·예방접종·미용)는 비급여 금액이 있는 줄에만 붙인다 —
 * '영양지도료'·'영양집중지원료' 같은 급여 항목이 '영양제'로 어림 맞아 보상 대상 금액까지 빠지지 않게.
 */
import type { ItemTag, ParsedRow } from "../types";

interface Rule {
  tag: ItemTag;
  /** 명칭에 이 낱말이 있으면 (공백·기호를 뺀 뒤 견준다) */
  words: string[];
  /** 영문·숫자 낱말 (대문자로 견준다. 자모 어림은 하지 않는다) */
  latin?: RegExp;
  /** 이 낱말이 함께 있으면 해당하지 않는다 */
  not?: string[];
  /** true: 비급여 금액이 있는 줄에만 붙인다 (급여로 받은 같은 이름의 치료는 보상 대상이다) */
  noncoveredOnly: boolean;
  /** 두 낱말이 떨어져 있어도 함께 있으면 해당한다 (예: '비타민C 정맥주사' = 비타민 + 주사). 그대로 들어 있어야 하고(어림 없음) 비급여 줄에만 */
  pairs?: [string, string][];
}

/**
 * 위에서부터 먼저 맞는 규칙을 쓴다.
 * 순서의 까닭: '증식치료(프롤로주사)'는 주사라는 말이 있어도 도수·증식치료 특약 항목이고,
 * '영양주사'·'예방접종 주사'는 비급여 주사 특약이 아니라 보상 제외다.
 */
const RULES: Rule[] = [
  { tag: "certificate", words: ["제증명", "진단서", "확인서", "증명서", "소견서", "의무기록사본"], noncoveredOnly: false },
  { tag: "checkup", words: ["건강검진", "종합검진", "검진"], noncoveredOnly: false },
  { tag: "vaccine", words: ["예방접종", "예방주사", "백신"], noncoveredOnly: false },
  {
    tag: "nutrition",
    // '비타민 D 검사'처럼 검사 이름에 든 비타민은 영양제가 아니다 — 주사·수액과 붙은 말만 본다
    words: [
      "영양주사", "영양수액", "영양제", "비타민주사", "비타민수액", "마늘주사", "아미노산수액", "아미노산주사", "태반주사", "백옥주사", "신데렐라주사", "감초주사",
      "글루타치온", "글루타티온",
    ],
    pairs: [["비타민", "주사"], ["비타민", "수액"], ["아미노산", "주사"], ["아미노산", "수액"]],
    not: ["검사"],
    noncoveredOnly: false,
  },
  {
    tag: "cosmetic",
    words: ["미용", "보툴리눔", "보톡스", "필러", "토닝", "점제거", "필링", "피부스케일링", "주름", "제모", "쌍꺼풀", "색소치료", "여드름압출"],
    noncoveredOnly: false,
  },
  { tag: "upper_room", words: ["상급병실", "병실료차액", "병실차액"], latin: /[12]인실/, noncoveredOnly: true },
  { tag: "dental_noncovered", words: ["레진", "크라운", "임플란트", "지르코니아", "보철", "치아교정", "잇몸레이저", "라미네이트", "미백"], noncoveredOnly: true },
  { tag: "oriental_noncovered", words: ["약침", "한약", "첩약", "추나", "부항", "한방"], noncoveredOnly: true },
  { tag: "manual", words: ["도수치료", "체외충격파", "증식치료", "프롤로"], noncoveredOnly: true },
  { tag: "mri", words: ["자기공명"], latin: /MR[IA1L]/, noncoveredOnly: true },
];

export const TAG_LABEL: Record<ItemTag, string> = {
  manual: "도수·체외충격파·증식치료",
  injection: "비급여 주사",
  mri: "비급여 MRI·MRA",
  nutrition: "영양제·비타민 주사",
  cosmetic: "미용·외모개선 시술",
  checkup: "건강검진",
  vaccine: "예방접종",
  dental_noncovered: "치과 비급여 치료",
  oriental_noncovered: "한방 비급여 치료",
  certificate: "진단서 등 증명서 발급비",
  upper_room: "상급병실료 차액",
};

const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const JUNG = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ";
const JONG = ["", ..."ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ"];

/** 한글 음절을 초성·중성·종성으로 푼다 (받침 하나 틀린 것을 한 글자 차이로 세려고) */
function jamo(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.charCodeAt(0) - 0xac00;
    if (c < 0 || c > 11171) { out += ch; continue; }
    out += CHO[Math.floor(c / 588)] + JUNG[Math.floor((c % 588) / 28)] + JONG[c % 28];
  }
  return out;
}

function lev(a: string, b: string): number {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/** 자모 여덟 개(대략 세 글자 반) 이상인 낱말만 한 자모 차이를 봐준다 — 짧은 말은 우연히 맞기 쉽다 */
const FUZZY_MIN_JAMO = 8;

/** 낸 돈 전부를 보상 제외로 빼는 꼬리표 — 어림으로 맞았으면 급여 줄에는 붙이지 않는다 (rules/items.ts 의 '전부 제외') */
const EXCLUDE_ALL: readonly ItemTag[] = ["nutrition", "checkup", "vaccine", "cosmetic"];

/** 명칭 안에 낱말이 있는가. exact: 그대로 들어 있음 / fuzzy: 자모 하나 차이로 들어 있음 */
function contains(nameHangul: string, nameJamo: string, word: string): "exact" | "fuzzy" | null {
  if (nameHangul.includes(word)) return "exact";
  const w = jamo(word);
  if (w.length < FUZZY_MIN_JAMO || nameJamo.length < w.length - 1) return null;
  for (const len of [w.length, w.length - 1, w.length + 1]) {
    for (let i = 0; i + len <= nameJamo.length; i++) {
      if (lev(nameJamo.slice(i, i + len), w) <= 1) return "fuzzy";
    }
  }
  return null;
}

export interface TagHit {
  tag: ItemTag;
  /** 무엇을 보고 붙였는가 (화면·감사 기록용) */
  why: string;
  /** 글자가 조금 달랐지만 같은 말로 본 경우 */
  fuzzy: boolean;
}

/**
 * 줄 하나의 꼬리표. 해당 없으면 null (일반 치료 항목).
 * category 는 영수증 서식의 항목 분류(주사료·MRI 진단료·제증명수수료 …), name 은 명칭.
 */
export function tagOf(row: Pick<ParsedRow, "category" | "name" | "noncovered">): TagHit | null {
  const raw = row.name ?? "";
  const hangul = raw.replace(/[^가-힣]/g, "");
  const latin = raw.toUpperCase().replace(/[^A-Z0-9가-힣]/g, "");
  const nameJamo = jamo(hangul);
  const category = (row.category ?? "").replace(/\s/g, "");
  const non = (row.noncovered ?? 0) > 0;

  // 항목 분류가 곧 답인 것
  if (category === "제증명수수료") return { tag: "certificate", why: "항목 분류: 제증명수수료", fuzzy: false };

  for (const rule of RULES) {
    if (rule.noncoveredOnly && !non) continue;
    if (rule.not?.some((w) => hangul.includes(w))) continue;
    if (rule.latin?.test(latin)) return { tag: rule.tag, why: `명칭: ${raw.trim()}`, fuzzy: false };
    for (const word of rule.words) {
      const hit = contains(hangul, nameJamo, word);
      if (!hit) continue;
      // 어림 일치로 급여 줄의 금액까지 통째로 빼지 않는다 (확신이 없는 꼬리표는 보상 대상으로 둔다)
      if (hit === "fuzzy" && !non && EXCLUDE_ALL.includes(rule.tag)) continue;
      return { tag: rule.tag, why: `명칭에 '${word}'`, fuzzy: hit === "fuzzy" };
    }
    // 떨어진 두 낱말은 비급여 줄에만 (급여로 맞은 비타민 주사는 치료 목적이라 보상 대상이다)
    const pair = non ? rule.pairs?.find(([a, b]) => hangul.includes(a) && hangul.includes(b)) : undefined;
    if (pair) return { tag: rule.tag, why: `명칭에 '${pair[0]}'·'${pair[1]}'`, fuzzy: false };
  }
  if (!non) return null;
  if (category === "MRI진단료") return { tag: "mri", why: "항목 분류: MRI 진단료 (비급여)", fuzzy: false };
  // 비급여 주사: 위의 영양주사·예방접종·미용 주사가 아닌 나머지
  if (category === "주사료" || hangul.includes("주사")) return { tag: "injection", why: "비급여 주사", fuzzy: false };
  return null;
}

export interface TaggedRow {
  tag: ItemTag | null;
  hit: TagHit | null;
  name: string | null;
  noncovered: number;
  coveredSelf: number;
  fullSelf: number;
  /** 일수 (상급병실료 차액의 '하루 평균 10만원' 한도 계산용). 없으면 rules 가 1일로 본다 */
  days?: number;
}

export interface TagRowsOptions {
  /**
   * 입원 기간(박). 세부내역서의 일수 칸은 판독하지 않으므로, 상급병실료 차액 줄의 일수를 이 값으로 정한다.
   * 상급병실료 줄이 여럿이면(하루 한 줄씩 찍는 병원) 이 일수를 줄 수대로 나눠, 한도를 입원 기간보다 크게 잡지 않는다.
   * 1인실을 입원 기간 내내 쓰지 않았으면 실제 한도보다 클 수 있다 — 서류의 일수를 읽기 전까지의 모의 규칙.
   */
  stayDays?: number;
}

/** 세부내역의 줄들에 꼬리표를 붙인다 (rules.tagAmounts 에 그대로 넘길 수 있는 모양) */
export function tagRows(rows: readonly ParsedRow[], opts: TagRowsOptions = {}): { items: TaggedRow[]; unnamedNoncovered: number } {
  let unnamedNoncovered = 0;
  const items = rows.map((r): TaggedRow => {
    const hit = tagOf(r);
    const noncovered = Math.max(0, r.noncovered ?? 0);
    // 이름도 분류도 읽지 못한 비급여 줄은 무엇인지 알 수 없다 — 일반 항목으로 두되 그 금액을 따로 알린다
    if (!hit && noncovered > 0 && !(r.name ?? "").replace(/[^가-힣A-Za-z]/g, "")) unnamedNoncovered += noncovered;
    return { tag: hit?.tag ?? null, hit, name: r.name, noncovered, coveredSelf: Math.max(0, r.coveredSelf ?? 0), fullSelf: Math.max(0, r.fullSelf ?? 0) };
  });
  const stay = Math.floor(opts.stayDays ?? 0);
  const rooms = items.filter((x) => x.tag === "upper_room");
  if (stay > 1 && rooms.length) {
    const each = Math.max(1, Math.floor(stay / rooms.length));
    let left = Math.max(0, stay - each * rooms.length);
    for (const x of rooms) { x.days = each + (left > 0 ? 1 : 0); if (left > 0) left--; }
  }
  return { items, unnamedNoncovered };
}
