/**
 * 통원 1회 묶기 — 순수 함수.
 *
 * 실손 표준약관은 "하나의 상해·질병으로 하루에 같은 치료를 목적으로" 여러 번 통원하거나 조제받으면
 * 1회의 외래·1건의 처방으로 보고 공제와 한도를 한 번만 적용한다. 그래서 계산 전에 진료 건을 묶는다.
 *
 *  - 같은 날 + 같은 질병(질병분류기호)인 외래·약국 건은 한 묶음.
 *  - 질병분류기호는 영수증에 없고 처방전·확인서에만 있어 모르는 건이 많다. 그럴 때는
 *    같은 처방전(교부번호 rxNo)으로 이어진 외래·약국, 그것도 없으면 같은 날의 외래·약국 한 쌍을 묶는다(추정).
 *  - 같은 처방전의 조제는 조제일이 달라도 처방일의 외래와 한 묶음이다 (4세대 약관: 처방일자 기준 합산).
 *  - 입원은 건마다 따로.
 *
 * 묶음 안에서 공제를 몇 번 하느냐는 약관 판마다 다르다 → deductionUnits().
 *   2·3세대: 외래 묶음과 처방 묶음을 각각 공제 / 4세대·노후실손: 외래+약국을 합쳐 한 번 / 유병력자: 약국 미보장
 */
import type { GapCase, HospitalType, VisitKind } from "../types";
import type { PharmacyRule } from "./plans";

/** 보험금 계산에 필요한 최소한의 진료 건 (청구이음이 GapCase 에서 만들어 넘긴다) */
export interface RuleCase {
  id: string;
  kind: VisitKind;
  /** 모르면 null — 의원 기준으로 계산하고 주의 문구를 붙인다 */
  hospitalType: HospitalType | null;
  date: string;
  endDate: string;
  kcd: string | null;
  /** 묶음 번호. 비어 있으면 혼자인 건으로 본다 */
  groupKey: string;
  /** 급여 본인부담금 · 급여 전액본인부담 · 비급여 */
  coveredSelf: number;
  fullSelf: number;
  noncovered: number;
  /** 보상 제외로 본 금액과 3대 비급여 금액 — 모두 비급여 금액 안에 들어 있는 값 */
  excluded: number;
  manual: number;
  injection: number;
  mri: number;
  /** 처방전 교부번호 (알 때만). 묶음 번호를 만들 때 쓴다 */
  rxNo?: string | null;
}

/** 서류를 읽어 금액이 채워진 GapCase → RuleCase. 아직 급여·비급여를 모르면 null (그때는 roughEstimate 를 쓴다) */
export function ruleCaseOf(c: GapCase, rxNo?: string | null): RuleCase | null {
  if (c.coveredSelf == null || c.fullSelf == null || c.noncovered == null) return null;
  return {
    id: c.id, kind: c.kind, hospitalType: c.hospitalType, date: c.date, endDate: c.endDate, kcd: c.kcd,
    groupKey: c.groupKey, coveredSelf: c.coveredSelf, fullSelf: c.fullSelf, noncovered: c.noncovered,
    excluded: c.excluded, manual: c.manual, injection: c.injection, mri: c.mri, rxNo: rxNo ?? null,
  };
}

/** 묶음 번호를 만드는 데 필요한 것만 */
export interface GroupSeed {
  id: string;
  kind: VisitKind;
  date: string;
  kcd?: string | null;
  rxNo?: string | null;
}

/**
 * 질병분류기호를 '같은 질병'으로 견줄 수 있게 줄인다: 대문자, 점·공백 제거, 앞 3자리(예: M17.1 → M17).
 * 약관의 '하나의 질병'은 의학적으로 판단하지만 여기서는 3단위 분류가 같으면 같은 질병으로 본다(모의 규칙).
 */
export function kcdGroup(kcd: string | null | undefined): string | null {
  const s = (kcd ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return s.length >= 3 ? s.slice(0, 3) : null;
}

/**
 * 진료 건들의 묶음 번호를 정한다. 돌려주는 값: 건 id → 묶음 번호.
 * 같은 입력이면 순서와 상관없이 같은 결과가 나온다.
 */
export function assignGroupKeys(cases: readonly GroupSeed[]): Map<string, string> {
  const sorted = [...cases].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  // 정렬에서 앞선(날짜가 이르고 id 가 작은) 건이 묶음의 대표가 된다
  const order = new Map(sorted.map((c, i) => [c.id, i]));
  const union = (a: string, b: string) => {
    const ra = find(a), rb = find(b);
    if (ra === rb) return;
    if (order.get(ra)! <= order.get(rb)!) parent.set(rb, ra); else parent.set(ra, rb);
  };
  for (const c of sorted) parent.set(c.id, c.id);

  const visits = sorted.filter((c) => c.kind !== "inpatient");

  // ① 같은 날 + 같은 질병
  const byDisease = new Map<string, string>();
  for (const c of visits) {
    const k = kcdGroup(c.kcd);
    if (!k) continue;
    const key = `${c.date}|${k}`;
    const first = byDisease.get(key);
    if (first) union(first, c.id); else byDisease.set(key, c.id);
  }
  // ② 같은 처방전 (조제일이 달라도 처방한 외래와 한 묶음)
  const byRx = new Map<string, string>();
  for (const c of visits) {
    if (!c.rxNo) continue;
    const first = byRx.get(c.rxNo);
    if (first) union(first, c.id); else byRx.set(c.rxNo, c.id);
  }
  // ③ 아직 혼자인 약국 건(질병도 처방전도 모름)은 같은 날 외래 묶음 가운데 약국이 없는 것과 짝짓는다
  const byDate = new Map<string, GroupSeed[]>();
  for (const c of visits) byDate.set(c.date, [...(byDate.get(c.date) ?? []), c]);
  for (const day of byDate.values()) {
    const members = (root: string) => day.filter((c) => find(c.id) === root);
    const lonely = day.filter((c) => c.kind === "pharmacy" && !kcdGroup(c.kcd) && !c.rxNo && members(find(c.id)).length === 1);
    for (const p of lonely) {
      const open = day.filter((c) =>
        c.kind === "outpatient" && find(c.id) !== find(p.id) && !members(find(c.id)).some((m) => m.kind === "pharmacy"));
      // 처방전을 낸 외래(rxNo 가 있는 건)가 있으면 그쪽이 약국의 짝일 가능성이 높다
      const target = open.find((c) => !!c.rxNo) ?? open[0];
      if (target) union(target.id, p.id);
    }
  }

  const out = new Map<string, string>();
  for (const c of sorted) {
    if (c.kind === "inpatient") { out.set(c.id, `in:${c.id}`); continue; }
    const root = find(c.id);
    const head = sorted[order.get(root)!];
    const mates = visits.filter((m) => find(m.id) === root);
    const kcd = mates.map((m) => kcdGroup(m.kcd)).filter((k): k is string => !!k).sort()[0];
    const rx = mates.map((m) => m.rxNo).filter((r): r is string => !!r).sort()[0];
    out.set(c.id, kcd ? `${head.date}:${kcd}` : rx ? `${head.date}:rx:${rx}` : `${head.date}:${head.id}`);
  }
  return out;
}

/** 묶음 번호를 채운 사본을 돌려준다 */
export function withGroupKeys<T extends GroupSeed>(cases: readonly T[]): (T & { groupKey: string })[] {
  const keys = assignGroupKeys(cases);
  return cases.map((c) => ({ ...c, groupKey: keys.get(c.id)! }));
}

export interface CaseGroup<T = RuleCase> {
  key: string;
  /** 묶음의 첫 진료일 · 마지막 날 */
  date: string;
  endDate: string;
  /** visit: 통원 묶음(외래·약국) / inpatient: 입원 */
  kind: "visit" | "inpatient";
  members: T[];
}

/** groupKey 가 같은 건끼리 모은다. groupKey 가 비어 있는 건은 혼자 한 묶음. 날짜순으로 돌려준다 */
export function groupCases<T extends { id: string; kind: VisitKind; date: string; endDate: string; groupKey: string }>(
  cases: readonly T[],
): CaseGroup<T>[] {
  const map = new Map<string, T[]>();
  for (const c of cases) {
    const key = c.groupKey || `solo:${c.id}`;
    map.set(key, [...(map.get(key) ?? []), c]);
  }
  const groups: CaseGroup<T>[] = [];
  for (const [key, list] of map) {
    const members = [...list].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    groups.push({
      key,
      date: members[0].date,
      endDate: members.reduce((m, c) => ((c.endDate || c.date) > m ? (c.endDate || c.date) : m), members[0].date),
      kind: members.every((c) => c.kind === "inpatient") ? "inpatient" : "visit",
      members,
    });
  }
  return groups.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}

/**
 * 공제를 한 번 적용하는 단위.
 * visit: 외래+약국 합산 통원 1회 / outpatient: 외래 1회 / pharmacy: 처방 1건 /
 * inpatient: 입원 1건 / uncovered: 보장하지 않는 처방조제
 */
export interface DeductionUnit<T> {
  type: "visit" | "outpatient" | "pharmacy" | "inpatient" | "uncovered";
  members: T[];
}

/** 묶음을 약관 판의 약국 처리 방식에 따라 공제 단위로 나눈다 */
export function deductionUnits<T extends { kind: VisitKind }>(
  members: readonly T[], pharmacyMode: PharmacyRule["mode"],
): DeductionUnit<T>[] {
  const of = (k: VisitKind) => members.filter((m) => m.kind === k);
  const units: DeductionUnit<T>[] = [];
  const push = (type: DeductionUnit<T>["type"], list: T[]) => { if (list.length) units.push({ type, members: list }); };
  if (pharmacyMode === "merged") {
    push("visit", members.filter((m) => m.kind !== "inpatient"));
  } else {
    push("outpatient", of("outpatient"));
    push(pharmacyMode === "none" ? "uncovered" : "pharmacy", of("pharmacy"));
  }
  push("inpatient", of("inpatient"));
  return units;
}
