/**
 * 라벨 사전 — 서식 번호나 좌표가 아니라 "라벨 글자"로 항목을 찾는다.
 *
 * 병원마다 표기가 조금씩 다르고(환자부담 총액 / 환자부담총액 / 본인부담 총액), OCR 은 받침·모음 하나를 흔히 틀린다
 * (총액 → 종액, 영수증 → 영수중). 그래서 라벨마다 동의어를 두고, 한글을 자모로 풀어 편집거리로 견준다.
 * 공백·가운뎃점·괄호·원문자(①②…)는 견주기 전에 버린다.
 */

const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const JUNG = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ";
const JONG = ["", ..."ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ"];

/** 한글 음절을 초성·중성·종성으로 푼다. 한글이 아닌 글자는 그대로 둔다 */
export function jamo(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.charCodeAt(0) - 0xac00;
    if (c < 0 || c > 11171) { out += ch; continue; }
    out += CHO[Math.floor(c / 588)] + JUNG[Math.floor((c % 588) / 28)] + JONG[c % 28];
  }
  return out;
}

/** 편집거리 (넣기·빼기·바꾸기 각 1) */
export function lev(a: string, b: string): number {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

/** 자모 단위 유사도 0~1. 받침 하나가 틀린 다섯 글자 라벨은 0.93 쯤 나온다 */
export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  const ja = jamo(a), jb = jamo(b);
  return 1 - lev(ja, jb) / Math.max(ja.length, jb.length);
}

/**
 * 라벨을 견줄 때 쓰는 모양: 한글만 남긴다 (공백·기호·숫자·원문자 제거).
 * 영문자도 버린다 — 원문자 ①②가 'OQ', '@' 같은 글자로 읽혀 라벨 앞에 붙기 때문이다. 이 사전의 라벨은 모두 한글이다.
 */
export const labelForm = (s: string) => s.replace(/[^가-힣]/g, "");

/** 한글만 */
export const hangul = (s: string) => s.replace(/[^가-힣]/g, "");

// ───────────────────────── 라벨 ─────────────────────────

export type LabelKey =
  // 식별란
  | "chartNo" | "patientName" | "period" | "visitDate" | "admitDate" | "dischargeDate" | "dept" | "receiptNo"
  | "bizNo" | "hospitalName" | "hospitalCode" | "rxNo" | "kcd" | "diagnosis" | "issuedAt" | "paidAt"
  // 금액
  | "totalAmount" | "patientTotal" | "insurerTotal" | "due" | "payAmount" | "taxFree"
  // 표의 머리와 행
  | "colCoveredSelf" | "colCoveredInsurer" | "colFullSelf" | "colNoncovered" | "colSelective" | "colNonSelective"
  | "colCategory" | "colDate" | "colCode" | "colName" | "colUnit" | "colQty" | "colDays" | "colTotal"
  | "colDrug" | "colDose" | "colPerDay" | "colRxDays" | "colUsage"
  | "rowTotal" | "rowSubtotal";

/**
 * 라벨의 동의어. 실제 서식(요양급여의 기준에 관한 규칙 별지 제6·10·12호, 세부산정내역 고시 서식, 의료법 시행규칙 별지 제9호)과
 * 병원 자체 양식·카드 전표에서 쓰는 표기를 모았다.
 */
export const LABELS: Record<LabelKey, string[]> = {
  chartNo: ["환자등록번호", "등록번호", "병록번호", "차트번호"],
  patientName: ["환자성명", "환자명", "성명", "수진자성명"],
  period: ["진료기간"],
  visitDate: ["진료일", "조제일", "통원일", "진료일자", "조제일자", "내원일"],
  admitDate: ["입원일", "입원일자"],
  dischargeDate: ["퇴원일", "퇴원일자"],
  dept: ["진료과목", "진료과"],
  receiptNo: ["영수증번호", "영수증번호연월일련번호"],
  bizNo: ["사업자등록번호", "사업자번호"],
  hospitalName: ["상호", "요양기관명칭", "요양기관명", "의료기관", "의료기관명칭", "가맹점명", "병원명"],
  hospitalCode: ["요양기관기호"],
  rxNo: ["발급연월일및번호", "발급연월일", "교부번호", "교부연월일및번호", "교부연월일"],
  kcd: ["질병분류기호", "질병분류번호", "상병코드"],
  diagnosis: ["병명", "진단명", "상병명"],
  issuedAt: ["발행일", "발급일"],
  paidAt: ["거래일시", "거래일", "승인일시"],
  totalAmount: ["진료비총액", "약제비총액", "총진료비", "진료비총액합계"],
  patientTotal: ["환자부담총액", "본인부담총액", "환자부담금총액"],
  insurerTotal: ["공단부담총액"],
  due: ["납부할금액"],
  payAmount: ["결제금액", "승인금액", "합계금액"],
  taxFree: ["면세금액"],
  colCoveredSelf: ["본인부담금", "환자부담금"],
  colCoveredInsurer: ["공단부담금", "보험자부담금"],
  colFullSelf: ["전액본인부담", "전액본인부담금"],
  colNoncovered: ["비급여"],
  colSelective: ["선택진료료"],
  colNonSelective: ["선택진료료이외", "선택진료료외"],
  colCategory: ["항목"],
  colDate: ["일자"],
  colCode: ["코드"],
  colName: ["명칭"],
  colUnit: ["금액", "단가"],
  colQty: ["횟수"],
  colDays: ["일수"],
  colTotal: ["총액"],
  colDrug: ["처방의약품의명칭", "의약품의명칭", "의약품명칭"],
  colDose: ["1회투약량", "회투약량"],
  colPerDay: ["1일투여횟수", "일투여횟수"],
  colRxDays: ["총투약일수", "총투여일수"],
  colUsage: ["용법"],
  rowTotal: ["합계", "총계"],
  rowSubtotal: ["계", "소계"],
};

/**
 * 헷갈리기 쉬운 이웃 라벨. 찾는 라벨이 아니라 이쪽에 더 가까우면 버린다
 * (예: '일부 본인부담'은 '본인부담금' 열이 아니고, '이미 납부한 금액'은 '납부할 금액'이 아니다).
 */
const DECOYS = [
  "일부본인부담", "급여", "금액산정내용", "이미납부한금액", "납부한금액", "납부하지않은금액", "상한액초과금",
  "주민등록번호", "면허번호", "전화번호", "팩스번호", "신분확인번호", "현금승인번호", "승인번호", "카드번호",
  "환자구분", "요양기관종류", "사업장소재지", "대표자", "조제기관의명칭", "조제약사성명", "처방의료인의성명",
  "입원일수", "통원일수", "투약일수", "사용기간", "질병군번호", "발급번호", "조제연월일", "가맹점번호",
];

const FORMS: { key: LabelKey | null; form: string }[] = [
  ...(Object.entries(LABELS) as [LabelKey, string[]][]).flatMap(([key, names]) => names.map((n) => ({ key, form: labelForm(n) }))),
  ...DECOYS.map((d) => ({ key: null, form: d })),
];

/** 라벨로 인정하는 가장 낮은 유사도. 실측 권고(자모 편집거리 34% 이하)보다 엄하게 잡는다 — 이 사전은 라벨이 많아 헷갈릴 이웃이 많다 */
export const LABEL_MIN = 0.74;
/** 2위 라벨과 이만큼은 차이가 나야 한다 */
const LABEL_MARGIN = 0.06;

/** 두 글자 이하 라벨(상호, 병명, 계, 합계, 코드…)은 한 글자만 틀려도 다른 말이 되므로 거의 그대로일 때만 받는다 */
function minFor(form: string): number {
  return form.length <= 2 ? 0.8 : LABEL_MIN;
}

export interface LabelMatch { key: LabelKey; score: number }

/**
 * 글 전체가 어떤 라벨인지 맞춘다 (칸 하나의 글, 또는 줄에서 떼어 낸 라벨 부분).
 * among 을 주면 그 라벨들 가운데서만 고르되, 다른 라벨·이웃 라벨에 더 가까우면 null.
 */
export function matchLabel(text: string, among?: readonly LabelKey[]): LabelMatch | null {
  const form = labelForm(text);
  if (!form) return null;
  let best: { key: LabelKey | null; score: number } | null = null;
  let second = 0;
  for (const f of FORMS) {
    // 길이가 크게 다르면 견줄 필요가 없다
    if (Math.abs(f.form.length - form.length) > Math.max(1, f.form.length * 0.34)) continue;
    const s = similarity(form, f.form);
    if (!best || s > best.score) {
      if (best && best.key !== f.key) second = Math.max(second, best.score);
      best = { key: f.key, score: s };
    } else if (f.key !== best.key && s > second) second = s;
  }
  if (!best || best.key === null) return null;
  if (best.score < minFor(form) || best.score - second < LABEL_MARGIN) return null;
  if (among && !among.includes(best.key)) return null;
  return { key: best.key, score: best.score };
}

export interface PrefixMatch extends LabelMatch {
  /** 라벨이 차지한 글자 수 (원문 기준). 그 뒤가 값이다 */
  end: number;
}

interface PrefixBest { key: LabelKey | null; score: number; len: number }

/** 같은 줄을 여러 항목이 번갈아 물어보므로 줄마다 한 번만 계산해 둔다 */
const prefixCache = new Map<string, PrefixBest | null>();

/**
 * 줄 앞머리에 가장 잘 맞는 라벨을 사전 전체(이웃 라벨 포함)에서 고른다.
 * 점수가 비슷하면 더 긴 쪽을 고른다: '환자등록번호' 는 '환자명'(앞 세 글자가 비슷)이 아니고, '입원일수' 는 '입원일' 이 아니다.
 */
function bestPrefix(form: string): PrefixBest | null {
  const hit = prefixCache.get(form);
  if (hit !== undefined) return hit;
  let best: PrefixBest | null = null;
  for (const f of FORMS) {
    const t = f.form;
    for (let len = Math.max(1, t.length - 1); len <= Math.min(form.length, t.length + 1); len++) {
      const s = similarity(form.slice(0, len), t);
      if (s < minFor(t)) continue;
      if (!best || s > best.score + 0.05 || (s >= best.score - 0.05 && len > best.len) || (len === best.len && s > best.score)) {
        best = { key: f.key, score: s, len };
      }
    }
  }
  if (prefixCache.size > 20000) prefixCache.clear();
  prefixCache.set(form, best);
  return best;
}

/**
 * 줄의 앞머리가 라벨인지 본다 ("발급일: 2026년 1월 4일", "영수증번호 202601-73752").
 * 줄 맨 앞의 원문자·기호·숫자는 건너뛴다. 줄 전체가 라벨이면 end 는 줄 끝이다.
 * 찾는 라벨(among)이 아니라 다른 라벨·이웃 라벨에 더 잘 맞는 줄이면 null.
 */
export function matchLabelPrefix(line: string, among: readonly LabelKey[]): PrefixMatch | null {
  // 라벨 모양 글자(한글)의 원문 위치
  const pos: number[] = [];
  let form = "";
  for (let i = 0; i < line.length; i++) {
    if (/[가-힣]/.test(line[i])) { pos.push(i); form += line[i]; }
    // 숫자가 나오면 라벨은 거기서 끝난다 (라벨 뒤의 값). 단 맨 앞의 번호는 건너뛴다
    else if (/\d/.test(line[i]) && form.length >= 2) break;
  }
  if (!form) return null;
  const best = bestPrefix(form);
  if (!best || best.key === null || !among.includes(best.key)) return null;
  return { key: best.key, score: best.score, end: pos[best.len - 1] + 1 };
}

// ───────────────────────── 서류 제목 ─────────────────────────

/** 진료과목 사전 — 값이 한 글자 틀리게 읽혔을 때 가장 가까운 과목으로 바로잡는 데 쓴다 */
export const DEPTS = [
  "내과", "외과", "정형외과", "신경외과", "신경과", "안과", "이비인후과", "피부과", "비뇨의학과", "산부인과", "소아청소년과",
  "가정의학과", "재활의학과", "정신건강의학과", "영상의학과", "마취통증의학과", "응급의학과", "치과", "한방내과",
  "호흡기내과", "순환기내과", "소화기내과", "내분비내과", "신장내과", "혈액종양내과", "감염내과", "류마티스내과", "심장내과",
  "흉부외과", "성형외과", "약국",
];

/** 사전의 낱말 가운데 가장 가까운 것. 충분히 가깝지 않으면 null */
export function snap(text: string, words: readonly string[], min = 0.8): { word: string; score: number } | null {
  const form = hangul(text);
  if (!form) return null;
  let best: { word: string; score: number } | null = null;
  let second = 0;
  for (const w of words) {
    const s = similarity(form, w);
    if (!best || s > best.score) { if (best) second = Math.max(second, best.score); best = { word: w, score: s }; }
    else if (s > second) second = s;
  }
  return best && best.score >= min && best.score - second >= 0.04 ? best : null;
}
