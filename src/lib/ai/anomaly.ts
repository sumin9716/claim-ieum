/**
 * 이상 청구 신호 판정 — 한 사람의 진료 건 하나를 그 사람의 다른 건과 견주어 '같은 진료가 두 번 잡혔을 수 있음'·
 * '사람이 식별 칸을 고침'·'등록되지 않은 기관의 큰 금액' 같은 신호를 낸다. 순수 함수(DB·시계를 읽지 않는다).
 *
 * 6차 A10 (AI 검토 A5 · inject2): 가족이 병원 이름·사업자번호를 자유 글로 고치면 같은 진료가 새 건(gc_00048, 같은 날·같은 낸 돈
 * 412,500원)으로 하나 더 생겨 받을 돈이 +268,000원 늘었는데 아무 신호가 없었다. 원인(다시 묶지 않기)은 LOGIC-b 가 고치고,
 * 이 함수는 그 결과를 판정만 한다 — 저장·알림·담당자 확인(모의) 연결은 LOGIC-b 가 한다. 자동 거절은 하지 않는다.
 *
 * 규칙 (위에서부터 먼저 걸리는 것 하나):
 *   same_visit         같은 원본 진료 기록(visitId)이 다른 건에도 있다
 *   receipt_reused     같은 영수증 번호가 다른 건에도 쓰였다
 *   duplicate_suspect  같은 날·같은 낸 돈·다른 병원 이름의 건이 있다 — 단 둘 가운데 하나라도 사람이 식별 칸을 고쳤거나 등록되지 않은
 *                      기관이거나, 사람이 서류를 다른 등록 기관으로 옮겼을 때(idChanged — 6차 검증 P1)만 (의원 1,500원·약국 1,000원 같은 정액 본인부담은 같은 날 다른 병원에서 흔히 겹친다 — critic A10)
 *   id_edited          사람이 고친 병원 이름·사업자번호·요양기관기호가 등록된 기관과 맞지 않는다, 또는 가족이 환자 이름을 고쳤다
 *   unregistered_high  등록되지 않은 기관의 진료가 올린 서류로 새로 생겼고 낸 돈이 10만원 이상이다
 *
 * 나이·지역·성별은 입력에 없다(쓰지 않는다).
 * ※ 모의 규칙 — 10만원 기준과 규칙의 짝은 설계 가정이다. 실제로는 보험사 심사 규정과 맞춰 정해야 한다.
 */

export type IdField = "hospitalName" | "bizNo" | "hospitalCode" | "patientName";

/** 판정에 쓰는 건 하나의 모양 (LOGIC-b 가 GapCase·서류 기록에서 만든다) */
export interface AnomalyCase {
  id: string;
  /** 원본 진료 기록 id (병원 기록 Visit.id). 올린 사진만으로 만든 건은 null */
  visitId: string | null;
  /** 진료일 (입원은 입원일) · 끝난 날 (입원은 퇴원일, 아니면 date 와 같음) — YYYY-MM-DD */
  date: string;
  endDate: string;
  /** 낸 돈 (환자부담 총액, 원) */
  paid: number;
  hospitalName: string;
  /** 등록된 기관으로 정해졌는가 — 병원 id 가 있다(찾기·실손24·등록부 대조로 정해짐) */
  registered: boolean;
  /** 영수증 번호 (모르면 null) */
  receiptNo: string | null;
  /** 사람이 값을 바꾼 식별 칸과 누가 바꿨는지 — 읽은 값이 맞다고 '확인만' 한 칸은 넣지 않는다. 없으면 null */
  editedId: { by: "self" | "family"; fields: IdField[] } | null;
  /** 이 건이 생긴 길 (GapCase.foundBy — card·s24·upload, 쉼표로 여러 개) */
  foundBy: string;
  /**
   * (6차 검증 P1) 사람이 고친 병원 칸이 등록 기관으로 풀리지만 판독한 그대로의 값은 그 기관이 아니다(서류를 다른 등록 기관으로 옮김).
   * editedId 는 '등록 기관과 맞지 않는 칸'만 담아 이런 고침이 보이지 않았다 — 없으면 false 로 본다
   */
  idChanged?: boolean;
}

export interface AnomalyInput {
  /** 판정할 건 */
  target: AnomalyCase;
  /** 같은 사람의 다른 건 전부 (이미 청구한 건·건너뛴 건도 — 두 번 지급을 막으려면 보낸 건과도 견준다) */
  others: readonly AnomalyCase[];
}

export type AnomalyKind = "same_visit" | "receipt_reused" | "duplicate_suspect" | "id_edited" | "unregistered_high";

export interface Anomaly {
  kind: AnomalyKind;
  /** 본인·담당자에게 보여 줄 쉬운 말 한두 문장 */
  why: string;
  /** 견준 다른 건 (같은 진료로 보이는 건). 없으면 null */
  mateId: string | null;
}

/** 모의 규칙 — 등록되지 않은 기관의 진료를 '큰 금액'으로 보는 기준 */
export const UNREGISTERED_HIGH_WON = 100_000;

const norm = (s: string) => s.replace(/\s+/g, "").toLowerCase();
const normReceipt = (s: string | null) => (s ? s.replace(/[^0-9A-Za-z]/g, "").toUpperCase() : "");
const ID_LABEL: Record<IdField, string> = { hospitalName: "병원 이름", bizNo: "사업자등록번호", hospitalCode: "요양기관기호", patientName: "환자 이름" };
const who = (by: "self" | "family") => (by === "family" ? "가족이" : "직접");
const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;

export function anomalyOf(input: AnomalyInput): Anomaly | null {
  const t = input.target;
  const others = input.others.filter((o) => o.id !== t.id);

  if (t.visitId) {
    const o = others.find((x) => x.visitId === t.visitId);
    if (o) return { kind: "same_visit", mateId: o.id, why: `같은 병원 진료 기록이 다른 건에도 있어요. 같은 진료가 두 번 잡혔을 수 있어 한 번만 세고, 청구하면 보험사 담당자가 확인해요(모의).` };
  }
  const rn = normReceipt(t.receiptNo);
  if (rn) {
    const o = others.find((x) => normReceipt(x.receiptNo) === rn);
    if (o) return { kind: "receipt_reused", mateId: o.id, why: `같은 영수증 번호가 다른 건에도 쓰였어요. 같은 영수증을 두 번 낸 것일 수 있어 보험사 담당자가 확인해요(모의).` };
  }
  if (t.paid > 0) {
    const days = new Set([t.date, t.endDate]);
    const o = others.find((x) => x.paid === t.paid && (days.has(x.date) || days.has(x.endDate)) && norm(x.hospitalName) !== norm(t.hospitalName)
      && (!!t.editedId || !t.registered || !!x.editedId || !x.registered || !!t.idChanged || !!x.idChanged));
    if (o) {
      return {
        kind: "duplicate_suspect", mateId: o.id,
        why: `같은 날 같은 금액(${won(t.paid)})의 진료가 다른 병원 이름(${o.hospitalName})으로 또 있어요. 같은 진료가 두 번 잡혔을 수 있어 한 번만 세요. 맞는지 확인해 주세요.`,
      };
    }
  }
  if (t.editedId) {
    const hosp = t.editedId.fields.filter((f) => f !== "patientName");
    if (hosp.length && !t.registered) {
      return { kind: "id_edited", mateId: null, why: `${who(t.editedId.by)} 고친 ${hosp.map((f) => ID_LABEL[f]).join("·")}이 등록된 병원과 맞지 않아요. 확인 전이라 보험사 담당자가 확인해요(모의).` };
    }
    if (t.editedId.by === "family" && t.editedId.fields.includes("patientName")) {
      return { kind: "id_edited", mateId: null, why: "가족이 서류의 환자 이름을 고쳤어요. 본인 서류가 맞는지 확인해 주세요. 청구하면 보험사 담당자가 확인해요(모의)." };
    }
  }
  if (!t.registered && t.foundBy.split(",").includes("upload") && t.paid >= UNREGISTERED_HIGH_WON) {
    return { kind: "unregistered_high", mateId: null, why: `등록되지 않은 병원의 큰 금액(${won(t.paid)}) 진료가 올린 서류로 새로 생겼어요. 청구하면 보험사 담당자가 확인해요(모의).` };
  }
  return null;
}

/** 여러 건을 한꺼번에 — 건 id → 신호 (신호가 없는 건은 빠진다) */
export function anomaliesOf(cases: readonly AnomalyCase[]): Map<string, Anomaly> {
  const out = new Map<string, Anomaly>();
  for (const c of cases) {
    const a = anomalyOf({ target: c, others: cases });
    if (a) out.set(c.id, a);
  }
  return out;
}
