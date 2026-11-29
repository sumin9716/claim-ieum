/**
 * 우체국보험(가상) 테스트: 접수번호, 본인 계좌 확인, 시간 경과에 따른 심사 진행, 서류 검토 결과 붙이기.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { AppError, getUser, policiesOf } from "@/lib/core";
import { db, resetDemo } from "@/lib/db";
import {
  ONLINE_CLAIM_LIMIT, PAID_AFTER_SEC, PROCESS_STEPS, REVIEW_AFTER_SEC, STAGE_LABELS, attachReview, claimStatus, claimsOf, getClaim,
  getReview, inbox, payDueDate, receiveClaim, type ClaimReview, type ClaimSubmission,
} from "@/lib/insurer";

const T0 = new Date("2026-11-27T01:00:00.000Z");
const later = (sec: number) => new Date(T0.getTime() + sec * 1000);

function submission(userId: string, claimId: string, over: Partial<ClaimSubmission> = {}): ClaimSubmission {
  const u = getUser(userId)!;
  const policy = policiesOf(userId)[0];
  return {
    claimId, userId, insuredName: u.name, policyId: policy.id, product: policy.product, account: u.account, estAmount: 63000,
    transmissionNo: "S24-20261127-00001",
    cases: [{ hospitalName: "수성튼튼정형외과의원", date: "2026-03-10", kind: "outpatient", paid: 91900, estimate: 63000 }],
    docs: [
      { docType: "receipt", source: "s24", sha256: "a".repeat(64) },
      { docType: "detail", source: "s24", sha256: "b".repeat(64) },
      { docType: "visit_cert", source: "photo", sha256: "c".repeat(64) },
    ],
    draftedByName: null,
    ...over,
  };
}
const review: ClaimReview = {
  payable: 56800,
  lines: [{ label: "도수치료 80,000원 − 자기부담 24,000원", amount: 56000 }, { label: "급여 본인부담 10,800원 − 공제 10,000원", amount: 800 }],
  docs: [{ docType: "receipt", status: "ok", issues: [] }, { docType: "detail", status: "review", issues: ["세부내역 합계가 영수증과 달라요"] }],
  flags: ["영양주사 50,000원은 보상 제외"],
};
/** 같은 검토 결과에서 서류가 모두 통과한 것 (저절로 지급해도 되는 결과 — R3-2) */
const settled: ClaimReview = { ...review, docs: review.docs.map((d) => ({ ...d, status: "ok", issues: [] })) };
const catchApp = (fn: () => unknown): AppError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("AppError 가 나지 않았다");
};
const count = () => (db().prepare("SELECT COUNT(*) AS n FROM ins_claims").get() as { n: number }).n;

beforeEach(() => resetDemo());

describe("접수", () => {
  it("접수번호는 EP-YYYYMMDD-00001 부터 하나씩 늘어난다", () => {
    expect(inbox()).toEqual([]);
    const a = receiveClaim(submission("u_jung", "c_1"), T0);
    const b = receiveClaim(submission("u_kim", "c_2", { transmissionNo: null }), later(1));
    const c = receiveClaim(submission("u_lee", "c_3", { draftedByName: "최은서" }), later(2));
    expect([a.receiptNo, b.receiptNo, c.receiptNo]).toEqual(["EP-20261127-00001", "EP-20261127-00002", "EP-20261127-00003"]);
    for (const r of [a, b, c]) expect(r.receiptNo).toMatch(/^EP-\d{8}-\d{5}$/);
    // 처음으로 되돌리면 번호도 다시 시작한다
    resetDemo();
    expect(receiveClaim(submission("u_han", "c_9"), T0).receiptNo).toBe("EP-20261127-00001");
  });

  it("제출한 내용이 그대로 접수함에 남는다 (최근 것부터)", () => {
    const s1 = submission("u_jung", "c_1");
    const s2 = submission("u_lee", "c_2", { draftedByName: "최은서", transmissionNo: null, estAmount: 44240 });
    const r1 = receiveClaim(s1, T0);
    const r2 = receiveClaim(s2, later(5));
    const rows = inbox(50, later(6));
    expect(rows.map((r) => r.receiptNo)).toEqual([r2.receiptNo, r1.receiptNo]);
    expect(rows[1]).toMatchObject({ ...s1, receiptNo: r1.receiptNo, receivedAt: T0.toISOString(), status: "received", review: null, paidAmount: null });
    expect(rows[0]).toMatchObject({ ...s2, receiptNo: r2.receiptNo, receivedAt: later(5).toISOString(), draftedByName: "최은서", transmissionNo: null });
    expect(inbox(1, later(6))).toHaveLength(1);
    expect(getClaim(r1.receiptNo, later(6))).toEqual(rows[1]);
    expect(getClaim("EP-00000000-00000")).toBeUndefined();
    expect(claimsOf("u_lee", later(6)).map((r) => r.receiptNo)).toEqual([r2.receiptNo]);
    expect(claimsOf("u_kim")).toEqual([]);
    // 접수 건에는 서류의 종류·출처·지문만 있다 — 이미지는 보험사 접수 테이블에 두지 않는다
    const cols = db().prepare("PRAGMA table_info(ins_claims)").all() as { name: string; type: string }[];
    for (const c of cols) expect(c.type.toUpperCase()).not.toContain("BLOB");
    expect(Object.keys(rows[0].docs[0]).sort()).toEqual(["docType", "sha256", "source"]);
  });

  it("남의 계좌로는 받을 수 없다 (400) — 가족 계좌도 안 된다", () => {
    const daughter = getUser("u_choi")!;
    const e = catchApp(() => receiveClaim(submission("u_lee", "c_1", { account: daughter.account, draftedByName: daughter.name }), T0));
    expect(e.status).toBe(400);
    expect(e.message).toContain("본인 명의 계좌");
    // 지정대리청구인의 계좌, 빈 계좌, 비슷하게 생긴 계좌
    expect(catchApp(() => receiveClaim(submission("u_parkms", "c_2", { account: getUser("u_yoon")!.account }), T0)).status).toBe(400);
    expect(catchApp(() => receiveClaim(submission("u_kim", "c_3", { account: "" }), T0)).status).toBe(400);
    expect(catchApp(() => receiveClaim(submission("u_kim", "c_4", { account: `${getUser("u_kim")!.account} ` }), T0)).status).toBe(400);
    expect(count()).toBe(0);
    // 본인 계좌면 가족이 작성한 청구서도 접수된다
    expect(receiveClaim(submission("u_lee", "c_1", { draftedByName: daughter.name }), T0).receiptNo).toBe("EP-20261127-00001");
  });

  it("계약자·계약·금액이 맞지 않는 청구는 받지 않는다", () => {
    expect(catchApp(() => receiveClaim(submission("u_kim", "c_1", { userId: "u_nobody" }), T0)).status).toBe(404);
    expect(catchApp(() => receiveClaim(submission("u_kim", ""), T0)).status).toBe(400);
    expect(catchApp(() => receiveClaim(submission("u_kim", "c_1", { policyId: "p_lee" }), T0)).status).toBe(400);
    expect(catchApp(() => receiveClaim(submission("u_kim", "c_1", { insuredName: "이순돌" }), T0)).status).toBe(400);
    expect(catchApp(() => receiveClaim(submission("u_kim", "c_1", { cases: [] }), T0)).status).toBe(400);
    expect(catchApp(() => receiveClaim(submission("u_kim", "c_1", { estAmount: -1 }), T0)).status).toBe(400);
    expect(catchApp(() => receiveClaim(submission("u_kim", "c_1", { estAmount: Number.NaN }), T0)).status).toBe(400);
    // 인터넷·모바일 접수는 1,000만원까지
    expect(ONLINE_CLAIM_LIMIT).toBe(10_000_000);
    expect(catchApp(() => receiveClaim(submission("u_kim", "c_1", { estAmount: ONLINE_CLAIM_LIMIT + 1 }), T0)).message).toContain("창구");
    expect(count()).toBe(0);
    expect(receiveClaim(submission("u_kim", "c_1", { estAmount: ONLINE_CLAIM_LIMIT }), T0).receiptNo).toBeTruthy();
    // 예상액이 0원이어도(서류를 받아 봐야 아는 건) 접수는 된다
    expect(receiveClaim(submission("u_kim", "c_2", { estAmount: 0, docs: [] }), T0).receiptNo).toBe("EP-20261127-00002");
  });

  it("같은 청구서를 두 번 보내도 한 번만 접수된다", () => {
    const first = receiveClaim(submission("u_jung", "c_1"), T0);
    const again = receiveClaim(submission("u_jung", "c_1", { estAmount: 1 }), later(30));
    expect(again).toEqual(first);
    expect(count()).toBe(1);
    expect(getClaim(first.receiptNo, later(31))).toMatchObject({ estAmount: 63000, receivedAt: T0.toISOString() });
    // 다른 계약자가 같은 번호로 보내면 거절
    expect(catchApp(() => receiveClaim(submission("u_kim", "c_1"), later(40))).status).toBe(409);
    expect(receiveClaim(submission("u_jung", "c_2"), later(50)).receiptNo).toBe("EP-20261127-00002");
  });
});

describe("심사 진행 (시간 경과)", () => {
  it("접수 → 20초 뒤 심사 중 → 60초 뒤 지급 완료", () => {
    expect([REVIEW_AFTER_SEC, PAID_AFTER_SEC]).toEqual([20, 60]);
    const at = T0.toISOString();
    expect([0, 19.9, 20, 59.9, 60, 3600].map((s) => claimStatus(at, later(s)))).toEqual(["received", "received", "reviewing", "reviewing", "paid", "paid"]);

    // 사진 서류만 낸 청구(보내기 전에 읽어 금액을 정한 건)는 시간만 지나면 지급된다
    const paper = { transmissionNo: null, docs: [{ docType: "receipt" as const, source: "photo", sha256: "d".repeat(64) }] };
    const { receiptNo } = receiveClaim(submission("u_jung", "c_1", paper), T0);
    const late = receiveClaim(submission("u_kim", "c_2", paper), later(45)).receiptNo;
    const status = (sec: number) => Object.fromEntries(inbox(50, later(sec)).map((r) => [r.receiptNo, r.status]));
    expect(status(46)).toEqual({ [receiptNo]: "reviewing", [late]: "received" });
    expect(status(66)).toEqual({ [receiptNo]: "paid", [late]: "reviewing" });
    expect(status(106)).toEqual({ [receiptNo]: "paid", [late]: "paid" });
    // 지급액: 지급 전에는 없고, 지급되면 청구서의 예상액
    expect(getClaim(receiptNo, later(59))!.paidAmount).toBeNull();
    expect(getClaim(receiptNo, later(60))!.paidAmount).toBe(63000);
    expect(getClaim(late, later(200))!.paidAmount).toBe(63000);
  });

  // v3 검토 money-4·flow-2: 예전에는 60초가 지나면 검토 결과 없이도 '지급 완료'가 되어 어림 금액이 지급액으로 보였다
  it("실손24 로 받은 서류가 있는 청구는 서류 검토 결과가 붙기 전에는 '심사 중'에 머물고, 지급액은 검토 결과의 지급액이다", () => {
    const { receiptNo } = receiveClaim(submission("u_jung", "c_1"), T0);
    expect(getClaim(receiptNo, later(10))).toMatchObject({ status: "received", waitingForReview: true });
    expect(getClaim(receiptNo, later(61))).toMatchObject({ status: "reviewing", paidAmount: null, waitingForReview: true });
    expect(getClaim(receiptNo, later(3600))).toMatchObject({ status: "reviewing", paidAmount: null });
    // 다 읽지 못한 검토 결과(실패·대기 서류가 남음)로는 지급하지 않는다
    const partial: ClaimReview = { ...review, docs: [...review.docs, { docType: "prescription", status: "failed", issues: ["읽지 못함"] }] };
    attachReview(receiptNo, partial, later(3601));
    expect(getClaim(receiptNo, later(3602))).toMatchObject({ status: "reviewing", paidAmount: null, waitingForReview: true });
    // v3 3차 검토 R3-2: 다 읽었어도 확인이 필요한 서류(review)가 남은 결과로는 저절로 지급하지 않는다 — 담당자 확인으로 간다.
    // (2차까지는 '확인은 심사의 몫'이라며 이 결과로 지급했다. 그래서 아래 지급 단계의 결과는 서류가 모두 통과한 settled 로 바꿨다)
    attachReview(receiptNo, review, later(3603));
    expect(getClaim(receiptNo, later(3603))).toMatchObject({ status: "reviewing", paidAmount: null, waitingForReview: true, staffCheck: "needed" });
    // 다 읽고 확인할 것이 없는 결과가 붙으면 그때 지급된다 — 금액은 청구서의 어림(63,000)이 아니라 검토 결과(56,800)
    attachReview(receiptNo, settled, later(3603));
    expect(getClaim(receiptNo, later(3604))).toMatchObject({ status: "paid", paidAmount: 56800, waitingForReview: false });
    // 지급을 마친 뒤에는 금액을 바꾸지 않는다
    expect(catchApp(() => attachReview(receiptNo, { ...review, payable: 1 }, later(3605))).status).toBe(409);
    expect(getClaim(receiptNo, later(3606))!.paidAmount).toBe(56800);
    // 검토 결과가 60초 안에 붙으면 60초에 지급된다
    const quick = receiveClaim(submission("u_kim", "c_2"), T0).receiptNo;
    attachReview(quick, settled, later(30));
    expect(getClaim(quick, later(59))!.status).toBe("reviewing");
    expect(getClaim(quick, later(60))).toMatchObject({ status: "paid", paidAmount: 56800 });
  });

  it("화면용 단계 이름과 실제 처리 흐름", () => {
    expect(Object.keys(STAGE_LABELS).sort()).toEqual(["paid", "received", "reviewing"]);
    expect(STAGE_LABELS.received.label).toBe("접수");
    expect(STAGE_LABELS.reviewing.real).toContain("우체국금융개발원");
    expect(PROCESS_STEPS.map((s) => s.title)).toEqual(["접수", "서류 검토", "즉시지급 또는 심사", "조사 (필요할 때만)", "지급"]);
    expect(PROCESS_STEPS.map((s) => s.stage)).toEqual(["received", "received", "reviewing", "reviewing", "paid"]);
    expect(PROCESS_STEPS.at(-1)!.detail).toContain("3영업일");
  });

  it("실제 지급 기한: 접수 후 3영업일 (16:30 마감 뒤·주말 접수는 다음 영업일부터)", () => {
    // 2026-11-27 은 금요일
    expect(new Date("2026-11-27T00:00:00Z").getUTCDay()).toBe(5);
    expect(payDueDate("2026-11-27T01:00:00.000Z")).toBe("2026-12-02"); // 금 10:00 → 월·화·수
    expect(payDueDate("2026-11-27T07:30:00.000Z")).toBe("2026-12-02"); // 금 16:30 정각까지는 당일 접수
    expect(payDueDate("2026-11-27T07:31:00.000Z")).toBe("2026-12-03"); // 금 16:31 → 월요일 접수
    expect(payDueDate("2026-11-28T03:00:00.000Z")).toBe("2026-12-03"); // 토요일 → 월요일 접수
    expect(payDueDate("2026-11-29T15:30:00.000Z")).toBe("2026-12-03"); // 한국 시각 월 00:30 → 월요일 접수
    expect(payDueDate("2026-11-24T01:00:00.000Z")).toBe("2026-11-27"); // 화 → 금
    expect(payDueDate("2026-11-27T01:00:00.000Z", 10)).toBe("2026-12-11"); // 조사가 필요하면 10영업일
    const { receiptNo } = receiveClaim(submission("u_jung", "c_1"), T0);
    expect(getClaim(receiptNo, T0)!.payDue).toBe("2026-12-02");
  });
});

describe("서류 검토 결과", () => {
  it("attachReview 로 붙이고 getReview·접수함에서 본다", () => {
    const { receiptNo } = receiveClaim(submission("u_jung", "c_1"), T0);
    const other = receiveClaim(submission("u_kim", "c_2"), T0).receiptNo;
    expect(getReview(receiptNo)).toBeNull();
    expect(getClaim(receiptNo, T0)).toMatchObject({ review: null, reviewedAt: null });

    attachReview(receiptNo, review, later(3));
    expect(getReview(receiptNo)).toEqual(review);
    expect(getClaim(receiptNo, later(4))).toMatchObject({ review, reviewedAt: later(3).toISOString(), estAmount: 63000 });
    expect(inbox(50, later(4)).find((r) => r.receiptNo === receiptNo)!.review).toEqual(review);
    // 다른 접수 건에는 영향이 없다
    expect(getReview(other)).toBeNull();
    // 다시 붙이면 새 결과로 바뀐다 (사람이 고친 뒤 다시 계산한 경우)
    const second: ClaimReview = { payable: 0, lines: [], docs: [], flags: ["공제금액보다 적어 지급액이 없어요"] };
    attachReview(receiptNo, second, later(10));
    expect(getReview(receiptNo)).toEqual(second);
    expect(getClaim(receiptNo, later(100))!.paidAmount).toBe(0);
    // 계약에 없는 값은 저장하지 않는다
    // (지급 전이어야 다시 붙일 수 있으므로 시각을 준다 — 지급 뒤에는 409)
    attachReview(receiptNo, { ...review, image: "AAAA", docs: [{ docType: "receipt", status: "ok", issues: [], png: "x" }] } as unknown as ClaimReview, later(11));
    expect(getReview(receiptNo)).toEqual({ ...review, docs: [{ docType: "receipt", status: "ok", issues: [] }] });
  });

  it("없는 접수 건(404)이나 모양이 틀린 결과(400)는 받지 않는다", () => {
    const { receiptNo } = receiveClaim(submission("u_jung", "c_1"), T0);
    expect(catchApp(() => attachReview("EP-20261127-99999", review)).status).toBe(404);
    expect(getReview("EP-20261127-99999")).toBeNull();
    expect(getReview("")).toBeNull();
    const bads = [
      null, { ...review, payable: -1 }, { ...review, payable: "많이" }, { ...review, lines: "없음" }, { ...review, lines: [{ label: "x" }] },
      { ...review, docs: [{ docType: "receipt", status: "ok" }] }, { ...review, flags: undefined },
    ];
    for (const b of bads) expect(catchApp(() => attachReview(receiptNo, b as unknown as ClaimReview)).status, JSON.stringify(b)).toBe(400);
    expect(getReview(receiptNo)).toBeNull();
  });
});
