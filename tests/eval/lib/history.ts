/**
 * 지난 판(코드)의 평가 수치 — 보고서에 '1차 전 · 1차 후 · 2차 후 · 3차 후 · 지금(4차 후)'을 나란히 적으려고 남긴다.
 * 같은 평가 집합(서류·사진 시드가 같음)을 그 판의 코드로 돌린 결과다. 손으로 옮겨 적은 숫자이므로, 평가 집합이 바뀌면(서류·시드·채점) 맞지 않는다 —
 * 그때는 이 표를 지우거나 그 판의 코드로 다시 재야 한다.
 *  - 1차 전: 검토 1차 수정 전의 코드(커밋 6ae80ee 의 src/lib/ocr). 1차 수정 담당이 같은 데이터로 옛 코드를 다시 돌려 잰 것(2026-11-29).
 *  - 1차 후: 1차 수정 뒤(커밋 fa59c10). docs/ocr-eval*.json 의 그때 값.
 *  - 2차 후: 2차 수정 뒤(커밋 65fee96). docs/ocr-eval.json·docs/ocr-eval-heldout.json 의 그때 값(오경보 수는 그 파일의 reviewCauses).
 *    2차 재검증자가 같은 코드로 조정 집합을 다시 돌려 판정이 한 장도 다르지 않음을 확인했다.
 * 시드 505·606(3차 수정의 보류 집합)은 3차에서 처음 정한 시드다. '2차 후' 행은 3차 담당이 규칙을 다 고치고 3차 코드로 한 번 잰 **뒤에**,
 * src/lib/ocr/fields.ts 만 2차 판(커밋 65fee96)으로 바꿔 끼워 같은 집합을 잰 것이다(3차의 다른 OCR 변경은 그 파일의 기관 이름 변형뿐이라 2차 판정과 같다).
 * 기준값을 보려는 것이고, 이 결과를 보고 규칙을 고치지 않았다. 1차 전·1차 후는 재지 않았다.
 *  - 3차 후: 3차 수정 뒤(커밋 117d722). docs/ocr-eval*.json 의 그때 값. 4차 수정은 OCR 판독 코드를 바꾸지 않았고(청구이음의 기관 확인만 더함, R4-7),
 *    그래서 4차 후(지금)의 OCR 판정 수치는 이 행과 같고 '청구이음 검사 뒤' 수치만 다르다. 505·606 은 4차에서 이 결과를 보고 청구이음 규칙을 더했으므로
 *    그 뒤로는 보류 집합이 아니다.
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
    {
      label: "2차 후", passByLevel: [[67, 70], [66, 70], [63, 70], [45, 70]], pass: [241, 280], idWrong: [1, 241], money: [0, 160],
      afterClaim: [0, 240], mustRefer: [0, 38], byField: { patientName: 1 },
      falseAlarms: {
        hospitalName: 9, patientName: 8, totalAmount: 2, patientTotal: 2, fullSelf: 1, noncovered: 1, kcd: 1, receiptNo: 1, periodStart: 1,
      },
      onlyFalseAlarm: [[3, 3], [1, 4], [1, 7], [14, 25]],
    },
    {
      // 3차 수정 뒤(커밋 117d722) — 조정 집합의 판정은 2차 후와 한 장도 다르지 않았다
      label: "3차 후", passByLevel: [[67, 70], [66, 70], [63, 70], [45, 70]], pass: [241, 280], idWrong: [1, 241], money: [0, 160],
      afterClaim: [0, 240], mustRefer: [0, 38], byField: { patientName: 1 },
      falseAlarms: {
        hospitalName: 9, patientName: 8, totalAmount: 2, patientTotal: 2, fullSelf: 1, noncovered: 1, kcd: 1, receiptNo: 1, periodStart: 1,
      },
      onlyFalseAlarm: [[3, 3], [1, 4], [1, 7], [14, 25]],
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
    {
      // 2차 수정의 보류 집합으로 한 번 잰 값. 3차 수정은 이 결과의 오독(가상한빚병원 fx01_receipt_L2_s303)을 보고 규칙을 바꿨다
      label: "2차 후", passByLevel: [[67, 70], [67, 70], [65, 70], [38, 70]], pass: [237, 280], idWrong: [2, 237], money: [0, 153],
      afterClaim: [1, 236], mustRefer: [0, 38], byField: { hospitalName: 1, patientName: 1 },
      falseAlarms: {
        hospitalName: 11, patientName: 9, bizNo: 3, coveredInsurer: 3, kcd: 2, coveredSelf: 2, fullSelf: 2, noncovered: 2, patientTotal: 2, receiptNo: 1,
      },
      onlyFalseAlarm: [[3, 3], [3, 3], [3, 5], [11, 32]],
    },
    {
      // 3차 수정 뒤(커밋 117d722) 다시 잰 값 — 줄어든 통과 한 장이 3차에서 잡은 오독(fx01_receipt_L2_s303)이다
      label: "3차 후", passByLevel: [[67, 70], [67, 70], [64, 70], [38, 70]], pass: [236, 280], idWrong: [1, 236], money: [0, 152],
      afterClaim: [0, 235], mustRefer: [0, 38], byField: { patientName: 1 },
      falseAlarms: {
        hospitalName: 11, patientName: 9, bizNo: 3, coveredInsurer: 3, kcd: 2, coveredSelf: 2, fullSelf: 2, noncovered: 2, patientTotal: 2, receiptNo: 1,
      },
      onlyFalseAlarm: [[3, 3], [3, 3], [3, 6], [11, 32]],
    },
  ],
  "505,606": [
    {
      label: "2차 후", passByLevel: [[67, 70], [65, 70], [64, 70], [46, 70]], pass: [242, 280], idWrong: [5, 242], money: [0, 160],
      afterClaim: [4, 241], mustRefer: [0, 38], byField: { hospitalName: 4, patientName: 1 },
      falseAlarms: { patientName: 14, hospitalName: 10, kcd: 2, bizNo: 1, receiptNo: 1 },
      onlyFalseAlarm: [[3, 3], [5, 5], [3, 6], [13, 24]],
    },
    {
      // 3차 수정 뒤(커밋 117d722) 보류 집합으로 한 번 잰 값 — 2차 후와 판정이 한 장도 다르지 않았다. 등록되지 않은 견본 기관 이름 오독 4장
      // (가상한빛→가상한빚 2, 모의중앙종합→모의중앙총합 2)이 청구이음 검사도 지났다(4/241). 4차(R4-7)는 이것을 보고 청구이음 규칙을 더했다
      label: "3차 후", passByLevel: [[67, 70], [65, 70], [64, 70], [46, 70]], pass: [242, 280], idWrong: [5, 242], money: [0, 160],
      afterClaim: [4, 241], mustRefer: [0, 38], byField: { hospitalName: 4, patientName: 1 },
      falseAlarms: { patientName: 14, hospitalName: 10, kcd: 2, bizNo: 1, receiptNo: 1 },
      onlyFalseAlarm: [[3, 3], [5, 5], [3, 6], [13, 24]],
    },
  ],
};
