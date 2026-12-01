/**
 * 검산·교정 — 금액은 검산식을 통과한 것만 믿는다.
 *
 *   E1  진료비 총액   = 본인부담금 + 공단부담금 + 전액본인부담 + 비급여
 *   E2  환자부담 총액 = 본인부담금 + 전액본인부담 + 비급여
 *
 * 어긋날 때의 순서:
 *  1) 같은 값을 달리 읽은 결과(칸을 다시 읽은 값, '계' 행, 공단부담 총액·납부할 금액 칸)를 넣어 식이 모두 맞는 조합이 하나뿐이면 그 값을 쓴다.
 *  2) 한 항목만 틀렸다고 보고 나머지에서 역산한 값이 그 항목의 OCR 글자와 "혼동 가능한 한두 자리 차이"이고,
 *     그런 후보가 정확히 하나일 때만 바로잡는다(origin "repaired", 확신도 70). 실측에서 이 조건이면 잘못 고친 것이 0건이었다.
 *  3) 그렇게 설명되지 않으면 고치지 않고 검산을 실패로 둔다 — 사람이 본다.
 * 읽지 못한 항목이 하나뿐이면 식으로 채우되(origin "derived"), 그 값을 따로 확인해 줄 식이 없으면 확신도를 60 아래로 둔다.
 */
import type { FieldOrigin, OcrCheck } from "../types";
import { josa } from "../format";

export type MoneyKey = "coveredSelf" | "coveredInsurer" | "fullSelf" | "noncovered" | "totalAmount" | "patientTotal";

export const MONEY_KEYS: readonly MoneyKey[] = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"];

export const MONEY_LABEL: Record<MoneyKey, string> = {
  coveredSelf: "본인부담금", coveredInsurer: "공단부담금", fullSelf: "전액본인부담", noncovered: "비급여",
  totalAmount: "진료비 총액", patientTotal: "환자부담 총액",
};

export interface MoneyIn {
  value: number | null;
  /** OCR 이 읽은 글자 (교정할 때 견준다) */
  raw: string | null;
  confidence: number;
  origin: FieldOrigin;
  /** 같은 칸을 달리 읽은 값 (다시 읽기) */
  alts?: number[];
  /** 같은 금액이 다른 자리에서 나온 값 (항목 행의 합, '계' 행, 공단부담 총액·납부할 금액 칸) — 쓰게 되면 origin 은 "derived" */
  elsewhere?: number[];
}

export interface MoneyOut { value: number | null; confidence: number; origin: FieldOrigin; raw: string | null }

export interface VerifyOpts {
  /** 환자부담 총액이 서류에 인쇄돼 있는가 (세부산정내역에는 없다 — 세 금액의 합으로 계산한다) */
  hasPatientTotal: boolean;
  /** 낮은 품질의 사진에서는 글자 혼동 교정을 하지 않는다 (잘못 고칠 위험이 실측에서 확인됐다) */
  allowRepair: boolean;
  /** 다른 근거로 확인된 항목 (세부내역 줄의 합과 같다, 공단부담 총액 칸과 같다 …) — 교정 후보에서 뺀다 */
  anchored?: Partial<Record<MoneyKey, boolean>>;
}

/** OCR 이 서로 잘못 읽기 쉬운 숫자 쌍 (실측 상위: 6↔8, 9↔0, 0↔6, 3↔4, 8↔4·5, 2↔8, 7↔2, 5↔6 + 흔히 드는 0↔8, 1↔7, 3↔8) */
const CONFUSABLE = new Set([
  "08", "06", "09", "68", "69", "56", "58", "38", "39", "34", "48", "28", "27", "17", "14", "35",
].flatMap((p) => [p, p[1] + p[0]]));

/**
 * 두 숫자열이 "혼동 가능한 한두 자리 차이"인가.
 * - 길이가 같고 한두 자리만 다르며, 다른 자리마다 혼동 쌍이다 (0↔8, 1↔7, 3↔8, 5↔6 …)
 * - 한 자리가 빠지거나 덧붙었다 (쉼표가 숫자로 읽힘, 같은 숫자가 겹쳐 하나로 읽힘, '원' 이 8 로 붙음)
 */
export function confusable(ocr: string, want: string): boolean {
  const a = ocr.replace(/\D/g, ""), b = want.replace(/\D/g, "");
  if (!a || !b || a === b) return false;
  if (a.length === b.length) {
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
      if (a[i] === b[i]) continue;
      if (!CONFUSABLE.has(a[i] + b[i])) return false;
      if (++diff > 2) return false;
    }
    return true;
  }
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  if (long.length - short.length !== 1) return false;
  for (let i = 0; i < long.length; i++) if (long.slice(0, i) + long.slice(i + 1) === short) return true;
  return false;
}

/** 금액 글: 30200 → "30,200원" (검산 사유에 쓴다) */
export const won = (n: number) => `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}원`;

type Vals = Record<MoneyKey, number | null>;

function equations(v: Vals, hasP: boolean): { e1: boolean | null; e2: boolean | null } {
  const { coveredSelf: s, coveredInsurer: i, fullSelf: f, noncovered: n, totalAmount: t, patientTotal: p } = v;
  const e1 = s === null || i === null || f === null || n === null || t === null ? null : s + i + f + n === t;
  const e2 = !hasP ? true : s === null || f === null || n === null || p === null ? null : s + f + n === p;
  return { e1, e2 };
}

/**
 * 금액 여섯 항목의 검산과 교정. 순수 함수 — 읽은 값만 받아 판단한다.
 */
export function verifyMoney(input: Record<MoneyKey, MoneyIn>, o: VerifyOpts): { fields: Record<MoneyKey, MoneyOut>; checks: OcrCheck[] } {
  const keys = o.hasPatientTotal ? MONEY_KEYS : MONEY_KEYS.filter((k) => k !== "patientTotal");
  const out = {} as Record<MoneyKey, MoneyOut>;
  for (const k of MONEY_KEYS) out[k] = { value: input[k].value, confidence: input[k].confidence, origin: input[k].origin, raw: input[k].raw };
  const vals = (): Vals => Object.fromEntries(MONEY_KEYS.map((k) => [k, out[k].value])) as Vals;
  const notes: string[] = [];

  const nulls = () => keys.filter((k) => out[k].value === null);
  let eq = equations(vals(), o.hasPatientTotal);

  // ── 1) 달리 읽은 값으로 식이 맞는 조합이 하나뿐이면 그것을 쓴다 ──
  if (!nulls().length && (eq.e1 === false || eq.e2 === false)) {
    const options = keys.map((k) => [...new Set([input[k].value as number, ...(input[k].alts ?? []), ...(input[k].elsewhere ?? [])])]);
    const isReread = (k: MoneyKey, v: number) => (input[k].alts ?? []).includes(v);
    const total = options.reduce((n, list) => n * list.length, 1);
    if (total > 1 && total <= 4096) {
      const hits: { pick: number[]; changes: number }[] = [];
      const idx = new Array<number>(keys.length).fill(0);
      for (let c = 0; c < total; c++) {
        let r = c;
        for (let i = 0; i < keys.length; i++) { idx[i] = r % options[i].length; r = Math.floor(r / options[i].length); }
        const v = vals();
        keys.forEach((k, i) => { v[k] = options[i][idx[i]]; });
        const e = equations(v, o.hasPatientTotal);
        if (e.e1 && e.e2) hits.push({ pick: [...idx], changes: idx.filter((x) => x > 0).length });
      }
      const least = Math.min(...hits.map((h) => h.changes));
      const best = hits.filter((h) => h.changes === least);
      if (best.length === 1) {
        keys.forEach((k, i) => {
          if (!best[0].pick[i]) return;
          const v = options[i][best[0].pick[i]];
          // 다시 읽은 값이면 글자를 읽은 것(ocr), 다른 자리의 값을 가져온 것이면 계산한 것(derived). 어느 쪽이든 확신도는 중간으로 둔다
          const reread = isReread(k, v);
          notes.push(reread
            ? `${josa(MONEY_LABEL[k], "을/를")} 다시 읽은 값 ${won(v)}으로 맞췄어요`
            : `${josa(MONEY_LABEL[k], "은/는")} 서류의 다른 자리에 찍힌 값 ${won(v)}으로 맞췄어요`);
          out[k] = { value: v, confidence: 75, origin: reread ? "ocr" : "derived", raw: input[k].raw };
        });
        eq = equations(vals(), o.hasPatientTotal);
      }
    }
  }

  // ── 2) 읽지 못한 항목이 하나뿐이면 식으로 채운다 ──
  // 본인부담금·전액본인부담·비급여 가운데 하나를 채우면 두 식이 그 값으로 '맞게' 되므로, 나머지 두 금액이 틀려도 식은 잡지 못한다.
  // 그 둘을 다른 근거(항목 행의 열 합, 같은 값이 찍힌 다른 칸)로 확인하지 못했으면 채운 값과 그 둘을 모두 60 미만으로 둔다.
  let unconfirmed: MoneyKey[] = [];
  const missing = nulls();
  if (missing.length === 1) {
    const k = missing[0];
    const v = vals();
    const sum3 = (v.coveredSelf ?? 0) + (v.fullSelf ?? 0) + (v.noncovered ?? 0);
    let value: number | null = null;
    let conf = 55;
    if (k === "totalAmount") {
      // 세 금액은 E2 가 확인해 주지만 공단부담금은 확인해 줄 식이 없다
      if (eq.e2 === true) { value = sum3 + (v.coveredInsurer as number); conf = o.hasPatientTotal && o.anchored?.coveredInsurer ? 80 : 55; }
    } else if (k === "patientTotal") {
      if (eq.e1 === true) { value = sum3; conf = 80; }
    } else if (k === "coveredInsurer") {
      if (eq.e2 === true && v.totalAmount !== null) { value = v.totalAmount - sum3; conf = o.hasPatientTotal && o.anchored?.totalAmount ? 80 : 55; }
    } else if (o.hasPatientTotal) {
      // 본인부담금·전액본인부담·비급여: 두 식이 같은 값을 가리켜야 한다
      const fromP = (v.patientTotal as number) - sum3;
      const fromT = (v.totalAmount as number) - (v.coveredInsurer as number) - sum3;
      // fromP === fromT 는 '환자부담 총액 = 진료비 총액 − 공단부담금' 만 확인한다. 남은 두 금액은 따로 확인돼야 75 를 준다
      const others = (["coveredSelf", "fullSelf", "noncovered"] as const).filter((x) => x !== k);
      const sure = others.every((x) => o.anchored?.[x]);
      if (fromP === fromT) { value = fromP; conf = sure ? 75 : 55; if (!sure) unconfirmed = [...others]; }
    } else if (v.totalAmount !== null && v.coveredInsurer !== null) {
      value = v.totalAmount - v.coveredInsurer - sum3;
    }
    if (value !== null && value >= 0) {
      out[k] = { value, confidence: conf, origin: "derived", raw: input[k].raw };
      notes.push(`${josa(MONEY_LABEL[k], "은/는")} 읽지 못해 다른 금액에서 계산했어요 (${won(value)})`);
      eq = equations(vals(), o.hasPatientTotal);
    } else unconfirmed = [];
  }

  // ── 3) 한 항목의 글자 혼동으로 설명되면 바로잡는다 ──
  let repaired: MoneyKey | null = null;
  let repairNote = "";
  if (!nulls().length && (eq.e1 === false || eq.e2 === false)) {
    const v = vals() as Record<MoneyKey, number>;
    const sum3 = v.coveredSelf + v.fullSelf + v.noncovered;
    const cands: { key: MoneyKey; value: number }[] = [];
    const consider = (key: MoneyKey, value: number) => {
      if (value < 0 || value === v[key] || o.anchored?.[key]) return;
      if (out[key].origin !== "ocr") return;
      if (confusable(String(input[key].raw ?? v[key]), String(value)) || confusable(String(v[key]), String(value))) cands.push({ key, value });
    };
    if (o.hasPatientTotal) {
      if (eq.e1 === false && eq.e2 === true) {
        // 세 금액과 환자부담 총액은 서로 맞는다 → 공단부담금이나 진료비 총액이 틀렸다
        consider("coveredInsurer", v.totalAmount - sum3);
        consider("totalAmount", sum3 + v.coveredInsurer);
      } else if (eq.e1 === true && eq.e2 === false) {
        consider("patientTotal", sum3);
      } else if (v.totalAmount - v.coveredInsurer === v.patientTotal) {
        // 두 식이 같은 만큼 어긋난다 → 세 금액 가운데 하나가 틀렸다
        const d = v.patientTotal - sum3;
        consider("coveredSelf", v.coveredSelf + d);
        consider("fullSelf", v.fullSelf + d);
        consider("noncovered", v.noncovered + d);
      }
    } else {
      const d = v.totalAmount - v.coveredInsurer - sum3;
      consider("coveredSelf", v.coveredSelf + d);
      consider("coveredInsurer", v.coveredInsurer + d);
      consider("fullSelf", v.fullSelf + d);
      consider("noncovered", v.noncovered + d);
      consider("totalAmount", sum3 + v.coveredInsurer);
    }
    if (cands.length === 1 && o.allowRepair) {
      const c = cands[0];
      repairNote = `${MONEY_LABEL[c.key]} ${won(v[c.key])} → ${won(c.value)} (글자 혼동으로 보고 검산식으로 바로잡음)`;
      out[c.key] = { value: c.value, confidence: 70, origin: "repaired", raw: input[c.key].raw };
      repaired = c.key;
      eq = equations(vals(), o.hasPatientTotal);
    } else if (cands.length === 1) notes.push("사진 품질이 낮아 검산식으로 고치지 않았어요");
    else if (cands.length > 1) notes.push("고칠 후보가 여럿이라 고치지 않았어요");
  }

  // 세부산정내역: 환자부담 총액은 인쇄되지 않으므로 세 금액의 합으로 계산해 둔다
  if (!o.hasPatientTotal) {
    const v = vals();
    if (v.coveredSelf !== null && v.fullSelf !== null && v.noncovered !== null) {
      const conf = Math.min(out.coveredSelf.confidence, out.fullSelf.confidence, out.noncovered.confidence);
      out.patientTotal = { value: v.coveredSelf + v.fullSelf + v.noncovered, confidence: conf, origin: "derived", raw: null };
    } else out.patientTotal = { value: null, confidence: 0, origin: "derived", raw: null };
  }

  // ── 확신도: 검산을 통과한 금액은 올리고, 걸린 금액은 60 미만으로 ──
  const v = vals();
  const e1Keys: MoneyKey[] = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount"];
  const e2Keys: MoneyKey[] = ["coveredSelf", "fullSelf", "noncovered", "patientTotal"];
  const allOk = eq.e1 === true && eq.e2 === true;
  for (const k of MONEY_KEYS) {
    const f = out[k];
    if (f.value === null) { f.confidence = 0; continue; }
    const inE1 = e1Keys.includes(k), inE2 = o.hasPatientTotal && e2Keys.includes(k);
    const failed = (inE1 && eq.e1 !== true) || (inE2 && eq.e2 !== true);
    if (failed) f.confidence = Math.min(f.confidence, 55);
    else if (unconfirmed.includes(k)) f.confidence = Math.min(f.confidence, 55);
    else if (allOk && f.origin === "ocr") {
      // 두 식에 모두 걸리는 금액은 서로 다른 두 합계가 확인해 준 값이다
      f.confidence = Math.max(f.confidence, o.hasPatientTotal && inE1 && inE2 ? 92 : 88);
    }
    f.confidence = Math.round(f.confidence);
  }

  const sumText = (ks: MoneyKey[]) => ks.map((k) => (v[k] === null ? "?" : won(v[k] as number))).join(" + ");
  const checks: OcrCheck[] = [];
  checks.push({
    id: "sum_total",
    label: "진료비 총액 = 본인부담금 + 공단부담금 + 전액본인부담 + 비급여",
    ok: eq.e1 === true,
    detail: eq.e1 === null
      ? "읽지 못한 금액이 있어 확인하지 못했어요"
      : `${sumText(["coveredSelf", "coveredInsurer", "fullSelf", "noncovered"])} ${eq.e1 ? "=" : "≠"} ${v.totalAmount === null ? "?" : won(v.totalAmount)}`,
  });
  if (o.hasPatientTotal) {
    checks.push({
      id: "sum_patient",
      label: "환자부담 총액 = 본인부담금 + 전액본인부담 + 비급여",
      ok: eq.e2 === true,
      detail: eq.e2 === null
        ? "읽지 못한 금액이 있어 확인하지 못했어요"
        : `${sumText(["coveredSelf", "fullSelf", "noncovered"])} ${eq.e2 ? "=" : "≠"} ${v.patientTotal === null ? "?" : won(v.patientTotal)}`,
    });
  }
  if (repaired) checks.push({ id: "repair", label: "검산식으로 바로잡은 금액", ok: true, detail: repairNote });
  for (const n of notes) checks.push({ id: "note", label: "금액 확인", ok: true, detail: n });
  return { fields: out, checks };
}
