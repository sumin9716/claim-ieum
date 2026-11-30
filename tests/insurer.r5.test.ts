/**
 * 우체국보험(가상) — v3 5차(최종) 검토 회귀 테스트 (LOGIC5).
 *   D5-2 담당자 확인이 필요한(지급해도 되는 결과가 아닌) 검토 결과의 금액을 접수함이 '확정 …원'이라고 하지 않는다 — 담당자 지급 뒤에도
 *   L5-7 사진 서류만 낸 청구를 담당자가 확인했을 때 '실손24로 받은 서류의 원본 기록'이라고 하지 않는다
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NOT_FOUND"); },
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
import ClaimDetail from "@/app/insurer/[receiptNo]/page";
import InsurerInbox from "@/app/insurer/page";
import { getUser, policiesOf } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { getHospital, visitsOfPatient } from "@/lib/hospital";
import {
  PAID_AFTER_SEC, PLANNED_TOTAL_LABEL, attachReview, confirmByStaff, getClaim, receiveClaim, reviewTotalLabel, type ClaimReview,
} from "@/lib/insurer";
import { blockReason, transmit } from "@/lib/silson24";
import { patientTotal } from "@/lib/types";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const detail = async (receiptNo: string) => text(renderToStaticMarkup(await ClaimDetail({ params: Promise.resolve({ receiptNo }) })));
const inboxText = () => text(renderToStaticMarkup(InsurerInbox()));

/** 김영자의 종이 경로 통원 한 건을 사진 서류만으로(실손24 전송 없이) 어림으로 접수한다 — 고친 금액 때문에 담당자 확인으로 갈 청구 */
function photoHeld(claimId: string, at: Date) {
  const kim = getUser("u_kim")!;
  const v = visitsOfPatient(kim).find((x) => x.kind === "outpatient" && blockReason(getHospital(x.hospitalId)!, x.date) !== null && x.endDate >= "2025-01-01")!;
  const h = getHospital(v.hospitalId)!;
  const policy = policiesOf("u_kim")[0];
  const range = { low: 21_500, high: 61_500 };
  const { receiptNo } = receiveClaim({
    claimId, userId: kim.id, insuredName: kim.name, policyId: policy.id, product: policy.product, account: kim.account,
    estAmount: null, estRange: range, transmissionNo: null, draftedByName: null,
    cases: [{ hospitalName: h.name, date: v.date, kind: v.kind, paid: patientTotal(v), estimate: null, estimateRange: range }],
    docs: [{ docType: "receipt", source: "photo", sha256: "a".repeat(64) }],
  }, at);
  const review: ClaimReview = {
    payable: 21_500, state: "complete", flags: ["모의 산식"],
    lines: [{ label: `${h.name} ${v.date} 통원 · 예상 보험금 (적은 쪽 기준)`, amount: 21_500 }, { label: PLANNED_TOTAL_LABEL, amount: 21_500 }],
    docs: [{ docType: "receipt", status: "review", issues: ["고친 금액(…)이 카드 결제액(…)과 달라요"] }],
    holds: [{ reason: "amount_changed", hospitalName: h.name, date: v.date, text: `${h.name} ${v.date} 통원: 고친 금액이 카드 결제액과 달라요 — 보험사 담당자가 확인해요(모의)` }],
  };
  attachReview(receiptNo, review, at);
  return receiptNo;
}
/** 실손24 로 보낸 김영자의 통원 한 건 — 읽지 못해 담당자 확인으로 간다 */
async function s24Stuck(claimId: string, at: Date) {
  const kim = getUser("u_kim")!;
  const v = visitsOfPatient(kim).find((x) => x.kind === "outpatient" && x.endDate >= "2025-11-27" && blockReason(getHospital(x.hospitalId)!, x.date) === null)!;
  const { transmission, docs } = await transmit(kim, kim, [v.id]);
  const policy = policiesOf("u_kim")[0];
  const { receiptNo } = receiveClaim({
    claimId, userId: kim.id, insuredName: kim.name, policyId: policy.id, product: policy.product, account: kim.account,
    estAmount: null, transmissionNo: transmission.id, draftedByName: null,
    cases: [{ hospitalName: getHospital(v.hospitalId)!.name, date: v.date, kind: v.kind, paid: patientTotal(v), estimate: null, visitId: v.id }],
    docs: docs.map((d) => ({ docType: d.docType, source: "s24", sha256: d.sha256 })),
  }, at);
  attachReview(receiptNo, { payable: 0, lines: [], flags: [], docs: [{ docType: "receipt", status: "failed", issues: [] }], state: "unreadable" }, at);
  return receiptNo;
}

beforeEach(() => resetDemo());

describe("D5-2 — 담당자 확인이 필요한 검토 결과의 금액은 '확정'이 아니다", () => {
  it("담당자 확인 필요: 접수함은 '확정 21,500원' 대신 '담당자 확인 필요'와 어림임을, 상세는 '금액 계산 (확정 전)'·'확정 아님'을 말한다", async () => {
    const no = photoHeld("c_d52a", new Date(Date.now() - (PAID_AFTER_SEC + 30) * 1000));
    const row = getClaim(no)!;
    expect(row).toMatchObject({ status: "reviewing", staffCheck: "needed", waitingForReview: true });
    const inbox = inboxText();
    expect(inbox).not.toContain("확정 21,500원");
    expect(inbox).toContain("담당자 확인 필요 어림 21,500원부터");
    expect(reviewTotalLabel(row)).toBe("서류 검토 결과의 어림 (확정 아님 — 담당자 확인 뒤 지급)");
    const s = await detail(no);
    expect(s).toContain("금액 계산 (확정 전)");
    expect(s).not.toContain("확정 금액 계산");
    expect(s).not.toContain("서류로 확정한 지급 예정액");
    expect(s).toContain("서류 검토 결과의 어림 (확정 아님 — 담당자 확인 뒤 지급)");
  });

  it("접수 직후(아직 '심사 중' 전): '확인 대기'", () => {
    const no = photoHeld("c_d52b", new Date());
    expect(getClaim(no)).toMatchObject({ status: "received", staffCheck: null, waitingForReview: true });
    const inbox = inboxText();
    expect(inbox).not.toContain("확정 21,500원");
    expect(inbox).toContain("확인 대기 어림 21,500원부터");
  });

  it("담당자가 지급한 뒤: '담당자 산정 …원'과 '검토 결과 21,500원 — 지급에 쓰지 않음' (전에는 49,000원 지급 옆에 '확정 21,500원')", () => {
    const no = photoHeld("c_d52c", new Date(Date.now() - (PAID_AFTER_SEC + 30) * 1000));
    const paid = confirmByStaff(no);
    expect(paid.status).toBe("paid");
    const inbox = inboxText();
    expect(inbox).not.toContain("확정 21,500원");
    expect(inbox).toContain(`담당자 산정 ${paid.staff!.payable.toLocaleString("ko-KR")}원`);
    expect(inbox).toContain("검토 결과 21,500원 — 지급에 쓰지 않음");
  });

  it("지급해도 되는(정리된) 검토 결과는 지금처럼 '확정 …원'·'확정 금액 계산'·'서류로 확정한 지급 예정액'", async () => {
    const no = photoHeld("c_d52d", new Date());
    attachReview(no, { payable: 63_300, lines: [{ label: PLANNED_TOTAL_LABEL, amount: 63_300 }], flags: [], docs: [{ docType: "receipt", status: "ok", issues: [] }], state: "complete" });
    const row = getClaim(no)!;
    expect(row.waitingForReview).toBe(false);
    expect(inboxText()).toContain("확정 63,300원");
    expect(reviewTotalLabel(row)).toBe("서류로 확정한 지급 예정액");
    expect(await detail(no)).toContain("확정 금액 계산");
  });
});

describe("L5-7 — 담당자 확인의 근거 글이 받은 서류와 맞는다", () => {
  it("사진 서류만 낸 청구: '실손24로 받은 서류의 원본 기록'이 아니라 '병원에 진료비 내역을 확인해' — 화면의 '실손24 전송번호 없음'과 어긋나지 않는다", async () => {
    const no = photoHeld("c_l57a", new Date(Date.now() - (PAID_AFTER_SEC + 30) * 1000));
    const before = await detail(no);
    expect(before).toContain("없음 — 사진으로 낸 서류만 있는 청구");
    expect(before).not.toContain("실손24로 받은 서류의 원본 기록");
    const paid = confirmByStaff(no);
    expect(paid.staff!.flags[0]).toBe("담당자가 원본 서류로 확인(모의): 병원에 진료비 내역을 확인해 금액을 정했어요.");
    expect(paid.staff!.flags.join(" ")).not.toContain("실손24로 받은 서류");
    // 같은 말을 두 번 하지 않는다 — 둘째 줄은 왜 병원에 확인했는지(까닭)만
    expect(paid.staff!.flags.filter((f) => f.includes("병원에 진료비 내역을 확인해"))).toHaveLength(1);
    expect(paid.staff!.flags[1]).toContain("청구서의 금액을 그대로 믿을 수 없는 진료");
    expect(await detail(no)).not.toContain("실손24로 받은 서류의 원본 기록");
  });

  it("실손24 로 받은 서류가 있는 청구의 글은 그대로다", async () => {
    const no = await s24Stuck("c_l57b", new Date(Date.now() - 3600_000));
    expect(await detail(no)).toContain("실손24로 받은 서류의 원본 기록(병원 진료비 내역)으로 금액을 정해 지급합니다");
    const paid = confirmByStaff(no);
    expect(paid.staff!.flags[0]).toBe("담당자가 원본 서류로 확인(모의): 실손24로 받은 서류의 원본 기록(병원 진료비 내역)으로 금액을 정했어요.");
  });
});
