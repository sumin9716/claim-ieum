/**
 * 우체국보험(가상)의 시계: 접수번호·접수 시각·지급 기한은 시연 시계(날짜 = DEMO_TODAY)를 따르고,
 * 심사 20초·60초는 실제로 흐른 시간으로 잰다 (v3 검토 fidelity-11·ux-5).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { getUser, policiesOf } from "@/lib/core";
import { kstDate, resetDemo } from "@/lib/db";
import { attachReview, getClaim, receiveClaim, type ClaimSubmission } from "@/lib/insurer";

// 테스트 설정의 DEMO_TODAY 는 2026-11-27(금). 실제 시계는 이틀 뒤 일요일 오전 11시(한국)라고 하자
const REAL = new Date("2026-11-29T02:00:00.000Z");
const later = (sec: number) => new Date(REAL.getTime() + sec * 1000);

function submission(claimId: string, over: Partial<ClaimSubmission> = {}): ClaimSubmission {
  const u = getUser("u_kim")!;
  const policy = policiesOf("u_kim")[0];
  return {
    claimId, userId: u.id, insuredName: u.name, policyId: policy.id, product: policy.product, account: u.account, estAmount: 10_000,
    transmissionNo: null, cases: [{ hospitalName: "수성맑은빛안과의원", date: "2026-11-20", kind: "outpatient", paid: 20_000, estimate: 10_000 }],
    docs: [{ docType: "receipt", source: "photo", sha256: "a".repeat(64) }], draftedByName: null, ...over,
  };
}

beforeEach(() => resetDemo());

describe("시연 시계", () => {
  it("접수번호의 날짜·접수 시각의 날짜·지급 기한이 모두 시연 기준일(금요일 11-27)을 따른다", () => {
    expect(process.env.DEMO_TODAY).toBe("2026-11-27");
    const { receiptNo } = receiveClaim(submission("c_1"), REAL);
    const row = getClaim(receiptNo, REAL)!;
    expect(receiptNo).toBe("EP-20261127-00001");
    expect(row.receivedAt).toBe("2026-11-27T02:00:00.000Z"); // 한국 11-27 11:00
    expect(kstDate(new Date(row.receivedAt))).toBe(receiptNo.slice(3, 11).replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3"));
    // 금요일 오전 접수 → 월·화·수 = 12-02 (실제 시계로 세면 일요일 접수라 12-03 이 되던 것)
    expect(row.payDue).toBe("2026-12-02");
  });

  it("심사 단계는 실제로 흐른 시간으로 정한다 (시연 시계가 이틀 앞서 있어도 곧바로 지급되지 않는다)", () => {
    const { receiptNo } = receiveClaim(submission("c_1"), REAL);
    expect(getClaim(receiptNo, later(1))!.status).toBe("received");
    expect(getClaim(receiptNo, later(30))!.status).toBe("reviewing");
    expect(getClaim(receiptNo, later(61))).toMatchObject({ status: "paid", paidAmount: 10_000 });
  });

  it("검토 결과를 붙인 시각도 시연 시계로 적는다", () => {
    const { receiptNo } = receiveClaim(submission("c_1", { transmissionNo: "S24-20261127-00001", docs: [{ docType: "receipt", source: "s24", sha256: "b".repeat(64) }] }), REAL);
    attachReview(receiptNo, { payable: 9_000, lines: [], docs: [{ docType: "receipt", status: "ok", issues: [] }], flags: [] }, later(5));
    expect(getClaim(receiptNo, later(6))!.reviewedAt).toBe("2026-11-27T02:00:05.000Z");
  });
});
