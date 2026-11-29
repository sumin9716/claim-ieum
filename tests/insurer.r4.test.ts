/**
 * 우체국보험(가상) — v3 4차 검토 회귀 테스트 (LOGIC4).
 *   R4-2 접수 건 상세 화면도 지급 상태에 따라 합계 이름을 바꾼다: 지급 전 '지급 예정액 합계'·'서류로 확정한 지급 예정액',
 *        서류 검토 결과로 지급한 뒤 '지급액 합계'·'서류로 확정한 지급액', 담당자가 원본으로 정해 지급했으면 검토 결과의 합계는 지급액이 아니라고 밝힌다
 *   R4-3 청구인 어림 범위의 작은 쪽이 0원이면 '많게는 …까지 (어림)'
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
  PAID_AFTER_SEC, PAID_TOTAL_LABEL, PLANNED_TOTAL_LABEL, attachReview, confirmByStaff, getClaim, receiveClaim, reviewTotalLabel, type ClaimReview,
} from "@/lib/insurer";
import { blockReason, transmit } from "@/lib/silson24";
import { patientTotal } from "@/lib/types";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const count = (s: string, w: string) => s.split(w).length - 1;
const detail = async (receiptNo: string) => text(renderToStaticMarkup(await ClaimDetail({ params: Promise.resolve({ receiptNo }) })));

/** 실손24 로 보낸 김영자의 통원 한 건을 접수한다. at: 접수 시각 */
async function received(claimId: string, at: Date, range = { low: 0, high: 30_000 }) {
  const kim = getUser("u_kim")!;
  const v = visitsOfPatient(kim).find((x) => x.kind === "outpatient" && x.endDate >= "2025-11-27" && blockReason(getHospital(x.hospitalId)!, x.date) === null)!;
  const { transmission, docs } = await transmit(kim, kim, [v.id]);
  const policy = policiesOf("u_kim")[0];
  const { receiptNo } = receiveClaim({
    claimId, userId: kim.id, insuredName: kim.name, policyId: policy.id, product: policy.product, account: kim.account,
    estAmount: null, estRange: range, transmissionNo: transmission.id, draftedByName: null,
    cases: [{ hospitalName: getHospital(v.hospitalId)!.name, date: v.date, kind: v.kind, paid: patientTotal(v), estimate: null, estimateRange: range, visitId: v.id }],
    docs: docs.map((d) => ({ docType: d.docType, source: "s24", sha256: d.sha256 })),
  }, at);
  return receiptNo;
}
const okReview = (payable: number): ClaimReview => ({
  payable, lines: [{ label: "가 통원 · 예상 보험금", amount: payable }, { label: PLANNED_TOTAL_LABEL, amount: payable }], flags: [],
  docs: [{ docType: "receipt", status: "ok", issues: [] }], state: "complete",
});

beforeEach(() => resetDemo());

describe("R4-2 — 접수 건 상세의 합계 이름이 지급 상태를 따른다", () => {
  it("지급 전: '지급 예정액 합계'·'서류로 확정한 지급 예정액'", async () => {
    const no = await received("c_r42a", new Date());
    attachReview(no, okReview(63_300));
    const s = await detail(no);
    expect(getClaim(no)!.status).not.toBe("paid");
    expect(s).toContain(PLANNED_TOTAL_LABEL);
    expect(s).toContain("서류로 확정한 지급 예정액");
    expect(s).not.toContain(PAID_TOTAL_LABEL);
  });

  it("서류 검토 결과로 지급한 뒤: '지급액 합계'·'서류로 확정한 지급액' (3차에는 지급 완료 옆에 '지급 예정액 합계' 두 번)", async () => {
    const at = new Date(Date.now() - (PAID_AFTER_SEC + 30) * 1000);
    const no = await received("c_r42b", at);
    attachReview(no, okReview(63_300), at);
    expect(getClaim(no)).toMatchObject({ status: "paid", paidAmount: 63_300 });
    const s = await detail(no);
    expect(count(s, PLANNED_TOTAL_LABEL)).toBe(0);
    expect(count(s, "서류로 확정한 지급 예정액")).toBe(0);
    expect(s).toContain(PAID_TOTAL_LABEL);
    expect(s).toContain("서류로 확정한 지급액");
  });

  it("담당자가 원본으로 정해 지급: 담당자 줄은 '지급액 합계', 검토 결과의 합계는 지급액이 아니라고 밝힌다", async () => {
    const at = new Date(Date.now() - 3600_000);
    const no = await received("c_r42c", at);
    attachReview(no, { ...okReview(0), docs: [{ docType: "receipt", status: "failed", issues: [] }], state: "unreadable" }, at);
    const row = confirmByStaff(no);
    expect(row.status).toBe("paid");
    const s = await detail(no);
    expect(count(s, PLANNED_TOTAL_LABEL)).toBe(0);
    expect(count(s, "서류로 확정한 지급 예정액")).toBe(0);
    expect(s).toContain("담당자가 정한 지급액");
    expect(s).toContain(reviewTotalLabel(row));
    expect(reviewTotalLabel(row)).toContain("지급에 쓰지 않음");
    // 접수함 API 의 검토 결과도 같은 이름이다
    expect(row.review!.lines.at(-1)!.label).toContain("지급에 쓰지 않음");
  });
});

describe("R4-3 — 우체국보험 화면의 청구인 어림 범위", () => {
  it("작은 쪽이 0원이면 '많게는 30,000원까지 (어림)' — '0원 ~ 30,000원'이 아니다", async () => {
    const no = await received("c_r43", new Date());
    const s = await detail(no);
    expect(s).toContain("많게는 30,000원까지 (어림)");
    expect(s).not.toContain("0원 ~ 30,000원");
    const inbox = text(renderToStaticMarkup(InsurerInbox()));
    expect(inbox).toContain("많게는 30,000원까지 (어림)");
    expect(inbox).not.toContain("0원~30,000원");
  });
});
