/**
 * 청구이음 — 서류와 건의 회귀 테스트 (v3 검토 CLAIMS-A 항목).
 * 판독 결과를 손으로 만들어 넣는 빠른 테스트가 대부분이고, 이미지를 다루는 것(EXIF·크기)만 sharp 로 그림을 만든다.
 */
import { createHash } from "node:crypto";
import { deflateSync, crc32 } from "node:zlib";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * (6차 A05) 거부된 서류는 이미지를 보관하지 않게 되어, EXIF 시험의 빈 흰 사진(진짜 판독으로는 '쓸 수 없는 서류')으로는 보관된 이미지를 볼 수 없다.
 * 그 두 시험만 판독기를 '김영자 K1 영수증을 읽은 것'으로 바꿔 서류가 보관되게 한다(그 밖의 시험은 진짜 판독 그대로). 기대는 그대로다.
 */
const ocrSwitch = vi.hoisted(() => ({ fake: null as unknown }));
vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  return { ...real, readDocument: async (image: Buffer) => (ocrSwitch.fake ? JSON.parse(JSON.stringify(ocrSwitch.fake)) : real.readDocument(image)) };
});
import {
  casesOf, caseView, confirmDoc, demoDocTypes, docDetail, docImage, findGaps, removeDoc, tagOf, uploadDoc,
} from "@/lib/claims";
import { applyDocs, estimateAll, loadBoard, refreshStages } from "@/lib/claims/board";
import { casesOfUser, docsOfUser, insertDoc, type CaseRow, type StoredParsed } from "@/lib/claims/store";
import { tagRows } from "@/lib/claims/tags";
import { judge } from "@/lib/claims/upload";
import {
  activeDelegation, AppError, decideDelegation, getUser, notificationsFor, policiesOf, requestDelegation, unreadCount, type Ctx,
} from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { findHospitalByName } from "@/lib/hospital";
import type { ClaimHistoryRow } from "@/lib/mydata";
import { tagAmounts } from "@/lib/rules";
import type { DocType, FieldKey, OcrCheck, OcrField, ParsedRow } from "@/lib/types";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const kim = () => getUser("u_kim")!;
/** u_park(아들)이 김영자의 '청구서 작성까지' 허락을 받은 상태 */
function helperOfKim(): Ctx {
  const son = getUser("u_park")!;
  if (!activeDelegation("u_kim", "u_park")) {
    const id = requestDelegation(son, kim().phone, "아들", "claim");
    decideDelegation(kim(), id, "approve");
  }
  const d = activeDelegation("u_kim", "u_park")!;
  return { me: son, subject: kim(), delegation: d, canDraft: d.scope === "claim", canSend: false };
}
const errorOf = async (fn: () => unknown): Promise<AppError> => {
  try {
    await fn();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("AppError 가 나지 않았다");
};

const f = <T extends string | number>(value: T | null, confidence = 95): OcrField<string | number> =>
  ({ value, confidence: value === null ? 0 : confidence, bbox: value === null ? null : { x0: 10, y0: 20, x1: 110, y1: 44 }, raw: value === null ? null : String(value), origin: "ocr" });
const OK_CHECKS = (): OcrCheck[] => [
  { id: "quality", label: "사진 품질", ok: true, detail: "" },
  { id: "sum_total", label: "진료비 총액", ok: true, detail: "" },
  { id: "sum_patient", label: "환자부담 총액", ok: true, detail: "" },
];
const OK = { status: "ok" as const, issues: [], reviewFields: [] };

/** 김영자 K1(수성튼튼정형외과의원 2024-01-12, 카드 97,200원) 영수증을 읽은 모양 */
function receipt(over: Partial<Record<FieldKey, string | number | null>> = {}, conf: Partial<Record<FieldKey, number>> = {}): StoredParsed {
  const v: Record<string, string | number | null> = {
    hospitalName: "수성튼튼정형외과의원", bizNo: "905-90-00015", receiptNo: "202401-00903", patientName: "김영자", chartNo: "357901",
    periodStart: "2024-01-12", periodEnd: "2024-01-12", dept: "정형외과",
    coveredSelf: 17200, coveredInsurer: 40400, fullSelf: 0, noncovered: 80000, totalAmount: 137600, patientTotal: 97200, ...over,
  };
  return {
    docType: "receipt", typeConfidence: 95, kind: "outpatient",
    fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, f(x, conf[k as FieldKey] ?? 95)])), rows: [], drugs: [], checks: OK_CHECKS(),
    confidence: 90, width: 1654, height: 2339, angle: 0, ms: 1,
  };
}
function cert(docType: "visit_cert" | "prescription", fields: Partial<Record<FieldKey, string | number | null>>): StoredParsed {
  const v = { hospitalName: "수성튼튼정형외과의원", patientName: "김영자", periodStart: "2024-01-12", periodEnd: "2024-01-12", ...fields };
  return {
    ...receipt(), docType, kind: docType === "visit_cert" ? "outpatient" : null,
    fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, f(x as string | null, 88)])),
    checks: [{ id: "quality", label: "", ok: true, detail: "" }],
  };
}

let seq = 0;
/** 서류 한 장을 보관함에 바로 넣는다 (판독은 건너뛴다) */
function put(caseId: string | null, docType: DocType, p: StoredParsed, over: { status?: "ok" | "review"; reviewFields?: FieldKey[]; issues?: string[]; userId?: string } = {}) {
  const s = (k: FieldKey) => (p.fields[k]?.value ?? null) as string | null;
  return insertDoc({
    caseId, userId: over.userId ?? "u_kim", uploadedBy: over.userId ?? "u_kim", source: "photo", docType, status: over.status ?? "ok",
    issues: over.issues ?? [], confidence: 88, image: Buffer.from(`가짜 이미지 ${++seq}`), mime: "image/jpeg", sha256: `seed-${seq}`, parsed: p,
    reviewFields: over.reviewFields ?? [], hospitalId: findHospitalByName(s("hospitalName") ?? "")?.id ?? null, hospitalName: s("hospitalName"),
    receiptNo: s("receiptNo"), rxNo: s("rxNo"), chartNo: s("chartNo"), periodStart: s("periodStart"), periodEnd: s("periodEnd"),
    claimId: null, transferSha256: null, readState: "done",
  });
}
const k1Case = () => {
  findGaps(self("u_kim"));
  return casesOfUser("u_kim").find((c) => c.hospitalName === "수성튼튼정형외과의원" && c.date === "2024-01-12")!;
};

beforeEach(() => {
  resetDemo();
  ocrSwitch.fake = null;
});

describe("access-1 — 사람이 고친 금액을 찾을 때의 금액과 견준다", () => {
  /** reviewFields 가 공단부담금 하나뿐인 영수증 (나머지 금액은 또렷하게 읽혀 검산까지 맞았다) */
  const seed = (caseId: string) => put(caseId, "receipt", receipt({}, { coveredInsurer: 40 }), {
    status: "review", reviewFields: ["coveredInsurer"], issues: ["또렷하지 않은 글자가 있어요 (공단부담금)"],
  });

  it("카드로 찾은 건은 찾을 때의 금액을 따로 남긴다", () => {
    const k1 = k1Case();
    expect(k1).toMatchObject({ foundBy: "card", paid: 97200, foundPaid: 97200 });
  });

  it("확인하라고 묻지 않은 금액을 부풀려 고치면 확인 필요로 남고, 다시 확인해도 카드 결제 금액과 달라 건의 금액이 바뀌지 않는다", () => {
    const k1 = k1Case();
    const doc = seed(k1.id);
    const ctx = self("u_kim");
    const inflate = { coveredSelf: 99000, noncovered: 0, totalAmount: 139400, patientTotal: 99000 };
    const first = confirmDoc(ctx, doc.id, inflate);
    expect(first.doc.status).toBe("review");
    expect(first.doc.issues[0]).toContain("확인할 곳이 아니던 금액");
    expect(first.doc.issues[0]).toContain("본인부담금 17,200원 → 99,000원");
    expect(first.doc.reviewFields).toEqual(expect.arrayContaining(["coveredSelf", "noncovered", "patientTotal"]));
    expect(caseView(ctx, k1.id)).toMatchObject({ paid: 97200, coveredSelf: null, confirmed: false });

    // 그대로 한 번 더 확정을 눌러도: 카드로 결제한 금액과 달라 쓰지 않는다
    const second = confirmDoc(ctx, doc.id);
    expect(second.doc.status).toBe("review");
    expect(second.doc.issues.join(" ")).toContain("카드로 결제한 금액(97,200원)과 달라요");
    const v = caseView(ctx, k1.id);
    expect(v).toMatchObject({ paid: 97200, coveredSelf: null, confirmed: false, stage: "review" });
    expect(v.estimate.exact).toBe(false);
  });

  it("읽은 값이 맞다고만 확인하면 통과하고, 금액이 카드 결제와 같으니 건에 반영된다", () => {
    const k1 = k1Case();
    const doc = seed(k1.id);
    const r = confirmDoc(self("u_kim"), doc.id);
    expect(r.doc.status).toBe("ok");
    expect(caseView(self("u_kim"), k1.id)).toMatchObject({ paid: 97200, coveredSelf: 17200, noncovered: 80000 });
  });

  it("OCR 로 통과한 영수증이라도 카드 결제 금액과 다르면 건의 금액으로 쓰지 않는다", () => {
    const k1 = k1Case();
    const doc = put(k1.id, "receipt", receipt({ coveredSelf: 47200, totalAmount: 167600, patientTotal: 127200 }));
    const row = casesOfUser("u_kim").find((c) => c.id === k1.id)!;
    expect(applyDocs(row, docsOfUser("u_kim"))).toMatchObject({ paidMismatch: true });
    expect(docDetail(self("u_kim"), doc.id)).toMatchObject({ status: "review" });
    expect(casesOfUser("u_kim").find((c) => c.id === k1.id)).toMatchObject({ paid: 97200, coveredSelf: null, confirmed: false });
  });
});

describe("access-3 — 가족이 서류를 지우거나 고치면 본인에게 알리고 누가 했는지 남긴다", () => {
  it("가족이 지운 서류에는 그 가족의 이름이 남고, 본인에게 알림이 간다", () => {
    const k1 = k1Case();
    const doc = put(k1.id, "receipt", receipt());
    const helper = helperOfKim();
    const before = unreadCount("u_kim");
    removeDoc(helper, doc.id);
    const d = docDetail(self("u_kim"), doc.id);
    expect(d.status).toBe("rejected");
    expect(d.issues).toEqual(["박민수 님이 지운 서류예요"].map((x) => x.replace("박민수", getUser("u_park")!.name)));
    expect(unreadCount("u_kim")).toBe(before + 1);
    const n = notificationsFor("u_kim")[0];
    expect(n.title).toContain(`${getUser("u_park")!.name} 님이 서류를 지웠어요`);
    expect(n.body).toContain("수성튼튼정형외과의원 2024-01-12 진료의 진료비 계산서·영수증을 지웠어요");
  });

  it("본인이 지우면 '본인이 지운 서류예요', 알림은 없다", () => {
    const k1 = k1Case();
    const doc = put(k1.id, "receipt", receipt());
    const before = unreadCount("u_kim");
    removeDoc(self("u_kim"), doc.id);
    expect(docDetail(self("u_kim"), doc.id).issues).toEqual(["본인이 지운 서류예요"]);
    expect(unreadCount("u_kim")).toBe(before);
  });

  it("가족이 읽은 값을 고치면 본인에게 무엇을 고쳤는지 알리고, 서류에 확인한 사람이 남는다", () => {
    const k1 = k1Case();
    const doc = put(k1.id, "receipt", receipt({ receiptNo: null }), { status: "review", reviewFields: ["receiptNo"] });
    const helper = helperOfKim();
    const before = unreadCount("u_kim");
    const r = confirmDoc(helper, doc.id, { receiptNo: "202401-00903" });
    expect(r.doc).toMatchObject({ status: "ok", confirmedBy: "u_park", confirmedByName: getUser("u_park")!.name, uploadedByName: "김영자" });
    expect(unreadCount("u_kim")).toBe(before + 1);
    expect(notificationsFor("u_kim")[0].body).toContain("영수증 번호를 고쳤어요");
  });
});

/** 너비×높이 PNG 의 머리말만 만든다 (그림 자료는 1×1 크기로 넣는다 — 크기 검사가 머리말만 읽는지 보려고) */
function pngHeader(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from([0, 0]))), chunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("access-9 — 너무 작거나 큰 사진은 판독 전에 알맞은 사유로 거절한다", () => {
  it("1×1 사진은 '너무 작아요'(400), 보관함에 아무것도 남지 않는다", async () => {
    const tiny = await sharp({ create: { width: 1, height: 1, channels: 3, background: "#fff" } }).png().toBuffer();
    const e = await errorOf(() => uploadDoc(self("u_kim"), tiny, "photo"));
    expect(e.status).toBe(400);
    expect(e.message).toContain("사진이 너무 작아요");
    expect(docsOfUser("u_kim")).toEqual([]);
  });

  it("1억 화소를 넘는 사진은 '너무 커요'(400) — '열 수 없어요'가 아니다", async () => {
    const e = await errorOf(() => uploadDoc(self("u_kim"), pngHeader(30000, 30000), "photo"));
    expect(e.status).toBe(400);
    expect(e.message).toContain("사진이 너무 커요");
  });
});

describe("access-7 — 올린 사진의 위치·기기 정보(EXIF)를 지우고 보관한다", () => {
  it("EXIF 가 든 JPEG 를 올리면 보관·내려받기 이미지에는 EXIF 가 없고, 같은 사진인지는 원본 지문으로 가린다", async () => {
    const original = await sharp({ create: { width: 640, height: 900, channels: 3, background: "#ffffff" } })
      .jpeg().withExif({ IFD0: { Make: "TestPhone", Model: "GPS-Cam" } }).toBuffer();
    expect(original.includes(Buffer.from("TestPhone"))).toBe(true);
    ocrSwitch.fake = { ...receipt(), lines: [] };
    const r = await uploadDoc(self("u_kim"), original, "photo");
    expect(r.doc.status).not.toBe("rejected");
    const { image, mime } = docImage(self("u_kim"), r.doc.id);
    expect(mime).toBe("image/jpeg");
    expect(image.includes(Buffer.from("TestPhone"))).toBe(false);
    expect(image.includes(Buffer.from("Exif\0\0"))).toBe(false);
    expect((await sharp(image).metadata()).exif).toBeUndefined();
    // 그림은 그대로다 (덧붙임 조각만 뗐다)
    expect((await sharp(image).raw().toBuffer()).equals(await sharp(original).raw().toBuffer())).toBe(true);
    expect(r.doc.sha256).toBe(createHash("sha256").update(original).digest("hex"));
    // 같은 원본을 다시 올리면 같은 사진으로 알아본다
    const again = await uploadDoc(self("u_kim"), original, "photo");
    if (r.doc.status !== "rejected") expect(again.doc.issues[0]).toContain("같은 사진");
  });

  it("PNG 의 글 조각(tEXt)도 지운다", async () => {
    const png = await sharp({ create: { width: 640, height: 900, channels: 3, background: "#ffffff" } })
      .png().withMetadata({ exif: { IFD0: { Make: "TestPhone" } } }).toBuffer();
    ocrSwitch.fake = { ...receipt(), lines: [] };
    const r = await uploadDoc(self("u_kim"), png, "photo");
    expect(r.doc.status).not.toBe("rejected");
    const { image } = docImage(self("u_kim"), r.doc.id);
    expect(image.includes(Buffer.from("TestPhone"))).toBe(false);
  });
});

describe("남의 서류로 거부한 사진은 보관하지 않는다", () => {
  it("사람이 이름을 본인과 다르게 고쳐 거부되면 이미지와 판독 결과를 지우고 사유만 남긴다", () => {
    const k1 = k1Case();
    const doc = put(k1.id, "receipt", receipt({ patientName: null }), { status: "review", reviewFields: ["patientName"] });
    const r = confirmDoc(self("u_kim"), doc.id, { patientName: "김철수" });
    expect(r.doc.status).toBe("rejected");
    expect(r.doc.issues[0]).toContain("다른 분의 서류예요");
    expect(r.doc.parsed).toBeNull();
    expect(docImage.bind(null, self("u_kim"), doc.id)).toThrow("보관하지 않았어요");
  });
});

describe("ocr-2 — 질병분류기호가 엇갈리면 두 서류 모두 사람이 고칠 수 있다", () => {
  it("먼저 올린 통원확인서가 틀리게 읽혔어도, 처방전을 맞는 값으로 확인하면 처방전이 통과하고 통원확인서만 확인 필요로 남는다", () => {
    const k1 = k1Case();
    const vc = put(k1.id, "visit_cert", cert("visit_cert", { kcd: "I41.79", chartNo: "357901" }));
    const rx = put(k1.id, "prescription", cert("prescription", { kcd: "M17.9", hospitalCode: "37300015", rxNo: "20240112-제00009호" }));
    const row = casesOfUser("u_kim").find((c) => c.id === k1.id)!;
    expect(applyDocs(row, docsOfUser("u_kim"))).toMatchObject({ kcdConflict: true });
    refreshStages(kim());
    expect(casesOfUser("u_kim").find((c) => c.id === k1.id)!.kcd).toBeNull();
    expect(docDetail(self("u_kim"), vc.id).status).toBe("review");
    expect(docDetail(self("u_kim"), rx.id).status).toBe("review");

    const r = confirmDoc(self("u_kim"), rx.id, { kcd: "M17.9" });
    expect(r.doc.status).toBe("ok");
    expect(casesOfUser("u_kim").find((c) => c.id === k1.id)!.kcd).toBe("M17.9");
    const left = docDetail(self("u_kim"), vc.id);
    expect(left.status).toBe("review");
    expect(left.issues[0]).toContain("확인된 다른 서류의 질병분류기호(M17.9)");
    // 통원확인서도 고칠 수 있다 (예전에는 409 '확인할 것이 없는 서류예요')
    const fixed = confirmDoc(self("u_kim"), vc.id, { kcd: "M17.9" });
    expect(fixed.doc.status).toBe("ok");
    expect(fixed.case).toMatchObject({ kcd: "M17.9" });
  });
});

describe("ocr-3 — 이름이 한 글자 다른 가족의 서류", () => {
  it("환자등록번호가 본인 서류와 다르면 같은 날 영수증이 있어도 확인 필요, 이름이 정확하면 그대로 통과", () => {
    const mine = { ...put(null, "receipt", receipt()) };
    const sibling = cert("visit_cert", { patientName: "김영숙", chartNo: "999999", kcd: "M17.9" });
    const j = judge(kim(), "visit_cert", sibling, OK, [mine]);
    expect(j.status).toBe("review");
    expect(j.reviewFields).toEqual(expect.arrayContaining(["patientName", "chartNo"]));
    expect(j.issues.join(" ")).toContain("가족의 서류가 아닌지");
    // 환자등록번호가 같으면 한 글자 오독으로 본다
    expect(judge(kim(), "visit_cert", cert("visit_cert", { patientName: "김영지", chartNo: "357901", kcd: "M17.9" }), OK, [mine]).status).toBe("ok");
    // 이름이 정확한 처방전은 그대로 통과
    expect(judge(kim(), "prescription", cert("prescription", { patientName: "김영자", kcd: "M17.9", rxNo: "20240112-제00009호", hospitalCode: "37300015" }), OK, [mine]).status).toBe("ok");
  });
});

describe("ocr-5 — 고른 진료와 날짜만 다르게 읽힌 영수증", () => {
  it("새 건을 만들지 않고 고른 건에 붙여 진료일을 묻는다. 날짜를 고치면 통과한다", () => {
    const k1 = k1Case();
    const n = casesOfUser("u_kim").length;
    const doc = put(k1.id, "receipt", receipt({ patientName: null, periodStart: "2024-01-17", periodEnd: "2024-01-17" }), { status: "review", reviewFields: ["patientName"] });
    const r = confirmDoc(self("u_kim"), doc.id, { patientName: "김영자" });
    expect(r.createdCase).toBe(false);
    expect(r.doc.status).toBe("review");
    expect(r.doc.caseId).toBe(k1.id);
    expect(r.doc.reviewFields).toContain("periodStart");
    expect(r.doc.issues[0]).toContain("다른 날(2024-01-17)");
    expect(casesOfUser("u_kim")).toHaveLength(n);

    const ok = confirmDoc(self("u_kim"), doc.id, { periodStart: "2024-01-12", periodEnd: "2024-01-12" });
    expect(ok.doc.status).toBe("ok");
    expect(ok.case).toMatchObject({ id: k1.id, coveredSelf: 17200 });
  });

  it("사람이 그 날짜가 맞다고 확인하면 서류대로 새 건을 만들고, 그 서류를 지우면 근거 없는 건이 남지 않는다", () => {
    const k1 = k1Case();
    const n = casesOfUser("u_kim").length;
    const doc = put(k1.id, "receipt", receipt({ periodStart: "2024-01-17", periodEnd: "2024-01-17" }, { coveredInsurer: 40 }), { status: "review", reviewFields: ["coveredInsurer"] });
    confirmDoc(self("u_kim"), doc.id);
    const made = confirmDoc(self("u_kim"), doc.id);
    expect(made.createdCase).toBe(true);
    expect(made.case).toMatchObject({ date: "2024-01-17", foundBy: "upload" });
    expect(casesOfUser("u_kim")).toHaveLength(n + 1);
    const removed = removeDoc(self("u_kim"), doc.id);
    expect(removed.case).toBeNull();
    expect(casesOfUser("u_kim").filter((c) => c.foundBy === "upload")).toEqual([]);
    expect(casesOfUser("u_kim")).toHaveLength(n);
  });
});

describe("ocr-6 — 사업자등록번호가 반대 증거일 때의 요양기관 찾기", () => {
  it("등록되지 않은 번호를 또렷하게 읽었으면 한 글자 다른 상호로 붙이지 않는다", () => {
    const j = judge(kim(), "receipt", receipt({ hospitalName: "내당외과의원", bizNo: "611-22-33334", receiptNo: "R-9" }), OK, []);
    expect(j.hospital).toBeNull();
    expect(j.hospitalName).toBe("내당외과의원");
    // 번호를 못 읽었으면(흐림) 예전처럼 한 글자 다른 상호로 찾는다
    const blurry = judge(kim(), "receipt", receipt({ hospitalName: "내당외과의원", bizNo: "611-22-33334", receiptNo: "R-9" }, { bizNo: 40 }), OK, []);
    expect(blurry.hospital?.name).toBe("내당내과의원");
    expect(blurry.checks.find((c) => c.id === "hospital")!.detail).toContain("한 글자 다르게 읽힌 상호로 찾음");
  });

  it("상호는 같은데 번호가 여러 자리 다르면 확인 필요, 한두 자리 오독이면 상호로 찾는다", () => {
    const j = judge(kim(), "receipt", receipt({ hospitalName: "범어든든내과의원", bizNo: "611-22-33335", receiptNo: "R-9" }), OK, []);
    expect(j.status).toBe("review");
    expect(j.reviewFields).toEqual(expect.arrayContaining(["bizNo"]));
    expect(j.issues.join(" ")).toContain("등록된 범어든든내과의원의 번호");
    // 사람이 서류를 보고 확인했으면 다시 묻지 않는다
    const seen = receipt({ hospitalName: "범어든든내과의원", bizNo: "611-22-33335", receiptNo: "R-9" });
    seen.fields.hospitalName = { ...seen.fields.hospitalName!, origin: "user" };
    expect(judge(kim(), "receipt", seen, OK, [])).toMatchObject({ status: "ok", hospital: expect.objectContaining({ name: "범어든든내과의원" }) });
    const typo = judge(kim(), "receipt", receipt({ hospitalName: "범어든든내과의원", bizNo: "906-90-00028", receiptNo: "R-9" }), OK, []);
    expect(typo).toMatchObject({ status: "ok" });
    expect(typo.hospital?.name).toBe("범어든든내과의원");
    expect(typo.checks.find((c) => c.id === "hospital")!.detail).toContain("상호로 찾음");
  });
});

describe("ocr-9 — 꼬리표의 자모 어림이 급여 항목을 보상 제외로 빼지 않는다", () => {
  it("영양지도료·영양집중지원료(급여)는 꼬리표가 없고, 비급여 영양 주사는 보상 제외로 본다", () => {
    expect(tagOf({ category: null, name: "영양지도료", noncovered: 0 })).toBeNull();
    expect(tagOf({ category: null, name: "영양집중지원료", noncovered: 0 })).toBeNull();
    expect(tagOf({ category: null, name: "영양주사", noncovered: 30000 })?.tag).toBe("nutrition");
    expect(tagOf({ category: null, name: "영양제(수액)", noncovered: 30000 })?.tag).toBe("nutrition");
    // 사전 낱말이 떨어져 있는 영양 주사도 비급여 주사 특약이 아니라 보상 제외
    expect(tagOf({ category: "주사료", name: "비타민C 정맥주사", noncovered: 50000 })?.tag).toBe("nutrition");
    expect(tagOf({ category: "주사료", name: "글루타치온 주사", noncovered: 50000 })?.tag).toBe("nutrition");
    // 떨어진 두 낱말(비타민 + 주사)은 비급여 줄에만 — 급여로 맞은 주사는 치료 목적이다
    expect(tagOf({ category: "주사료", name: "비타민C 정맥주사", noncovered: 0 })).toBeNull();
    const rows: ParsedRow[] = [
      { date: null, category: null, code: null, name: "영양지도료", total: 10000, coveredSelf: 3000, coveredInsurer: 7000, fullSelf: 0, noncovered: 0, confidence: 90 },
    ];
    expect(tagAmounts(tagRows(rows).items).excluded).toBe(0);
  });
});

describe("money-7 — 상급병실료 차액의 하루 한도를 입원 기간으로 센다", () => {
  const room = (non: number): ParsedRow => ({ date: null, category: "입원료", code: "ZB190", name: "상급병실료 차액(1인실)", total: non, coveredSelf: 0, coveredInsurer: 0, fullSelf: 0, noncovered: non, confidence: 90 });
  it("300,000원 × 2박이면 절반 150,000원을 보상하고 150,000원만 제외", () => {
    expect(tagAmounts(tagRows([room(300000)], { stayDays: 2 }).items).excluded).toBe(150000);
    // 입원 기간을 모르면 예전처럼 하루치 한도 (보수적)
    expect(tagAmounts(tagRows([room(300000)]).items).excluded).toBe(200000);
    // 하루 한 줄씩 찍힌 경우: 한도를 입원 기간보다 크게 잡지 않는다 (2박에 300,000원 줄 둘 → 보상 200,000원까지)
    expect(tagAmounts(tagRows([room(300000), room(300000)], { stayDays: 2 }).items).excluded).toBe(400000);
  });
});

describe("money-5 — 같은 묶음의 외래가 아직 어림일 때 확정된 약국 건", () => {
  it("한옥분 2026-05-26: 약국 영수증만 먼저 확정돼도 '받을 보험금 없음'으로 건너뛰지 않는다", () => {
    const han = getUser("u_han")!;
    findGaps(self("u_han"));
    const rx = casesOfUser("u_han").find((c) => c.hospitalName === "범어한마음약국" && c.date === "2026-05-26")!;
    const out = casesOfUser("u_han").find((c) => c.hospitalName === "수성튼튼정형외과의원" && c.date === "2026-05-26")!;
    expect(rx.groupKey).toBe(out.groupKey);
    const p: StoredParsed = {
      ...receipt({
        hospitalName: "범어한마음약국", bizNo: null, receiptNo: "RX-0526", patientName: "한옥분", chartNo: null, periodStart: "2026-05-26", periodEnd: "2026-05-26",
        dept: null, coveredSelf: 4100, coveredInsurer: 9600, fullSelf: 0, noncovered: 0, totalAmount: 13700, patientTotal: 4100,
      }), docType: "pharmacy_receipt", kind: "pharmacy",
    };
    put(rx.id, "pharmacy_receipt", p, { userId: "u_han" });
    applyDocs(casesOfUser("u_han").find((c) => c.id === rx.id)!, docsOfUser("u_han"));
    refreshStages(han);
    const v = caseView(self("u_han"), rx.id);
    expect(v.confirmed).toBe(true);
    expect(v.stage).not.toBe("skipped");
    expect(v.stage).toBe("ready");
    expect(v.estimate.high).toBeGreaterThan(0);
  });
});

describe("money-6 — 낸 돈만 아는 건도 비급여 보험금의 큰 쪽을 안다", () => {
  it("한옥분(4세대)의 실손24 건: noncoveredPay 는 0, noncoveredPayMax 는 범위의 큰 쪽", () => {
    findGaps(self("u_han"));
    const b = loadBoard(getUser("u_han")!);
    const s24 = b.cases.filter((c) => c.route === "s24" && c.stage === "found");
    expect(s24.length).toBeGreaterThan(0);
    for (const c of s24) {
      const e = b.est.get(c.id)!;
      expect(e.noncoveredPay).toBe(0);
      expect(e.noncoveredPayMax).toBe(e.estimate.high);
      expect(e.noncoveredPayMax).toBeGreaterThan(0);
    }
  });
});

describe("money-12 — 다른 경로로 청구한 진료도 연간 한도 누계에 넣는다", () => {
  it("같은 계약 연도에 다른 경로로 180번 통원 보험금을 받았으면 다음 통원은 연간 횟수 한도에 걸린다 (2세대)", () => {
    const k1 = k1Case();
    const c: CaseRow = { ...k1, confirmed: true, coveredSelf: 17200, fullSelf: 0, noncovered: 80000, groupKey: "" };
    const policies = policiesOf("u_kim");
    const history: ClaimHistoryRow[] = Array.from({ length: 180 }, (_, i) => ({
      id: `ch_t${i}`, userId: "u_kim", hospitalName: "다른정형외과의원", date: "2024-01-12", endDate: "2024-01-12",
      claimedAt: "2024-01-20T01:00:00.000Z", paidAmount: 5000, channel: "우체국 창구", memo: null,
    }));
    expect(estimateAll([c], policies).get(c.id)!.estimate.amount).toBeGreaterThan(0);
    const e = estimateAll([c], policies, history).get(c.id)!;
    expect(e.estimate.amount).toBe(0);
    expect(e.zeroReason).toBe("over_limit");
    // 지급액이 없던 청구는 세지 않는다
    expect(estimateAll([c], policies, history.map((h) => ({ ...h, paidAmount: 0 }))).get(c.id)!.estimate.amount).toBeGreaterThan(0);
  });
});

describe("fidelity-6 — 다른 경로로 청구한 이력이 있으면 '청구해 본 적이 없어요'라고 하지 않는다", () => {
  it("김영자는 창구 청구 이력이 있다", () => {
    findGaps(self("u_kim"));
    const b = loadBoard(kim());
    expect(b.everClaimed).toBe(true);
    for (const v of casesOf("u_kim").filter((x) => x.open)) expect(v.risk.reasons.join(" ")).not.toContain("아직 청구해 본 적이 없어요");
  });
});

describe("TODO — 시연 단추용 서류 종류와 응답 문구의 조사", () => {
  it("demoDocTypes: 병원 기록에서 뗄 수 있는 서류. 남의 건은 404", async () => {
    const k1 = k1Case();
    const types = demoDocTypes(self("u_kim"), k1.id);
    expect(types).toEqual(expect.arrayContaining(["receipt", "detail"]));
    expect((await errorOf(() => demoDocTypes(self("u_lee"), k1.id))).status).toBe(404);
  });

  it("서류 올리기·확인의 응답 문구에 '이(가)'·'은(는)'·'을(를)' 이 남지 않는다", () => {
    const k1 = k1Case();
    const doc = put(k1.id, "receipt", receipt({ receiptNo: null }), { status: "review", reviewFields: ["receiptNo"] });
    const r = confirmDoc(self("u_kim"), doc.id, { receiptNo: "202401-00903" });
    expect(r.message).not.toMatch(/(이\(가\)|은\(는\)|을\(를\)|과\(와\)|으로\(로\))/);
    expect(r.message.length).toBeGreaterThan(5);
  });
});
