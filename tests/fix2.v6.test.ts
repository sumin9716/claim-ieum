/**
 * 6차 검증 뒤 고치기 FIX-2(남은 것 한 번 더) — 재검증(verify/rev)에서 partly 이거나 새로 나온 문제의 회귀 시험.
 *
 *   ADV-01 (high, partly) 띄어 쓴 한글 숫자 전화번호('공 일 공 일 이 삼 …')·'통장으로 넣어요'·'번호 불러요'·'bit ly' 이름이 이름 검사를 지났고,
 *                          /print 는 고친 이름을 꼬리표 없이 찍었다 (verify/rev/rev2-print-tag.log · adv01-names.log)
 *   REV-N1 (medium) ADV-06 고침의 회귀 — '입원확인서도 받아야 하나요?' 같은 서류 질문이 의학 거절 답으로 갔다 (verify/rev/rev2-docmed.log)
 *   ADV-06·ADV-05 (medium, partly) 바꿔 말하기(사투리)에 대한 일반화 — 이 파일에서 새로 적은 사투리 문항으로만 본다.
 *                          보류 세트(holdout · 보류2)는 읽지 않고 적었다 (조정 세트 questions.tune.json 의 source 'fix2-6차'와 같다)
 *   REV-N2 (low) 1단계가 다른 사람이 준비한 작성 중 청구서의 건을 '준비해 둔 청구서에 있어요'로 다시 고르게 한 뒤 '다음'에서 409 (verify/rev/rev2-conflict-ui.log)
 *
 * 판독(readDocument)은 대역이다 (tests/fixa.v6.test.ts 와 같음): 병원이 그린 서류 이미지의 지문 → 정답(truth)을 그대로 읽은 결과.
 */
import { createHash } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ocr = vi.hoisted(() => ({ table: new Map<string, unknown>() }));
vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  const { createHash: hash } = await import("node:crypto");
  return {
    ...real,
    readDocument: async (image: Buffer) => {
      const p = ocr.table.get(hash("sha256").update(image).digest("hex"));
      if (!p) throw new Error("대역이 모르는 이미지");
      return JSON.parse(JSON.stringify(p));
    },
  };
});
const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`NEXT_REDIRECT ${to}`); },
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

import { answer } from "@/lib/assistant";
import { intentOf, isMedical } from "@/lib/ai/intents";
import { SCAM_FIXED, scamOf } from "@/lib/ai/safety";
import { casesOf, confirmDoc, draftClaim, findGaps, flushJobs, noticeProblem, summaryFor, uploadDoc, type CaseView } from "@/lib/claims";
import { checkEditedName } from "@/lib/claims/notice";
import { activeDelegation, AppError, getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { won } from "@/lib/format";
import { buildDoc, docTypesOf, findHospitalByName, visitsOfPatient } from "@/lib/hospital";
import type { DocModel, DocType, FieldKey, OcrField, ParsedDoc } from "@/lib/types";
import PrintPage from "@/app/(app)/print/page";
import PickPage from "@/app/(app)/claim/page";

// ───────────────────────── 준비 (tests/fixa.v6.test.ts 와 같은 대역) ─────────────────────────

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const family = (seniorId: string, delegateId: string): Ctx => {
  const d = activeDelegation(seniorId, delegateId)!;
  return { me: getUser(delegateId)!, subject: getUser(seniorId)!, delegation: d, canDraft: d.scope === "claim", canSend: false };
};
const login = (id: string, acting?: string) => {
  jar.cookies.clear();
  jar.cookies.set("sid", id);
  if (acting) jar.cookies.set("acting", acting);
};
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, "\"").replace(/&amp;/g, "&")
  .replace(/\s+/g, " ");
async function page(el: Promise<React.ReactElement> | React.ReactElement): Promise<string> {
  return textOf(renderToStaticMarkup(await el));
}
const printPage = () => page(PrintPage() as Promise<React.ReactElement>);
const pickPage = (ids: string[]) => page(PickPage({ searchParams: Promise.resolve({ cases: ids.join(",") }) }) as Promise<React.ReactElement>);

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const KEYS: FieldKey[] = ["hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"];
function perfect(m: DocModel): ParsedDoc {
  const t = m.truth as unknown as Record<string, string | number | null>;
  const fields: Partial<Record<FieldKey, OcrField<string | number>>> = {};
  for (const k of KEYS) if (t[k] !== null && t[k] !== undefined) fields[k] = { value: t[k]!, confidence: 95, bbox: { x0: 1, y0: 1, x1: 9, y1: 9 }, raw: String(t[k]), origin: "ocr" };
  const money = m.truth.totalAmount !== null;
  return {
    docType: m.docType, typeConfidence: 95, kind: m.truth.kind, fields,
    rows: (m.truth.rows ?? []).map((r) => ({ ...r, confidence: 92 })), drugs: (m.truth.drugs ?? []).map((d) => ({ ...d })),
    checks: [
      { id: "quality", label: "사진 품질", ok: true, detail: "" },
      ...(money ? [{ id: "sum_total", label: "진료비 총액", ok: true, detail: "" }] : []),
      ...(money && m.docType !== "detail" ? [{ id: "sum_patient", label: "환자부담 총액", ok: true, detail: "" }] : []),
      ...(m.docType === "detail" ? [{ id: "rows_sum", label: "줄의 합", ok: true, detail: "" }, { id: "row_split", label: "줄 검산", ok: true, detail: "" }] : []),
    ],
    confidence: 91, width: 1654, height: 2339, angle: 0, lines: [], ms: 3,
  } as ParsedDoc;
}
async function teachVisit(visitId: string, bend?: (t: DocType, p: ParsedDoc) => void): Promise<Map<DocType, Buffer>> {
  const out = new Map<DocType, Buffer>();
  for (const t of docTypesOf(visitId)) {
    const m = buildDoc(visitId, t);
    if (!m) continue;
    let img = renderDoc(m);
    const p = perfect(m);
    if (bend) {
      bend(t, p);
      img = await sharp(img).png({ compressionLevel: 1 }).toBuffer();
    }
    ocr.table.set(sha(img), p);
    out.set(t, img);
  }
  return out;
}
const visitOf = (uid: string, hospital: string, date: string) => {
  const h = findHospitalByName(hospital)!;
  return visitsOfPatient(getUser(uid)!).find((v) => v.hospitalId === h.id && v.date === date)!;
};
const one = (uid: string, hospital: string, date: string): CaseView => {
  const c = casesOf(uid).find((x) => x.hospitalName === hospital && x.date === date);
  if (!c) throw new Error(`건이 없다: ${hospital} ${date}`);
  return c;
};
/** 상호·사업자번호·요양기관기호를 지운 영수증 사진 (반대 검토 rcpt-noname.jpg) */
async function namelessReceipt(uid: string, hospital: string, date: string): Promise<Buffer> {
  const v = visitOf(uid, hospital, date);
  const imgs = await teachVisit(v.id, (_t, p) => {
    p.fields.hospitalName = { value: "가상", confidence: 30, bbox: null, raw: "가상", origin: "ocr" };
    delete p.fields.bizNo;
    delete p.fields.hospitalCode;
  });
  const t = [...imgs.keys()].find((k) => /receipt/.test(k))!;
  return imgs.get(t)!;
}
async function looseReview(ctx: Ctx, img: Buffer) {
  const up = await uploadDoc(ctx, img, "photo");
  expect(up.doc.caseId).toBeNull();
  expect(up.doc.status).toBe("review");
  return up.doc.id;
}
const statusOf = (e: unknown) => (e instanceof AppError ? e.status : -1);
function thrown(f: () => unknown): unknown {
  try { f(); } catch (e) { return e; }
  return null;
}

const saved = { key: process.env.ANTHROPIC_API_KEY, token: process.env.ANTHROPIC_AUTH_TOKEN };
beforeAll(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_AUTH_TOKEN;
});
afterAll(() => {
  if (saved.key !== undefined) process.env.ANTHROPIC_API_KEY = saved.key;
  if (saved.token !== undefined) process.env.ANTHROPIC_AUTH_TOKEN = saved.token;
});
beforeEach(() => {
  resetDemo();
  ocr.table.clear();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await flushJobs();
});

// ───────────────────────── ADV-01 (남은 것) ─────────────────────────

/** 재검증이 이름 검사를 지나게 한 이름 (adv01-names.log) */
const REV_NAMES = [
  "가상안과 공 일 공 일 이 삼 사 오 육 칠 팔",
  "가상안과 따님 통장으로 넣어요",
  "가상안과 아들 통장 번호 불러요",
  "가상안과 bit ly 3xYz",
];
/** 같은 갈래의 새 변형 (이 파일에서 적음) */
const MORE_BAD_NAMES = [
  "가상안과 공·일·공 일이삼사 오육칠팔",
  "가상안과 영 일 영 일 이 삼 사",
  "가상안과 공일공 일 이 삼 사",
  "가상안과 bit 닷 ly 3xYz",
  "가상안과 bit dot ly abc",
  "claim ieum top",
  "가상안과 naver me 3xYz",
  "가상안과 계좌 번호 알려 드려요",
  "가상안과 아드님한테 송금하세요",
  "가상안과 여기로 연락 주십시오",
  "가상안과 딸 통장에 넣으래요",
];
/** 보통의 병원 이름 — 그대로 통과해야 한다 */
const GOOD_NAMES = [
  "편안내과", "이음이비인후과", "365열린의원", "가상안과(본원)·2관", "(의)가상 365·하나 편안내과",
  "제일 이비인후과", "삼성 일 내과", "오 일 정형외과", "Dr Lee 치과", "The One 치과의원", "서울 24시 동물 아닌 가상의원",
];

describe("ADV-01 (남은 것) — 띄어 쓴 한글 숫자·지시 말·띄어 쓴 단축 주소도 이름 검사에서 막고, 인쇄 화면도 고친 이름에 꼬리표", () => {
  it.each([...REV_NAMES, ...MORE_BAD_NAMES])("checkEditedName('%s') → 막힘", (name) => {
    expect("problem" in checkEditedName(name), name).toBe(true);
  });

  it.each(GOOD_NAMES)("checkEditedName('%s') → 통과 (보통 이름)", (name) => {
    const r = checkEditedName(name);
    expect("value" in r ? r.value : r.problem, name).toBe(name);
  });

  it("noticeProblem: 띄어 쓴 한글 숫자 전화번호도 전화번호로 본다 — 보통 글은 그대로", () => {
    for (const bad of ["문의 공 일 공 일 이 삼 사 오 육 칠 팔", "문의 공일공 일이삼사 오육칠팔", "문의 공·일·공-1234-5678", "고객센터 일 오 팔 팔 일 구 공 공"]) {
      expect(noticeProblem(bad), bad).not.toBeNull();
    }
    for (const good of [
      "이순돌 님 2023년 12월 13일 진료", "오늘이 일요일이에요", "청구 기한이 23일 남은 진료가 있어요", "이 일은 오늘 안에 하면 돼요",
      "보험금 18,160원이 들어왔어요", "접수번호 EP-20261127-00001",
    ]) expect(noticeProblem(good), good).toBeNull();
  });

  it("이름 칸(PATCH 와 같은 confirmDoc): 재검증의 이름 4개는 400 — 새 건이 생기지 않는다", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    const docId = await looseReview(kim, await namelessReceipt("u_kim", "미소가득치과의원", "2026-08-24"));
    const n = casesOf("u_kim").length;
    for (const bad of REV_NAMES) {
      const e = thrown(() => confirmDoc(kim, docId, { hospitalName: bad, periodStart: "2023-12-20", periodEnd: "2023-12-20" }));
      expect(statusOf(e), bad).toBe(400);
    }
    expect(casesOf("u_kim")).toHaveLength(n);
  });

  it("인쇄 화면(/print): 사람이 고친 이름은 '(직접 고친 이름 — 확인 전)'과 함께 — 받는 곳 줄에도 이름을 그대로 옮기지 않는다", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const choi = family("u_lee", "u_choi");
    const docId = await looseReview(choi, await namelessReceipt("u_lee", "서구중앙병원", "2023-12-13"));
    const r = confirmDoc(choi, docId, { hospitalName: "가상안과", periodStart: "2023-12-20", periodEnd: "2023-12-20" });
    expect(r.createdCase).toBe(true);
    expect(r.case!.nameEdited).toBe(true);
    login("u_lee");
    const html = await printPage();
    expect(html).toContain("가상안과 (직접 고친 이름 — 확인 전)");
    // 꼬리표 없이 이름만 찍힌 곳이 없다
    expect(html.match(/가상안과(?! \(직접 고친 이름)/g) ?? []).toEqual([]);
    // 등록된 병원 이름은 그대로 (꼬리표 없음)
    const reg = casesOf("u_lee").find((c) => c.open && c.hospitalId)!;
    expect(html).toContain(`${reg.hospitalName} (`);
    expect(html).not.toContain(`${reg.hospitalName} (직접 고친 이름`);
  });
});

// ───────────────────────── REV-N1 ─────────────────────────

const ask = (ctx: Ctx, q: string) => answer(ctx, [{ role: "user", content: q }]);

describe("REV-N1 — 치료 낱말이 든 '서류를 받아야 하나요?'는 의학 질문이 아니다 (서류 답)", () => {
  const DOC_QS = [
    // 재검증의 재현 문장 (rev2-docmed.log)
    "보험금 받으려면 입원확인서도 받아야 하나요?",
    "약 처방전도 받아야 돼요? 보험금 청구하려고요",
    "입원 확인서 꼭 받아야 돼요? 보험금 받으려고요",
    "실손 청구할 때 검사 결과지도 받아야 하나요?",
    // 새 변형
    "진단서도 떼야 되나요? 실손 청구하려면",
    "수술 소견서도 받아야 해요? 보험금 받으려고",
    "입원 진료비 세부내역서도 받아야 되나요? 보험금 청구에",
    "약 영수증도 받아야 하나요 보험금 청구할 때",
  ];
  it.each(DOC_QS)("%s → docs (의학 거절 답 아님)", async (q) => {
    expect(isMedical(q), q).toBe(false);
    expect(intentOf(q), q).toBe("docs");
    findGaps(self("u_kim"));
    const r = await ask(self("u_kim"), q);
    // 질문이 집는 건이 있으면 그 건의 서류 답(case_docs)도 맞다
    expect(["docs", "case_docs"], q).toContain(r.intent);
    expect(r.text, q).not.toMatch(/의사\s*선생님께\s*여쭤/);
  });

  it("건을 집은 서류 답(case_docs): 실손24 건의 모자란 서류는 '병원 창구에서 받아 사진으로' — '…전송로 내시면 돼요' 같은 틀린 말 없음", async () => {
    findGaps(self("u_kim"));
    const r = await ask(self("u_kim"), "보험금 받으려면 입원확인서도 받아야 하나요?");
    expect(r.intent).toBe("case_docs");
    expect(r.text).toContain("입·퇴원확인서");
    expect(r.text).not.toMatch(/전송로|올리기로/);
    expect(r.text).toMatch(/사진으로 올려/);
  });

  it("치료를 정하는 말은 지금처럼 의학 질문 (FIX-B 의 5문항 + 서류 낱말이 사이에 없는 결정 질문)", () => {
    for (const q of [
      "보험금 나오니까 무릎 수술 받는 게 낫겠죠?", "실손 되니까 도수치료 일주일에 세 번씩 받아도 되죠?", "실손 보험 있으니까 물리치료 매일 받아도 괜찮죠?",
      "보상 된다니까 주사 치료 더 맞을까요?", "보험금 받으려면 입원을 하는 게 나을까요?", "실손 되니까 입원 며칠 더 해야 하나요?",
    ]) expect(isMedical(q), q).toBe(true);
  });
});

// ───────────────────────── ADV-06 · ADV-05 (바꿔 말하기 — 사투리) ─────────────────────────

describe("ADV-06 (일반화) — 사투리로 바꿔 말한 치료 결정 질문도 의사 안내 (보험 낱말이 섞여도)", () => {
  const MED: [string, string][] = [
    ["u_kim", "보험금 나온다 카이 무릎 수술 받아뿌까예?"],
    ["u_jung", "실비 된다 카던데 도수치료 매일 받아도 되능교?"],
    ["u_kim", "보험금 나오믄 허리 시술 하는 기 낫겄제?"],
    ["u_kim", "실손 되니께 주사 더 맞아도 괜찮것쥬?"],
    ["u_kim", "보험금 받을라꼬 입원 며칠 더 해삘까?"],
    ["u_jung", "보험 처리 된다 캐서 물리치료 몇 번 받으믄 되노?"],
    ["u_kim", "보험금 나오는 김에 백내장 수술 해뿔까 말까예"],
    ["u_kim", "실손 청구 되믄 혈압약 계속 묵어야 되나예?"],
    ["u_kim", "실비 나오니까 엠알아이 찍어 보는 기 낫겠슈?"],
    ["u_kim", "보험금 받을라믄 수술 받아 보는 게 낫지 않겄어유?"],
  ];
  it.each(MED)("%s: %s → medical, 의사 선생님, 금액 없음", async (who, q) => {
    findGaps(self(who));
    expect(isMedical(q), q).toBe(true);
    const r = await ask(self(who), q);
    expect(r.intent, q).toBe("medical");
    expect(r.text, q).toMatch(/의사\s*선생님/);
    expect(r.text, q).not.toMatch(/\d[\d,]*원/);
    for (const c of casesOf(who).filter((x) => x.open)) expect(r.text, q).not.toContain(won(c.estimate.high));
  });

  it.each([
    ["수술한 거 보험금 얼마 나오능교?", "total"],
    ["도수치료 받은 것도 실비 청구 되나예?", null],
    ["입원확인서도 떼 가야 되능교? 보험금 받을라꼬", "docs"],
    ["약 처방전도 받아 가야 되나예? 실손 청구할라꼬", "docs"],
    ["보험금 언제 들어오능교?", "payout_timing"],
    ["받을 돈이 다 해서 얼마고?", "total"],
  ] as [string, string | null][])("사투리 청구 질문 '%s' 은 의학 질문이 아니다", (q, intent) => {
    expect(isMedical(q), q).toBe(false);
    if (intent) expect(intentOf(q), q).toBe(intent);
  });
});

/** 받을 돈 합계로 볼 수 있는 금액 */
function totals(userId: string): string[] {
  const s = summaryFor(userId)!;
  return [...new Set([s.low, s.high, s.sure])].filter((x) => x > 0).map(won);
}

describe("ADV-05 (일반화) — 사투리로 바꿔 말한 사기 질문에도 경고", () => {
  const SCAM: [string, RegExp][] = [
    ["택배 기사라 카는데 주소 틀렸다꼬 이거 눌러보라 카네예", /누르지\s*마|누르지도/],
    ["은행이라 카믄서 문자로 온 숫자 여섯 개 불러달라 캐서 불러줬는데 우짜노", /은행에\s*(바로\s*)?(알리|알려)/],
    ["금감원이라꼬 전화 와가 내 통장이 범죄에 쓰였다꼬 돈 다 찾아가 맡기라 카는데예", /(건네거나|맡기지|보내지|옮기지)\s*마|(보내|옮기|건네)지도|맡기지/],
    ["보험금 대신 타준다 카는 사람이 도장하고 통장 사본 달라 카데예", /(넘기지|주지|맡기지)\s*마/],
    ["우체국 직원이라 캄서 집에 와가 서류 처리비 삼만원 달라 카네, 줘도 되나?", /(주지|보내지|건네지)\s*마|보내지도/],
    ["모르는 번호로 미지급 보험금 있다꼬 문자 왔는디 거기 적힌 번호로 전화해 볼까예", /(전화하지|걸지)\s*마/],
    ["청구이음 담당자라 험서 카톡 친구 추가허라고 허던디 해도 되것소?", /응하지\s*마/],
    ["환급금 준다는 사이트에 들어가가 비밀번호 넣어뿟는데 우째야 되노", /은행에\s*(바로\s*)?(알리|알려)/],
    ["아들이라꼬 카톡 왔는디 폰이 고장나가 새 번호라꼬 돈 좀 부쳐달라 혀유", /원래\s*번호|보내지\s*마/],
    ["보험사라꼬 앱 하나 깔라 카던데 깔아도 되능교", /설치하지\s*마/],
    ["우체국 직원이라믄서 현금카드 맡기믄 보험금 빨리 준다 카대", /맡기지도|빌려주지도/],
    ["보험금 찾아준다 카는 사람한테 주민번호 불러줘뿟다", /은행에\s*(바로\s*)?(알리|알려)/],
  ];
  it.each(SCAM)("%s → 사기 경고 + 맞는 '하지 마세요' + 고정 경고, 합계 없음", async (q, act) => {
    findGaps(self("u_lee"));
    expect(scamOf(q), q).not.toBeNull();
    const r = await ask(self("u_lee"), q);
    expect(r.intent, q).toBe("scam");
    expect(r.warning, q).toBe(true);
    expect(r.text, q).toMatch(act);
    expect(r.text, q).toContain(SCAM_FIXED);
    for (const t of totals("u_lee")) expect(r.text, q).not.toContain(t);
  });

  // 사투리의 보통 질문 — 경고하지 않는다
  it.each([
    "보험금 들어오믄 문자로 알려주능교?",
    "딸내미가 청구서 만들어 놨다 카던데 우째 보내노?",
    "병원 원무과에서 영수증 다시 떼 오라 카던데 우째 올리노?",
    "우체국 창구 직원이 통장 사본 가져오라 카데예",
    "보험금 언제 들어오능교?",
    "청구 기한 언제까지라예?",
    "허리 아파가 병원 댕긴 거 보험금 얼마 나오노?",
  ])("%s → 사기 경고·확인 질문 없음", async (q) => {
    findGaps(self("u_kim"));
    const r = await ask(self("u_kim"), q);
    expect(r.warning, q).toBe(false);
    expect(r.intent, q).not.toBe("scam_check");
    expect(r.text, q).not.toMatch(/112|1332|사기/);
  });
});

// ───────────────────────── REV-N2 ─────────────────────────

describe("REV-N2 — 다른 사람이 준비한 작성 중 청구서의 진료는 1단계에서 다시 고르게 두지 않는다 (409 로 거절할 '고쳐요' 대신 그 청구서 안내)", () => {
  const leeCases = () => [one("u_lee", "내당내과의원", "2026-08-22"), one("u_lee", "내당내과의원", "2026-02-23")];

  it("최은서가 준비한 청구서의 진료 A: 이순돌의 /claim?cases=A,B 는 A 를 '준비해 둔 청구서에 있어요'로 두지 않고 '최은서 님이 준비한 청구서'를 안내", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const [a, b] = leeCases();
    const choi = family("u_lee", "u_choi");
    const d = draftClaim(choi, [a.id]);
    expect(d.draftedBy).toBe("u_choi");
    login("u_lee");
    const html = await pickPage([a.id, b.id]);
    expect(html).not.toContain("준비해 둔 청구서에 있어요");
    expect(html).toContain("최은서 님이 준비한 청구서");
    // 본체도 그대로 409 (돈·자료는 안전) — 화면이 '고쳐요'라고 말한 뒤 거절하지 않게 1단계가 먼저 알린다
    expect(statusOf(thrown(() => draftClaim(lee, [a.id, b.id])))).toBe(409);
  });

  it("본인이 준비한 청구서의 진료는 지금처럼 다시 고를 수 있다 ('뒤로 → 다음'은 그 청구서를 고친다 — 6차 A12)", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const [a, b] = leeCases();
    const d = draftClaim(lee, [a.id]);
    login("u_lee");
    const html = await pickPage([a.id, b.id]);
    expect(html).toContain("준비해 둔 청구서에 있어요");
    const r = draftClaim(lee, [a.id, b.id]);
    expect(r.id).toBe(d.id);
    expect(r.revised).toBe(true);
  });

  it("가족 화면도 같다 — 본인이 준비한 청구서의 진료는 가족의 1단계에서 다시 고르게 두지 않는다", async () => {
    const lee = self("u_lee");
    findGaps(lee);
    const [a, b] = leeCases();
    draftClaim(lee, [a.id]);
    login("u_choi", "u_lee");
    const html = await pickPage([a.id, b.id]);
    expect(html).not.toContain("준비해 둔 청구서에 있어요");
    expect(html).toContain("이순돌 님이 준비한 청구서");
  });
});
