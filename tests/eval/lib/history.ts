/**
 * 지난 판(코드)의 평가 수치 — 보고서에 '1차 전 · 1차 후 · 지금'을 나란히 적으려고 남긴다.
 * 같은 평가 집합(서류·사진 시드가 같음)을 그 판의 코드로 돌린 결과다. 손으로 옮겨 적은 숫자이므로, 평가 집합이 바뀌면(서류·시드·채점) 맞지 않는다 —
 * 그때는 이 표를 지우거나 그 판의 코드로 다시 재야 한다.
 *  - 1차 전: 검토 1차 수정 전의 코드(커밋 6ae80ee 의 src/lib/ocr). 1차 수정 담당이 같은 데이터로 옛 코드를 다시 돌려 잰 것(2026-11-29).
 *  - 1차 후: 1차 수정 뒤(커밋 fa59c10). docs/ocr-eval*.json 의 그때 값.
 */
import type { Ratio } from "@/app/lab/_lib/eval-report";

export interface HistoryRow {
  label: string;
  /** 깨끗한 이미지·사진 1~3단계의 자동 통과 [통과, 장수] */
  passByLevel: Ratio[];
  pass: Ratio;
  /** 통과한 서류 가운데 식별 항목이 틀린 것 */
  idWrong: Ratio;
  /** 통과한 금액 서류 가운데 금액이 틀린 것 */
  money: Ratio;
  /** 청구이음의 검사 뒤 통과한 서류 가운데 값이 틀린 것 */
  afterClaim: Ratio;
  /** 넘겨야 하는 경우 가운데 잘못 통과한 것 */
  mustRefer: Ratio;
  /** 틀리게 통과한 식별 항목의 항목별 수 */
  byField: Record<string, number>;
  /** 맞게 읽었는데 사람 확인으로 넘긴 항목의 수(오경보, 모든 단계 합) — 그 판의 코드로 낱장 기록을 남겨 센 것만 */
  falseAlarms?: Record<string, number>;
  /** 넘긴 까닭이 모두 오경보뿐이었던 장 / 넘기거나 거부한 장 (단계별) */
  onlyFalseAlarm?: Ratio[];
}

/** 사진 시드 짝("101,202") → 그 시드로 잰 지난 판의 수치 */
export const HISTORY: Record<string, HistoryRow[]> = {
  "101,202": [
    {
      label: "1차 전", passByLevel: [[65, 70], [65, 70], [61, 70], [57, 70]], pass: [248, 280], idWrong: [11, 248], money: [0, 174],
      afterClaim: [6, 243], mustRefer: [1, 38], byField: { hospitalName: 5, patientName: 5, kcd: 2 },
    },
    {
      label: "1차 후", passByLevel: [[61, 70], [65, 70], [54, 70], [37, 70]], pass: [217, 280], idWrong: [0, 217], money: [0, 149],
      afterClaim: [0, 217], mustRefer: [0, 38], byField: {},
      // 2차 수정 담당이 1차 후 코드로 같은 집합을 다시 읽어 센 것 (판정은 docs 의 그때 값과 한 장도 다르지 않았다)
      falseAlarms: {
        hospitalName: 19, patientName: 11, kcd: 10, totalAmount: 5, patientTotal: 5, fullSelf: 4, noncovered: 4, coveredSelf: 3, coveredInsurer: 3,
        periodStart: 3, receiptNo: 2, bizNo: 1,
      },
      onlyFalseAlarm: [[7, 9], [2, 5], [8, 16], [23, 33]],
    },
  ],
  "303,404": [
    {
      label: "1차 전", passByLevel: [[65, 70], [66, 70], [64, 70], [50, 70]], pass: [245, 280], idWrong: [8, 245], money: [0, 168],
      afterClaim: [5, 242], mustRefer: [1, 38], byField: { hospitalName: 3, patientName: 3, periodEnd: 1, kcd: 1 },
    },
    {
      label: "1차 후", passByLevel: [[61, 70], [61, 70], [62, 70], [33, 70]], pass: [217, 280], idWrong: [2, 217], money: [0, 152],
      afterClaim: [0, 215], mustRefer: [0, 38], byField: { patientName: 2 },
    },
  ],
};
