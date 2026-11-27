import { afterAll, describe, expect, it } from "vitest";
import { validate } from "@/lib/ingest";
import { parseReceipt, recognize, terminateOcr, type ReceiptFields } from "@/lib/ocr";
import { receiptPng } from "@/lib/receipt";
import type { Hospital, User, Visit } from "@/lib/types";

const hospital: Hospital = { id: "37100066", name: "밝은눈안과의원", type: "clinic", dept: "안과", linked: 0 };
const visit: Visit = {
  id: "R-20261028-0007", hospitalId: hospital.id, patientName: "김영자", patientBirth: "1948-03-12",
  date: "2026-10-28", kind: "outpatient", diagnosis: "백내장 수술 후 검사", covered: 15600, noncovered: 22000,
};
const kim = { id: "u_kim", name: "김영자", birth: "1948-03-12" } as User;

afterAll(terminateOcr);

describe("parseReceipt", () => {
  it("OCR 이 줄표·쉼표·공백을 흐트러뜨려도 항목을 뽑는다", () => {
    const f = parseReceipt(`진료비 계산서ㆍ영수증
요양기관기호      37100456
영수증번호   R–20261028—0007
환자성명    김영자
생년월일  1948.03.12
진료일   2026-10-28
진료구분     입원
진료내용   백내장 수술 후 검사
급여 본인부담금   15,600 원
비급여      22 000 원
환자부담 총액    37600 원`);
    expect(f).toMatchObject({
      hospitalCode: "37100456", receiptNo: "R-20261028-0007", patientName: "김영자", birth: "1948-03-12",
      date: "2026-10-28", kindText: "입원", covered: 15600, noncovered: 22000, total: 37600,
    });
  });
  it("못 읽은 항목은 null", () => {
    expect(parseReceipt("흐릿한 사진")).toMatchObject({ hospitalCode: null, covered: null, total: null });
  });
});

describe("validate", () => {
  const ok: ReceiptFields = {
    hospitalCode: hospital.id, receiptNo: visit.id, patientName: "김영자", birth: "1948-03-12", date: "2026-10-28",
    kindText: "외래", diagnosis: "검사", covered: 15600, noncovered: 22000, total: 37600,
  };
  it("정상 영수증은 통과", () => expect(validate(ok, 93, kim, hospital)).toEqual([]));
  it("다른 사람 영수증은 거부", () => expect(validate({ ...ok, patientName: "이순돌" }, 93, kim, hospital)).toHaveLength(1));
  it("생년월일이 맞으면 OCR 이 이름 한 글자를 잘못 읽어도 받아 준다 (이순돌 → 이순둘)", () => {
    const lee = { id: "u_lee", name: "이순돌", birth: "1944-09-02" } as User;
    expect(validate({ ...ok, patientName: "이순둘", birth: "1944-09-02" }, 92, lee, hospital)).toEqual([]);
    expect(validate({ ...ok, patientName: "박순둘", birth: "1944-09-02" }, 92, lee, hospital)).toHaveLength(1);
    expect(validate({ ...ok, patientName: "이순둘", birth: null }, 92, lee, hospital)).toHaveLength(1);
  });
  it("실손24 가 본인확인을 마치고 넘긴 서류는 이름을 잘못 읽어도 버리지 않는다", () => {
    expect(validate({ ...ok, patientName: "김영지", birth: null }, 92, kim, hospital, true)).toEqual([]);
  });
  it("이름이 같아도 생년월일이 다르면 거부", () => expect(validate({ ...ok, birth: "1950-01-01" }, 93, kim, hospital)).toHaveLength(1));
  it("금액 합계가 안 맞으면 거부", () => expect(validate({ ...ok, covered: 75600 }, 93, kim, hospital)).toHaveLength(1));
  it("등록되지 않은 병원은 거부", () => expect(validate(ok, 93, kim, undefined)).toHaveLength(1));
  it("신뢰도가 낮거나 항목이 빠지면 다시 찍게 한다", () => {
    expect(validate(ok, 40, kim, hospital)).toHaveLength(1);
    expect(validate({ ...ok, total: null }, 93, kim, hospital)).toHaveLength(1);
  });
});

describe("영수증 이미지 → OCR → 항목 (실제 Tesseract)", () => {
  it("가상 영수증 PNG 를 읽어 병원 기록과 같은 값을 얻는다", async () => {
    const { text, confidence } = await recognize(receiptPng(visit, hospital));
    expect(confidence).toBeGreaterThan(80);
    expect(parseReceipt(text)).toMatchObject({
      hospitalCode: hospital.id, receiptNo: visit.id, patientName: "김영자", birth: "1948-03-12", date: "2026-10-28",
      kindText: "외래", covered: 15600, noncovered: 22000, total: 37600,
    });
  }, 60000);
});
