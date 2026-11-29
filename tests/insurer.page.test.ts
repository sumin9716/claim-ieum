/**
 * 우체국보험(가상) 화면 문구 (v3 2차 검토 R2-2 · R2-11): 서버 컴포넌트를 직접 불러 정적 HTML 로 그려 본다.
 *  - 청구인 어림만 있는 청구: '청구인 어림 없음 — 서류로 산정' (0 근처의 어림 하한을 청구 금액처럼 보이지 않는다)
 *  - 서류를 읽지 못한 청구: '담당자 확인 필요(모의)'와 '담당자 확인 완료(모의)' 단추
 *  - 담당자 확인 뒤: 원본 기록으로 정한 지급액과 근거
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
import { attachReview, confirmByStaff, receiveClaim } from "@/lib/insurer";
import { blockReason, transmit } from "@/lib/silson24";
import { patientTotal } from "@/lib/types";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

async function stuckClaim() {
  const kim = getUser("u_kim")!;
  const v = visitsOfPatient(kim).find((x) => x.kind === "outpatient" && x.endDate >= "2025-11-27" && blockReason(getHospital(x.hospitalId)!, x.date) === null)!;
  const { transmission, docs } = await transmit(kim, kim, [v.id]);
  const policy = policiesOf("u_kim")[0];
  const at = new Date(Date.now() - 3600_000);
  const { receiptNo } = receiveClaim({
    claimId: "c_page", userId: kim.id, insuredName: kim.name, policyId: policy.id, product: policy.product, account: kim.account,
    estAmount: null, transmissionNo: transmission.id, draftedByName: null,
    cases: [{ hospitalName: getHospital(v.hospitalId)!.name, date: v.date, kind: v.kind, paid: patientTotal(v), estimate: null }],
    docs: docs.map((d) => ({ docType: d.docType, source: "s24", sha256: d.sha256 })),
  }, at);
  attachReview(receiptNo, { payable: 0, lines: [], flags: [], docs: [{ docType: "receipt", status: "failed", issues: [] }], state: "unreadable" }, at);
  return receiptNo;
}
const detail = async (receiptNo: string) => text(renderToStaticMarkup(await ClaimDetail({ params: Promise.resolve({ receiptNo }) })));

beforeEach(() => resetDemo());

describe("우체국보험 화면", () => {
  it("어림만 있는 청구는 '청구인 어림 없음 — 서류로 산정', 읽지 못한 청구는 담당자 확인 안내와 단추", async () => {
    const no = await stuckClaim();
    const s = await detail(no);
    expect(s).toContain("청구인 어림 없음 — 서류로 산정");
    expect(s).toContain("담당자 확인 필요(모의)");
    expect(s).toContain("담당자 확인 완료(모의)");
    const inbox = text(renderToStaticMarkup(InsurerInbox()));
    expect(inbox).toContain("청구인 어림 없음 — 서류로 산정");
    expect(inbox).toContain("담당자 확인 필요(모의)");
  });

  it("담당자 확인 뒤에는 원본 기록으로 정한 지급액과 근거를 보여 주고 단추는 없다", async () => {
    const no = await stuckClaim();
    const row = confirmByStaff(no);
    const s = await detail(no);
    expect(s).toContain("담당자 확인 (모의)");
    expect(s).toContain("담당자가 원본 서류로 확인(모의)");
    expect(s).toContain("담당자가 정한 지급액");
    expect(s).not.toContain("담당자 확인 완료(모의)");
    expect(row.status).toBe("paid");
  });
});
