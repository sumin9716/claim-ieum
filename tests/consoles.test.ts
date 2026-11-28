/**
 * 가상 기관 화면(병원 자체 시스템)의 API 테스트: 서류 이미지 응답, 수납 등록·미리 계산, 연계 스위치의 입력 검증.
 * 화면 자체는 Playwright 로 띄워 확인했고, 여기서는 라우트 핸들러를 직접 불러 응답을 본다.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { GET as getDoc } from "@/app/api/hospital/docs/[visitId]/[docType]/route";
import { POST as postLink } from "@/app/api/hospital/link/route";
import { POST as postOnline } from "@/app/api/hospital/online/route";
import { POST as postPreview } from "@/app/api/hospital/preview/route";
import { POST as postVisit } from "@/app/api/hospital/visits/route";
import { bytes, kst, period } from "@/components/consoles/labels";
import { resetDemo } from "@/lib/db";
import { docTypesOf, getHospital, getVisit, itemsOf, visitsAt } from "@/lib/hospital";
import { patientTotal } from "@/lib/types";

const CLINIC = "37300015"; // 수성튼튼정형외과의원 (연계 의원)
const UNLINKED = "37200026"; // 칠곡효사랑병원 (미연계 병원)
const PNG = "89504e470d0a1a0a";

const post = (handler: (req: Request) => Promise<Response>, body: unknown) =>
  handler(new Request("http://test/api", { method: "POST", headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }));
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;
const doc = (visitId: string, docType: string, query = "") =>
  getDoc(new NextRequest(`http://test/api/hospital/docs/${visitId}/${docType}${query}`), { params: Promise.resolve({ visitId, docType }) });
const hex = async (r: Response, n: number) => Buffer.from(await r.arrayBuffer()).subarray(0, n).toString("hex");

const newVisit = { hospitalId: CLINIC, patientId: "u_jung", date: "2026-11-20", kind: "outpatient", paidBy: "card", picks: [{ code: "AA254" }, { code: "ZR121", qty: 1 }] };

beforeEach(() => resetDemo());

describe("서류 발급 API", () => {
  const visit = () => visitsAt(CLINIC).find((v) => v.kind === "outpatient")!;

  it("뗄 수 있는 서류를 PNG 로 주고 캐시에 남기지 않는다", async () => {
    const v = visit();
    const r = await doc(v.id, docTypesOf(v.id)[0]);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("image/png");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("content-disposition")).toMatch(/^inline; filename="[\w.-]+\.png"$/);
    expect(await hex(r, 8)).toBe(PNG);
  });

  it("photo=1~3 이면 종이 사진을 흉내 낸 JPEG 를 주고, 같은 seed 는 같은 사진이다", async () => {
    const v = visit();
    const a = await doc(v.id, "detail", "?photo=2&seed=7");
    expect(a.headers.get("content-type")).toBe("image/jpeg");
    expect(a.headers.get("cache-control")).toBe("no-store");
    const first = Buffer.from(await a.arrayBuffer());
    expect(first.subarray(0, 3).toString("hex")).toBe("ffd8ff");
    const again = Buffer.from(await (await doc(v.id, "detail", "?photo=2&seed=7")).arrayBuffer());
    expect(again.equals(first)).toBe(true);
    const other = Buffer.from(await (await doc(v.id, "detail", "?photo=2&seed=8")).arrayBuffer());
    expect(other.equals(first)).toBe(false);
  });

  it("w 를 주면 줄인 그림을, download=1 이면 첨부 파일로 준다", async () => {
    const v = visit();
    const full = Buffer.from(await (await doc(v.id, "detail")).arrayBuffer());
    const small = await doc(v.id, "detail", "?w=300&download=1");
    expect(small.headers.get("content-disposition")).toMatch(/^attachment;/);
    const buf = Buffer.from(await small.arrayBuffer());
    expect(buf.subarray(0, 8).toString("hex")).toBe(PNG);
    expect(buf.length).toBeLessThan(full.length);
  });

  it("뗄 수 없는 서류·없는 진료·없는 종류는 404, 잘못된 쿼리는 400", async () => {
    const v = visit();
    expect((await doc(v.id, "admission_cert")).status).toBe(404); // 외래에는 입·퇴원확인서가 없다
    expect((await doc("v99999", "receipt")).status).toBe(404);
    expect((await doc(v.id, "passport")).status).toBe(404);
    expect((await doc(v.id, "__proto__")).status).toBe(404);
    for (const q of ["?photo=0", "?photo=4", "?photo=x", "?photo=2&seed=-1", "?w=10", "?w=99999"]) {
      const r = await doc(v.id, "detail", q);
      expect(r.status, q).toBe(400);
      expect(String((await json(r)).error)).toMatch(/[가-힣]/);
    }
  });
});

describe("수납 등록 · 미리 계산 API", () => {
  it("미리 계산은 등록과 같은 금액을 돌려주고 아무것도 남기지 않는다", async () => {
    const before = visitsAt(CLINIC).length;
    const p = await json(await post(postPreview, newVisit));
    expect(p.ok).toBe(true);
    const previewId = (p.visit as { id: string }).id;
    expect(visitsAt(CLINIC).length).toBe(before);
    expect(getVisit(previewId)).toBeUndefined();
    expect(itemsOf(previewId)).toEqual([]);

    const r = await post(postVisit, newVisit);
    expect(r.status).toBe(200);
    const created = await json(r);
    const v = getVisit(created.id as string)!;
    expect(visitsAt(CLINIC).length).toBe(before + 1);
    expect(v.patientName).toBe("정만복");
    expect(patientTotal(v)).toBe(p.patientTotal);
    expect(created.patientTotal).toBe(p.patientTotal);
    expect((p.items as unknown[]).length).toBe(itemsOf(v.id).length);
    expect(p.docTypes).toEqual(docTypesOf(v.id));
  });

  it("등록할 수 없는 입력: 미리 계산은 사유를 답으로(200), 등록은 400 으로 돌려준다", async () => {
    const bad = { ...newVisit, picks: [{ code: "AA254", qty: 0 }] };
    const p = await post(postPreview, bad);
    expect(p.status).toBe(200);
    expect(await json(p)).toMatchObject({ ok: false, error: expect.stringContaining("횟수") });
    const r = await post(postVisit, bad);
    expect(r.status).toBe(400);
    expect(String((await json(r)).error)).toContain("횟수");
  });

  it("모양이 틀린 요청을 걸러 낸다", async () => {
    const before = visitsAt(CLINIC).length;
    const cases: [unknown, number][] = [
      ["{깨진 JSON", 400],
      [[1, 2], 400],
      [{ ...newVisit, hospitalId: "00000000" }, 404],
      [{ ...newVisit, patientId: "u_park" }, 400], // 가족은 환자로 고를 수 없다
      [{ ...newVisit, patientId: "nobody" }, 400],
      [{ ...newVisit, date: undefined }, 400],
      [{ ...newVisit, kind: "surgery" }, 400],
      [{ ...newVisit, paidBy: "coupon" }, 400],
      [{ ...newVisit, picks: "AA254" }, 400],
      [{ ...newVisit, picks: [{ qty: 1 }] }, 400],
      [{ ...newVisit, picks: [{ code: "AA254", qty: "2" }] }, 400],
      [{ ...newVisit, date: "2099-01-01" }, 400],
      [{ ...newVisit, kind: "inpatient" }, 400], // 의원에는 입원 병동이 없다
    ];
    for (const [body, status] of cases) {
      for (const handler of [postVisit, postPreview]) {
        const r = await post(handler, body);
        // 업무 규칙 위반은 미리 계산에서는 200 + ok:false 다
        const got = r.status === 200 ? ((await json(r)).ok === false ? 400 : 200) : r.status;
        expect(got, JSON.stringify(body)).toBe(status);
      }
    }
    expect(visitsAt(CLINIC).length).toBe(before);
  });

  it("입원이 아니면 남아 있던 퇴원일 값을 버린다", async () => {
    const r = await post(postVisit, { ...newVisit, endDate: "2026-11-25" });
    expect(r.status).toBe(200);
    const v = getVisit((await json(r)).id as string)!;
    expect(v.endDate).toBe(v.date);
  });
});

describe("실손24 연계 스위치 API", () => {
  it("미연계 → 연계 절차 중 → 연계 완료로 바꾸고, 연계일을 정할 수 있다", async () => {
    expect(getHospital(UNLINKED)!.linkStatus).toBe("unlinked");
    expect((await post(postLink, { hospitalId: UNLINKED, status: "in_progress" })).status).toBe(200);
    expect(getHospital(UNLINKED)).toMatchObject({ linkStatus: "in_progress", linkedSince: null });
    expect((await post(postLink, { hospitalId: UNLINKED, status: "linked", linkedSince: "2026-06-01" })).status).toBe(200);
    expect(getHospital(UNLINKED)).toMatchObject({ linkStatus: "linked", linkedSince: "2026-06-01" });
    expect((await post(postLink, { hospitalId: UNLINKED, status: "unlinked" })).status).toBe(200);
    expect(getHospital(UNLINKED)).toMatchObject({ linkStatus: "unlinked", linkedSince: null });
  });

  it("잘못된 상태·연계일은 받지 않고 그대로 둔다", async () => {
    const before = getHospital(CLINIC)!;
    const cases: [unknown, number][] = [
      ["{", 400],
      [{ hospitalId: "00000000", status: "linked" }, 404],
      [{ hospitalId: CLINIC, status: "maybe" }, 400],
      [{ hospitalId: CLINIC, status: "linked", linkedSince: "2099-01-01" }, 400],
      [{ hospitalId: CLINIC, status: "linked", linkedSince: "2026-02-30" }, 400],
      [{ hospitalId: CLINIC, status: "linked", linkedSince: "2026-13-01" }, 400],
      [{ hospitalId: CLINIC, status: "linked", linkedSince: "2020-01-01" }, 400],
      [{ hospitalId: CLINIC, status: "linked", linkedSince: 20260101 }, 400],
      [{ hospitalId: CLINIC, status: "unlinked", linkedSince: "2026-01-01" }, 400],
    ];
    for (const [body, status] of cases) {
      const r = await post(postLink, body);
      expect(r.status, JSON.stringify(body)).toBe(status);
      expect(String((await json(r)).error)).toMatch(/[가-힣]/);
    }
    expect(getHospital(CLINIC)).toEqual(before);
  });

  it("응답 스위치는 true/false 만 받는다", async () => {
    expect((await post(postOnline, { hospitalId: CLINIC, online: false })).status).toBe(200);
    expect(getHospital(CLINIC)!.online).toBe(0);
    expect((await post(postOnline, { hospitalId: CLINIC, online: "yes" })).status).toBe(400);
    expect((await post(postOnline, { hospitalId: "00000000", online: true })).status).toBe(404);
    expect(getHospital(CLINIC)!.online).toBe(0);
    expect((await post(postOnline, { hospitalId: CLINIC, online: true })).status).toBe(200);
    expect(getHospital(CLINIC)!.online).toBe(1);
  });
});

describe("화면 표기", () => {
  it("시각은 한국 시각으로, 진료기간은 하루면 하루만 적는다", () => {
    expect(kst("2026-11-27T15:30:05.000Z")).toBe("2026-11-28 00:30:05");
    expect(kst("2026-11-27T15:30:05.000Z", false)).toBe("2026-11-28 00:30");
    expect(kst(null)).toBe("");
    expect(period({ date: "2026-05-01", endDate: "2026-05-01" })).toBe("2026-05-01");
    expect(period({ date: "2026-05-01", endDate: "2026-05-02" })).toBe("2026-05-01 ~ 2026-05-02");
    expect(bytes(900)).toBe("900B");
    expect(bytes(144 * 1024)).toBe("144KB");
    expect(bytes(3 * 1024 * 1024)).toBe("3.0MB");
  });
});
