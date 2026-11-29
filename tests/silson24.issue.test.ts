/**
 * 실손24 중계: 병원이 서류를 발급하지 못했을 때. 한 장이라도 못 내면 아무것도 보내지 않고, 사유를 숨기지 않는다.
 * (서류 렌더링을 일부러 실패시키려고 docs 모듈을 바꿔 끼우므로 파일을 따로 둔다.)
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getUser } from "@/lib/core";
import { db, resetDemo } from "@/lib/db";
import { findHospitalByName, visitsOfPatient } from "@/lib/hospital";
import { FAILURE_LABELS, listTransmissions, transmit } from "@/lib/silson24";
import { DOC_LABEL, type DocModel } from "@/lib/types";

const broken = vi.hoisted(() => ({ docType: null as string | null }));
// 실제 라이브러리 오류처럼 서버 경로가 섞인 문구 — 이력과 화면에 그대로 나가면 안 된다
const BROKEN_MESSAGE = vi.hoisted(() => "ENOENT: no such file '/srv/claim-ieum/assets/fonts/NanumMyeongjo.ttf' (서류 글꼴에 없는 글자가 있습니다: □)");
vi.mock("@/lib/docs", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/docs")>();
  return {
    ...real,
    renderDoc: (model: DocModel) => {
      if (model.docType === broken.docType) throw new Error(BROKEN_MESSAGE);
      return real.renderDoc(model);
    },
    renderDocAsync: async (model: DocModel) => {
      if (model.docType === broken.docType) throw new Error(BROKEN_MESSAGE);
      return real.renderDocAsync(model);
    },
  };
});

beforeEach(() => {
  broken.docType = null;
  resetDemo();
});

describe("병원이 서류를 발급하지 못하면", () => {
  it("failed(ISSUE_FAILED) 로 기록하고 아무것도 넘기지 않는다 — 먼저 만든 서류도", async () => {
    const kim = getUser("u_kim")!;
    const dgu = findHospitalByName("달구벌대학교병원")!;
    const outpatient = visitsOfPatient(kim).find((v) => v.hospitalId === dgu.id && v.kind === "outpatient" && v.rxNo && v.date >= "2025-10-25")!;
    const pharmacy = visitsOfPatient(kim).find((v) => v.kind === "pharmacy" && v.rxNo === outpatient.rxNo)!;

    // 영수증·세부내역은 만들어졌지만 세 번째인 처방전에서 실패한다
    broken.docType = "prescription";
    const { transmission: t, docs } = await transmit(kim, kim, [pharmacy.id, outpatient.id]);
    expect(docs).toEqual([]);
    expect(t).toMatchObject({ status: "failed", failure: null, failureCode: "ISSUE_FAILED", items: [], requested: 2 });
    // 어느 병원·어느 진료·어느 서류인지는 알리되, 내부 오류 문구(서버 경로)는 싣지 않는다
    expect(t.failureDetail).toBe(`${FAILURE_LABELS.ISSUE_FAILED}: ${dgu.name} ${outpatient.date} 진료의 ${DOC_LABEL.prescription}`);
    expect(t.failureDetail).not.toMatch(/\/srv|ENOENT|\.ttf/);
    expect(JSON.stringify(listTransmissions())).not.toContain("/srv/");
    expect(t.blocked).toEqual([{ visitId: pharmacy.id, reason: "ISSUE_FAILED" }, { visitId: outpatient.id, reason: "ISSUE_FAILED" }]);
    expect((db().prepare("SELECT COUNT(*) AS n FROM s24_transmission_docs").get() as { n: number }).n).toBe(0);

    // 병원 쪽 문제가 풀리면 같은 건을 다시 보낼 수 있다
    broken.docType = null;
    const again = await transmit(kim, kim, [pharmacy.id, outpatient.id]);
    expect(again.transmission.status).toBe("sent");
    expect(again.docs.map((d) => d.docType)).toEqual(["pharmacy_receipt", "receipt", "detail", "prescription"]);
    expect(listTransmissions().map((x) => x.status)).toEqual(["sent", "failed"]);
  });
});
