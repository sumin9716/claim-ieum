/**
 * 청구이음 — 서류 판정의 규칙(본인 대조 · 중복 · 카드 전표 · 병원 찾기), 세부 항목 꼬리표 사전,
 * 건 찾기, 사람이 고치기(confirmDoc)의 검산. 판독 결과를 손으로 만들어 넣는 빠른 테스트다(OCR 을 돌리지 않는다).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { casesOf, caseView, confirmDoc, docDetail, draftClaim, findGaps, removeDoc, tagOf } from "@/lib/claims";
import { applyDocs, matchCase, refreshStages, type DocKey } from "@/lib/claims/board";
import { casesOfUser, docsOfUser, insertDoc, updateCase, type CaseRow, type DocRow, type StoredParsed } from "@/lib/claims/store";
import { tagRows } from "@/lib/claims/tags";
import { judge } from "@/lib/claims/upload";
import { AppError, getUser, type Ctx } from "@/lib/core";
import { all, resetDemo, run } from "@/lib/db";
import { findHospitalByName, fullCatalog } from "@/lib/hospital";
import { tagAmounts } from "@/lib/rules";
import type { DocType, FieldKey, OcrCheck, OcrField, ParsedRow } from "@/lib/types";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const kim = () => getUser("u_kim")!;
const errorOf = (fn: () => unknown): AppError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("AppError 가 나지 않았다");
};

const f = <T extends string | number>(value: T | null, confidence = 95): OcrField<string | number> =>
  ({ value, confidence: value === null ? 0 : confidence, bbox: value === null ? null : { x0: 10, y0: 20, x1: 110, y1: 44 }, raw: value === null ? null : String(value), origin: "ocr" });

const OK_CHECKS = (): OcrCheck[] => [
  { id: "quality", label: "사진 품질", ok: true, detail: "확신도 90" },
  { id: "sum_total", label: "진료비 총액", ok: true, detail: "" },
  { id: "sum_patient", label: "환자부담 총액", ok: true, detail: "" },
];

/** 김영자의 K1(수성튼튼정형외과의원 2024-01-12) 영수증을 읽은 결과의 모양 */
function receipt(over: Partial<Record<FieldKey, string | number | null>> = {}, checks: OcrCheck[] = OK_CHECKS()): StoredParsed {
  const v: Record<string, string | number | null> = {
    hospitalName: "수성튼튼정형외과의원", bizNo: "905-90-00015", receiptNo: "202401-00903", patientName: "김영자", chartNo: "357901",
    periodStart: "2024-01-12", periodEnd: "2024-01-12", dept: "정형외과",
    coveredSelf: 17200, coveredInsurer: 40400, fullSelf: 0, noncovered: 80000, totalAmount: 137600, patientTotal: 97200, ...over,
  };
  return {
    docType: "receipt", typeConfidence: 95, kind: "outpatient",
    fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, f(x)])), rows: [], drugs: [], checks,
    confidence: 90, width: 1654, height: 2339, angle: 0, ms: 1,
  };
}

const row = (name: string, category: string | null, total: number, part: Partial<ParsedRow> = {}): ParsedRow => ({
  date: "2024-01-12", category, code: "ZZ000", name, total, coveredSelf: 0, coveredInsurer: 0, fullSelf: 0, noncovered: 0, confidence: 90, ...part,
});

function detail(rows: ParsedRow[], over: Partial<Record<FieldKey, string | number | null>> = {}): StoredParsed {
  const sum = (k: "coveredSelf" | "coveredInsurer" | "fullSelf" | "noncovered" | "total") => rows.reduce((s, r) => s + (r[k] ?? 0), 0);
  const v: Record<string, string | number | null> = {
    hospitalName: "수성튼튼정형외과의원", receiptNo: "202401-00903", patientName: "김영자", chartNo: "357901",
    periodStart: "2024-01-12", periodEnd: "2024-01-12",
    coveredSelf: sum("coveredSelf"), coveredInsurer: sum("coveredInsurer"), fullSelf: sum("fullSelf"), noncovered: sum("noncovered"),
    totalAmount: sum("total"), patientTotal: sum("coveredSelf") + sum("fullSelf") + sum("noncovered"), ...over,
  };
  return {
    docType: "detail", typeConfidence: 95, kind: null,
    fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, f(x)])), rows, drugs: [],
    checks: [
      { id: "quality", label: "사진 품질", ok: true, detail: "" }, { id: "sum_total", label: "진료비 총액", ok: true, detail: "" },
      { id: "rows_sum", label: "줄의 합", ok: true, detail: "" }, { id: "row_split", label: "줄 검산", ok: true, detail: "" },
    ],
    confidence: 90, width: 1654, height: 2339, angle: 0, ms: 1,
  };
}

const K1_ROWS = (): ParsedRow[] => [
  row("초진 진찰료", "진찰료", 17610, { coveredSelf: 5200, coveredInsurer: 12410 }),
  row("단순방사선촬영(슬관절)", "영상진단료", 20000, { coveredSelf: 6000, coveredInsurer: 14000 }),
  row("표층열치료", "재활 및 물리치료료", 19990, { coveredSelf: 6000, coveredInsurer: 13990 }),
  row("도수치료(45분)", "재활 및 물리치료료", 80000, { noncovered: 80000 }),
];

/** 보관함의 서류 한 장 (판정 함수에 '다른 서류'로 넘길 것) */
function other(docType: DocType, p: StoredParsed, over: Partial<DocRow> = {}): DocRow {
  const s = (k: FieldKey) => (p.fields[k]?.value ?? null) as string | null;
  return {
    id: `doc_${Math.random().toString(36).slice(2)}`, caseId: null, userId: "u_kim", uploadedBy: "u_kim", source: "photo", docType, status: "ok",
    issues: [], confidence: 90, createdAt: "2026-11-27T00:00:00.000Z", mime: "image/jpeg", sha256: "x", parsed: p, reviewFields: [],
    hospitalId: findHospitalByName(s("hospitalName") ?? "")?.id ?? null, hospitalName: s("hospitalName"), receiptNo: s("receiptNo"), rxNo: s("rxNo"),
    chartNo: s("chartNo"), periodStart: s("periodStart"), periodEnd: s("periodEnd"), claimId: null, transferSha256: null, readState: "done", ...over,
  };
}
const OK = { status: "ok" as const, issues: [], reviewFields: [] };

beforeEach(() => resetDemo());

describe("judge — 본인 대조", () => {
  it("이름이 같으면 통과하고 병원은 사업자등록번호로 찾는다", () => {
    const j = judge(kim(), "receipt", receipt(), OK, []);
    expect(j).toMatchObject({ status: "ok", issues: [], periodStart: "2024-01-12", receiptNo: "202401-00903", chartNo: "357901" });
    expect(j.hospital?.name).toBe("수성튼튼정형외과의원");
    expect(j.checks.find((c) => c.id === "identity")).toMatchObject({ ok: true });
    expect(j.checks.find((c) => c.id === "hospital")?.detail).toContain("사업자등록번호");
    // 이름 사이의 공백은 무시한다
    expect(judge(kim(), "receipt", receipt({ patientName: "김 영 자" }), OK, []).status).toBe("ok");
  });

  it("이름이 명백히 다르면 '다른 분의 서류예요'로 거부한다", () => {
    for (const name of ["이순돌", "김철수", "박영자씨", "김영"]) {
      const j = judge(kim(), "receipt", receipt({ patientName: name }), OK, []);
      expect(j.status, name).toBe("rejected");
      expect(j.issues[0]).toContain("다른 분의 서류예요");
      expect(j.issues[0]).toContain(name);
      expect(j.reviewFields).toEqual([]);
    }
  });

  it("한 글자만 다르게 읽힌 이름은 다른 근거가 없으면 '확인 필요'로 둔다", () => {
    const j = judge(kim(), "receipt", receipt({ patientName: "김영지" }), OK, []);
    expect(j.status).toBe("review");
    expect(j.reviewFields).toContain("patientName");
    // 2차 검토 R2-5: 문구가 '서류의 환자 이름(○○)이 본인(○○)과 달라요 — 본인 서류가 맞는지 확인해 주세요'로 바뀌었다
    expect(j.issues.join(" ")).toContain("서류의 환자 이름(김영지)이 본인(김영자)과 달라요");
    expect(j.issues.join(" ")).toContain("본인 서류가 맞는지");
    expect(j.checks.find((c) => c.id === "identity")).toMatchObject({ ok: false });
    // 다른 병원의 서류나 환자등록번호가 다른 서류는 근거가 되지 못한다
    const elsewhere = other("detail", detail(K1_ROWS(), { hospitalName: "범어든든내과의원" }));
    const otherChart = other("detail", detail(K1_ROWS(), { chartNo: "111111", receiptNo: "202401-09999" }));
    expect(judge(kim(), "receipt", receipt({ patientName: "김영지" }), OK, [elsewhere, otherChart]).status).toBe("review");
  });

  it("한 글자 오독이라도 같은 병원의 본인 서류와 환자등록번호가 같으면 받아 준다", () => {
    const mine = other("detail", detail(K1_ROWS(), { receiptNo: "202312-00001", periodStart: "2023-12-01", periodEnd: "2023-12-01" }));
    const j = judge(kim(), "receipt", receipt({ patientName: "김영지" }), OK, [mine]);
    expect(j.status).toBe("ok");
    expect(j.checks.find((c) => c.id === "identity")).toMatchObject({ ok: true });
    expect(j.checks.find((c) => c.id === "identity")!.detail).toContain("환자등록번호");
    // 근거가 되는 서류는 이름이 정확히 읽힌, 검증을 통과한 서류여야 한다
    expect(judge(kim(), "receipt", receipt({ patientName: "김영지" }), OK, [{ ...mine, status: "review" }]).status).toBe("review");
    const alsoOff = other("detail", detail(K1_ROWS(), { patientName: "김영지", receiptNo: "202312-00001" }));
    expect(judge(kim(), "receipt", receipt({ patientName: "김영지" }), OK, [alsoOff]).status).toBe("review");
  });

  it("같은 영수증번호의 다른 서류는 근거가 된다. 같은 날의 영수증은 이름이 한 글자 다른 처방전·확인서의 근거가 되지 못한다 (2차 검토 R2-5)", () => {
    const myReceipt = other("receipt", receipt());
    // 세부내역서: 환자등록번호를 못 읽었어도 영수증번호가 같다
    expect(judge(kim(), "detail", detail(K1_ROWS(), { patientName: "김영지", chartNo: null }), OK, [myReceipt]).status).toBe("ok");
    // 처방전·확인서: 같은 병원 같은 날의 본인 영수증이 있어도, 이름이 한 글자 다르면 형제·자매(김영숙·김영지)의 서류일 수 있다 —
    // 1차에서는 이 연결로 통과시켰지만(ok), 그래서 가족의 처방전이 본인 것으로 들어갔다. 이제는 사람이 확인한다
    const rx: StoredParsed = {
      ...receipt(), docType: "prescription", kind: null,
      fields: { hospitalCode: f("37300015"), hospitalName: f("수성튼튼정형외과의원"), patientName: f("김영지"), kcd: f("M17.9"), rxNo: f("20240112-제00009호"), periodStart: f("2024-01-12"), periodEnd: f("2024-01-12") },
      checks: [{ id: "quality", label: "", ok: true, detail: "" }],
    };
    expect(judge(kim(), "prescription", rx, OK, [myReceipt]).status).toBe("review");
    // 이름을 바르게 읽은 처방전은 그대로 통과한다
    expect(judge(kim(), "prescription", { ...rx, fields: { ...rx.fields, patientName: f("김영자") } }, OK, [myReceipt]).status).toBe("ok");
    expect(judge(kim(), "prescription", rx, OK, []).status).toBe("review");
    // 날짜가 다른 영수증은 근거가 아니다
    expect(judge(kim(), "prescription", rx, OK, [other("receipt", receipt({ periodStart: "2024-01-26", periodEnd: "2024-01-26", receiptNo: "202401-01999" }))]).status).toBe("review");
  });

  it("이름을 읽지 못했으면 확인 필요 — 같은 말을 두 번 하지 않는다", () => {
    const base = { status: "review" as const, issues: ["환자 이름을(를) 읽지 못했어요"], reviewFields: ["patientName" as FieldKey] };
    const j = judge(kim(), "receipt", receipt({ patientName: null }), base, []);
    expect(j.status).toBe("review");
    expect(j.issues).toEqual(["환자 이름을(를) 읽지 못했어요"]);
    expect(j.reviewFields).toEqual(["patientName"]);
    const fresh = judge(kim(), "receipt", receipt({ patientName: null }), OK, []);
    expect(fresh).toMatchObject({ status: "review", reviewFields: ["patientName"] });
    expect(fresh.issues).toHaveLength(1);
  });
});

describe("judge — 쓸 수 없는 서류와 중복", () => {
  it("카드 전표는 다음에 할 일을 알려 주며 거부한다", () => {
    const slip: StoredParsed = { ...receipt(), docType: "card_slip" };
    const j = judge(kim(), "card_slip", slip, { status: "rejected", issues: ["카드 전표는 보험금 청구에 쓸 수 없어요"], reviewFields: [] }, []);
    expect(j.status).toBe("rejected");
    expect(j.issues).toHaveLength(1);
    expect(j.issues[0]).toContain("카드 전표로는 청구할 수 없어요");
    expect(j.issues[0]).toContain("진료비 영수증이 필요해요");
    // 알아볼 수 없는 서류는 판독 단계의 사유를 그대로 둔다
    const unknown = judge(kim(), "unknown", { ...receipt(), docType: "unknown", fields: {} }, { status: "rejected", issues: ["어떤 서류인지 알아볼 수 없어요"], reviewFields: [] }, []);
    expect(unknown).toMatchObject({ status: "rejected", issues: ["어떤 서류인지 알아볼 수 없어요"] });
  });

  it("같은 병원 · 같은 영수증번호 · 같은 종류의 서류가 이미 있으면 '이미 올린 서류예요'", () => {
    const first = other("receipt", receipt());
    const j = judge(kim(), "receipt", receipt(), OK, [first]);
    expect(j.status).toBe("rejected");
    expect(j.issues[0]).toContain("이미 올린 서류예요");
    // 종류가 다르면(영수증과 세부내역서는 영수증번호가 같다) 중복이 아니다
    expect(judge(kim(), "detail", detail(K1_ROWS()), OK, [first]).status).toBe("ok");
    // 영수증번호가 다르면 다른 진료의 영수증이다
    expect(judge(kim(), "receipt", receipt({ receiptNo: "202401-01777" }), OK, [first]).status).toBe("ok");
    // 버려진 서류와는 겹쳐도 된다
    expect(judge(kim(), "receipt", receipt(), OK, [{ ...first, status: "rejected" }]).status).toBe("ok");
    // 실손24 로 받은 서류나 아직 읽는 중인 서류와 겹치면 거부한다
    expect(judge(kim(), "receipt", receipt(), OK, [{ ...first, status: "review", source: "s24" }]).status).toBe("rejected");
  });

  it("예전에 올린 것이 '확인 필요'로 남아 있으면 새로 올린 것으로 바꾼다", () => {
    const blurry = other("receipt", receipt(), { status: "review" });
    const j = judge(kim(), "receipt", receipt(), OK, [blurry]);
    expect(j.status).toBe("ok");
    expect(j.supersedes.map((d) => d.id)).toEqual([blurry.id]);
  });

  it("처방전은 교부번호로, 확인서는 병원과 기간으로 중복을 가린다", () => {
    const rxFields = { hospitalCode: f("37300015"), hospitalName: f("수성튼튼정형외과의원"), patientName: f("김영자"), kcd: f("M17.9"), rxNo: f("20240112-제00009호"), periodStart: f("2024-01-12"), periodEnd: f("2024-01-12") };
    const rx: StoredParsed = { ...receipt(), docType: "prescription", kind: null, fields: rxFields };
    expect(judge(kim(), "prescription", rx, OK, [other("prescription", rx)]).status).toBe("rejected");
    const rx2: StoredParsed = { ...rx, fields: { ...rxFields, rxNo: f("20240112-제00010호") } };
    expect(judge(kim(), "prescription", rx2, OK, [other("prescription", rx)]).status).toBe("ok");
    const cert: StoredParsed = { ...receipt(), docType: "visit_cert", fields: { hospitalName: f("수성튼튼정형외과의원"), patientName: f("김영자"), kcd: f("M17.9"), chartNo: f("357901"), periodStart: f("2024-01-12"), periodEnd: f("2024-01-12") } };
    expect(judge(kim(), "visit_cert", cert, OK, [other("visit_cert", cert)]).status).toBe("rejected");
    expect(judge(kim(), "visit_cert", cert, OK, [other("visit_cert", cert, { periodStart: "2024-01-26", periodEnd: "2024-01-26" })]).status).toBe("ok");
  });
});

describe("judge — 병원 찾기와 날짜", () => {
  it("요양기관기호(처방전) → 상호 → 한 글자 다른 상호(하나뿐일 때)", () => {
    const noBiz = (name: string | null, code: string | null = null) =>
      judge(kim(), "detail", { ...detail(K1_ROWS(), { hospitalName: name }), fields: { ...detail(K1_ROWS(), { hospitalName: name }).fields, ...(code ? { hospitalCode: f(code) } : {}) } }, OK, []);
    expect(noBiz("수성 튼튼 정형외과의원").hospital?.id).toBe("37300015");
    expect(noBiz(null, "37300015").hospital?.id).toBe("37300015");
    // OCR 이 한 글자를 틀리게 읽은 상호 (튼 → 톤)
    const near = noBiz("수성튼톤정형외과의원");
    expect(near.hospital?.id).toBe("37300015");
    expect(near.hospitalName).toBe("수성튼튼정형외과의원");
    expect(near.checks.find((c) => c.id === "hospital")!.detail).toContain("한 글자");
    // 두 글자 이상 다르거나 등록되지 않은 기관은 서류에 적힌 이름을 쓰되, 그 이름이 맞는지 사람이 확인한다 (4차 R4-7 —
    // 3차까지는 그대로 ok 였다. 등록 기관으로 정해지지 않은 이름의 받침 하나 오독이 확신도 97~99로 통과했다)
    const unknown = noBiz("수성톤톤정형외과의원");
    expect(unknown.hospital).toBeNull();
    expect(unknown).toMatchObject({ status: "review", hospitalName: "수성톤톤정형외과의원" });
    expect(unknown.reviewFields).toContain("hospitalName");
    expect(noBiz("한빛가정의학과의원")).toMatchObject({ status: "review", hospital: null });
    // 이름을 아예 못 읽으면 확인 필요
    expect(noBiz(null)).toMatchObject({ status: "review", reviewFields: ["hospitalName"] });
  });

  it("오늘보다 뒤의 진료일은 확인 필요", () => {
    const j = judge(kim(), "receipt", receipt({ periodStart: "2027-01-12", periodEnd: "2027-01-12" }), OK, []);
    expect(j).toMatchObject({ status: "review", reviewFields: ["periodStart"] });
    expect(j.issues[0]).toContain("오늘보다 뒤");
  });
});

describe("세부 항목 꼬리표 — 서류에 인쇄된 분류와 명칭만 본다", () => {
  const non = (name: string, category: string | null = null) => tagOf({ name, category, noncovered: 50000 })?.tag ?? null;
  const covered = (name: string, category: string | null = null) => tagOf({ name, category, noncovered: 0 })?.tag ?? null;

  it("3대 비급여: 도수·체외충격파·증식 / 비급여 주사 / MRI·MRA", () => {
    expect(non("도수치료(45분)", "재활 및 물리치료료")).toBe("manual");
    expect(non("체외충격파치료(근골격계)")).toBe("manual");
    expect(non("증식치료(프롤로주사)", "처치 및 수술료")).toBe("manual");
    expect(non("관절강내 주사(폴리뉴클레오티드, 비급여)", "주사료")).toBe("injection");
    expect(non("신경주사 약제(비급여)", "주사료")).toBe("injection");
    expect(non("뇌 MRI(비급여)", "MRI 진단료")).toBe("mri");
    expect(non("뇌 MRI·MRA(비급여)")).toBe("mri");
    expect(non("요추 자기공명영상")).toBe("mri");
    expect(non("조영제", "MRI 진단료")).toBe("mri");
    // 급여로 받은 같은 이름의 치료는 보상 대상이라 꼬리표를 붙이지 않는다
    expect(covered("관절강내 주사", "주사료")).toBeNull();
    expect(covered("뇌 MRI", "MRI 진단료")).toBeNull();
    expect(covered("도수치료")).toBeNull();
  });

  it("보상 제외 추정: 영양·비타민 주사 / 미용 / 건강검진 / 예방접종 / 제증명 / 치과 비급여 / 상급병실", () => {
    expect(non("영양주사(비타민 수액)", "주사료")).toBe("nutrition");
    expect(non("영양주사(마늘주사)", "주사료")).toBe("nutrition");
    expect(non("인플루엔자 예방접종(고면역원성 백신)", "주사료")).toBe("vaccine");
    expect(non("대상포진 예방접종", "주사료")).toBe("vaccine");
    expect(non("보툴리눔 톡신 주사(주름 개선)", "주사료")).toBe("cosmetic");
    expect(non("레이저 토닝(색소 치료)", "처치 및 수술료")).toBe("cosmetic");
    expect(non("비급여 진찰료(미용 상담)", "진찰료")).toBe("cosmetic");
    expect(non("종합건강검진(기본)", "검사료")).toBe("checkup");
    expect(non("수면 위내시경(검진)", "검사료")).toBe("checkup");
    expect(non("통원확인서 발급", "제증명수수료")).toBe("certificate");
    expect(non("아무 이름", "제증명수수료")).toBe("certificate");
    expect(non("일반진단서 발급")).toBe("certificate");
    expect(non("지르코니아 크라운(비급여)", "보철·교정료")).toBe("dental_noncovered");
    expect(non("잇몸 레이저 치료(비급여)")).toBe("dental_noncovered");
    expect(non("상급병실료 차액(1인실)", "입원료")).toBe("upper_room");
    // 급여여도 제외로 보는 것(예방접종·검진 등)과, 비급여일 때만 제외하는 것(치과·상급병실)
    expect(covered("대상포진 예방접종")).toBe("vaccine");
    expect(covered("레진 충전")).toBeNull();
  });

  it("가상 병원이 서류에 찍는 모든 항목 이름에 대해 병원의 분류와 같은 판단을 한다 (견주는 것은 테스트뿐이다)", () => {
    // 청구이음은 병원의 카탈로그를 보지 않는다. 여기서만 정답과 견줘 사전이 놓치는 이름이 없는지 본다
    const wrong = fullCatalog().flatMap((i) => {
      const mine = tagOf({ name: i.name, category: i.category, noncovered: i.coverage === "noncovered" ? i.unitPrice : 0 })?.tag ?? null;
      return mine === i.tag ? [] : [`${i.category} | ${i.name} | 병원 ${i.tag} ≠ 사전 ${mine}`];
    });
    expect(wrong).toEqual([]);
    expect(fullCatalog().filter((i) => i.tag).length).toBeGreaterThan(30);
  });

  it("검사 이름에 든 '비타민'은 영양제가 아니다", () => {
    expect(tagOf({ name: "비타민 D 검사(급여기준 초과분)", category: "검사료", noncovered: 0 })).toBeNull();
    expect(tagOf({ name: "비타민 D 검사", category: "검사료", noncovered: 18600 })).toBeNull();
    expect(tagOf({ name: "비타민 수액 주사", category: "주사료", noncovered: 50000 })?.tag).toBe("nutrition");
  });

  it("일반 치료 항목은 비급여여도 꼬리표가 없다", () => {
    for (const name of ["초진 진찰료", "전립선 초음파", "안저촬영", "백내장 수술 재료대", "빛간섭단층촬영(OCT)", "표층열치료"]) {
      expect(non(name, "검사료"), name).toBeNull();
    }
    expect(covered("피하 또는 근육내 주사", "주사료")).toBeNull();
  });

  it("받침·모음 하나를 틀리게 읽은 긴 낱말은 같은 말로 본다 (짧은 낱말은 그대로 맞아야 한다)", () => {
    const hit = tagOf({ name: "도수치로(45분)", category: null, noncovered: 80000 });
    expect(hit).toMatchObject({ tag: "manual", fuzzy: true });
    expect(tagOf({ name: "체외충격파지료", category: null, noncovered: 70000 })?.tag).toBe("manual");
    expect(tagOf({ name: "예방접중", category: null, noncovered: 55000 })?.tag).toBe("vaccine");
    expect(tagOf({ name: "미응 상담", category: null, noncovered: 10000 })).toBeNull();
    expect(tagOf({ name: "도수치료(45분)", category: null, noncovered: 80000 })).toMatchObject({ fuzzy: false });
  });

  it("tagRows → rules.tagAmounts 로 건의 제외·특약 금액이 나온다", () => {
    const rows = [
      ...K1_ROWS(),
      row("영양주사(비타민 수액)", "주사료", 50000, { noncovered: 50000 }),
      row("통원확인서 발급", "제증명수수료", 3000, { noncovered: 3000 }),
      row("", null, 12000, { noncovered: 12000 }),
    ];
    const tagged = tagRows(rows);
    expect(tagged.items.map((i) => i.tag)).toEqual([null, null, null, "manual", "nutrition", "certificate", null]);
    // 이름을 읽지 못한 비급여 줄은 일반 항목으로 두되 금액을 따로 알린다
    expect(tagged.unnamedNoncovered).toBe(12000);
    const amounts = tagAmounts(tagged.items);
    expect(amounts).toMatchObject({ manual: 80000, injection: 0, mri: 0, excluded: 53000 });
  });
});

describe("matchCase — 서류에 맞는 건 찾기", () => {
  const base = (over: Partial<CaseRow>): CaseRow => ({
    id: "gc_1", userId: "u_kim", visitId: null, hospitalId: "37300015", hospitalName: "수성튼튼정형외과의원", hospitalType: "clinic",
    date: "2024-01-12", endDate: "2024-01-12", kind: "outpatient", dept: null, foundBy: "card", route: "paper", blocked: "BEFORE_LAUNCH",
    stage: "found", skipReason: null, paid: 97200, coveredSelf: null, fullSelf: null, noncovered: null, excluded: 0, manual: 0, injection: 0, mri: 0,
    kcd: null, groupKey: "", createdAt: "", cardPaymentId: "cp_1", s24DocTypes: null, rxNo: null, receiptNo: null, note: null, confirmed: false,
    excludedWhy: [], claimId: null, ...over,
  });
  const key = (over: Partial<DocKey>): DocKey => ({
    docType: "receipt", hospitalId: "37300015", hospitalName: "수성튼튼정형외과의원", periodStart: "2024-01-12", periodEnd: "2024-01-12",
    kind: "outpatient", receiptNo: null, paid: 97200, ...over,
  });

  it("병원과 진료일이 같은 건을 찾고, 여럿이면 금액이 맞는 것을 고른다", () => {
    const a = base({ id: "gc_1", paid: 1900 }), b = base({ id: "gc_2" });
    expect(matchCase([a, b], key({}))?.id).toBe("gc_2");
    expect(matchCase([a, b], key({ paid: 1900 }))?.id).toBe("gc_1");
    expect(matchCase([a, b], key({ periodStart: "2024-01-13", periodEnd: "2024-01-13" }))).toBeUndefined();
    expect(matchCase([a, b], key({ hospitalId: "37300023", hospitalName: "범어든든내과의원" }))).toBeUndefined();
    // 병원을 등록부에서 못 찾았어도 이름(공백 무시)으로 맞춘다
    expect(matchCase([base({ hospitalId: null, hospitalName: "한빛 가정의학과의원" })], key({ hospitalId: null, hospitalName: "한빛가정의학과의원" }))?.id).toBe("gc_1");
    expect(matchCase([a], key({ periodStart: null }))).toBeUndefined();
  });

  it("카드로만 찾은 건(퇴원일만 앎)에는 입원 영수증이 붙고, 종류가 확인된 건에는 다른 종류의 서류가 붙지 않는다", () => {
    const card = base({ id: "gc_1", hospitalId: "37100011", hospitalName: "달구벌대학교병원", date: "2026-05-01", endDate: "2026-05-01", paid: 704720 });
    const inpatient = key({ hospitalId: "37100011", hospitalName: "달구벌대학교병원", periodStart: "2026-04-30", periodEnd: "2026-05-01", kind: "inpatient", paid: 704720 });
    expect(matchCase([card], inpatient)?.id).toBe("gc_1");
    // 병원 기록과 이어진 입원 건: 퇴원일의 외래 서류는 붙지 않는다
    const known = base({ ...card, visitId: "v00211", kind: "inpatient", date: "2026-04-30", endDate: "2026-05-01" });
    expect(matchCase([known], inpatient)?.id).toBe("gc_1");
    expect(matchCase([known], { ...inpatient, periodStart: "2026-05-01", kind: "outpatient", paid: 15900 })).toBeUndefined();
    expect(matchCase([known], { ...inpatient, docType: "detail", periodStart: "2026-05-01", kind: null })).toBeUndefined();
    expect(matchCase([known], { ...inpatient, docType: "detail", kind: null })?.id).toBe("gc_1");
  });

  it("처방전은 처방한 병원의 외래 건에, 없으면 사흘 안의 약국 건(하나뿐일 때)에 붙는다", () => {
    const out = base({ id: "gc_1" });
    const fill = base({ id: "gc_2", hospitalId: "37800033", hospitalName: "범어한마음약국", hospitalType: "pharmacy", kind: "pharmacy", date: "2024-01-13", endDate: "2024-01-13", paid: 4100 });
    const rx = key({ docType: "prescription", kind: null, paid: null });
    expect(matchCase([out, fill], rx)?.id).toBe("gc_1");
    expect(matchCase([fill], rx)?.id).toBe("gc_2");
    expect(matchCase([fill, { ...fill, id: "gc_3", date: "2024-01-12" }], rx)).toBeUndefined();
    expect(matchCase([{ ...fill, date: "2024-01-20" }], rx)).toBeUndefined();
  });
});

describe("서류끼리 맞춰 보기", () => {
  // v3 검토 ocr-2: 예전 기대('먼저 온 서류의 값을 쓰고 나중 서류만 확인 필요')는 먼저 온 서류가 맞다고 가정했다.
  // 먼저 올린 통원확인서가 틀리게 읽혔으면 맞는 처방전만 갇히고 틀린 값이 건에 남았다. 이제는 둘 다 확인 필요로 돌리고 건의 값을 비운다
  it("같은 진료의 서류인데 질병분류기호가 다르면 두 서류를 모두 확인 필요로 돌린다 (잘못 읽은 값이 조용히 쓰이지 않게)", () => {
    findGaps(self("u_kim"));
    const k1 = casesOf("u_kim").find((c) => c.hospitalName === "수성튼튼정형외과의원" && c.date === "2024-01-12")!;
    const doc = (docType: "prescription" | "visit_cert", kcd: string, sha: string) => insertDoc({
      caseId: k1.id, userId: "u_kim", uploadedBy: "u_kim", source: "photo", docType, status: "ok", issues: [], confidence: 88,
      image: Buffer.from(sha), mime: "image/jpeg", sha256: sha, reviewFields: [],
      parsed: {
        ...receipt(), docType, kind: docType === "visit_cert" ? "outpatient" : null,
        fields: { hospitalName: f("수성튼튼정형외과의원"), patientName: f("김영자"), kcd: f(kcd, 78), periodStart: f("2024-01-12"), periodEnd: f("2024-01-12") },
        checks: [{ id: "quality", label: "", ok: true, detail: "" }],
      },
      hospitalId: "37300015", hospitalName: "수성튼튼정형외과의원", receiptNo: null, rxNo: docType === "prescription" ? "20240112-제00009호" : null, chartNo: null,
      periodStart: "2024-01-12", periodEnd: "2024-01-12", claimId: null, transferSha256: null, readState: "done",
    });
    const rx = doc("prescription", "M17.9", "rx");
    // 어두운 사진에서 실제로 나온 오독: M17.9 → I41.79 (확신도 78 로 판독 단계는 통과했다)
    const cert = doc("visit_cert", "I41.79", "cert");
    const row = casesOfUser("u_kim").find((c) => c.id === k1.id)!;
    expect(applyDocs(row, docsOfUser("u_kim"))).toMatchObject({ kcdConflict: true });
    refreshStages(kim());

    const v = caseView(self("u_kim"), k1.id);
    // 어느 쪽이 맞는지 모르니 건의 값은 비우고, 건은 사람이 확인할 때까지 '확인 필요'
    expect(v).toMatchObject({ stage: "review", nextAction: "review", kcd: null });
    for (const d of [rx, cert]) {
      const flagged = docDetail(self("u_kim"), d.id);
      expect(flagged).toMatchObject({ status: "review", reviewFields: ["kcd"] });
      expect(flagged.issues[0]).toContain("M17.9 / I41.79");
    }

    // 사람이 한쪽을 맞는 값으로 고치면 그 값이 기준이 되고, 같은 값의 서류는 다시 통과로 돌아온다
    const fixed = confirmDoc(self("u_kim"), cert.id, { kcd: "M17.9" });
    expect(fixed.doc).toMatchObject({ status: "ok", issues: [] });
    expect(fixed.case).toMatchObject({ stage: "found", kcd: "M17.9" });
    expect(docDetail(self("u_kim"), rx.id)).toMatchObject({ status: "ok", issues: [], reviewFields: [] });
  });
});

describe("시간이 지나거나 계약이 달라질 때", () => {
  it("날이 지나 청구 기한을 넘긴 건은 볼 때 expired 로 바뀌고, 계약 전 진료는 no_policy 가 된다", () => {
    findGaps(self("u_kim"));
    const k1 = casesOf("u_kim").find((c) => c.hospitalName === "수성튼튼정형외과의원" && c.date === "2024-01-12")!;
    expect(k1).toMatchObject({ stage: "found", daysLeft: 46 });
    const real = process.env.DEMO_TODAY;
    try {
      // 47일 뒤: 기한(2027-01-12)이 하루 지났다
      process.env.DEMO_TODAY = "2027-01-13";
      const late = caseView(self("u_kim"), k1.id);
      expect(late).toMatchObject({ stage: "skipped", skipReason: "expired", open: false, urgent: false, nextAction: "none" });
      expect(late.daysLeft).toBe(-1);
      expect(late.explain).toContain("기한");
      expect(errorOf(() => draftClaim(self("u_kim"), [k1.id])).status).toBe(409);
    } finally {
      process.env.DEMO_TODAY = real;
    }
    // 한 번 지난 건은 날짜를 되돌려도 다시 살아나지 않는다(끝난 건너뜀)
    expect(caseView(self("u_kim"), k1.id).skipReason).toBe("expired");

    // 계약이 그 진료 뒤에 시작됐다면: 다음 찾기에서 no_policy
    run("UPDATE policies SET startDate = '2026-01-01' WHERE userId = 'u_lee'");
    findGaps(self("u_lee"));
    const lee = casesOf("u_lee");
    expect(lee.filter((c) => c.date < "2026-01-01").every((c) => c.stage === "skipped" && (c.skipReason === "no_policy" || c.skipReason === "claimed"))).toBe(true);
    expect(lee.some((c) => c.skipReason === "no_policy")).toBe(true);
    expect(lee.some((c) => c.open && c.date >= "2026-01-01")).toBe(true);
  });

  it("4세대 계약은 금액이 확정된 건에 비급여 보험료 차등제 안내를 붙인다 (다른 세대는 붙이지 않는다)", () => {
    findGaps(self("u_han"));
    const c = casesOf("u_han").find((x) => x.hospitalName === "수성튼튼정형외과의원" && x.date === "2026-06-16")!;
    expect(c.premium).toBeNull();
    // 서류를 읽은 것처럼: 급여 1,900 + 비급여 도수치료 70,000
    updateCase(c.id, { coveredSelf: 1900, fullSelf: 0, noncovered: 70000, manual: 70000, confirmed: true });
    const v = caseView(self("u_han"), c.id);
    expect(v.estimate.exact).toBe(true);
    // 4세대 특약: 70,000 − max(3만원, 30%) = 40,000
    expect(v.estimate.amount).toBe(40000);
    expect(v.premium).toMatchObject({ applies: true, total: 40000, crosses: false });
    expect(v.premium!.message).toContain("할인");

    findGaps(self("u_kim"));
    const k = casesOf("u_kim").find((x) => x.open)!;
    updateCase(k.id, { coveredSelf: k.paid, fullSelf: 0, noncovered: 0, confirmed: true });
    expect(caseView(self("u_kim"), k.id).premium).toBeNull();
  });
});

describe("confirmDoc — 사람이 확인·수정한 뒤의 검산", () => {
  /** K1 건에 '확인 필요' 영수증을 넣어 둔다: 비급여가 30,000 으로 잘못 읽혀 합계가 맞지 않는다 */
  function seedReview(): { caseId: string; docId: string } {
    findGaps(self("u_kim"));
    const k1 = casesOf("u_kim").find((c) => c.hospitalName === "수성튼튼정형외과의원" && c.date === "2024-01-12")!;
    const p = receipt({ noncovered: 30000 }, [
      { id: "quality", label: "사진 품질", ok: true, detail: "" },
      { id: "sum_total", label: "진료비 총액", ok: false, detail: "맞지 않음" },
      { id: "sum_patient", label: "환자부담 총액", ok: false, detail: "맞지 않음" },
    ]);
    p.fields.noncovered!.confidence = 40;
    const doc = insertDoc({
      caseId: k1.id, userId: "u_kim", uploadedBy: "u_kim", source: "photo", docType: "receipt", status: "review",
      issues: ["금액 합계가 맞지 않아요"], confidence: 84, image: Buffer.from("가짜 이미지"), mime: "image/jpeg", sha256: "seed-receipt", parsed: p,
      reviewFields: ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"],
      hospitalId: "37300015", hospitalName: "수성튼튼정형외과의원", receiptNo: "202401-00903", rxNo: null, chartNo: "357901",
      periodStart: "2024-01-12", periodEnd: "2024-01-12", claimId: null, transferSha256: null, readState: "done",
    });
    return { caseId: k1.id, docId: doc.id };
  }

  it("틀리게 고치면 검산을 통과하지 못해 그대로 확인 필요, 맞게 고치면 ok 가 되어 건의 금액에 반영된다", () => {
    const { caseId, docId } = seedReview();
    const ctx = self("u_kim");

    const wrong = confirmDoc(ctx, docId, { noncovered: 70000 });
    expect(wrong.doc.status).toBe("review");
    expect(wrong.doc.issues.join(" ")).toContain("금액 합계가 맞지 않아요");
    expect(caseView(ctx, caseId)).toMatchObject({ coveredSelf: null, confirmed: false });

    const right = confirmDoc(ctx, docId, { noncovered: "80,000원" });
    expect(right.doc).toMatchObject({ status: "ok", issues: [], reviewFields: [] });
    const d = docDetail(ctx, docId);
    expect(d.parsed!.fields.noncovered).toMatchObject({ value: 80000, origin: "user", confidence: 100 });
    // 넣지 않은 확인 대상 항목은 읽은 값이 맞다고 확인한 것이다
    expect(d.parsed!.fields.coveredSelf).toMatchObject({ value: 17200, origin: "user" });
    // 확인 대상이 아니었던 항목은 그대로 둔다. 읽은 위치(bbox)도 남는다
    expect(d.parsed!.fields.receiptNo).toMatchObject({ origin: "ocr" });
    expect(d.parsed!.fields.noncovered!.bbox).toEqual({ x0: 10, y0: 20, x1: 110, y1: 44 });
    expect(d.parsed!.checks.find((c) => c.id === "sum_total")).toMatchObject({ ok: true });
    expect(d.parsed).not.toHaveProperty("lines");

    // 건: 영수증 금액이 들어갔다. 비급여가 있어 세부내역서가 있어야 금액이 확정된다
    const v = right.case!;
    expect(v).toMatchObject({ id: caseId, coveredSelf: 17200, fullSelf: 0, noncovered: 80000, paid: 97200, confirmed: false, stage: "found" });
    expect(v.missing.map((m) => m.id)).toEqual(expect.arrayContaining(["detail", "kcd"]));
    expect(v.explain).toContain("영수증을 읽었어요");

    // 고친 내역이 감사 기록에 남는다
    const log = all<{ detail: string }>("SELECT detail FROM audit WHERE action = 'doc.confirm' ORDER BY id");
    expect(log).toHaveLength(2);
    expect(log[1].detail).toContain(docId);
    expect(log[1].detail).toContain('"noncovered":[70000,80000]');

    // 이미 확인이 끝난 서류는 다시 고칠 수 없다
    expect(errorOf(() => confirmDoc(ctx, docId, { noncovered: 1 })).status).toBe(409);
  });

  it("세부내역서까지 확인되면 꼬리표가 붙고 예상 보험금이 확정된다 (ready). 서류를 지우면 되돌아간다", () => {
    const { caseId, docId } = seedReview();
    const ctx = self("u_kim");
    confirmDoc(ctx, docId, { noncovered: 80000 });
    const dp = detail(K1_ROWS());
    dp.fields.chartNo!.confidence = 40;
    const dd = insertDoc({
      caseId, userId: "u_kim", uploadedBy: "u_kim", source: "photo", docType: "detail", status: "review",
      issues: ["또렷하지 않은 글자가 있어요"], confidence: 85, image: Buffer.from("가짜 세부내역"), mime: "image/jpeg", sha256: "seed-detail", parsed: dp,
      reviewFields: ["chartNo"], hospitalId: "37300015", hospitalName: "수성튼튼정형외과의원", receiptNo: "202401-00903", rxNo: null, chartNo: "357901",
      periodStart: "2024-01-12", periodEnd: "2024-01-12", claimId: null, transferSha256: null, readState: "done",
    });
    const r = confirmDoc(ctx, dd.id);
    expect(r.doc.status).toBe("ok");
    const v = r.case!;
    expect(v).toMatchObject({ stage: "ready", confirmed: true, manual: 80000, excluded: 0, noncovered: 80000 });
    // 2세대 초기 계약: 도수치료도 주계약에서 보상 — 낸 돈 97,200 − 의원 공제 10,000
    expect(v.estimate).toMatchObject({ amount: 87200, low: 87200, high: 87200, exact: true });
    expect(v.estimate.lines.at(-1)).toEqual({ label: "예상 보험금", amount: 87200 });
    // 3만원을 넘는 통원이라 질병분류기호가 적힌 서류가 더 있어야 청구서를 만들 수 있다
    expect(v.nextAction).toBe("need_docs");
    expect(v.missing.map((m) => m.id)).toEqual(["kcd"]);
    expect(v.docs.map((d) => [d.docType, d.status])).toEqual([["receipt", "ok"], ["detail", "ok"]]);

    // 세부내역서를 지우면 금액 확정이 풀린다
    const removed = removeDoc(ctx, dd.id);
    expect(removed.case).toMatchObject({ stage: "found", confirmed: false, manual: 0 });
    expect(removed.case!.docs.find((d) => d.id === dd.id)).toMatchObject({ status: "rejected" });
  });

  it("영수증과 세부내역서의 금액이 다르면 세부내역서를 확인 필요로 돌린다", () => {
    const { caseId, docId } = seedReview();
    const ctx = self("u_kim");
    confirmDoc(ctx, docId, { noncovered: 80000 });
    const rows = K1_ROWS();
    rows[3] = row("도수치료(30분)", "재활 및 물리치료료", 70000, { noncovered: 70000 });
    const dp = detail(rows);
    dp.fields.chartNo!.confidence = 40;
    const dd = insertDoc({
      caseId, userId: "u_kim", uploadedBy: "u_kim", source: "photo", docType: "detail", status: "review", issues: ["또렷하지 않은 글자가 있어요"],
      confidence: 85, image: Buffer.from("다른 세부내역"), mime: "image/jpeg", sha256: "seed-detail-2", parsed: dp, reviewFields: ["chartNo"],
      hospitalId: "37300015", hospitalName: "수성튼튼정형외과의원", receiptNo: "202401-00903", rxNo: null, chartNo: "357901",
      periodStart: "2024-01-12", periodEnd: "2024-01-12", claimId: null, transferSha256: null, readState: "done",
    });
    const r = confirmDoc(ctx, dd.id);
    expect(r.case).toMatchObject({ stage: "review", confirmed: false, manual: 0 });
    const again = docDetail(ctx, dd.id);
    expect(again.status).toBe("review");
    expect(again.issues.join(" ")).toContain("영수증과 세부내역서의 금액이 서로 달라요");
    expect(again.reviewFields).toEqual(expect.arrayContaining(["noncovered"]));
  });

  it("사람이 이름을 본인과 다르게 고치면 남의 서류로 거부하고, 잘못된 값은 400", () => {
    const { caseId, docId } = seedReview();
    const ctx = self("u_kim");
    expect(errorOf(() => confirmDoc(ctx, docId, { noncovered: -5 })).status).toBe(400);
    expect(errorOf(() => confirmDoc(ctx, docId, { periodStart: "2024-13-40" })).status).toBe(400);
    expect(errorOf(() => confirmDoc(ctx, docId, { periodStart: "2030-01-01" })).status).toBe(400);
    expect(errorOf(() => confirmDoc(ctx, docId, { nope: 1 } as never)).status).toBe(400);
    expect(errorOf(() => confirmDoc(ctx, docId, { kind: "surgery" } as never)).status).toBe(400);
    expect(docDetail(ctx, docId).status).toBe("review");

    const r = confirmDoc(ctx, docId, { noncovered: 80000, patientName: "김철수" });
    expect(r.doc.status).toBe("rejected");
    expect(r.doc.issues[0]).toContain("다른 분의 서류예요");
    expect(r.case).toBeNull();
    expect(caseView(ctx, caseId)).toMatchObject({ coveredSelf: null, stage: "found" });
    expect(casesOfUser("u_kim").find((c) => c.id === caseId)!.confirmed).toBe(false);
  });
});
