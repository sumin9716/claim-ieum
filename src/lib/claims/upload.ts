/**
 * 서류 올리기(paper 경로) — 병원 앱에서 받은 이미지나 종이를 찍은 사진을 읽어 건에 붙인다.
 *
 *   이미지 → ocr.readDocument → ocr.assessDoc(종류·품질·필수 항목·검산)
 *          → 청구이음의 검사(본인 대조 · 중복 · 병원 찾기) → 건에 붙이기(없으면 새 건) → 금액·꼬리표 반영 → 단계 다시 정하기
 *
 * 카드에도 실손24 에도 안 나오는 진료(현금 + 미연계 기관)는 이렇게 영수증을 올려야 건이 생긴다.
 * 틀린 값이 조용히 통과하지 않게, 확신이 없는 항목은 '확인 필요'로 두고 사람이 confirmDoc 으로 확인·수정한다.
 */
import { createHash } from "node:crypto";
import sharp from "sharp";
import { AppError, audit, type Ctx } from "../core";
import { today, tx } from "../db";
import { renderDoc, simulatePhoto } from "../docs";
import { buildDoc, deptsOf, docTypesOf, findHospitalByName, getHospital, listHospitals, visitsOfPatient } from "../hospital";
import { assessDoc, readDocument } from "../ocr";
import { hashSeed } from "../prng";
import { addYears } from "../dates";
import { blockReason } from "../silson24";
import {
  DOC_LABEL, patientTotal, type DocType, type FieldKey, type Hospital, type OcrCheck, type OcrField, type ParsedDoc, type User,
  type Visit, type VisitKind,
} from "../types";
import {
  adoptOrphans, applyDocs, isDead, isReceiptType, matchCase, normName, numField, refreshStages, strField, type DocKey,
} from "./board";
import {
  casesOfUser, docsOfUser, getCase, getDoc, getDocImage, insertCase, insertDoc, updateDoc,
  type CaseRow, type DocRow, type StoredParsed,
} from "./store";
import { caseDocView, caseView, type CaseDocView, type CaseView } from "./view";

export type UploadSource = "photo" | "app";

export interface UploadOptions {
  /** 이 건의 서류로 올린다. 서류에 적힌 병원·날짜가 그 건과 다르면 서류에 적힌 대로 맞는 건을 찾는다 */
  caseId?: string;
}

/** 서류 한 장의 자세한 내용 — 확인 화면이 '어디를 읽었나'를 보여 줄 때 쓴다 (항목마다 값·확신도·위치) */
export interface DocDetail extends CaseDocView {
  mime: string;
  sha256: string;
  receiptNo: string | null;
  rxNo: string | null;
  /** 판독 결과. 줄 글자(lines)는 보관하지 않는다. fields[키].bbox 는 width×height 기준 좌표 */
  parsed: StoredParsed | null;
}

export interface UploadResult {
  doc: DocDetail;
  /** 서류가 붙은 건. 쓸 수 없는 서류이거나 맞는 건을 찾지 못했으면 null */
  case: CaseView | null;
  /** 이 서류로 새 건이 생겼는가 (카드·조회로는 찾지 못한 진료) */
  createdCase: boolean;
  /** 결과를 쉬운 말 한두 문장으로 */
  message: string;
}

/** 한 장의 크기 한도 — 휴대전화 사진은 보통 2~8MB 다 (잘못된 파일을 막는 모의 한도) */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const sha256Hex = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const MONEY: readonly FieldKey[] = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"];
/** 실제로 있는 날짜인가 (2024-13-40 처럼 모양만 날짜인 글자는 아니다) */
const isDate = (s: unknown): s is string =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"))
  && new Date(s + "T00:00:00Z").toISOString().slice(0, 10) === s;

const toDetail = (d: DocRow): DocDetail => ({
  ...caseDocView(d), mime: d.mime, sha256: d.sha256, receiptNo: d.receiptNo, rxNo: d.rxNo, parsed: d.parsed,
});

function needDraft(ctx: Ctx) {
  if (!ctx.canDraft) throw new AppError("내역 확인만 허락받은 상태라 서류를 올리거나 고칠 수 없어요.", 403);
}

// ───────────────────────── 청구이음의 검사 ─────────────────────────

/** 글자 수가 같고 한 글자만 다른가 (OCR 이 받침 하나를 잘못 읽은 이름: 돌 → 둘) */
function oneCharOff(a: string, b: string): boolean {
  if (a.length !== b.length || a === b) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
  return diff === 1;
}

/** 서류의 요양기관을 찾는다: 사업자등록번호 → 요양기관기호(처방전) → 상호(공백 무시) → 한 글자 다른 상호(하나뿐일 때만) */
function findHospital(p: StoredParsed): { hospital: Hospital | null; how: string | null } {
  const bizNo = strField(p, "bizNo");
  if (bizNo) {
    const h = listHospitals().find((x) => x.bizNo === bizNo);
    if (h) return { hospital: h, how: "사업자등록번호" };
  }
  const code = strField(p, "hospitalCode");
  if (code) {
    const h = getHospital(code);
    if (h) return { hospital: h, how: "요양기관기호" };
  }
  const name = normName(strField(p, "hospitalName"));
  if (name) {
    const h = findHospitalByName(name);
    if (h) return { hospital: h, how: "상호" };
    // 비슷한 상호는 보수적으로: 다섯 글자 이상이고 한 글자만 다르며 그런 기관이 하나뿐일 때만
    if (name.length >= 5) {
      const near = listHospitals().filter((x) => oneCharOff(normName(x.name), name));
      if (near.length === 1) return { hospital: near[0], how: `상호(한 글자 다르게 읽힘: ${name})` };
    }
  }
  return { hospital: null, how: null };
}

export interface Judged {
  status: "ok" | "review" | "rejected";
  issues: string[];
  reviewFields: FieldKey[];
  hospital: Hospital | null;
  hospitalName: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  receiptNo: string | null;
  rxNo: string | null;
  chartNo: string | null;
  /** 판독 결과에 덧붙일 청구이음의 검사 기록 */
  checks: OcrCheck[];
  /** 같은 서류를 다시 올려, 예전의 '확인 필요' 서류를 대신하게 된 경우 그 서류 */
  supersedes: DocRow[];
}

const CARD_SLIP_MESSAGE = "카드 전표로는 청구할 수 없어요. 급여·비급여가 나뉘어 적힌 진료비 영수증이 필요해요. 병원 창구에서 받을 수 있어요";

/**
 * 판독 결과에 청구이음의 검사를 더한다: 본인 대조, 병원 찾기, 날짜, 중복.
 * others 는 그 사람의 다른 서류(이 서류 자신은 뺀 것)다.
 */
export function judge(subject: User, docType: DocType | "unknown", p: StoredParsed, base: { status: Judged["status"]; issues: string[]; reviewFields: FieldKey[] }, others: readonly DocRow[]): Judged {
  const out: Judged = {
    status: base.status, issues: [...base.issues], reviewFields: [...base.reviewFields],
    hospital: null, hospitalName: strField(p, "hospitalName"), periodStart: null, periodEnd: null,
    receiptNo: strField(p, "receiptNo"), rxNo: strField(p, "rxNo"), chartNo: strField(p, "chartNo"), checks: [], supersedes: [],
  };
  const start = strField(p, "periodStart"), end = strField(p, "periodEnd");
  out.periodStart = isDate(start) ? start : null;
  out.periodEnd = isDate(end) ? end : out.periodStart;
  const found = findHospital(p);
  out.hospital = found.hospital;
  if (found.hospital) out.hospitalName = found.hospital.name;

  const reject = (issue: string) => { out.status = "rejected"; out.issues = [issue]; out.reviewFields = []; return out; };
  const review = (issue: string, ...fields: FieldKey[]) => {
    if (out.status === "ok") out.status = "review";
    if (!out.issues.includes(issue)) out.issues.push(issue);
    for (const f of fields) if (!out.reviewFields.includes(f)) out.reviewFields.push(f);
  };

  if (docType === "card_slip") return reject(CARD_SLIP_MESSAGE);
  if (out.status === "rejected" || docType === "unknown") { out.status = "rejected"; return out; }

  // ── 본인 대조 ──
  const expect = normName(subject.name);
  const rawName = strField(p, "patientName");
  const name = normName(rawName);
  const liveOk = others.filter((d) => d.status === "ok" && d.readState === "done");
  if (!name) {
    // 판독 단계에서 이미 같은 말을 했으면 되풀이하지 않는다
    if (out.issues.some((x) => x.includes("환자 이름"))) { if (out.status === "ok") out.status = "review"; if (!out.reviewFields.includes("patientName")) out.reviewFields.push("patientName"); }
    else review("환자 이름을 읽지 못했어요. 서류의 이름을 확인해 주세요", "patientName");
    out.checks.push({ id: "identity", label: "본인 대조", ok: false, detail: "환자 이름을 읽지 못했어요" });
  } else if (name === expect) {
    out.checks.push({ id: "identity", label: "본인 대조", ok: true, detail: `환자 이름이 ${subject.name} 님과 같아요` });
  } else if (oneCharOff(name, expect)) {
    // 한 글자 오독은 서류의 다른 식별값이 받쳐 줄 때만 본인 서류로 본다
    const hid = out.hospital?.id ?? null;
    const sameHospital = (d: DocRow) => !!hid && d.hospitalId === hid;
    const exactName = (d: DocRow) => normName(strField(d.parsed, "patientName")) === expect;
    let evidence: string | null = null;
    if (out.chartNo && liveOk.some((d) => sameHospital(d) && d.chartNo === out.chartNo && exactName(d))) {
      evidence = "같은 병원의 다른 서류와 환자등록번호가 같아요";
    } else if (out.receiptNo && liveOk.some((d) => sameHospital(d) && d.receiptNo === out.receiptNo && d.docType !== docType && exactName(d))) {
      evidence = "같은 영수증번호의 다른 서류가 본인 것으로 확인돼 있어요";
    } else if ((docType === "prescription" || docType === "admission_cert" || docType === "visit_cert") && out.periodStart
      && liveOk.some((d) => sameHospital(d) && isReceiptType(d.docType) && d.periodStart === out.periodStart && exactName(d))) {
      evidence = "같은 병원 같은 날의 영수증이 본인 것으로 확인돼 있어요";
    }
    if (evidence) {
      out.checks.push({ id: "identity", label: "본인 대조", ok: true, detail: `이름이 '${rawName}'(으)로 읽혔지만 ${evidence}` });
    } else {
      review(`환자 이름이 '${rawName}'(으)로 읽혔어요. ${subject.name} 님의 서류가 맞는지 확인해 주세요`, "patientName");
      out.checks.push({ id: "identity", label: "본인 대조", ok: false, detail: `이름이 한 글자 달라요 ('${rawName}')` });
    }
  } else {
    return reject(`다른 분의 서류예요 (서류의 환자 이름: ${rawName}). ${subject.name} 님의 서류만 올릴 수 있어요`);
  }

  // ── 병원 ──
  if (found.hospital) out.checks.push({ id: "hospital", label: "요양기관 찾기", ok: true, detail: `${found.hospital.name} (${found.how}으로 찾음)` });
  else if (out.hospitalName) out.checks.push({ id: "hospital", label: "요양기관 찾기", ok: true, detail: `등록된 기관에서 찾지 못해 서류에 적힌 이름(${out.hospitalName})을 그대로 써요` });
  else review("병원(약국) 이름을 읽지 못했어요", "hospitalName");

  // ── 날짜 ──
  if (out.periodStart && out.periodStart > today()) review("진료일이 오늘보다 뒤로 읽혔어요. 날짜를 확인해 주세요", "periodStart");

  // ── 중복: 같은 병원의 같은 서류(영수증번호 · 처방전 교부번호 · 확인서의 기간) ──
  const hospitalKey = out.hospital?.id ?? normName(out.hospitalName);
  if (hospitalKey) {
    const twin = others.filter((d) => {
      if (d.status === "rejected" || d.docType !== docType) return false;
      if ((d.hospitalId ?? normName(d.hospitalName)) !== hospitalKey) return false;
      if (isReceiptType(docType) || docType === "detail") return !!out.receiptNo && d.receiptNo === out.receiptNo;
      if (docType === "prescription") return !!out.rxNo && d.rxNo === out.rxNo;
      return !!out.periodStart && d.periodStart === out.periodStart && d.periodEnd === out.periodEnd;
    });
    const firm = twin.find((d) => d.status === "ok" || d.source === "s24" || d.readState !== "done");
    if (firm) return reject(`이미 올린 서류예요 (${DOC_LABEL[docType]}${out.periodStart ? `, ${out.periodStart}` : ""}). 다시 올리지 않아도 돼요`);
    // 예전에 올린 것이 '확인 필요'로 남아 있으면 새로 올린 것으로 바꾼다 (다시 찍어 올린 경우)
    out.supersedes = twin;
  }
  return out;
}

// ───────────────────────── 건에 붙이기 ─────────────────────────

const keyOf = (docType: DocType | "unknown", p: StoredParsed, j: Judged): DocKey => ({
  docType, hospitalId: j.hospital?.id ?? null, hospitalName: j.hospitalName, periodStart: j.periodStart, periodEnd: j.periodEnd,
  kind: docType === "pharmacy_receipt" ? "pharmacy" : p.kind, receiptNo: j.receiptNo, paid: numField(p, "patientTotal"),
});

/** 사용자가 고른 건에 이 서류가 맞는가 (읽지 못한 값은 맞는 것으로 친다 — 그 값은 '확인 필요'로 따로 묻는다) */
function fits(c: CaseRow, k: DocKey): boolean {
  // 처방전은 처방한 병원의 서류지만, 그 처방으로 조제한 약국 건에 붙여도 된다 (처방일부터 사흘 안)
  if (k.docType === "prescription" && c.kind === "pharmacy") {
    return !k.periodStart || (c.date >= k.periodStart && c.date <= addDays3(k.periodStart));
  }
  const hospitalOk = (!k.hospitalId && !k.hospitalName)
    || (!!k.hospitalId && c.hospitalId === k.hospitalId) || normName(c.hospitalName) === normName(k.hospitalName);
  const end = k.periodEnd ?? k.periodStart;
  const dateOk = !k.periodStart || c.date === k.periodStart || c.endDate === end;
  return hospitalOk && dateOk;
}
const addDays3 = (iso: string) => {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + 3);
  return d.toISOString().slice(0, 10);
};

/** 이 건에 서류를 더 붙일 수 없는 까닭. 붙여도 되면 null */
function closedReason(c: CaseRow): string | null {
  if (c.stage === "claimed") return "이미 청구를 보낸 진료의 서류예요. 다시 올리지 않아도 돼요";
  if (c.stage === "drafted") return "청구서를 이미 만들어 둔 진료예요. 서류를 더 붙이려면 청구서를 지우고 다시 만들어 주세요";
  if (c.stage === "skipped" && c.skipReason === "claimed") return "청구 이력에 이미 청구한 것으로 나오는 진료예요";
  if (c.stage === "skipped" && c.skipReason === "expired") return "청구할 수 있는 기한(진료받은 날부터 3년)이 지난 진료예요";
  if (c.stage === "skipped" && c.skipReason === "no_policy") return "진료받은 날에 가입돼 있던 실손보험이 없어요";
  return null;
}

interface Placement {
  target: CaseRow | null;
  created: boolean;
  /** 건에 붙일 수 없어 서류를 버리는 사유 */
  reject: string | null;
  notice: string | null;
}

function place(subject: User, docType: DocType | "unknown", p: StoredParsed, j: Judged, wanted: CaseRow | null): Placement {
  const cases = casesOfUser(subject.id);
  const k = keyOf(docType, p, j);
  let notice: string | null = null;
  let target: CaseRow | undefined;
  if (wanted) {
    if (fits(wanted, k)) target = cases.find((c) => c.id === wanted.id);
    else notice = `고르신 진료(${wanted.hospitalName} ${wanted.date})와 서류의 병원·날짜가 달라서, 서류에 적힌 대로 정리했어요.`;
  }
  target ??= matchCase(cases, k);
  if (target) {
    const closed = closedReason(target);
    return closed ? { target: null, created: false, reject: closed, notice } : { target, created: false, reject: null, notice };
  }

  // 맞는 건이 없다: 영수증·세부내역서면 새 건을 만든다 (카드·조회로 찾지 못한 진료가 이렇게 발견된다)
  const unsure = (f: FieldKey) => j.reviewFields.includes(f);
  const canCreate = (isReceiptType(docType) || docType === "detail") && !!k.periodStart && !!k.hospitalName
    && !unsure("periodStart") && !unsure("hospitalName");
  if (!canCreate) {
    const why = isReceiptType(docType) || docType === "detail"
      ? "병원 이름과 진료일을 확인하면 진료 건으로 정리해 드려요."
      : "이 서류에 맞는 진료 건을 아직 찾지 못했어요. 그 진료의 영수증을 올리면 함께 묶어 드려요.";
    return { target: null, created: false, reject: null, notice: notice ? `${notice} ${why}` : why };
  }
  const h = j.hospital;
  const start = k.periodStart!;
  const end = k.periodEnd && k.periodEnd >= start ? k.periodEnd : start;
  const s = numField(p, "coveredSelf"), f = numField(p, "fullSelf"), n = numField(p, "noncovered");
  const depts = h ? deptsOf(h.id) : [];
  const made = insertCase({
    userId: subject.id, visitId: null, hospitalId: h?.id ?? null, hospitalName: h?.name ?? k.hospitalName!, hospitalType: h?.type ?? null,
    date: start, endDate: end,
    kind: k.kind ?? (h?.type === "pharmacy" ? "pharmacy" : end !== start ? "inpatient" : "outpatient"),
    dept: strField(p, "dept") ?? (depts.length === 1 ? depts[0] : null),
    foundBy: "upload", route: "paper", blocked: h ? blockReason(h, start) : "NOT_LINKED",
    stage: "found", skipReason: null,
    paid: numField(p, "patientTotal") ?? (s !== null && f !== null && n !== null ? s + f + n : 0),
    cardPaymentId: null, s24DocTypes: null, note: null,
  });
  return { target: made, created: true, reject: null, notice };
}

/** 서류의 판정을 저장하고 건에 붙인 뒤, 그 사람의 건 전체의 금액·단계를 다시 맞춘다 */
function settle(subject: User, docId: string, docType: DocType | "unknown", p: StoredParsed, j: Judged, wanted: CaseRow | null, prevCaseId: string | null): {
  caseId: string | null; created: boolean; notice: string | null;
} {
  let caseId: string | null = null;
  let created = false;
  let notice: string | null = null;
  if (j.status !== "rejected") {
    const placed = place(subject, docType, p, j, wanted);
    notice = placed.notice;
    if (placed.reject) { j.status = "rejected"; j.issues = [placed.reject]; j.reviewFields = []; }
    else { caseId = placed.target?.id ?? null; created = placed.created; }
  }
  if (j.status !== "rejected") {
    for (const old of j.supersedes) updateDoc(old.id, { status: "rejected", issues: ["새로 올린 서류로 바꿨어요"], reviewFields: [] });
  } else if (wanted) {
    // 쓸 수 없는 서류도 어느 건에 올리려던 것인지는 남겨, 그 건의 화면에서 사유를 볼 수 있게 한다
    caseId = wanted.id;
  }
  updateDoc(docId, {
    caseId, status: j.status, issues: j.issues, reviewFields: j.reviewFields,
    parsed: { ...p, checks: [...p.checks.filter((c) => c.id !== "identity" && c.id !== "hospital"), ...j.checks] },
    hospitalId: j.hospital?.id ?? null, hospitalName: j.hospitalName, receiptNo: j.receiptNo, rxNo: j.rxNo, chartNo: j.chartNo,
    periodStart: j.periodStart, periodEnd: j.periodEnd,
  });

  // 서류가 붙은 건(과 떼어 낸 건)의 금액을 다시 뽑고, 묶음·단계를 다시 정한다
  const docs = docsOfUser(subject.id);
  const touched = new Set([caseId, prevCaseId, ...j.supersedes.map((d) => d.caseId)].filter((x): x is string => !!x));
  for (const c of casesOfUser(subject.id)) {
    if (touched.has(c.id) && c.stage !== "claimed" && c.stage !== "drafted") applyDocs(c, docs);
  }
  adoptOrphans(subject);
  refreshStages(subject);
  return { caseId: j.status === "rejected" ? null : caseId, created, notice };
}

function resultOf(ctx: Ctx, docId: string, placed: { caseId: string | null; created: boolean; notice: string | null }): UploadResult {
  const doc = getDoc(docId, ctx.subject.id)!;
  const view = placed.caseId ? caseView(ctx, placed.caseId) : null;
  let message: string;
  if (doc.status === "rejected") message = `${doc.issues[0] ?? "쓸 수 없는 서류예요"}.`;
  else if (doc.status === "review") message = `서류를 읽었지만 확인할 곳이 있어요. ${doc.issues[0] ?? ""}`.trim() + ".";
  else if (!view) message = "서류를 읽었어요.";
  else if (placed.created) message = `${view.hospitalName} ${view.date} 진료를 새로 찾았어요. ${view.explain}`;
  else message = /^(서류|영수증)/.test(view.explain) ? view.explain : `서류를 읽었어요. ${view.explain}`;
  if (placed.notice) message = `${message} ${placed.notice}`;
  return { doc: toDetail(doc), case: view, createdCase: placed.created, message: message.replace(/\.\.$/, ".") };
}

// ───────────────────────── 올리기 ─────────────────────────

/**
 * 서류 이미지 한 장을 올린다. source: "photo" 종이를 찍은 사진 / "app" 병원 앱에서 받은 이미지.
 * 읽지 못했거나 남의 서류·중복·카드 전표여도 예외를 던지지 않고 doc.status "rejected" 와 사유를 돌려준다
 * (올린 사실과 사유가 보관함에 남는다). 권한이 없으면 403, 이미지가 아니면 400, 고른 건이 없으면 404.
 */
export async function uploadDoc(ctx: Ctx, image: Buffer, source: UploadSource, opts: UploadOptions = {}): Promise<UploadResult> {
  needDraft(ctx);
  if (source !== "photo" && source !== "app") throw new AppError("서류의 출처가 올바르지 않아요.");
  if (!Buffer.isBuffer(image) || image.length === 0) throw new AppError("올릴 사진이 없어요.");
  if (image.length > MAX_IMAGE_BYTES) throw new AppError("사진이 너무 커요. 20MB 이하로 올려 주세요.");
  const subject = ctx.subject;
  const wanted = opts.caseId ? getCase(String(opts.caseId), subject.id) ?? null : null;
  if (opts.caseId && !wanted) throw new AppError("그 진료 건을 찾지 못했어요.", 404);

  let mime: string;
  try {
    const meta = await sharp(image).metadata();
    if (!meta.width || !meta.height || !meta.format) throw new Error("no image");
    mime = `image/${meta.format}`;
  } catch {
    throw new AppError("사진 파일을 열 수 없어요. 다시 찍어 올려 주세요.");
  }

  const sha = sha256Hex(image);
  const base = {
    caseId: null, userId: subject.id, uploadedBy: ctx.me.id, source, image, mime, sha256: sha, confidence: 0,
    hospitalId: null, hospitalName: null, receiptNo: null, rxNo: null, chartNo: null, periodStart: null, periodEnd: null,
    claimId: null, transferSha256: null, readState: "done" as const, reviewFields: [] as FieldKey[],
  };

  // 같은 이미지를 또 올렸으면 읽을 것도 없다
  const twin = docsOfUser(subject.id).find((d) => d.sha256 === sha && d.status !== "rejected");
  if (twin) {
    const doc = insertDoc({
      ...base, caseId: wanted?.id ?? null, docType: twin.docType, status: "rejected", parsed: null,
      issues: ["이미 올린 서류예요 (같은 사진). 다시 올리지 않아도 돼요"],
    });
    audit(ctx.me.id, subject.id, "doc.upload", `${doc.id} ${doc.docType} rejected duplicate-image`);
    return resultOf(ctx, doc.id, { caseId: null, created: false, notice: null });
  }

  let parsed: ParsedDoc;
  try {
    parsed = await readDocument(image);
  } catch (e) {
    // 읽다가 난 오류를 삼키지 않는다: 보관함에 실패로 남기고 사유를 돌려준다
    console.error("서류 판독 실패", e);
    const doc = insertDoc({
      ...base, caseId: wanted?.id ?? null, docType: "unknown", status: "rejected", parsed: null,
      issues: ["서류를 읽는 중에 문제가 생겼어요. 잠시 뒤에 다시 올려 주세요"],
    });
    audit(ctx.me.id, subject.id, "doc.upload", `${doc.id} unknown rejected read-error`);
    return resultOf(ctx, doc.id, { caseId: null, created: false, notice: null });
  }
  const assessed = assessDoc(parsed);
  const { lines: _lines, ...stored } = parsed;

  const out = tx(() => {
    // 읽는 동안(몇 초) 다른 요청이 같은 사진을 올렸을 수 있어 다시 본다
    const others = docsOfUser(subject.id);
    const again = others.find((d) => d.sha256 === sha && d.status !== "rejected");
    const j = judge(subject, stored.docType, stored, assessed, others);
    if (again) { j.status = "rejected"; j.issues = ["이미 올린 서류예요 (같은 사진). 다시 올리지 않아도 돼요"]; j.reviewFields = []; j.supersedes = []; }
    const doc = insertDoc({
      ...base, docType: stored.docType, status: j.status, issues: j.issues, reviewFields: j.reviewFields, parsed: stored,
      confidence: parsed.confidence,
    });
    // 고른 건이 그사이 청구서에 담겼을 수도 있으니 다시 읽는다
    const target = wanted ? getCase(wanted.id, subject.id) ?? null : null;
    const placed = settle(subject, doc.id, stored.docType, stored, j, target, null);
    audit(ctx.me.id, subject.id, "doc.upload", `${doc.id} ${stored.docType} ${j.status} source=${source} conf=${parsed.confidence} case=${placed.caseId ?? "-"}${placed.created ? " new" : ""}`);
    return { id: doc.id, placed };
  });
  return resultOf(ctx, out.id, out.placed);
}

// ───────────────────────── 사람이 고치기 ─────────────────────────

/** 사람이 확인·수정한 값. 항목 키 → 새 값 (그대로 맞으면 넣지 않아도 된다). kind 는 외래·입원 구분이 불확실할 때 */
export type Corrections = Partial<Record<FieldKey, string | number | null>> & { kind?: VisitKind };

const FIELD_KEYS: readonly FieldKey[] = [
  "hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis",
  "rxNo", "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal",
];
const KINDS: readonly VisitKind[] = ["outpatient", "inpatient", "pharmacy"];

function cleanValue(key: FieldKey, v: unknown): string | number | null {
  if (v === null || v === "") return null;
  if (MONEY.includes(key)) {
    const n = typeof v === "number" ? v : Number(String(v).replace(/[,\s원]/g, ""));
    if (!Number.isInteger(n) || n < 0 || n > 1_000_000_000) throw new AppError("금액은 0 이상의 숫자로 적어 주세요.");
    return n;
  }
  const s = String(v).trim();
  if (key === "periodStart" || key === "periodEnd") {
    if (!isDate(s)) throw new AppError("날짜는 2026-03-05 처럼 적어 주세요.");
    if (s > today()) throw new AppError("오늘보다 뒤의 날짜는 넣을 수 없어요.");
    return s;
  }
  if (s.length > 80) throw new AppError("글자가 너무 길어요.");
  if (key === "patientName" || key === "hospitalName") return s.replace(/\s+/g, key === "patientName" ? "" : " ");
  return s;
}

/** 사람이 확인한 뒤의 검산: 금액식·날짜 순서·세부내역 줄의 합을 고친 값으로 다시 본다 */
function recheck(p: StoredParsed, kind: VisitKind | undefined): void {
  const set = (id: string, ok: boolean, detail: string) => {
    const c = p.checks.find((x) => x.id === id);
    if (c) { c.ok = ok; c.detail = detail; }
    return !!c;
  };
  const num = (k: FieldKey) => numField(p, k);
  const s = num("coveredSelf"), i = num("coveredInsurer"), f = num("fullSelf"), n = num("noncovered"), t = num("totalAmount");
  let sumsOk = true;
  if (s !== null && i !== null && f !== null && n !== null && t !== null) {
    const ok = s + i + f + n === t;
    sumsOk &&= ok;
    set("sum_total", ok, ok ? "사람이 확인한 값으로 식이 맞아요" : `본인부담금 + 공단부담금 + 전액본인부담 + 비급여 = ${s + i + f + n} ≠ 진료비 총액 ${t}`);
  } else sumsOk = false;
  if (p.docType === "detail") {
    // 세부내역서에는 환자부담 총액이 인쇄되지 않는다 — 세 금액의 합으로 다시 계산한다
    if (s !== null && f !== null && n !== null) {
      p.fields.patientTotal = { value: s + f + n, confidence: 100, bbox: null, raw: null, origin: "derived" };
    }
    const sum = (k: "total" | "coveredSelf" | "coveredInsurer" | "fullSelf" | "noncovered") => {
      let acc = 0;
      for (const r of p.rows) { const v = r[k]; if (v === null) return null; acc += v; }
      return acc;
    };
    const pairs: [number | null, number | null][] = [[sum("total"), t], [sum("coveredSelf"), s], [sum("coveredInsurer"), i], [sum("fullSelf"), f], [sum("noncovered"), n]];
    const ok = p.rows.length > 0 && pairs.every(([a, b]) => a !== null && b !== null && a === b);
    set("rows_sum", ok, ok ? `${p.rows.length}줄의 합이 합계와 같아요` : "세부내역 줄의 합이 합계와 달라요 (읽지 못한 줄이 있을 수 있어요)");
  } else {
    const pt = num("patientTotal");
    if (s !== null && f !== null && n !== null && pt !== null) {
      const ok = s + f + n === pt;
      sumsOk &&= ok;
      set("sum_patient", ok, ok ? "사람이 확인한 값으로 식이 맞아요" : `본인부담금 + 전액본인부담 + 비급여 = ${s + f + n} ≠ 환자부담 총액 ${pt}`);
    } else if (p.checks.some((c) => c.id === "sum_patient")) sumsOk = false;
  }
  const start = strField(p, "periodStart"), end = strField(p, "periodEnd");
  if (start && end) set("period_order", start <= end, start <= end ? "진료 시작일이 종료일보다 앞이에요" : "진료 시작일이 종료일보다 뒤예요");
  // 사람이 값을 보고 확인했으므로 사진 품질과 서류 종류는 더 묻지 않는다
  set("quality", true, "사람이 읽은 값을 확인했어요");
  p.typeConfidence = Math.max(p.typeConfidence, 100);
  // 금액이 어느 칸인지·합계 줄이 어디인지 불확실했던 것은, 사람이 금액을 확인했고 식이 맞으면 풀린다
  if (sumsOk) { set("columns", true, "사람이 금액을 확인했어요"); set("totals_row", true, "사람이 금액을 확인했어요"); }
  if (kind) { p.kind = kind; set("kind", true, "사람이 확인했어요"); }
}

/**
 * '확인 필요'인 서류의 항목을 사람이 확인·수정한다.
 * corrections 에 넣은 항목은 그 값으로 바꾸고(origin "user"), 넣지 않은 확인 대상 항목은 읽은 값이 맞다고 확인한 것으로 본다.
 * 그 뒤 검산·본인 대조·중복 검사를 다시 하고, 통과하면 ok 가 되어 건의 금액에 반영된다. 고친 내역은 감사 기록에 남는다.
 * 권한 없음 403, 남의 서류·없는 서류 404, 확인할 것이 없는 서류 409, 값이 잘못됨 400.
 */
export function confirmDoc(ctx: Ctx, docId: string, corrections: Corrections = {}): UploadResult {
  const subject = ctx.subject;
  const doc = getDoc(String(docId ?? ""), subject.id);
  if (!doc) throw new AppError("그 서류를 찾지 못했어요.", 404);
  needDraft(ctx);
  if (doc.claimId) throw new AppError("이미 보낸 청구의 서류는 고칠 수 없어요.", 409);
  if (doc.status !== "review" || doc.readState !== "done" || !doc.parsed) throw new AppError("확인할 것이 없는 서류예요.", 409);
  const current = doc.caseId ? getCase(doc.caseId, subject.id) ?? null : null;
  if (current && (current.stage === "drafted" || current.stage === "claimed")) {
    throw new AppError("청구서에 담긴 진료의 서류는 고칠 수 없어요. 청구서를 지우고 다시 해 주세요.", 409);
  }
  if (!corrections || typeof corrections !== "object") throw new AppError("고칠 값의 모양이 올바르지 않아요.");
  const { kind, ...fields } = corrections;
  if (kind !== undefined && !KINDS.includes(kind)) throw new AppError("진료 구분이 올바르지 않아요.");

  const p: StoredParsed = JSON.parse(JSON.stringify(doc.parsed)) as StoredParsed;
  const changes: Record<string, [unknown, unknown]> = {};
  for (const [k, raw] of Object.entries(fields)) {
    const key = k as FieldKey;
    if (!FIELD_KEYS.includes(key)) throw new AppError(`고칠 수 없는 항목이에요: ${k}`);
    const value = cleanValue(key, raw);
    const before = p.fields[key];
    if ((before?.value ?? null) !== value) changes[key] = [before?.value ?? null, value];
    p.fields[key] = { value, confidence: value === null ? 0 : 100, bbox: before?.bbox ?? null, raw: before?.raw ?? null, origin: "user" } as OcrField<string | number>;
  }
  // 넣지 않은 확인 대상 항목: 읽은 값이 맞다고 사람이 확인한 것
  for (const key of doc.reviewFields) {
    const f = p.fields[key];
    if (key in fields || !f || f.value === null) continue;
    p.fields[key] = { ...f, confidence: 100, origin: "user" };
  }
  if (kind) changes.kind = [p.kind, kind];
  recheck(p, kind);

  const assessed = assessDoc({ ...p, lines: [] });
  const out = tx(() => {
    const others = docsOfUser(subject.id).filter((d) => d.id !== doc.id);
    const j = judge(subject, p.docType, p, assessed, others);
    // 사람이 고친 뒤에도 이름이 본인과 다르면 본인 서류가 아니다
    if (j.status !== "rejected" && normName(strField(p, "patientName")) && normName(strField(p, "patientName")) !== normName(subject.name)
      && "patientName" in fields) {
      j.status = "rejected";
      j.issues = [`다른 분의 서류예요 (서류의 환자 이름: ${strField(p, "patientName")}). ${subject.name} 님의 서류만 올릴 수 있어요`];
      j.reviewFields = [];
    }
    const placed = settle(subject, doc.id, p.docType, p, j, current, doc.caseId);
    audit(ctx.me.id, subject.id, "doc.confirm", `${doc.id} ${p.docType} → ${j.status} ${JSON.stringify(changes).slice(0, 400)}`);
    return placed;
  });
  return resultOf(ctx, doc.id, out);
}

/** 올린 서류를 지운다(쓰지 않음으로 돌린다). 보낸 청구의 서류와 청구서에 담긴 진료의 서류는 지울 수 없다 */
export function removeDoc(ctx: Ctx, docId: string): { ok: true; case: CaseView | null } {
  const subject = ctx.subject;
  const doc = getDoc(String(docId ?? ""), subject.id);
  if (!doc) throw new AppError("그 서류를 찾지 못했어요.", 404);
  needDraft(ctx);
  const c = doc.caseId ? getCase(doc.caseId, subject.id) ?? null : null;
  if (doc.claimId || doc.source === "s24" || (c && (c.stage === "drafted" || c.stage === "claimed"))) {
    throw new AppError("청구서에 담긴 진료의 서류는 지울 수 없어요.", 409);
  }
  tx(() => {
    updateDoc(doc.id, { status: "rejected", issues: ["사용자가 지운 서류예요"], reviewFields: [] });
    if (c) applyDocs(c, docsOfUser(subject.id));
    refreshStages(subject);
    audit(ctx.me.id, subject.id, "doc.remove", `${doc.id} ${doc.docType}`);
  });
  return { ok: true, case: c ? caseView(ctx, c.id) : null };
}

/** 서류 한 장의 자세한 판독 결과 (확인 화면용). 지금 보고 있는 사람의 서류가 아니면 404 */
export function docDetail(ctx: Ctx, docId: string): DocDetail {
  const doc = getDoc(String(docId ?? ""), ctx.subject.id);
  if (!doc) throw new AppError("그 서류를 찾지 못했어요.", 404);
  return toDetail(doc);
}

/** 서류의 원본 이미지. 지금 보고 있는 사람의 서류가 아니면 404 */
export function docImage(ctx: Ctx, docId: string): { image: Buffer; mime: string } {
  const img = getDocImage(String(docId ?? ""), ctx.subject.id);
  if (!img) throw new AppError("그 서류를 찾지 못했어요.", 404);
  return img;
}

// ───────────────────────── 시연 편의 (실제 제도가 아님) ─────────────────────────
//
// 아래 함수들은 "가입자가 병원 앱에서 서류 이미지를 내려받았다", "창구에서 받은 종이를 휴대전화로 찍었다"를
// 시연에서 한 번의 누름으로 흉내 내려고 둔 것이다. 실제 서비스라면 가입자가 직접 파일을 고르거나 사진을 찍어 uploadDoc 을 부른다.
// 병원 기록은 병원 시스템의 본인확인(이름 + 생년월일)의 대역인 hospital.visitsOfPatient 로만 찾는다.

/** 이 건에 해당하는 병원 기록 (병원 + 날짜, 여럿이면 금액·종류가 맞는 것) */
function visitOfCase(subject: User, c: CaseRow): Visit | undefined {
  const visits = visitsOfPatient(subject);
  if (c.visitId) return visits.find((v) => v.id === c.visitId);
  if (!c.hospitalId) return undefined;
  const same = visits.filter((v) => v.hospitalId === c.hospitalId && (v.date === c.date || v.endDate === c.endDate));
  return same.find((v) => patientTotal(v) === c.paid && v.kind === c.kind) ?? same.find((v) => patientTotal(v) === c.paid) ?? same[0];
}

function demoImage(subject: User, c: CaseRow, docType: DocType): { png: Buffer; visit: Visit } {
  const visit = visitOfCase(subject, c);
  if (!visit) throw new AppError("병원 기록에서 이 진료를 찾지 못했어요.", 404);
  const model = buildDoc(visit.id, docType);
  if (!model) throw new AppError(`이 진료에서는 ${DOC_LABEL[docType] ?? "그 서류"}를 뗄 수 없어요.`);
  return { png: renderDoc(model), visit };
}

function ownCase(ctx: Ctx, caseId: string): CaseRow {
  const c = getCase(String(caseId ?? ""), ctx.subject.id);
  if (!c) throw new AppError("그 진료 건을 찾지 못했어요.", 404);
  return c;
}

const asLevel = (level: unknown): 0 | 1 | 2 | 3 => (level === 0 || level === 1 || level === 2 || level === 3 ? level : 1);

/**
 * [시연 편의] 병원 자체 앱(hasApp)에서 서류 이미지를 받아 올린다 — 깨끗한 이미지가 온다.
 * 앱이 없는 병원이면 400 (그때는 demoPhoto 로 종이 사진을 흉내 낸다).
 */
export async function fetchFromHospitalApp(ctx: Ctx, caseId: string, docType: DocType): Promise<UploadResult> {
  needDraft(ctx);
  const c = ownCase(ctx, caseId);
  const hospital = c.hospitalId ? getHospital(c.hospitalId) : undefined;
  if (!hospital) throw new AppError("등록된 병원이 아니라 앱에서 서류를 받을 수 없어요.");
  if (!hospital.hasApp) throw new AppError("이 병원은 앱에서 서류를 받을 수 없어요. 창구에서 종이로 받아 사진을 찍어 올려 주세요.");
  const { png } = demoImage(ctx.subject, c, docType);
  return uploadDoc(ctx, png, "app", { caseId: c.id });
}

/**
 * [시연 편의] 창구에서 받은 종이 서류를 휴대전화로 찍은 사진을 흉내 내어 올린다.
 * level: 0 깨끗함 … 3 어두운 곳에서 급히 찍음 (docs.simulatePhoto). 같은 건·서류·단계는 늘 같은 사진이 된다.
 */
export async function demoPhoto(ctx: Ctx, caseId: string, docType: DocType, level: 0 | 1 | 2 | 3 = 1): Promise<UploadResult> {
  needDraft(ctx);
  const c = ownCase(ctx, caseId);
  const { png, visit } = demoImage(ctx.subject, c, docType);
  const photo = await simulatePhoto(png, asLevel(level), hashSeed(`${visit.id}:${docType}`));
  return uploadDoc(ctx, photo, "photo", { caseId: c.id });
}

export interface UnlistedVisit {
  visitId: string;
  hospitalName: string;
  date: string;
  endDate: string;
  kind: VisitKind;
  paid: number;
  /** 이 진료에서 뗄 수 있는 서류 */
  docTypes: DocType[];
}

/**
 * [시연 편의] 아직 건이 없는 진료 가운데 종이 서류로만 찾을 수 있는 것 — 현금으로 냈고 실손24 로도 조회되지 않는 진료.
 * 시연에서 "서랍 속 영수증"을 고르는 목록으로 쓴다. 청구 기한(3년)이 지난 것은 뺀다.
 */
export function demoUnlistedPhotos(ctx: Ctx): UnlistedVisit[] {
  const subject = ctx.subject;
  const cases = casesOfUser(subject.id);
  const since = addYears(today(), -3);
  return visitsOfPatient(subject).flatMap((v) => {
    if (v.paidBy !== "cash" || v.endDate < since) return [];
    const h = getHospital(v.hospitalId);
    if (!h) return [];
    const block = blockReason(h, v.date);
    // 연계 기관의 조회되는 진료(또는 잠깐 응답하지 않는 병원)는 '찾기'로 나온다
    if (block === null || block === "HOSPITAL_OFFLINE") return [];
    const known = cases.some((c) => c.visitId === v.id
      || (normName(c.hospitalName) === normName(h.name) && (c.date === v.date || c.endDate === v.endDate) && !isDead(c) && c.paid === patientTotal(v)));
    if (known) return [];
    return [{ visitId: v.id, hospitalName: h.name, date: v.date, endDate: v.endDate, kind: v.kind, paid: patientTotal(v), docTypes: docTypesOf(v.id) }];
  });
}

/**
 * [시연 편의] demoUnlistedPhotos 의 진료 한 건의 서류를 찍은 사진으로 올린다 (건을 고르지 않고 올린다 — 새 건이 생긴다).
 * 본인의 병원 기록이 아니면 404.
 */
export async function demoPhotoOfVisit(ctx: Ctx, visitId: string, docType: DocType, level: 0 | 1 | 2 | 3 = 1): Promise<UploadResult> {
  needDraft(ctx);
  const visit = visitsOfPatient(ctx.subject).find((v) => v.id === String(visitId ?? ""));
  if (!visit) throw new AppError("병원 기록에서 그 진료를 찾지 못했어요.", 404);
  const model = buildDoc(visit.id, docType);
  if (!model) throw new AppError(`이 진료에서는 ${DOC_LABEL[docType] ?? "그 서류"}를 뗄 수 없어요.`);
  const photo = await simulatePhoto(renderDoc(model), asLevel(level), hashSeed(`${visit.id}:${docType}`));
  return uploadDoc(ctx, photo, "photo");
}
