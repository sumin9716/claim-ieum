/**
 * '받지 못할 수도 있어요' 신호 (6차 A02) — 찾은 직후(낸 돈만 아는 때)에 이미 아는 단서로, 보상하지 않는 진료일 수 있는 건을 알린다. 순수 함수.
 *
 * ※ 모의 규칙이다. 단서와 문턱은 시연 인물 다섯(조정 묶음)을 보며 정한 설계 가정이고, 실제 미청구·부지급 자료로 잰 값이 아니다.
 *   신호는 건을 숨기지도 금액을 지우지도 않는다 — 목록에 그대로 두고, 어림의 작은 쪽을 0원으로 두고,
 *   '서류를 떼기 전에 병원에 물어보세요'처럼 할 일을 말한다(돈이 드는 서류를 먼저 떼지 않게).
 *
 * 단서 (위에서부터 먼저 맞는 것):
 *   dept              진료과가 건강검진 · 피부과 — 검진과 미용 시술은 표준약관이 보상하지 않는다(피부 질환 치료는 보상).
 *                     치과는 넣지 않는다 — 찾을 때는 '치과'만 알고 보철·비급여인지 알 수 없어, 급여 잇몸 치료까지 걸린다(비판 검토 A02).
 *                     치과는 아래 history 로만 잡는다.
 *   checkup_hospital  진료과를 모르는(카드 결제만) 외래인데 그 병원에 건강검진 진료과가 있고, 한 번에 낸 돈이 20만원 이상
 *                     (검진 묶음 값의 아래쪽 — 모의 규칙). 입원이었을 수도 있어 '입원일 수 있어요' 덧말과 함께 말한다.
 *   history           같은 사람이 같은 병원·같은 진료과에서 받은 지난 진료를 서류로 읽어 보니 보상하지 않는 항목(또는 가입하지 않은 특약 항목)
 *                     이라 0원이었고, 이번 진료의 낸 돈이 그것과 비슷하다(차이가 1,000원 또는 10% 이하 — 같은 시술일 수 있다, 모의 규칙).
 *                     지난 진료가 일부만 보상 제외였으면(받을 돈이 남았으면) 걸지 않는다 — 치과 급여 치료처럼 받을 돈이 있는 건을 지키려고.
 * 계약 특약(비급여 주사 특약 없음 등)만으로는 걸지 않는다: 같은 병원의 도수치료처럼 받을 돈이 있는 건까지 걸린다.
 */
import { koDate, won } from "../format";
import type { SkipReason, VisitKind } from "../types";

export type MayNotPaySource = "dept" | "checkup_hospital" | "history";

export interface MayNotPay {
  /** 왜 받지 못할 수도 있는지 한두 문장 */
  why: string;
  /** 서류를 떼기 전에 병원에 먼저 물어볼 말. 병원에서 받아 올 서류가 없으면 null */
  askFirst: string | null;
  /** 어느 단서로 걸었는지 (평가·화면 설명용) */
  source: MayNotPaySource;
}

/** 같은 병원·같은 진료과의 지난 진료 가운데 서류로 0원이 정해진 것 */
export interface ZeroPast {
  date: string;
  paid: number;
  zeroReason: SkipReason;
  /** 보상하지 않는 항목 이름 (없으면 빈 배열) */
  labels: readonly string[];
}

export interface MayNotPayInput {
  /** 찾을 때 아는 진료과 (카드 결제만으로 찾았고 병원에 진료과가 여럿이면 null) */
  dept: string | null;
  /** 그 병원의 진료과들 (병원을 모르면 빈 배열) */
  hospitalDepts: readonly string[];
  kind: VisitKind;
  /** 찾을 때의 낸 돈 */
  paid: number;
  /** 같은 병원·같은 진료과의 지난 0원 진료 (호출하는 쪽이 고른다) */
  zeroPast: readonly ZeroPast[];
  /** 병원에서 받아 와야 할 서류가 있는가 (없으면 askFirst 는 null) */
  needsHospitalDocs: boolean;
}

/** 모의 규칙 — 진료과만으로 거는 신호 */
export const MAY_NOT_PAY_DEPTS: Readonly<Record<string, { why: string; ask: string }>> = {
  건강검진: {
    why: "건강검진은 실손보험이 보상하지 않아요. 검진에서 병을 찾아 그 자리에서 치료했다면 그 치료는 받을 수 있어요.",
    ask: "서류를 떼기 전에 병원에 '건강검진이었는지, 진료였는지' 먼저 물어보세요.",
  },
  피부과: {
    why: "피부과는 미용 시술(점·주름·보톡스 등)이면 실손보험이 보상하지 않아요. 피부 질환 치료였다면 받을 수 있어요.",
    ask: "서류를 떼기 전에 병원에 '미용 시술이었는지, 피부 질환 치료였는지' 먼저 물어보세요.",
  },
};
/** 모의 규칙 — 진료과를 모르는 카드 결제가 이 금액 이상이고 병원에 건강검진 진료과가 있으면 검진이었을 수 있다고 본다 */
export const CHECKUP_SUSPECT_FROM = 200_000;
/** 모의 규칙 — 지난 0원 진료와 '낸 돈이 비슷하다'의 폭: 1,000원 또는 지난 진료 낸 돈의 10% 가운데 큰 쪽 */
export const SIMILAR_PAID_RATE = 0.1;
export const SIMILAR_PAID_MIN = 1_000;

const ZERO_LABEL: Partial<Record<SkipReason, string>> = {
  excluded_item: "보상하지 않는 항목",
  rider_missing: "가입하지 않은 특약의 항목",
};

export const similarPaid = (a: number, b: number) => Math.abs(a - b) <= Math.max(SIMILAR_PAID_MIN, b * SIMILAR_PAID_RATE);

export function mayNotPayOf(x: MayNotPayInput): MayNotPay | null {
  const ask = (text: string) => (x.needsHospitalDocs ? text : null);
  const dept = (x.dept ?? "").replace(/\s/g, "");
  const byDept = MAY_NOT_PAY_DEPTS[dept];
  if (byDept) return { why: byDept.why, askFirst: ask(byDept.ask), source: "dept" };

  if (!x.dept && x.kind === "outpatient" && x.paid >= CHECKUP_SUSPECT_FROM && x.hospitalDepts.includes("건강검진")) {
    return {
      why: `이 병원에는 건강검진 진료과가 있고 한 번에 낸 돈(${won(x.paid)})이 커서, 건강검진이었을 수 있어요. 건강검진은 실손보험이 보상하지 않아요. `
        + "진료나 입원이었다면 받을 수 있어요.",
      askFirst: ask("서류를 떼기 전에 병원에 '건강검진이었는지, 진료·입원이었는지' 먼저 물어보세요."),
      source: "checkup_hospital",
    };
  }

  const past = x.zeroPast
    .filter((p) => ZERO_LABEL[p.zeroReason] && similarPaid(x.paid, p.paid))
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (past) {
    const what = past.labels.length ? `${ZERO_LABEL[past.zeroReason]}(${[...new Set(past.labels)].join(", ")})` : ZERO_LABEL[past.zeroReason]!;
    return {
      why: `같은 병원에서 낸 돈이 비슷한 지난 진료(${koDate(past.date)}, ${won(past.paid)})를 서류로 읽어 보니 ${what}이라 받을 돈이 없었어요. `
        + "이번에도 같은 진료였다면 받을 돈이 없어요.",
      askFirst: ask("서류를 떼기 전에 병원에 이번 진료가 지난번과 같은 것이었는지 먼저 물어보세요."),
      source: "history",
    };
  }
  return null;
}
