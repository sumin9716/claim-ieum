/**
 * 세부산정내역의 줄(항목 꼬리표) → 보상 제외 금액과 3대 비급여 금액. 순수 함수.
 *
 * 실손 표준약관의 '보상하지 않는 사항'을 줄인 모의 규칙이다(금감원 금융꿀팁 '실손의료보험 보장이 되는 항목과
 * 안되는 항목' 등 — research_coverage.md). 꼬리표는 추정이라, 치료 목적이었다면 실제로는 보상될 수 있다.
 *
 *   nutrition·cosmetic·checkup·vaccine·certificate  낸 돈 전부 제외 (영양제, 외모개선, 건강검진, 예방접종, 제증명료)
 *   dental_noncovered·oriental_noncovered           비급여만 제외 (치과·한방은 급여 본인부담분만 보상)
 *   upper_room                                      상급병실료 차액은 절반만 보상, 그것도 하루 평균 10만원까지 → 나머지 제외
 *   manual·injection·mri                            3대 비급여 — 제외가 아니라 특약 계산으로 넘긴다(비급여 금액만)
 */
import type { ItemTag } from "../types";

/** 상급병실료 차액: 보상 비율(%)과 하루 평균 한도 */
export const UPPER_ROOM_PCT = 50;
export const UPPER_ROOM_PER_DAY = 100_000;

export const EXCLUDED_TAG_LABEL: Record<Exclude<ItemTag, "manual" | "injection" | "mri">, string> = {
  nutrition: "영양제·비타민 주사",
  cosmetic: "미용·외모개선 시술",
  checkup: "건강검진",
  vaccine: "예방접종",
  dental_noncovered: "치과 비급여 치료",
  oriental_noncovered: "한방 비급여 치료",
  certificate: "진단서 등 증명서 발급비",
  upper_room: "상급병실료 차액 가운데 보상되지 않는 부분",
};

export interface TaggedItem {
  tag: ItemTag | null;
  noncovered: number;
  coveredSelf?: number;
  fullSelf?: number;
  /** 일수 (상급병실료 한도 계산용). 없으면 1일 */
  days?: number;
}

export interface TagAmounts {
  /** 보상 제외로 본 금액 */
  excluded: number;
  /** 3대 비급여 금액 (비급여분) */
  manual: number;
  injection: number;
  mri: number;
  /** 보상 제외 내역 — 화면에 사유로 보여 준다 */
  reasons: { tag: ItemTag; label: string; amount: number }[];
}

/** 세부 항목들을 훑어 RuleCase(GapCase)의 excluded·manual·injection·mri 를 만든다 */
export function tagAmounts(items: readonly TaggedItem[]): TagAmounts {
  const out: TagAmounts = { excluded: 0, manual: 0, injection: 0, mri: 0, reasons: [] };
  const byTag = new Map<ItemTag, number>();
  for (const it of items) {
    if (!it.tag) continue;
    const non = Math.max(0, it.noncovered);
    const all = non + Math.max(0, it.coveredSelf ?? 0) + Math.max(0, it.fullSelf ?? 0);
    let excluded = 0;
    switch (it.tag) {
      case "manual": out.manual += non; break;
      case "injection": out.injection += non; break;
      case "mri": out.mri += non; break;
      case "dental_noncovered":
      case "oriental_noncovered": excluded = non; break;
      case "upper_room": {
        const paidBack = Math.min(Math.floor((non * UPPER_ROOM_PCT) / 100), UPPER_ROOM_PER_DAY * Math.max(1, it.days ?? 1));
        excluded = non - paidBack;
        break;
      }
      default: excluded = all;
    }
    if (excluded > 0) byTag.set(it.tag, (byTag.get(it.tag) ?? 0) + excluded);
    out.excluded += excluded;
  }
  for (const [tag, amount] of byTag) {
    out.reasons.push({ tag, label: EXCLUDED_TAG_LABEL[tag as keyof typeof EXCLUDED_TAG_LABEL], amount });
  }
  return out;
}
