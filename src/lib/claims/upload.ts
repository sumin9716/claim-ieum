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
import sharp, { type Metadata } from "sharp";
import { AppError, audit, getUser, type Ctx } from "../core";
// 알림은 문구 규칙(링크·전화번호·계좌번호 0)을 보는 notice.notify 로 보낸다
import { checkEditedName, noticeName, notify } from "./notice";
import { refreshAnomalies, type IdEditRecord } from "./anomaly";
import type { IdField } from "../ai/anomaly";
import { blobDriver, discardObject, keepImage } from "../blob";
import { today, tx } from "../db";
import { renderDoc, simulatePhoto } from "../docs";
import { fixJosa, josa, won } from "../format";
import { buildDoc, deptsOf, docTypesOf, findHospitalByName, getHospital, listHospitals, visitsOfPatient } from "../hospital";
import { assessDoc, isNameOnly, precheckPhoto, readDocument } from "../ocr";
import { hashSeed } from "../prng";
import { addYears } from "../dates";
import { blockReason } from "../silson24";
import {
  DOC_LABEL, patientTotal, type DocType, type FieldKey, type Hospital, type OcrCheck, type OcrField, type ParsedDoc, type User,
  type Visit, type VisitKind,
} from "../types";
import {
  adoptOrphans, amountHoldOf, amountHoldText, applyDocs, holdKindOf, holdWhy, isDead, isHeld, isLive, isOpen, isReceiptType, matchCase, normName, numField, ocrMoneyOf, PAID_MISMATCH, RECEIVED_FOUND_HOW,
  PAID_MISMATCH_REASONS, paidReasonLabel, paidReasonOf, reasonFits, receiptPaid, refreshStages, strField, type AmountHoldKind, type AmountHoldRecord, type DocKey, type OcrMoney,
  type PaidMismatchReason, type PaidReasonRecord,
} from "./board";
import { receivedConfirmBlock, reviewReceivedAgain } from "./claim";
import {
  casesOfUser, deleteCase, docByTicket, docsOfUser, dropDocImage, failStaleUpload, getCase, getDoc, getDocImage, hasDocImage, holdsDocLease, inflightUploads,
  insertCase, insertDoc, setDocImage, staleUploads, updateDoc, attachDocImage, getDocImageAsync,
  type CaseRow, type DocRow, type StoredParsed,
} from "./store";
import { caseDocView, caseView, type CaseDocView, type CaseView } from "./view";
import {
  assertGateOpen, MAX_PER_PERSON, noteAdvice, noteTicket, openTicket, queuedAhead, readProgress, ticketInfo, validTicket, withReadSlot, type ReadProgress,
} from "./gate";
import { heartbeat, leaseEnd, processToken } from "./jobs";

export type UploadSource = "photo" | "app";

export interface UploadOptions {
  /** 이 건의 서류로 올린다. 서류에 적힌 병원·날짜가 그 건과 다르면 서류에 적힌 대로 맞는 건을 찾는다 */
  caseId?: string;
  /**
   * 판독을 기다리지 않는다 — startUpload 가 받자마자 { queued: { ticket, docId, queued } } 를 돌려주고, 결과는 uploadProgress 로 묻는다.
   * 표(ticket)를 주지 않으면 만들어 준다. uploadDoc 은 이 값과 상관없이 결과를 기다린다
   */
  async?: boolean;
  /**
   * 화면이 만든 표(8~64자의 영문·숫자·-·_). 주면 판독을 기다리는 동안 uploadProgress(ctx, ticket) 로
   * '차례를 기다려요'·'서류를 읽고 있어요'를 물을 수 있다. 모양이 맞지 않으면 쓰지 않는다(올리기는 그대로 된다)
   */
  ticket?: string;
}

/** 서류 한 장의 자세한 내용 — 확인 화면이 '어디를 읽었나'를 보여 줄 때 쓴다 (항목마다 값·확신도·위치) */
export interface DocDetail extends CaseDocView {
  mime: string;
  sha256: string;
  /** 올린 사람의 이름 (본인 또는 가족) */
  uploadedByName: string | null;
  /** 읽은 값을 사람이 마지막으로 확인·수정한 사용자와 이름. 확인한 적이 없으면 null */
  confirmedBy: string | null;
  confirmedByName: string | null;
  receiptNo: string | null;
  rxNo: string | null;
  /** 판독 결과. 줄 글자(lines)는 보관하지 않는다. fields[키].bbox 는 width×height 기준 좌표 */
  parsed: StoredParsed | null;
  /**
   * 영수증 금액이 찾을 때의 낸 돈과 달라 '확인 필요'인 영수증이면 두 금액 — 확인 화면이 까닭(PAID_MISMATCH_REASONS)을 묻는다.
   * how: '카드로 결제한 금액' 또는 '실손24 진료내역의 낸 돈'('실손24 진료 기록의 금액' — 실손24 로 받은 서류). 해당 없으면 null.
   * reasonAllowed: 까닭을 골라 확인할 수 있는가. 실손24 로 받은 영수증은 같은 병원의 진료 기록과 견주므로 false —
   * 금액이 다르면 잘못 읽은 것이라 숫자를 고쳐야 한다. 화면은 false 면 까닭 고르기를 숨긴다 (보내면 confirmDoc 이 400)
   */
  paidMismatch: { receipt: number; found: number; how: string; reasonAllowed: boolean } | null;
  /** 사람이 고른 '금액이 다른 까닭'의 기록 (고른 까닭으로 통과한 영수증). 없으면 null */
  paidReason: (PaidReasonRecord & { label: string; byName: string | null }) | null;
  /**
   * 사람이 고친 영수증 금액이 찾을 때의 낸 돈과 달라 보험사 담당자에게 넘기는 영수증의 기록. 이 서류는 status 'review' 이지만
   * 본인 확인은 끝났다(held true) — 청구서에 담아 보낼 수 있고, 보험사는 저절로 지급하지 않는다. 금액을 서류에서 읽은 대로 되돌려
   * 다시 확인하면 풀린다. text 는 issues[0] 과 같은 말. 해당 없으면 null
   */
  amountHold: (Omit<AmountHoldRecord, "found" | "kind"> & {
    /**
     * 왜 담당자에게 넘기나. mismatch: 고친 금액이 찾을 때의 낸 돈과 다름(까닭을 골랐다) / no_record: 견줄 결제 기록이 없는 건의
     * 금액을 고침 / split_moved: 합계는 같고 급여·비급여 나눔만 서류에서 읽은 것과 다르게 고침. 뒤의 둘은 reason 이 null, label 이 빈 글이다
     */
    kind: AmountHoldKind;
    /**
     * 견준 금액과 그 이름. mismatch 는 찾을 때의 낸 돈(카드 결제액 등). no_record·split_moved 는 견줄 결제 기록이 없거나 합계가 같아
     * 서류에서 읽은 금액(읽지 못했으면 고친 금액)을 둔다 — 화면 문장은 kind 가 mismatch 가 아니면 text 를 그대로 쓰는 것이 맞다
     */
    found: number;
    label: string; how: string; held: boolean; text: string;
  }) | null;
  /**
   * 병원 이름이 '확인 필요'인데 서류의 번호(사업자등록번호·요양기관기호)로 등록 기관이 정해졌으면 그 등록 이름 —
   * 화면이 "혹시 '○○의원'인가요? [네, 맞아요][아니요, 고칠게요]"로 묻는다. '네'는 PATCH { acceptRegistered: true }(확인할 값이 병원 이름 하나일 때)
   * 또는 확인 칸에 이 이름을 넣어 확정. 해당 없으면 null. (UploadResult.registeredName 은 사람이 고친 뒤 정리한 이름 — 다른 뜻이다)
   */
  registeredName: string | null;
  /**
   * 확인할 값이 환자 이름 하나뿐인가(@/lib/ocr isNameOnly + 다른 칸·검산은 모두 또렷하고 맞음) — 화면이 이름 칸 사진 조각과
   * '○○ 님 서류가 맞나요? [맞아요][아니에요]' 한 번 누르기로 묻는다(PATCH { nameConfirmed: true }). 저절로 통과시키지는 않는다(형제·자매 서류 위험)
   */
  nameOnly: boolean;
}

/**
 * 이 서류에서 사람이 볼 것이 key 한 칸뿐인가 — 한 번 누르기 확인의 조건. 화면(DocCard)의 '확인할 칸' 고르기(askedFields 와 같은 규칙)로
 * 묻는 칸이 key 하나이고, 확인 대상 칸도 key 하나, 진료 구분 판정이 틀리지 않음, 금액 대조·담당자 확인 기록 없음.
 */
function onlyAsk(d: DocRow, key: FieldKey): boolean {
  const p = d.parsed;
  if (d.status !== "review" || d.readState !== "done" || !p || isHeld(d)) return false;
  if (d.reviewFields.length !== 1 || d.reviewFields[0] !== key) return false;
  if (p.checks.some((c) => !c.ok && c.id === "kind")) return false;
  if (d.issues.some((x) => x.startsWith(PAID_MISMATCH)) || amountHoldOf(p)) return false;
  const asked = askedFields(d);
  return asked.size === 1 && asked.has(key);
}

/** 병원 이름 확인을 등록 이름의 예/아니요로 물을 수 있으면 그 이름 (DocDetail.registeredName) */
function registeredAskOf(d: DocRow): string | null {
  const p = d.parsed;
  if (d.status !== "review" || d.readState !== "done" || !p || isHeld(d) || !d.hospitalId) return null;
  if (!d.reviewFields.includes("hospitalName")) return null;
  const h = getHospital(d.hospitalId);
  return h && registryHospital(p, h) ? h.name : null;
}

/** 확인할 값이 환자 이름 하나뿐인 서류 (DocDetail.nameOnly) */
const nameOnlyOf = (d: DocRow) => isNameOnly(d.reviewFields) && onlyAsk(d, "patientName");

/** 이 건을 찾을 때 낸 돈을 어디서 알았나 (영수증 금액과 다를 때 쓰는 말) */
const foundHow = (c: Pick<CaseRow, "cardPaymentId">) => (c.cardPaymentId ? "카드로 결제한 금액" : "실손24 진료내역의 낸 돈");

export interface UploadResult {
  doc: DocDetail;
  /** 서류가 붙은 건. 쓸 수 없는 서류이거나 맞는 건을 찾지 못했으면 null */
  case: CaseView | null;
  /** 이 서류로 새 건이 생겼는가 (카드·조회로는 찾지 못한 진료) */
  createdCase: boolean;
  /** 결과를 쉬운 말 한두 문장으로 */
  message: string;
  /**
   * 사람이 확인한 기관 이름이 등록된 이름과 다르고 사업자등록번호(또는 요양기관기호)로 그 기관이 정해졌을 때의 등록 이름 —
   * 건과 서류의 기관 이름은 이 이름을 쓴다. 확인 화면은 message 의 '등록된 이름은 …이에요'를 그대로 보여 주면 된다. 아니면 null
   */
  registeredName: string | null;
}

/** 한 장의 크기 한도 — 휴대전화 사진은 보통 2~8MB 다 (잘못된 파일을 막는 모의 한도) */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/**
 * 그림 크기 한도 (모의 한도). 짧은 변이 300px 보다 작으면 서류 글자를 읽을 수 없고, 1억 화소를 넘으면 휴대전화 사진이 아니다
 * (실험실 화면의 한도와 같다). 판독 단계에서 엉뚱한 오류로 끝나 '잠시 뒤 다시'라고 잘못 안내하지 않게 먼저 거른다
 */
export const MIN_IMAGE_SIDE = 300;
export const MAX_IMAGE_PIXELS = 100_000_000;
/** 이 확신도 아래로 읽은 값은 사람이 봐야 한다 (계약: OcrField.confidence 60 미만) */
const SURE = 60;
const OTHER_PERSON = "다른 분의 서류예요";
/** 등록 기관으로 정해지지 않은 서류의 기관 이름을 사람에게 묻는 말 */
export const UNLISTED_HOSPITAL = "등록된 병원·약국 목록에서 찾지 못했어요 — 서류의 병원 이름이 맞는지 확인해 주세요";
const sha256Hex = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const MONEY: readonly FieldKey[] = ["coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"];
/** 실제로 있는 날짜인가 (2024-13-40 처럼 모양만 날짜인 글자는 아니다) */
const isDate = (s: unknown): s is string =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"))
  && new Date(s + "T00:00:00Z").toISOString().slice(0, 10) === s;

const nameOf = (id: string | null | undefined) => (id ? getUser(id)?.name ?? null : null);
function toDetail(d: DocRow): DocDetail {
  const c = d.caseId ? getCase(d.caseId, d.userId) : undefined;
  const receipt = receiptPaid(d.parsed);
  const found = c?.foundPaid ?? null;
  const mismatch = d.status === "review" && isReceiptType(d.docType) && d.issues.some((x) => x.startsWith(PAID_MISMATCH))
    && receipt !== null && found !== null && receipt !== found;
  const why = paidReasonOf(d.parsed);
  const hold = amountHoldOf(d.parsed);
  return {
    ...caseDocView(d), mime: d.mime, sha256: d.sha256,
    uploadedByName: nameOf(d.uploadedBy), confirmedBy: d.confirmedBy ?? null, confirmedByName: nameOf(d.confirmedBy),
    receiptNo: d.receiptNo, rxNo: d.rxNo, parsed: d.parsed,
    paidMismatch: mismatch
      ? { receipt: receipt!, found: found!, how: d.source === "s24" ? RECEIVED_FOUND_HOW : foundHow(c!), reasonAllowed: d.source !== "s24" }
      : null,
    paidReason: why ? { ...why, label: paidReasonLabel(why.reason), byName: nameOf(why.by) } : null,
    amountHold: hold && (c || holdKindOf(hold) === "no_record")
      ? (() => {
        const kind = holdKindOf(hold);
        const byRecord = kind === "mismatch" && hold.found !== null;
        return {
          ...hold, kind, label: hold.reason ? paidReasonLabel(hold.reason) : "",
          found: byRecord ? hold.found! : hold.ocrReceipt ?? hold.receipt,
          how: byRecord ? foundHow(c!) : kind === "split_moved" ? "서류에서 읽은 급여·비급여 나눔" : "서류에서 읽은 금액",
          held: isHeld(d), text: amountHoldText(c ?? null, hold),
        };
      })()
      : null,
    registeredName: registeredAskOf(d),
    nameOnly: nameOnlyOf(d),
  };
}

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

/** 두 번호의 숫자가 몇 자리 다른가 (자릿수가 다르면 아주 다른 번호로 본다) */
function digitsOff(a: string, b: string): number {
  const x = a.replace(/\D/g, ""), y = b.replace(/\D/g, "");
  if (x.length !== y.length) return Math.max(x.length, y.length);
  let n = 0;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) n++;
  return n;
}

interface FoundHospital {
  hospital: Hospital | null;
  /** 무엇으로 찾았나 (사업자등록번호 · 요양기관기호 · 상호 · 한 글자 다르게 읽힌 상호) */
  how: string | null;
  /** 서류에서 또렷하게 읽은 사업자등록번호가 찾은 기관의 번호와 아주 다르다 — 같은 이름의 다른 기관일 수 있다 */
  conflict: string | null;
}

/**
 * 서류의 요양기관을 찾는다: 사업자등록번호 → 요양기관기호(처방전) → 상호(공백 무시) → 한 글자 다른 상호(하나뿐일 때만).
 * 사업자등록번호를 또렷하게 읽었는데 등록된 기관에 없으면, 그 번호는 '등록되지 않은 기관'이라는 반대 증거다.
 *   - 한 글자 다른 상호로는 붙이지 않는다 (내당외과의원 ≠ 내당내과의원)
 *   - 상호가 그대로 같아도 번호가 여러 자리 다르면 '확인 필요'로 묻는다 (사람이 확인한 뒤에는 그 상호의 기관으로 본다)
 * 번호를 한두 자리 잘못 읽은 것이면 상호로 찾는다 (OCR 오독을 견디려고 둔 길).
 */
function findHospital(p: StoredParsed): FoundHospital {
  const bizNo = strField(p, "bizNo");
  const bizField = p.fields.bizNo;
  if (bizNo) {
    const h = listHospitals().find((x) => x.bizNo === bizNo);
    if (h) return { hospital: h, how: "사업자등록번호", conflict: null };
  }
  const code = strField(p, "hospitalCode");
  if (code) {
    const h = getHospital(code);
    if (h) return { hospital: h, how: "요양기관기호", conflict: null };
  }
  // 등록된 기관에 없는 사업자등록번호를 또렷하게 읽었다
  const bizUnlisted = !!bizNo && !!bizField && (bizField.origin === "user" || bizField.confidence >= SURE);
  const name = normName(strField(p, "hospitalName"));
  if (name) {
    const h = findHospitalByName(name);
    if (h) {
      // 사람이 서류를 보고 확인한 뒤(origin user)에는 다시 묻지 않는다 — 확인한 상호의 기관으로 본다
      const confirmed = bizField?.origin === "user" || p.fields.hospitalName?.origin === "user";
      if (bizUnlisted && !confirmed && digitsOff(h.bizNo, bizNo!) > 2) {
        return { hospital: h, how: "상호", conflict: `서류의 사업자등록번호(${bizNo})가 등록된 ${h.name}의 번호(${h.bizNo})와 달라요. 같은 병원의 서류인지 확인해 주세요` };
      }
      return { hospital: h, how: "상호", conflict: null };
    }
    // 비슷한 상호는 보수적으로: 다섯 글자 이상이고 한 글자만 다르며 그런 기관이 하나뿐이고, 등록되지 않은 번호가 읽히지 않았을 때만
    if (name.length >= 5 && !bizUnlisted) {
      const near = listHospitals().filter((x) => oneCharOff(normName(x.name), name));
      if (near.length === 1) return { hospital: near[0], how: "한 글자 다르게 읽힌 상호", conflict: null };
    }
  }
  return { hospital: null, how: null, conflict: null };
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
  const hid = out.hospital?.id ?? null;
  const sameHospital = (d: DocRow) => !!hid && d.hospitalId === hid;
  const exactName = (d: DocRow) => normName(strField(d.parsed, "patientName")) === expect;
  /** 같은 병원 같은 날의 영수증이 본인 것으로 확인돼 있는가 (처방전·확인서처럼 서류를 가리는 번호가 없는 서류의 연결) */
  const sameDayReceipt = (docType === "prescription" || docType === "admission_cert" || docType === "visit_cert") && !!out.periodStart
    && liveOk.some((d) => sameHospital(d) && isReceiptType(d.docType) && d.periodStart === out.periodStart && exactName(d));
  if (!name) {
    // 판독 단계에서 이미 같은 말을 했으면 되풀이하지 않는다
    if (out.issues.some((x) => x.includes("환자 이름"))) { if (out.status === "ok") out.status = "review"; if (!out.reviewFields.includes("patientName")) out.reviewFields.push("patientName"); }
    else review("환자 이름을 읽지 못했어요. 서류의 이름을 확인해 주세요", "patientName");
    // 이름을 읽지 못한 서류는 연결만으로 본인 서류로 보지 않는다(형제·자매의 서류일 수 있다). 다만 연결이 있다는 사실은 남긴다
    out.checks.push({
      id: "identity", label: "본인 대조", ok: false,
      detail: sameDayReceipt ? "환자 이름을 읽지 못했어요 (같은 병원 같은 날의 영수증은 본인 것으로 확인돼 있어요 — 이름을 확인하면 통과해요)" : "환자 이름을 읽지 못했어요",
    });
  } else if (name === expect) {
    out.checks.push({ id: "identity", label: "본인 대조", ok: true, detail: `환자 이름이 ${subject.name} 님과 같아요` });
  } else if (oneCharOff(name, expect)) {
    // 한 글자 오독은 서류를 가리는 번호(환자등록번호 · 영수증번호)가 본인 서류와 같을 때만 본인 서류로 본다.
    // 같은 병원 같은 날의 영수증이 있다는 것만으로는 대신하지 않는다 — 형제·자매(김영숙·김영지)가 같은 날 같은 병원에 간 서류일 수 있다
    let evidence: string | null = null;
    // 반대 증거: 같은 병원의 본인 서류와 환자등록번호가 다르면 다른 사람(이름이 한 글자 다른 형제·자매 등)의 서류일 수 있다
    const chartClash = !!out.chartNo && liveOk.some((d) => sameHospital(d) && exactName(d) && !!d.chartNo && d.chartNo !== out.chartNo);
    if (chartClash) {
      evidence = null;
    } else if (out.chartNo && liveOk.some((d) => sameHospital(d) && d.chartNo === out.chartNo && exactName(d))) {
      evidence = "같은 병원의 다른 서류와 환자등록번호가 같아요";
    } else if (out.receiptNo && liveOk.some((d) => sameHospital(d) && d.receiptNo === out.receiptNo && d.docType !== docType && exactName(d))) {
      evidence = "같은 영수증번호의 다른 서류가 본인 것으로 확인돼 있어요";
    }
    const readAs = josa(`'${rawName}'`, "으로/로");
    if (evidence) {
      out.checks.push({ id: "identity", label: "본인 대조", ok: true, detail: `이름이 ${readAs} 읽혔지만 ${evidence}` });
    } else if (chartClash) {
      review(`환자 이름이 ${readAs} 읽혔고 환자등록번호도 ${subject.name} 님의 다른 서류와 달라요. 가족의 서류가 아닌지 확인해 주세요`, "patientName", "chartNo");
      out.checks.push({ id: "identity", label: "본인 대조", ok: false, detail: `이름이 한 글자 다르고 환자등록번호(${out.chartNo})가 본인 서류와 달라요` });
    } else {
      // OCR 이 한 글자를 잘못 읽었을 수도, 이름이 비슷한 가족의 서류일 수도 있다 — 사람이 서류를 보고 확인한다
      review(`서류의 환자 이름(${rawName})이 본인(${subject.name})과 달라요 — 본인 서류가 맞는지 확인해 주세요`, "patientName");
      out.checks.push({
        id: "identity", label: "본인 대조", ok: false,
        detail: `이름이 한 글자 달라요 ('${rawName}')${sameDayReceipt ? ". 같은 병원 같은 날의 영수증은 본인 것으로 확인돼 있지만, 이름이 다른 서류는 그것만으로 본인 서류로 보지 않아요" : ""}`,
      });
    }
  } else {
    return reject(`${OTHER_PERSON} (서류의 환자 이름: ${rawName}). ${subject.name} 님의 서류만 올릴 수 있어요`);
  }

  // ── 병원 ──
  if (found.hospital && found.conflict) {
    review(found.conflict, "bizNo", "hospitalName");
    out.checks.push({ id: "hospital", label: "요양기관 찾기", ok: false, detail: found.conflict });
  } else if (found.hospital) {
    const fuzzy = found.how === "한 글자 다르게 읽힌 상호" ? `, 서류에는 '${strField(p, "hospitalName")}'` : "";
    out.checks.push({ id: "hospital", label: "요양기관 찾기", ok: true, detail: `${found.hospital.name} (${josa(found.how!, "으로/로")} 찾음${fuzzy})` });
  } else if (out.hospitalName && p.fields.hospitalName?.origin === "user") {
    // 사람이 서류를 보고 확인한 이름이면 그 이름을 쓴다. 그래도 서류 사이 기관 대조의 기준은 되지 않는다 (registryHospital)
    out.checks.push({ id: "hospital", label: "요양기관 찾기", ok: true, detail: `등록된 기관에서 찾지 못해 사람이 확인한 이름(${out.hospitalName})을 그대로 써요` });
  } else if (out.hospitalName) {
    // 등록된 기관(사업자등록번호·요양기관기호·상호)으로 정해지지 않은 서류의 기관 이름은 판독 확신도가 높아도 그대로 믿지 않는다 —
    // 받침·자음 하나 오독(가상한빛→가상한빚, 종합→총합)이 확신도 94~99로 통과한 적이 있다(평가 사진 시드 505·606)
    review(UNLISTED_HOSPITAL, "hospitalName");
    out.checks.push({ id: "hospital", label: "요양기관 찾기", ok: false, detail: `등록된 병원·약국 목록에서 찾지 못했어요 (서류의 이름: ${out.hospitalName})` });
  } else review("병원(약국) 이름을 읽지 못했어요", "hospitalName");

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
  /** 붙이기는 하되 사람이 확인해야 할 것 (예: 고른 진료와 날짜만 다름) */
  review?: { issue: string; fields: FieldKey[] };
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

  // 고른 진료와 병원·영수증(번호나 금액)이 같은데 날짜만 다르게 읽혔다 — 같은 진료의 날짜를 잘못 읽었을 가능성이 크다.
  // 그대로 새 건을 만들면 같은 진료가 두 건이 되고, 맞게 다시 찍은 영수증은 중복으로 거절된다. 그래서 고른 건에 붙이고 날짜를 묻는다.
  // 사람이 그 날짜가 맞다고 확인했으면(origin user) 서류에 적힌 대로 새 건을 만든다
  const current = wanted ? cases.find((c) => c.id === wanted.id) : undefined;
  if (current && (isReceiptType(docType) || docType === "detail") && k.periodStart && p.fields.periodStart?.origin !== "user") {
    const sameHospital = (!!k.hospitalId && current.hospitalId === k.hospitalId) || (!!k.hospitalName && normName(current.hospitalName) === normName(k.hospitalName));
    const sameBill = (!!k.receiptNo && current.receiptNo === k.receiptNo) || (k.paid !== null && k.paid === (current.foundPaid ?? current.paid));
    if (sameHospital && sameBill) {
      const closed = closedReason(current);
      if (closed) return { target: null, created: false, reject: closed, notice: null };
      return {
        target: current, created: false, reject: null, notice: null,
        review: {
          issue: `고르신 진료(${current.hospitalName} ${current.date})와 병원·금액은 같은데, 서류에서 읽은 진료일은 다른 날(${k.periodStart})이에요. 진료일을 확인해 주세요`,
          fields: ["periodStart", "periodEnd"],
        },
      };
    }
  }

  // 등록되지 않은 기관(또는 기관을 찾지 못한 서류): 진료일이 같은 건과 병원 이름만 한 글자 다르면 같은 병원의 이름을 잘못 읽었을 수 있다.
  // 새 건을 만들면 같은 진료가 두 건이 된다 — 그 건에 붙이고 병원 이름을 묻는다 (확신도 99 로 '가상한빚병원'이 통과한 일이 있었다).
  // 사람이 그 이름이 맞다고 확인했으면(origin user) 다른 병원으로 보고 서류대로 정리한다
  if (k.periodStart && k.hospitalName && p.fields.hospitalName?.origin !== "user") {
    const end = k.periodEnd && k.periodEnd >= k.periodStart ? k.periodEnd : k.periodStart;
    const read = normName(k.hospitalName);
    const near = (current ? [current] : cases).filter((c) => isOpen(c)
      && (!k.hospitalId || !c.hospitalId || c.hospitalId === k.hospitalId)
      && oneCharOff(normName(c.hospitalName), read) && (c.date === k.periodStart || c.endDate === end));
    if (near.length === 1) {
      const c = near[0];
      const closed = closedReason(c);
      if (closed) return { target: null, created: false, reject: closed, notice: null };
      return {
        target: c, created: false, reject: null, notice: null,
        review: {
          issue: `서류의 병원 이름('${k.hospitalName}')이 ${current ? "고르신 진료" : "같은 날 진료"}의 병원(${c.hospitalName})과 한 글자 달라요. 같은 병원의 서류인지 확인해 주세요`,
          fields: ["hospitalName"],
        },
      };
    }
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
function settle(
  subject: User, docId: string, docType: DocType | "unknown", p: StoredParsed, j: Judged, wanted: CaseRow | null, prevCaseId: string | null,
  /** 서류를 고른 건(wanted)에 그대로 둔다 — 사람이 고친 식별 칸이 등록 기관과 맞지 않아 다시 묶지 않을 때 (confirmDoc) */
  pin = false,
): {
  caseId: string | null; created: boolean; notice: string | null;
} {
  let caseId: string | null = null;
  let created = false;
  let notice: string | null = null;
  if (j.status !== "rejected") {
    const closed = pin && wanted ? closedReason(wanted) : null;
    const placed: Placement = pin && wanted
      ? { target: closed ? null : wanted, created: false, reject: closed, notice: null }
      : place(subject, docType, p, j, wanted);
    notice = placed.notice;
    if (placed.reject) { j.status = "rejected"; j.issues = [placed.reject]; j.reviewFields = []; }
    else {
      caseId = placed.target?.id ?? null; created = placed.created;
      if (placed.review) {
        j.status = "review";
        if (!j.issues.includes(placed.review.issue)) j.issues.unshift(placed.review.issue);
        for (const f of placed.review.fields) if (p.fields[f] && !j.reviewFields.includes(f)) j.reviewFields.push(f);
      }
    }
  }
  if (j.status !== "rejected") {
    for (const old of j.supersedes) {
      updateDoc(old.id, { status: "rejected", issues: ["새로 올린 서류로 바꿨어요"], reviewFields: [] });
      // 바꾼 옛 사진도 보관하지 않는다
      dropDocImage(old.id, subject.id);
    }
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
  // 거부한 사진과 판독 결과는 보관하지 않는다 — 남의 서류뿐 아니라 쓸 수 없는 서류·같은 서류도. 사유와 지문만 남긴다
  if (j.status === "rejected") dropDocImage(docId, subject.id);

  // 서류가 붙은 건(과 떼어 낸 건)의 금액을 다시 뽑고, 묶음·단계를 다시 정한다
  const touched = new Set([caseId, prevCaseId, ...j.supersedes.map((d) => d.caseId)].filter((x): x is string => !!x));
  dropEmptyUploadCases(subject, touched);
  const docs = docsOfUser(subject.id);
  for (const c of casesOfUser(subject.id)) {
    if (touched.has(c.id) && c.stage !== "claimed" && c.stage !== "drafted") applyDocs(c, docs);
  }
  // 같은 건의 확인된 영수증과 기관 이름을 대조해, 병원 이름만 흐렸던 서류를 통과시킨다. 그렇게 바뀐 건은 금액을 다시 뽑는다
  const matched = matchHospitalNames(subject, touched);
  if (matched.size) {
    const again = docsOfUser(subject.id);
    for (const c of casesOfUser(subject.id)) if (matched.has(c.id)) applyDocs(c, again);
  }
  adoptOrphans(subject);
  refreshStages(subject);
  // 서류를 붙이거나 확인한 뒤(새 건이 생겼을 때 포함) 이상 신호를 다시 정한다 — 저장·합계에 한 번만·본인 알림
  refreshAnomalies(subject);
  return { caseId: j.status === "rejected" ? null : caseId, created, notice };
}

/** 기관 이름을 같은 건의 영수증과 대조할 서류 — 사업자등록번호·영수증번호가 없거나 기관을 이름으로만 찾는 서류 */
const NAME_MATCH_DOCS: readonly (DocType | "unknown")[] = ["detail", "visit_cert", "admission_cert", "prescription"];

/**
 * 이 서류의 기관이 등록 기관의 번호로 정해졌는가: 서류의 사업자등록번호나 요양기관기호가 그 등록 기관의 것과 같다.
 * 서류 사이 기관 대조의 기준은 이렇게 정해진 기관뿐이다. 이름만으로는 기준이 되지 않는다 —
 * 잘못 읽힌 이름('수성튼톤…')을 사람이 '그대로 맞다'고 확인해도(origin user) 그 이름은 등록 기관을 정하지 않는다.
 * 전에는 상호를 그대로 읽었거나 사람이 확인한 이름이면 기준으로 삼아, 그 이름이 다른 서류를 저절로 통과시켰다.
 */
export function registryHospital(p: StoredParsed | null, h: Hospital): boolean {
  return strField(p, "bizNo") === h.bizNo || strField(p, "hospitalCode") === h.id;
}

/**
 * 서류 사이 대조로 기관 이름을 확인한다.
 * 같은 건에 본인 것으로 확인된(ok) 영수증이 있고 그 영수증의 사업자등록번호(또는 요양기관기호)로 등록 기관이 정해져 있을 때,
 * 세부내역서·확인서·처방전이
 *   ① 병원 이름 하나만 '확인 필요'이고(다른 항목·검산은 모두 통과)
 *   ② 읽은 이름이 그 기관 이름과 정확히 같거나 한 글자만 다르고 (OCR 이 받침 하나를 잘못 읽은 경우: 빛 → 빚, 튼 → 톤)
 *   ③ 진료일과 (서류에 있다면) 금액도 그 영수증과 같으면
 * 판정을 통과(ok)로 올리고 이름을 등록 기관 이름으로 바꾼다(origin "derived", 읽은 글자는 raw 에 남긴다).
 * 두 글자 이상 다르거나, 등록 기관이 없거나, 영수증이 아직 확인되지 않았으면 그대로 사람이 확인한다.
 * 판독 결과에는 '같은 건의 영수증에서 확인한 병원과 같아요'를 남긴다. 반환: 서류가 바뀐 건 id
 */
function matchHospitalNames(subject: User, caseIds: ReadonlySet<string>): Set<string> {
  const changed = new Set<string>();
  if (!caseIds.size) return changed;
  const docs = docsOfUser(subject.id);
  for (const c of casesOfUser(subject.id)) {
    if (!caseIds.has(c.id) || !isOpen(c) || !c.hospitalId) continue;
    const h = getHospital(c.hospitalId);
    if (!h) continue;
    const mine = docs.filter((d) => d.caseId === c.id && isLive(d));
    const anchors = mine.filter((d) => d.status === "ok" && isReceiptType(d.docType) && d.hospitalId === h.id && !!d.parsed && registryHospital(d.parsed, h));
    if (!anchors.length) continue;
    for (const d of mine) {
      if (d.status !== "review" || !d.parsed || !NAME_MATCH_DOCS.includes(d.docType)) continue;
      if (d.reviewFields.length !== 1 || d.reviewFields[0] !== "hospitalName") continue;
      const p = d.parsed;
      const f = p.fields.hospitalName;
      const raw = strField(p, "hospitalName");
      const read = normName(raw);
      if (!f || f.origin === "user" || !read) continue;
      const exact = read === normName(h.name);
      if (!exact && !oneCharOff(read, normName(h.name))) continue;
      // 진료일(입원 확인서는 퇴원일까지)과 서류에 적힌 금액이 그 영수증과 같아야 한다
      const end = (x: DocRow) => x.periodEnd ?? x.periodStart;
      let moneyCompared = false;
      const anchor = anchors.find((a) => {
        if (!d.periodStart || a.periodStart !== d.periodStart) return false;
        if (d.docType === "admission_cert" && end(a) !== end(d)) return false;
        for (const k of ["coveredSelf", "fullSelf", "noncovered"] as const) {
          const x = numField(p, k);
          if (x === null) continue;
          if (x !== numField(a.parsed, k)) return false;
          moneyCompared = true;
        }
        return true;
      });
      if (!anchor) continue;
      // 병원 이름 말고는 걸리는 것이 없어야 한다: 그 이름을 또렷하다고 쳐도 판정이 통과이고, 남은 사유가 모두 판독 단계의 것이어야 한다
      // ('등록된 목록에서 찾지 못했어요'도 병원 이름에 대한 사유다 — 번호로 정해진 영수증과 맞으면 그 기관으로 정리된다)
      const base = assessDoc({ ...p, lines: [] });
      const sure = assessDoc({ ...p, fields: { ...p.fields, hospitalName: { ...f, confidence: 100 } }, lines: [] });
      if (sure.status !== "ok" || sure.issues.length || !d.issues.every((x) => base.issues.includes(x) || x === UNLISTED_HOSPITAL)) continue;
      const detail = `${h.name} — 같은 건의 영수증에서 확인한 병원과 같아요 (진료일${moneyCompared ? "·금액" : ""}도 같아요`
        + `${exact ? "" : `, 서류에는 '${raw}'`})`;
      updateDoc(d.id, {
        status: "ok", issues: [], reviewFields: [], hospitalId: h.id, hospitalName: h.name,
        parsed: {
          ...p,
          fields: { ...p.fields, hospitalName: { ...f, value: h.name, confidence: Math.max(f.confidence, SURE), origin: "derived" } },
          checks: [...p.checks.filter((x) => x.id !== "hospital"), { id: "hospital", label: "요양기관 찾기", ok: true, detail }],
        },
      });
      changed.add(c.id);
    }
  }
  return changed;
}

/**
 * 올린 서류로만 생긴 건(foundBy 'upload')에 쓸 수 있는 서류가 하나도 남지 않았으면 그 건을 없앤다 —
 * 서류를 지우거나 다른 건으로 옮긴 뒤 근거 없는 '찾은 진료'가 목록에 남지 않게. 카드·조회로도 찾은 건은 그대로 둔다
 */
function dropEmptyUploadCases(subject: User, ids: ReadonlySet<string>): void {
  if (!ids.size) return;
  const docs = docsOfUser(subject.id);
  for (const c of casesOfUser(subject.id)) {
    if (!ids.has(c.id) || c.foundBy !== "upload" || !isOpen(c)) continue;
    if (docs.some((d) => d.caseId === c.id && d.status !== "rejected")) continue;
    deleteCase(c.id, subject.id);
  }
}

/**
 * 사람이 확인한(origin user) 기관 이름이 등록 기관 이름과 다르고, 그 기관이 서류의 번호(사업자등록번호·요양기관기호)로 정해졌으면 등록 이름.
 * 이름만으로 찾은 기관(한 글자 다르게 읽힌 상호 등)은 '정해졌다'고 말하지 않는다
 */
function registeredNameOf(doc: DocRow): string | null {
  if (doc.status === "rejected" || !doc.parsed || !doc.hospitalId) return null;
  const f = doc.parsed.fields.hospitalName;
  const read = strField(doc.parsed, "hospitalName");
  if (!f || f.origin !== "user" || !read) return null;
  const h = getHospital(doc.hospitalId);
  if (!h || !registryHospital(doc.parsed, h) || normName(read) === normName(h.name)) return null;
  return h.name;
}

function resultOf(ctx: Ctx, docId: string, placed: { caseId: string | null; created: boolean; notice: string | null }): UploadResult {
  const doc = getDoc(docId, ctx.subject.id)!;
  const registeredName = registeredNameOf(doc);
  const view = placed.caseId ? caseView(ctx, placed.caseId) : null;
  let message: string;
  if (doc.status === "rejected") message = `${doc.issues[0] ?? "쓸 수 없는 서류예요"}.`;
  else if (doc.status === "review") message = `서류를 읽었지만 확인할 곳이 있어요. ${doc.issues[0] ?? ""}`.trim() + ".";
  else if (!view) message = "서류를 읽었어요.";
  else if (placed.created) message = `${view.hospitalName} ${view.date} 진료를 새로 찾았어요. ${view.explain}`;
  else message = /^(서류|영수증)/.test(view.explain) ? view.explain : `서류를 읽었어요. ${view.explain}`;
  if (placed.notice) message = `${message} ${placed.notice}`;
  if (registeredName) message = `등록된 이름은 ${josa(registeredName, "이에요/예요")}. 서류에 적힌 번호(사업자등록번호·요양기관기호)로 찾은 기관이라 이 이름으로 정리했어요. ${message}`;
  // 건 설명 등에서 온 '이(가)'·'은(는)'·'을(를)' 을 앞말의 받침에 맞게 고친다
  return { doc: toDetail(doc), case: view, createdCase: placed.created, message: fixJosa(message.replace(/\.\.$/, ".")), registeredName };
}

// ───────────────────────── 올리기 ─────────────────────────

/** JPEG 에서 지울 덧붙임 조각: APP1(EXIF·XMP — 위치·기기·시각), APP13(IPTC), COM(설명 글) */
const JPEG_DROP = new Set([0xe1, 0xed, 0xfe]);
/** PNG 에서 지울 덧붙임 조각: eXIf(EXIF), tEXt·zTXt·iTXt(글), tIME(시각) */
const PNG_DROP = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);

function stripJpeg(buf: Buffer): Buffer | null {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const parts: Buffer[] = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    const marker = buf[i + 1];
    // 그림 자료(SOS)부터는 끝까지 그대로 둔다
    if (marker === 0xda) { parts.push(buf.subarray(i)); return Buffer.concat(parts); }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) return null;
    if (!JPEG_DROP.has(marker)) parts.push(buf.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  return null;
}

function stripPng(buf: Buffer): Buffer | null {
  const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) return null;
  const parts: Buffer[] = [SIG];
  let i = 8;
  while (i + 12 <= buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.toString("latin1", i + 4, i + 8);
    const end = i + 12 + len;
    if (end > buf.length) return null;
    if (!PNG_DROP.has(type)) parts.push(buf.subarray(i, end));
    i = end;
    if (type === "IEND") return Buffer.concat(parts);
  }
  return null;
}

/**
 * 휴대전화 사진의 위치(GPS)·기기·시각 같은 덧붙임 정보를 지운 사본. 가족(보기만 허락받은 사람 포함)도 원본 이미지를 받으므로
 * 서류에 필요 없는 정보는 처음부터 보관하지 않는다.
 * 그림이 돌아가 있다는 표시(EXIF orientation)가 있으면 그림을 바로 세워 다시 만든다(그 표시도 EXIF 안에 있어 지우면 돌아간 채 보인다).
 * 그 밖에는 JPEG·PNG 의 덧붙임 조각만 떼어 내어 그림 자료를 한 비트도 바꾸지 않는다 — 판독 결과가 원본과 같다.
 */
async function stripMetadata(image: Buffer, meta: Metadata): Promise<Buffer> {
  const rotated = !!meta.orientation && meta.orientation !== 1;
  if (!rotated && meta.format === "jpeg") { const out = stripJpeg(image); if (out) return out; }
  if (!rotated && meta.format === "png") { const out = stripPng(image); if (out) return out; }
  if (!rotated && !meta.exif && !meta.xmp && !meta.iptc && !meta.icc) return image;
  // 다시 만든다: sharp 는 withMetadata 를 부르지 않으면 덧붙임 정보를 싣지 않는다
  const s = sharp(image, { failOn: "none" }).rotate();
  if (meta.format === "jpeg") return s.jpeg({ quality: 95 }).toBuffer();
  if (meta.format === "png") return s.png().toBuffer();
  if (meta.format === "webp") return s.webp({ quality: 95 }).toBuffer();
  return s.toBuffer();
}

/** 받은 올리기 — 판독은 뒤에서 돈다. queued: 받을 때 내 앞에 기다리던 사진 수 */
export interface UploadQueued {
  ticket: string;
  docId: string;
  queued: number;
}

/**
 * 올리기를 받은 결과.
 *   result: 판독 전에 끝난 올리기(같은 사진 — '이미 올린 서류')의 결과. 화면은 지금처럼 바로 보여 주면 된다
 *   queued: 받았고 판독은 뒤에서 돈다. wait() 는 판독이 끝난 뒤의 결과(UploadResult) — 기다리는 쪽(uploadDoc·지금 화면의 올리기)이 쓴다
 */
export type UploadStart = { result: UploadResult } | { queued: UploadQueued; wait: () => Promise<UploadResult> };

/** 한 사람의 대기 상한을 넘었을 때의 말 (429) */
export const TOO_MANY_TEXT = `지금 읽고 있는 서류가 ${MAX_PER_PERSON}장이에요. 다 읽은 뒤에 다음 장을 올려 주세요(한 사람이 한꺼번에 기다릴 수 있는 장수 — 모의 규칙).`;
/** 판독 중에 서버가 멈춰(리스가 끝나) 끝낸 올리기의 사유 */
export const STALE_UPLOAD_TEXT = "읽는 중에 서버가 멈춰 이 사진을 읽지 못했어요. 사진을 다시 올려 주세요";
const READING_TEXT = "서류를 읽는 중이에요";
const SAME_PHOTO_TEXT = "이미 올린 서류예요 (같은 사진). 다시 올리지 않아도 돼요";
/** S3 보관(BLOB_STORE=s3)에 사진을 쓰지 못했을 때 — 서류를 받지 않는다(판정을 저장하지 않는다). 검증 VDB-2 */
export const STORE_FAILED_TEXT = "사진을 보관하지 못했어요. 잠시 뒤에 다시 올려 주세요";

/** S3 보관: 받아들일 서류라는 것을 알았다 — 사진을 쓰기 전이라 이 트랜잭션을 되돌린다(readUpload) */
class NeedsImage extends Error {}

/** 판독이 끝난 올리기의 붙인 결과 — 표에 적어 진행표가 결과를 돌려줄 때 쓴다. lost: 리스를 잃어 결과를 쓰지 않았다(DB 의 기록을 본다) */
type Outcome = { placed: { caseId: string | null; created: boolean; notice: string | null } } | { lost: true };

const newTicket = () => `up-${crypto.randomUUID()}`;

/**
 * 서류 이미지 한 장을 받는다 (판독은 기다리지 않는다). source: "photo" 종이를 찍은 사진 / "app" 병원 앱에서 받은 이미지.
 *
 * 판독 전에 알 수 있는 것은 바로 답한다: 권한 403 · 사진이 아님·너무 작음/큼 400 · 고른 건 없음 404 · 대기열이 가득 참 503 ·
 * 한 사람의 대기 상한(MAX_PER_PERSON) 429 — 이때는 보관함에 남기지 않는다. 같은 사진은 판독 없이 '이미 올린 서류'(result) — 이미지는 저장하지 않는다.
 * 그 밖에는 서류를 '읽는 중'(readState pending, 이미지 없음)으로 넣고 이 프로세스의 리스로 판독을 뒤에서 돌린다. 판독해야 아는 거부
 * (남의 서류·카드 전표·종류 모름·같은 영수증)는 판독 결과로 온다 — 예외가 아니라 doc.status "rejected" 와 사유.
 * 위치(GPS)·기기 정보 지우기(stripMetadata)도 판독 차례가 온 뒤에 한다(문 안) — 그전에는 원본을 메모리에만 둔다.
 */
export async function startUpload(ctx: Ctx, image: Buffer, source: UploadSource, opts: UploadOptions = {}): Promise<UploadStart> {
  needDraft(ctx);
  if (source !== "photo" && source !== "app") throw new AppError("서류의 출처가 올바르지 않아요.");
  if (!Buffer.isBuffer(image) || image.length === 0) throw new AppError("올릴 사진이 없어요.");
  if (image.length > MAX_IMAGE_BYTES) throw new AppError("사진이 너무 커요. 20MB 이하로 올려 주세요.");
  const subject = ctx.subject;
  const wanted = opts.caseId ? getCase(String(opts.caseId), subject.id) ?? null : null;
  if (opts.caseId && !wanted) throw new AppError("그 진료 건을 찾지 못했어요.", 404);

  let mime: string;
  let meta: Metadata;
  try {
    // 머리말만 읽는다 — 화소 수 한도는 아래에서 따로 묻는다 (sharp 의 기본 한도에 걸리면 '열 수 없어요'로 잘못 안내된다)
    meta = await sharp(image, { limitInputPixels: false }).metadata();
    if (!meta.width || !meta.height || !meta.format) throw new Error("no image");
    mime = `image/${meta.format}`;
  } catch {
    throw new AppError("사진 파일을 열 수 없어요. 다시 찍어 올려 주세요.");
  }
  if (Math.min(meta.width, meta.height) < MIN_IMAGE_SIDE) {
    throw new AppError(`사진이 너무 작아요 (${meta.width}×${meta.height}). 서류 한 장이 화면에 꽉 차게, 글자가 또렷하게 다시 찍어 올려 주세요.`);
  }
  if (meta.width * meta.height > MAX_IMAGE_PIXELS) {
    throw new AppError(`사진이 너무 커요 (${meta.width}×${meta.height}). 휴대전화로 찍은 보통 크기의 사진으로 올려 주세요.`);
  }

  // 같은 사진인지는 올린 그대로의 지문으로 가린다. 보관·판독은 위치(GPS)·기기 정보를 지운 사본으로 한다(판독 차례에 만든다)
  const sha = sha256Hex(image);
  const ticket = validTicket(opts.ticket) ? opts.ticket : opts.async ? newTicket() : null;
  const owner = processToken();
  const base = {
    caseId: wanted?.id ?? null, userId: subject.id, uploadedBy: ctx.me.id, source, image: Buffer.alloc(0), mime, sha256: sha, confidence: 0,
    hospitalId: null, hospitalName: null, receiptNo: null, rxNo: null, chartNo: null, periodStart: null, periodEnd: null,
    claimId: null, transferSha256: null, reviewFields: [] as FieldKey[], parsed: null, ticket,
  };
  const accepted = tx(() => {
    // 같은 이미지를 또 올렸으면 읽을 것도 없다 — 지문과 사유만 남기고 이미지는 저장하지 않는다 (같은 사진 20번이 20장 모두 저장됐다)
    const twin = docsOfUser(subject.id).find((d) => d.sha256 === sha && d.status !== "rejected");
    if (twin) {
      const doc = insertDoc({ ...base, docType: twin.docType, status: "rejected", readState: "done", issues: [SAME_PHOTO_TEXT] });
      audit(ctx.me.id, subject.id, "doc.upload", `${doc.id} ${doc.docType} rejected duplicate-image`);
      return { dup: true as const, id: doc.id };
    }
    // 대기열이 가득 찼거나 이 사람이 이미 여러 장을 기다리면 받지 않는다 (보관함에 남기지 않는다)
    assertGateOpen();
    if (inflightUploads(subject.id) >= MAX_PER_PERSON) throw new AppError(TOO_MANY_TEXT, 429);
    // 읽는 동안에는 어느 건에도 붙이지 않는다 — 판독 결과로 붙일 건을 정한다(settle). 그동안 건의 단계·금액에 끼지 않는다
    const doc = insertDoc({
      ...base, caseId: null, docType: "unknown", status: "review", readState: "pending", issues: [READING_TEXT], leaseOwner: owner, leaseUntil: leaseEnd(),
    });
    return { dup: false as const, id: doc.id };
  });
  if (accepted.dup) return { result: resultOf(ctx, accepted.id, { caseId: null, created: false, notice: null }) };

  const docId = accepted.id;
  const queued = queuedAhead();
  openTicket(ticket, subject.id, docId);
  // 판독 전 사진 안내: 밝기·선명도·크기만 재서 '어두워요'·'흐려요'를 판독(2~4초)보다 먼저 진행표에 적는다. 판독은 막지 않는다.
  // 표가 있을 때만(화면이 진행을 물을 때만) 잰다. 기다리지 않는다 — 진행표가 다음에 물을 때 보인다
  if (ticket && source === "photo") {
    precheckPhoto(image)
      .then((r) => noteAdvice(ticket, subject.id, r?.advice ?? []))
      .catch(() => { /* 안내를 못 내도 판독은 그대로 간다 */ });
  }
  const job = readUpload({ ctx, docId, image, meta, sha, source, wanted, ticket, owner });
  // 기다리는 쪽이 없어도 실패가 처리되지 않은 채 남지 않게 한다 (readUpload 는 오류를 결과로 바꿔 두지만 한 번 더)
  job.catch((e) => console.error("서류 판독 작업 실패", docId, e));
  return {
    queued: { ticket: ticket ?? "", docId, queued },
    wait: async () => resultOfOutcome(ctx, docId, await job),
  };
}

/** 판독을 마친 뒤의 결과: 붙인 결과가 있으면 그것으로, 리스를 잃었으면(멈춘 사이 다른 프로세스가 끝냄) DB 의 기록으로 */
function resultOfOutcome(ctx: Ctx, docId: string, outcome: Outcome): UploadResult {
  if ("placed" in outcome) return resultOf(ctx, docId, outcome.placed);
  const doc = getDoc(docId, ctx.subject.id);
  if (!doc) throw new AppError("그 서류를 찾지 못했어요.", 404);
  return resultOf(ctx, docId, { caseId: doc.status === "rejected" ? null : doc.caseId, created: false, notice: null });
}

/**
 * 받은 올리기를 판독하고 판정해 저장한다 (뒤에서 돈다). 판독 차례를 기다리는 동안에도 이 프로세스의 리스를 늘린다(jobs.heartbeat).
 * 결과는 아직 그 서류의 리스를 쥐고 있을 때만 쓴다 — 멈춘 사이 tick 이 '다시 올려 주세요'로 끝냈으면 버린다.
 */
async function readUpload(job: {
  ctx: Ctx; docId: string; image: Buffer; meta: Metadata; sha: string; source: UploadSource; wanted: CaseRow | null; ticket: string | null; owner: string;
}): Promise<Outcome> {
  const { ctx, docId, sha, source, wanted, ticket, owner } = job;
  const subject = ctx.subject;
  const stop = heartbeat(owner);
  try {
    let kept: Buffer | null = null;
    let parsed: ParsedDoc | null = null;
    let failure: string | null = null;
    const s3 = blobDriver() === "s3";
    try {
      // 동시에 읽는 사진 수를 제한한다 — 빈자리가 없으면 차례를 기다린다 (gate.ts). 받을 때 한도를 이미 보았다(admitted)
      const read = await withReadSlot(subject.id, ticket, async () => {
        let copy: Buffer;
        try {
          copy = await stripMetadata(job.image, job.meta);
        } catch {
          return { copy: null, parsed: null, failure: "사진 파일을 열 수 없어요. 다시 찍어 올려 주세요" };
        }
        return { copy, parsed: await readDocument(copy), failure: null };
      }, { admitted: true });
      kept = read.copy;
      parsed = read.parsed;
      failure = read.failure;
    } catch (e) {
      // 읽다가 난 오류를 삼키지 않는다: 보관함에 실패로 남기고 사유를 돌려준다
      console.error("서류 판독 실패", e);
      failure = "서류를 읽는 중에 문제가 생겼어요. 잠시 뒤에 다시 올려 주세요";
    }

    /**
     * 판정해 저장한다. S3 보관이면 두 번에 나눈다(검증 VDB-2 — 전에는 판정을 저장한 뒤에 사진을 썼고, 쓰지 못해도 서류는 '받음'으로 남았다:
     * 사진 없는 서류로 청구가 진행됐고, '확인 필요'였던 옛 서류는 이미 새 서류로 바뀌어 옛 사진까지 지워졌다):
     *   ① image 없이 판정해 본다 — 받아들일 서류이면 NeedsImage 로 이 트랜잭션을 되돌린다(아무것도 저장하지 않음). 거부·실패는 그대로 저장한다
     *   ② 사진을 쓴다(10초 제한, 트랜잭션 밖 — 쓰는 동안 쓰기 잠금을 쥐지 않는다. 거부된 사진은 S3 에 한 번도 쓰지 않는다)
     *   ③ 다시 판정해 저장하고 같은 트랜잭션에서 가리킴을 붙인다. 쓰지 못했으면 '사진을 보관하지 못했어요 — 다시 올려 주세요'로 거부한다
     *      (판정·건·옛 서류는 올리기 전 그대로). 그사이 서류가 거부됐거나(같은 사진) 리스를 잃었으면 쓴 객체를 지운다
     */
    let ref: Uint8Array | null = null;
    let attached = false;
    const save = (): Outcome => {
      // 멈춘 사이 다른 프로세스가 끝냈거나(리스가 끝남), 시연 자료를 처음으로 돌렸으면 쓰지 않는다
      if (!holdsDocLease(docId, owner)) return { lost: true };
      if (failure || !parsed || !kept) {
        // 쓸 수 없는 서류도 어느 건에 올리려던 것인지는 남긴다 (그 건의 화면에서 사유를 볼 수 있게 — settle 과 같다)
        updateDoc(docId, {
          caseId: wanted?.id ?? null, docType: "unknown", status: "rejected", readState: "done",
          issues: [failure ?? "서류를 읽는 중에 문제가 생겼어요. 잠시 뒤에 다시 올려 주세요"], leaseOwner: null, leaseUntil: null,
        });
        audit(ctx.me.id, subject.id, "doc.upload", `${docId} unknown rejected ${failure === STORE_FAILED_TEXT ? "store-error" : "read-error"}`);
        return { placed: { caseId: null, created: false, notice: null } };
      }
      const assessed = assessDoc(parsed);
      const { lines: _lines, ...stored } = parsed;
      // 읽는 동안(몇 초) 다른 요청이 같은 사진을 올렸을 수 있어 다시 본다
      const others = docsOfUser(subject.id).filter((d) => d.id !== docId);
      const again = others.find((d) => d.sha256 === sha && d.status !== "rejected");
      const j = judge(subject, stored.docType, stored, assessed, others);
      if (again) { j.status = "rejected"; j.issues = [SAME_PHOTO_TEXT]; j.reviewFields = []; j.supersedes = []; }
      updateDoc(docId, { docType: stored.docType, confidence: parsed.confidence, readState: "done", leaseOwner: null, leaseUntil: null });
      // 고른 건이 그사이 청구서에 담겼을 수도 있으니 다시 읽는다
      const target = wanted ? getCase(wanted.id, subject.id) ?? null : null;
      const placed = settle(subject, docId, stored.docType, stored, j, target, null);
      // 쓸 수 있는 서류만 이미지를 보관한다 (거부된 서류는 settle 이 판독 결과까지 지웠다).
      // S3 보관이면 사진을 먼저 써야 한다 — 아직 쓰지 않았으면 이 트랜잭션을 되돌린다(위 ①)
      if (getDoc(docId, subject.id)?.status !== "rejected") {
        if (!s3) setDocImage(docId, subject.id, kept);
        else if (!ref) throw new NeedsImage();
        else attached = attachDocImage(docId, subject.id, ref);
      }
      audit(ctx.me.id, subject.id, "doc.upload", `${docId} ${stored.docType} ${j.status} source=${source} conf=${parsed.confidence} case=${placed.caseId ?? "-"}${placed.created ? " new" : ""}`);
      return { placed };
    };
    let outcome: Outcome;
    try {
      outcome = tx(save);
    } catch (e) {
      if (!(e instanceof NeedsImage) || !kept) throw e;
      try {
        ref = await keepImage(subject.id, docId, kept, `image/${job.meta.format}`);
      } catch (err) {
        console.error("서류 이미지를 S3 에 보관하지 못했어요 — 다시 올려 달라고 알려요", docId, err instanceof Error ? err.message : err);
        failure = STORE_FAILED_TEXT;
      }
      try {
        outcome = tx(save);
      } finally {
        if (ref && !attached) await discardObject(ref);
      }
    }
    noteTicket(ticket, subject.id, outcome);
    return outcome;
  } catch (e) {
    // 저장하다 난 오류(DB 잠김 등): 리스가 끝나면 tick 이 '다시 올려 주세요'로 끝낸다. 진행표에는 끝났다고 알린다
    console.error("서류 판정 저장 실패", docId, e);
    noteTicket(ticket, subject.id, { lost: true });
    return { lost: true };
  } finally {
    stop();
  }
}

/**
 * 서류 이미지 한 장을 올리고 판독이 끝날 때까지 기다려 결과를 돌려준다 (지금 화면과 시연 단추가 쓰는 길 — startUpload 를 기다린 것과 같다).
 * 읽지 못했거나 남의 서류·중복·카드 전표여도 예외를 던지지 않고 doc.status "rejected" 와 사유를 돌려준다
 * (올린 사실과 사유가 보관함에 남는다). 권한이 없으면 403, 이미지가 아니면 400, 고른 건이 없으면 404, 대기 상한 429, 대기열이 가득 차면 503.
 */
export async function uploadDoc(ctx: Ctx, image: Buffer, source: UploadSource, opts: UploadOptions = {}): Promise<UploadResult> {
  const out = await startUpload(ctx, image, source, opts);
  return "result" in out ? out.result : out.wait();
}

/** 진행표: 판독 단계와, 끝났으면 그 결과(올리기 응답과 같은 UploadResult) */
export interface UploadProgress extends ReadProgress {
  /** 이 표로 올린 서류 (표로 올린 것이 아니면 null) */
  docId: string | null;
  /**
   * 판독 전에 사진만 보고 낸 안내 — '사진이 어두워요. 불을 켜거나…' 같은 원인별 한 문장(@/lib/ocr precheckPhoto 의 advice, 모의 규칙 문턱).
   * 찍은 사진(source photo)을 표와 함께 올렸을 때만, 재기를 마친 뒤에 채워진다. 없거나 아직이면 빈 배열
   */
  advice: string[];
  /** 판독이 끝났으면 결과, 아니면 null */
  result: UploadResult | null;
}

/**
 * 올리기 요청에 함께 보낸 표의 판독 진행 상황 — '차례를 기다려요 (앞에 2장)' · '서류를 읽고 있어요' · '다 읽었어요'와,
 * 다 읽었으면 그 결과(result). 지금 보고 있는 가입자(ctx.subject)의 표만 보인다. 모르는 표면 null.
 * 이 프로세스가 모르는 표(다른 프로세스가 받은 올리기, 서버가 다시 뜸)는 보관함에 적어 둔 표로 찾는다.
 */
export function uploadProgress(ctx: Ctx, ticket: string): UploadProgress | null {
  const t = String(ticket ?? "");
  const p = readProgress(ctx.subject.id, t);
  const info = ticketInfo(ctx.subject.id, t);
  if (p && info) {
    const outcome = info.outcome as Outcome | undefined;
    // 판독 자리는 끝났지만 결과를 아직 쓰는 중이면 '읽고 있어요'로 둔다 (결과 없이 '다 읽었어요'가 보이지 않게)
    if (p.phase === "done" && info.docId && !outcome) return { phase: "reading", ahead: 0, label: "서류를 읽고 있어요", docId: info.docId, result: null, advice: info.advice };
    const result = p.phase === "done" && info.docId && outcome ? resultOfOutcome(ctx, info.docId, outcome) : null;
    return { ...p, docId: info.docId, result, advice: info.advice };
  }
  if (!validTicket(t)) return null;
  const doc = docByTicket(t, ctx.subject.id);
  if (!doc) return p ? { ...p, docId: null, result: null, advice: [] } : null;
  if (doc.readState === "pending") return { phase: "reading", ahead: 0, label: "서류를 읽고 있어요", docId: doc.id, result: null, advice: [] };
  return { phase: "done", ahead: 0, label: "다 읽었어요", docId: doc.id, result: resultOfOutcome(ctx, doc.id, { lost: true }), advice: [] };
}

/**
 * 판독 중에 서버가 멈춰(리스가 끝나) 결과가 오지 않는 올리기를 '다시 올려 주세요'로 끝낸다 — settleDueClaims 가 부른다.
 * 그 사이 원본 사진은 메모리에만 있었으므로 이어 읽을 수 없다. 끝낸 장수를 돌려준다
 */
export function recoverStaleUploads(now: Date = new Date()): number {
  const t = now.getTime();
  const touched = new Set<string>();
  let n = 0;
  for (const d of staleUploads(t)) {
    tx(() => {
      if (!failStaleUpload(d.id, t, STALE_UPLOAD_TEXT)) return;
      n++;
      touched.add(d.userId);
      audit("system", d.userId, "doc.upload.stale", d.id);
    });
  }
  for (const userId of touched) {
    const u = getUser(userId);
    if (u) refreshStages(u);
  }
  return n;
}

// ───────────────────────── 사람이 고치기 ─────────────────────────

const MONEY_LABEL: Record<string, string> = {
  coveredSelf: "본인부담금", coveredInsurer: "공단부담금", fullSelf: "전액본인부담", noncovered: "비급여", totalAmount: "진료비 총액", patientTotal: "환자부담 총액",
};
const FIELD_LABEL: Partial<Record<FieldKey, string>> = {
  ...MONEY_LABEL, hospitalName: "병원 이름", hospitalCode: "요양기관기호", bizNo: "사업자등록번호", receiptNo: "영수증 번호", patientName: "환자 이름",
  chartNo: "환자등록번호", periodStart: "진료 시작일", periodEnd: "진료 종료일", dept: "진료과", kcd: "질병분류기호", diagnosis: "병명", rxNo: "처방전 교부번호",
};

/** 사람이 확인·수정한 값. 항목 키 → 새 값 (그대로 맞으면 넣지 않아도 된다). kind 는 외래·입원 구분이 불확실할 때 */
export type Corrections = Partial<Record<FieldKey, string | number | null>> & { kind?: VisitKind };

/** confirmDoc 의 선택 인자 */
export interface ConfirmOptions {
  /**
   * 영수증 금액이 찾을 때의 낸 돈(카드 결제 등)과 다를 때 고른 까닭 — PAID_MISMATCH_REASONS 의 id.
   * 'unsure' 이거나 없으면 예전처럼 '확인 필요'에 남는다. 금액의 방향과 맞지 않는 까닭(영수증이 더 큰데 '다른 진료와 합쳐 결제')도 받지 않는다.
   */
  paidReason?: PaidMismatchReason;
  /**
   * "혹시 '○○의원'인가요?"에 '네, 맞아요' — 병원 이름을 서류의 번호로 찾은 등록 이름(DocDetail.registeredName)으로 확정한다.
   * 확인할 값이 병원 이름 하나일 때만(다른 칸을 묻지 않은 채 확정하지 않게), 고칠 값을 함께 보내지 않는다. 아니면 409·400
   */
  acceptRegistered?: boolean;
  /**
   * '○○ 님 서류가 맞나요?'에 '맞아요' — 확인할 값이 환자 이름 하나뿐인 서류(DocDetail.nameOnly)를 본인 이름으로 확정한다.
   * 누가 눌렀는지(본인 / 가족)를 판독 결과의 확인 기록(checks 'confirm_by')에 남긴다. 아니면 409·400
   */
  nameConfirmed?: boolean;
}

/** 한 번 누르기 확인을 누가 했는지 — '본인이 확인' / '가족(○○ 님)이 확인' */
const confirmerText = (ctx: Ctx) => (ctx.me.id === ctx.subject.id ? `${ctx.me.name} 님(본인)이 확인` : `가족(${ctx.me.name} 님)이 확인`);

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
  // 병원 이름은 건 이름이 되어 화면·도우미로 옮겨진다 — 먼저 정규화(NFKC·공백·대시)한 뒤 알림 문구 규칙을 보고
  // (전에는 정규화 앞에서 봐 '010  1234  5678'(공백 두 칸)이 통과했다), 지시 낱말·허용 글자(한글·영문·숫자·공백·괄호·가운뎃점)·숫자 수·30자를 본다
  if (key === "hospitalName") {
    const r = checkEditedName(s);
    if ("problem" in r) throw new AppError(r.problem);
    return r.value;
  }
  if (key === "patientName") return s.replace(/\s+/g, "");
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
export function confirmDoc(ctx: Ctx, docId: string, corrections: Corrections = {}, opts: ConfirmOptions = {}): UploadResult {
  const subject = ctx.subject;
  const doc = getDoc(String(docId ?? ""), subject.id);
  if (!doc) throw new AppError("그 서류를 찾지 못했어요.", 404);
  needDraft(ctx);
  // 보낸 청구의 서류: 실손24 로 받은 서류만, 지급 전에 한해 확인할 수 있다 — 보험사가 그 확인을 기다린다
  const received = !!doc.claimId;
  if (received) {
    const why = receivedConfirmBlock(doc.claimId!);
    if (why || doc.source !== "s24") throw new AppError(why ?? "이미 보낸 청구의 서류는 고칠 수 없어요.", 409);
  }
  if (doc.status !== "review" || doc.readState !== "done" || !doc.parsed) throw new AppError("확인할 것이 없는 서류예요.", 409);
  const current = doc.caseId ? getCase(doc.caseId, subject.id) ?? null : null;
  if (!received && current && (current.stage === "drafted" || current.stage === "claimed")) {
    throw new AppError("청구서에 담긴 진료의 서류는 고칠 수 없어요. 청구서를 지우고 다시 해 주세요.", 409);
  }
  if (!corrections || typeof corrections !== "object") throw new AppError("고칠 값의 모양이 올바르지 않아요.");
  // ── 한 번 누르기 확인 ── 고칠 값을 서버가 정한다(화면이 보낸 이름을 믿지 않는다). 다른 칸을 묻지 않은 채 확정하지 않게 '한 칸뿐'일 때만
  let oneTap: OcrCheck | null = null;
  if (opts?.acceptRegistered || opts?.nameConfirmed) {
    if (opts.acceptRegistered && opts.nameConfirmed) throw new AppError("한 번에 하나만 확인해 주세요.");
    if (Object.keys(corrections ?? {}).length || opts.paidReason) throw new AppError("한 번 누르기 확인에는 고칠 값을 함께 보내지 않아요.");
    if (opts.acceptRegistered) {
      const reg = registeredAskOf(doc);
      if (!reg) throw new AppError("등록된 병원 이름으로 확인할 수 있는 서류가 아니에요.", 409);
      if (!onlyAsk(doc, "hospitalName")) throw new AppError("병원 이름 말고도 확인할 값이 있어요. 아래 칸을 함께 확인해 주세요.", 409);
      corrections = { hospitalName: reg };
      oneTap = { id: "confirm_by", label: "병원 이름 확인", ok: true, detail: `${confirmerText(ctx)} — 서류의 번호로 찾은 등록 이름 ${josa(`'${reg}'`, "이/가")} 맞아요` };
    } else {
      if (!nameOnlyOf(doc)) throw new AppError("환자 이름 하나만 확인하는 서류가 아니에요. 아래 칸에서 확인해 주세요.", 409);
      corrections = { patientName: subject.name };
      oneTap = { id: "confirm_by", label: "본인 서류 확인", ok: true, detail: `${confirmerText(ctx)} — ${subject.name} 님 서류가 맞아요` };
    }
  }
  const { kind, ...fields } = corrections;
  if (kind !== undefined && !KINDS.includes(kind)) throw new AppError("진료 구분이 올바르지 않아요.");
  const paidReason = opts?.paidReason;
  if (paidReason !== undefined && paidReason !== null && !PAID_MISMATCH_REASONS.some((r) => r.id === paidReason)) {
    throw new AppError("금액이 다른 까닭이 올바르지 않아요.");
  }
  // 실손24 로 받은 서류에는 까닭을 고르는 길이 없다 — 받아 두고 아무 효과 없이 같은 글로 되돌리던 것을 분명히 알린다
  if (received && paidReason) {
    throw new AppError("실손24 로 받은 서류에는 금액이 다른 까닭을 고를 수 없어요 — 병원의 진료 기록과 같은 금액이어야 해요. 서류의 숫자를 다시 확인해 주세요.");
  }

  const p: StoredParsed = JSON.parse(JSON.stringify(doc.parsed)) as StoredParsed;
  // 판독한 그대로의 금액을 처음 고치기 전에 남겨 둔다 — 나중에 '사람이 고친 금액인가'를 이것과 견준다
  const ocrMoney: OcrMoney = ocrMoneyOf(p) ?? {
    coveredSelf: numField(p, "coveredSelf"), fullSelf: numField(p, "fullSelf"), noncovered: numField(p, "noncovered"),
  };
  (p as StoredParsed & { ocrMoney?: OcrMoney }).ocrMoney = ocrMoney;
  // 식별 칸도 판독한 그대로의 값을 처음 고치기 전에 남겨 둔다 — '사람이 고친 식별 칸인가'를 이것과 견준다
  const ocrIds: OcrIds = ocrIdsOf(p) ?? Object.fromEntries(ID_KEYS.map((k) => [k, strField(p, k)])) as OcrIds;
  (p as StoredParsed & { ocrIds?: OcrIds }).ocrIds = ocrIds;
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
  // 한 번 누르기 확인의 기록 (다시 확인하면 새 기록으로 바꾼다)
  p.checks = p.checks.filter((c) => c.id !== "confirm_by");
  if (oneTap) p.checks.push(oneTap);
  // 확인하라고 묻지 않은(또렷하게 읽혀 검산까지 맞았던) 금액을 다르게 고쳤다 — 근거 없이 금액이 바뀌지 않게 한 번 더 묻는다
  const asked = askedFields(doc);
  const unasked = MONEY.filter((k) => k in changes && !asked.has(k));
  recheck(p, kind);

  // ── 금액이 찾을 때의 낸 돈과 다른 까닭 ── 확인할 때마다 새로 정한다: 예전에 고른 까닭·담당자 확인 표시는 지우고, 이번에 고른 것만 남긴다
  delete (p as StoredParsed & { paidReason?: PaidReasonRecord }).paidReason;
  delete (p as StoredParsed & { amountHold?: AmountHoldRecord }).amountHold;
  p.checks = p.checks.filter((c) => c.id !== "paid_match");
  let reasonLabel: string | null = null;
  let reasonIssue: string | null = null;
  let hold: AmountHoldRecord | null = null;
  const recvPaid = receiptPaid(p);
  const foundPaid = current?.foundPaid ?? null;
  // 사람이 고친 금액인가: 세 칸 가운데 하나라도 처음 고치기 전에 읽은 값과 다르다 (읽지 못해 사람이 채운 칸도 '고친 것'이다)
  const edited = !(ocrMoney.coveredSelf === numField(p, "coveredSelf") && ocrMoney.fullSelf === numField(p, "fullSelf")
    && ocrMoney.noncovered === numField(p, "noncovered"));
  const ocrPaid = ocrMoney.coveredSelf !== null && ocrMoney.fullSelf !== null && ocrMoney.noncovered !== null
    ? ocrMoney.coveredSelf + ocrMoney.fullSelf + ocrMoney.noncovered : null;
  // 실손24 로 받은 서류의 금액은 병원이 보낸 그대로다 — 진료내역의 낸 돈과 다르면 까닭을 고르는 대신 보험사 담당자가 본다
  if (!received && paidReason && paidReason !== "unsure" && current && isReceiptType(p.docType) && recvPaid !== null && foundPaid !== null && recvPaid !== foundPaid) {
    const label = paidReasonLabel(paidReason);
    const how = foundHow(current);
    if (!reasonFits(paidReason, recvPaid, foundPaid)) {
      reasonIssue = `고르신 까닭('${label}')과 금액이 맞지 않아요. 영수증 금액(${won(recvPaid)})이 ${how}(${won(foundPaid)})보다 `
        + `${recvPaid > foundPaid ? "많아요" : "적어요"}. 금액을 다시 확인하거나 맞는 까닭을 골라 주세요`;
    } else {
      reasonLabel = label;
      // 판독한 그대로의 금액인가: 세 칸 모두 사람이 처음 고치기 전에 읽은 값과 같다
      if (!edited) {
        const record: PaidReasonRecord = { reason: paidReason, receipt: recvPaid, found: foundPaid, by: ctx.me.id, at: today() };
        (p as StoredParsed & { paidReason?: PaidReasonRecord }).paidReason = record;
        p.checks.push({
          id: "paid_match", label: "찾을 때의 금액과 대조", ok: true,
          detail: `영수증 금액 ${won(recvPaid)}이 ${josa(`${how} ${won(foundPaid)}`, "과/와")} 달라요 — ${ctx.me.name} 님이 까닭을 골랐어요: ${label} (서류에서 읽은 금액 그대로)`,
        });
      } else {
        // 사람이 고친 금액이 카드 결제액과 다르다 — 까닭을 골라도 통과시키지 않고 보험사 담당자에게 넘긴다
        hold = { reason: paidReason, receipt: recvPaid, found: foundPaid, ocrReceipt: ocrPaid, by: ctx.me.id, at: today(), kind: "mismatch" };
        (p as StoredParsed & { amountHold?: AmountHoldRecord }).amountHold = hold;
        p.checks.push({
          id: "paid_match", label: "찾을 때의 금액과 대조", ok: false,
          detail: `고친 영수증 금액 ${won(recvPaid)}이 ${josa(`${how} ${won(foundPaid)}`, "과/와")} 달라요 — ${ctx.me.name} 님이 고른 까닭: ${label}. 보험사 담당자가 확인해요(모의)`,
        });
      }
    }
  } else if (!received && edited && isReceiptType(p.docType) && recvPaid !== null) {
    // ── 고친 금액을 견줄 독립된 값이 없다 ── 까닭 고르기와 따로 본다. 전에는 '한 번 더 묻기'만 지나면 그대로 확정돼
    // 자동 지급됐다(현금 건 9,300원 → 93,000원으로 고쳐 83,000원 지급, 비급여를 급여로 옮겨 3,200원 → 53,200원).
    //  no_record: 견줄 결제 기록이 없는 건(/upload 로 만든 건 — 찾을 때의 낸 돈이 없음. 아직 건이 없는 서류도 확정하면 그런 건이 된다)
    //  split_moved: 합계는 찾을 때의 낸 돈과 같고 서류에서 읽은 합계와도 같다 — 원래 맞던 합계 안에서 급여·비급여 나눔만 옮겼다
    // 판독이 틀려 합이 카드 결제액과 달랐던 것을 고쳐 카드 결제액과 같아진 것(정상 수정)은 카드 결제액이 독립된 확인이라 그대로 통과한다
    const kind: AmountHoldKind | null = foundPaid === null ? "no_record"
      : recvPaid === foundPaid && ocrPaid !== null && ocrPaid === recvPaid ? "split_moved" : null;
    if (kind) {
      hold = { reason: null, receipt: recvPaid, found: kind === "no_record" ? null : foundPaid, ocrReceipt: ocrPaid, by: ctx.me.id, at: today(), kind };
      (p as StoredParsed & { amountHold?: AmountHoldRecord }).amountHold = hold;
      p.checks.push({
        id: "paid_match", label: kind === "no_record" ? "고친 금액의 확인" : "급여·비급여 나눔의 확인", ok: false,
        detail: kind === "no_record"
          ? `${ctx.me.name} 님이 고친 영수증 금액 ${josa(won(recvPaid), "을/를")} 견줄 결제 기록(카드 결제·실손24 진료내역)이 없어요. 보험사 담당자가 확인해요(모의)`
          : `${ctx.me.name} 님이 합계(${won(recvPaid)})는 그대로 두고 급여·비급여 나눔을 서류에서 읽은 것과 다르게 고쳤어요. 보험사 담당자가 확인해요(모의)`,
      });
    }
  }

  const assessed = assessDoc({ ...p, lines: [] });
  if (received) return confirmReceived(ctx, doc, p, assessed, changes, unasked);
  const out = tx(() => {
    const others = docsOfUser(subject.id).filter((d) => d.id !== doc.id);
    const j = judge(subject, p.docType, p, assessed, others);
    // ── 사람이 고친 식별 칸 ── 판독한 값과 다르게 고친 병원 이름·사업자등록번호·요양기관기호가 등록 기관의 것과 맞지 않으면
    // 서류를 새 건으로 다시 묶지 않고 원래 건에 둔 채 '확인 필요'로 남긴다. 전에는 확인(ok)으로 정리돼 같은 진료가 새 건으로 하나 더 생겼다
    // (받을 돈이 +268,000원 부풀었다). 고친 값이 남아 있는 동안은 '그대로 맞아요'를 다시 눌러도 풀리지 않는다(판독 원값과 견준다)
    const idEdit = idEditFor(ctx, p, ocrIds, j, current);
    delete (p as StoredParsed & { idEdit?: IdEditRecord }).idEdit;
    p.checks = p.checks.filter((c) => c.id !== "id_edit");
    j.checks = j.checks.filter((c) => c.id !== "id_edit");
    const offIds = idEdit ? idEdit.unverified.filter((k): k is Exclude<IdField, "patientName"> => k !== "patientName") : [];
    const pin = !!current && offIds.length > 0 && j.status !== "rejected";
    if (idEdit) {
      (p as StoredParsed & { idEdit?: IdEditRecord }).idEdit = idEdit;
      j.checks.push({
        id: "id_edit", label: "사람이 고친 병원 정보", ok: offIds.length === 0,
        detail: offIds.length
          ? `${ctx.me.name} 님이 고친 ${josa(offIds.map((k) => FIELD_LABEL[k]).join("·"), "이/가")} ${idEdit.away ? "이 진료의 병원과 달라요" : "등록된 병원과 맞지 않아요"}${current ? " — 원래 진료 건에 그대로 두었어요" : ""}`
          : `${ctx.me.name} 님이 고친 ${josa(idEdit.fields.map((k) => FIELD_LABEL[k]).join("·"), "이/가")} ${current && !current.hospitalId && !j.hospital ? "원래 진료 건의 병원과" : "등록된 병원과"} 맞아요`,
      });
    }
    if (pin) {
      j.status = "review";
      j.issues.unshift(idEditIssue(offIds, idEdit?.away ? current : null));
      for (const k of offIds) if (!j.reviewFields.includes(k)) j.reviewFields.push(k);
    }
    if (unasked.length && j.status !== "rejected") {
      j.status = "review";
      j.issues.unshift(unaskedIssue(unasked, changes));
      for (const k of unasked) if (!j.reviewFields.includes(k)) j.reviewFields.push(k);
    }
    if (reasonIssue && j.status !== "rejected") {
      j.status = "review";
      j.issues.unshift(reasonIssue);
      for (const k of MONEY) if (p.fields[k] && !j.reviewFields.includes(k)) j.reviewFields.push(k);
    }
    // 사람이 고친 뒤에도 이름이 본인과 다르면 본인 서류가 아니다
    if (j.status !== "rejected" && normName(strField(p, "patientName")) && normName(strField(p, "patientName")) !== normName(subject.name)
      && "patientName" in fields) {
      j.status = "rejected";
      j.issues = [`다른 분의 서류예요 (서류의 환자 이름: ${strField(p, "patientName")}). ${subject.name} 님의 서류만 올릴 수 있어요`];
      j.reviewFields = [];
    }
    // 담당자 확인으로 넘기는 영수증: 다른 검사는 모두 통과했을 때만 — '확인 필요'에 두되 사유는 이것 하나다(isHeld)
    // (견줄 결제 기록이 없는 서류는 아직 건이 없을 수도 있다 — 확정하면 그때 건이 생긴다)
    if (hold && j.status === "ok" && (current || hold.kind === "no_record")) {
      j.status = "review";
      j.issues = [amountHoldText(current, hold)];
      j.reviewFields = MONEY.filter((k) => !!p.fields[k]);
    }
    const placed = settle(subject, doc.id, p.docType, p, j, current, doc.caseId, pin);
    updateDoc(doc.id, { confirmedBy: ctx.me.id });
    const holdNote = hold && getDoc(doc.id, subject.id)?.status === "review" ? " hold=staff" : "";
    audit(ctx.me.id, subject.id, "doc.confirm", `${doc.id} ${p.docType} → ${j.status} ${JSON.stringify(changes).slice(0, 400)}${paidReason ? ` paidReason=${paidReason}${reasonLabel ? holdNote : "(쓰지 않음)"}` : hold && holdNote ? `${holdNote}(${hold.kind})` : ""}`
      + (idEdit ? ` idEdit=${idEdit.fields.join(",")}${offIds.length ? ` off=${offIds.join(",")}${pin ? " pinned" : ""}` : ""}` : "")
      + (opts?.acceptRegistered ? " oneTap=registered" : opts?.nameConfirmed ? " oneTap=name" : ""));
    // 가족이 고쳤으면 본인에게 알린다 (무엇을 바꿨는지와 함께)
    if (ctx.me.id !== subject.id) {
      const keys = Object.keys(changes).map((k) => (k === "kind" ? "진료 구분" : FIELD_LABEL[k as FieldKey] ?? k));
      notify(
        subject.id, "doc", `${ctx.me.name} 님이 서류의 읽은 값을 확인했어요`,
        `${docName(doc)}${keys.length ? `에서 ${josa(keys.join(", "), "을/를")} 고쳤어요` : "에서 읽은 값이 맞다고 확인했어요"}.`
          + (reasonLabel ? ` 영수증 금액이 ${foundHow(current!)}과 다른 까닭으로 '${reasonLabel}'를 골랐어요.` : "")
          + (holdNote && hold ? ` ${holdWhy(current, hold)} — 보험사 담당자가 확인해요(모의).` : "")
          + " 서류 화면에서 볼 수 있어요.",
        placed.caseId ? `/gaps/${placed.caseId}` : "/gaps",
      );
    }
    return placed;
  });
  return resultOf(ctx, doc.id, out);
}

// ── 사람이 고친 식별 칸 ──

/** 처음 고치기 전에 판독한 식별 칸 (parsed.ocrIds) */
type OcrIds = Record<IdField, string | null>;
const ID_KEYS: readonly IdField[] = ["hospitalName", "bizNo", "hospitalCode", "patientName"];
const ocrIdsOf = (p: StoredParsed | null): OcrIds | null => ((p as (StoredParsed & { ocrIds?: OcrIds }) | null)?.ocrIds ?? null);
const digitsOnly = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
/** 두 값이 같은 식별 값인가 (번호는 숫자만, 이름은 공백을 빼고 견준다) */
const sameId = (k: IdField, a: string | null, b: string | null) =>
  k === "bizNo" || k === "hospitalCode" ? digitsOnly(a) === digitsOnly(b) : normName(a) === normName(b);

/**
 * 판독한 값과 달라진 식별 칸과, 그 가운데 맞춰 볼 근거가 없는 칸 (없으면 null).
 * 병원 칸은 서류로 정해진 등록 기관(judge 의 j.hospital)의 이름·사업자등록번호·요양기관기호와 같아야 맞는 것이다. 등록 기관이 정해지지 않았으면
 * 원래 건이 등록되지 않은 기관일 때 그 건의 병원 이름과 같은 이름만 맞는 것으로 본다(같은 기관의 서류를 잘못 읽은 것을 고침).
 * 환자 이름은 가족이 고쳤으면 맞춰 볼 근거가 없는 것으로 본다(본인 서류인지 — AI anomaly 의 id_edited)
 */
function idEditFor(ctx: Ctx, p: StoredParsed, ocrIds: OcrIds, j: Judged, current: CaseRow | null): IdEditRecord | null {
  const fields = ID_KEYS.filter((k) => !sameId(k, strField(p, k), ocrIds[k] ?? null));
  if (!fields.length) return null;
  const h = j.hospital;
  // 고친 병원 칸이 등록된 기관(h)으로 풀리는데, 판독한 값 그대로는 그 기관이 아니다 — 사람이 서류를 다른 기관의 것으로 옮겼다
  const hospFields = fields.filter((k) => k !== "patientName");
  const ocrH = ocrHospitalOf(ocrIds);
  const moved = !!h && hospFields.length > 0 && ocrH?.id !== h.id;
  // 그 서류가 붙어 있던 건이 다른 등록 기관의 건이면 새 건으로 다시 묶지 않는다(원래 건에 '확인 필요'로 둔다). 판독한 번호가 그 기관이면 지금처럼 옮긴다
  const away = moved && !!current?.hospitalId && current.hospitalId !== h!.id;
  const unverified = fields.filter((k) => {
    const v = strField(p, k);
    if (k === "patientName") return ctx.me.id !== ctx.subject.id;
    if (away) return true;
    if (h) return k === "hospitalName" ? normName(v) !== normName(h.name) : k === "bizNo" ? digitsOnly(v) !== digitsOnly(h.bizNo) : v !== h.id;
    return !(k === "hospitalName" && !!current && !current.hospitalId && normName(v) === normName(current.hospitalName));
  });
  return { by: ctx.me.id, fields, unverified, at: today(), ...(moved ? { moved: true } : {}), ...(away ? { away: true } : {}) };
}

/** 판독한 그대로의 식별 칸(처음 고치기 전)이 가리키는 등록 기관: 사업자등록번호 → 요양기관기호 → 상호(그대로 같은 것만). 없으면 null */
function ocrHospitalOf(ids: OcrIds) {
  const biz = digitsOnly(ids.bizNo);
  if (biz) {
    const h = listHospitals().find((x) => digitsOnly(x.bizNo) === biz);
    if (h) return h;
  }
  if (ids.hospitalCode) {
    const h = getHospital(ids.hospitalCode);
    if (h) return h;
  }
  return ids.hospitalName ? findHospitalByName(normName(ids.hospitalName)) ?? null : null;
}

const idEditIssue = (off: readonly FieldKey[], away: CaseRow | null = null) =>
  `고치신 ${josa(off.map((k) => FIELD_LABEL[k]).join("·"), "이/가")} ${away ? `이 진료의 병원(${away.hospitalName})과 달라요` : "등록된 병원과 맞지 않아요"}. `
  + "이 진료의 서류라면 서류에 적힌 그대로 고쳐 주세요. 다른 병원의 서류라면 이 서류를 지우고, 진료를 고르지 않고 다시 올려 주세요";

const unaskedIssue = (unasked: readonly FieldKey[], changes: Record<string, [unknown, unknown]>) => {
  const what = unasked.map((k) => `${MONEY_LABEL[k]} ${won(Number(changes[k][0] ?? 0))} → ${won(Number(changes[k][1] ?? 0))}`).join(", ");
  return `확인할 곳이 아니던 금액을 읽은 값과 다르게 고쳤어요 (${what}). 서류의 금액이 맞는지 한 번 더 확인해 주세요`;
};

/**
 * 보낸 청구의 실손24 서류를 사람이 확인한 뒤. 병원이 보낸 서류라 본인 대조·병원 찾기·중복 검사는 다시 하지 않는다
 * (실손24 가 병원 기록으로 본인임을 확인하고 보냈다 — readReceived 와 같다). 판독 검사(assessDoc)와 '묻지 않은 금액' 검사만 다시 한다.
 * 그 뒤 그 청구의 서류 검토 결과를 다시 만들어 붙인다 — 모두 확정되면 보험사는 다시 저절로 지급한다.
 */
function confirmReceived(
  ctx: Ctx, doc: DocRow, p: StoredParsed, assessed: ReturnType<typeof assessDoc>, changes: Record<string, [unknown, unknown]>, unasked: readonly FieldKey[],
): UploadResult {
  const subject = ctx.subject;
  let status: "ok" | "review" = assessed.status === "ok" ? "ok" : "review";
  const issues = [...assessed.issues];
  const reviewFields: FieldKey[] = [...assessed.reviewFields];
  if (p.docType !== doc.docType) {
    status = "review";
    issues.unshift(`병원이 보낸 서류는 ${doc.docType === "unknown" ? "알 수 없는 서류" : DOC_LABEL[doc.docType]}인데, 읽은 모양은 다르게 보여요`);
  }
  if (unasked.length) {
    status = "review";
    issues.unshift(unaskedIssue(unasked, changes));
    for (const k of unasked) if (!reviewFields.includes(k)) reviewFields.push(k);
  }
  const name = normName(strField(p, "patientName"));
  p.checks = [...p.checks.filter((c) => c.id !== "identity"), {
    id: "identity", label: "본인 대조", ok: true,
    detail: name && name === normName(subject.name) ? `환자 이름이 ${subject.name} 님과 같아요`
      : `실손24 가 본인 확인을 거쳐 보낸 서류예요 (읽은 이름: ${strField(p, "patientName") ?? "읽지 못함"})`,
  }];
  const start = isDate(strField(p, "periodStart")) ? strField(p, "periodStart") : null;
  const end = isDate(strField(p, "periodEnd")) ? strField(p, "periodEnd") : null;
  tx(() => {
    updateDoc(doc.id, {
      status, issues, reviewFields, parsed: p, confirmedBy: ctx.me.id,
      receiptNo: strField(p, "receiptNo"), rxNo: strField(p, "rxNo"), chartNo: strField(p, "chartNo"), periodStart: start, periodEnd: end ?? start,
    });
    audit(ctx.me.id, subject.id, "doc.confirm", `${doc.id} ${p.docType} → ${status} received claim=${doc.claimId} ${JSON.stringify(changes).slice(0, 400)}`);
  });
  // 검토 결과를 다시 붙인다 (지급 전이라 붙일 수 있다). 결과가 바뀌면 본인·가족에게 알림이 간다
  reviewReceivedAgain(doc.claimId!);
  if (ctx.me.id !== subject.id) {
    const keys = Object.keys(changes).map((k) => (k === "kind" ? "진료 구분" : FIELD_LABEL[k as FieldKey] ?? k));
    notify(
      subject.id, "doc", `${ctx.me.name} 님이 받은 서류의 읽은 값을 확인했어요`,
      `${docName(doc)}${keys.length ? `에서 ${josa(keys.join(", "), "을/를")} 고쳤어요` : "에서 읽은 값이 맞다고 확인했어요"}. '청구 내역'에서 볼 수 있어요.`,
      "/claims",
    );
  }
  const done = getDoc(doc.id, subject.id)!;
  const message = done.status === "ok"
    ? "확인했어요. 보험사에 서류 검토 결과를 다시 보냈어요 — 서류가 모두 확정되면 심사가 이어져요."
    : `확인했지만 아직 확인할 곳이 있어요. ${done.issues[0] ?? ""}`.trim() + ".";
  return { doc: toDetail(done), case: doc.caseId ? caseView(ctx, doc.caseId) : null, createdCase: false, message: fixJosa(message), registeredName: null };
}

/** 확인 화면이 묻는 항목 — '확인 필요' 항목, 금액 검산이 틀렸으면 금액 전부, 읽지 못했거나 흐린 항목 (화면 DocCard 와 같은 규칙) */
const MONEY_CHECK_IDS = ["sum_total", "sum_patient", "rows_sum", "row_split", "columns", "totals_row"];
function askedFields(doc: DocRow): Set<FieldKey> {
  const p = doc.parsed!;
  const set = new Set<FieldKey>(doc.reviewFields);
  if (p.checks.some((c) => !c.ok && MONEY_CHECK_IDS.includes(c.id))) for (const k of MONEY) if (p.fields[k]) set.add(k);
  for (const [k, f] of Object.entries(p.fields) as [FieldKey, OcrField<string | number> | undefined][]) {
    if (f && (f.value === null || f.confidence < SURE)) set.add(k);
  }
  return set;
}

/** 알림 등에 쓰는 서류 이름: '수성튼튼정형외과의원 2024-01-12 진료의 진료비 계산서·영수증' (조사는 josa 로 붙인다) */
const docName = (d: DocRow) => {
  const label = d.docType === "unknown" ? "알 수 없는 서류" : DOC_LABEL[d.docType];
  // 알림 글에 쓰인다 — 등록 기관으로 정해지지 않은 서류의 이름(사진에서 읽거나 사람이 고친 글)은 옮기지 않는다
  const where = [d.hospitalName ? noticeName({ hospitalId: d.hospitalId, hospitalName: d.hospitalName }) : null, d.periodStart].filter(Boolean).join(" ");
  return where ? `${where} 진료의 ${label}` : label;
};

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
  const helper = ctx.me.id !== subject.id;
  let gone = false;
  tx(() => {
    // 누가 지웠는지 남긴다 — 가족이 지운 서류를 본인이 직접 지운 것처럼 보이지 않게
    updateDoc(doc.id, {
      status: "rejected", issues: [helper ? `${ctx.me.name} 님이 지운 서류예요` : "본인이 지운 서류예요"], reviewFields: [],
      // 아직 읽는 중인 올린 사진을 지우면 읽기도 그만둔다 — 리스를 놓아 판독이 끝나도 결과를 쓰지 않게
      ...(doc.readState === "pending" ? { readState: "done" as const, leaseOwner: null, leaseUntil: null } : {}),
    });
    // '지웠어요'가 사실이 되게 이미지와 판독 결과를 지운다 — 지문과 사유만 남는다 (지운 서류의 이미지가 그대로 내려받아졌다)
    dropDocImage(doc.id, subject.id);
    if (c) {
      dropEmptyUploadCases(subject, new Set([c.id]));
      gone = !getCase(c.id, subject.id);
      if (!gone) applyDocs(c, docsOfUser(subject.id));
    }
    refreshStages(subject);
    // 지운 서류로 생긴 신호(같은 진료 두 번 등)는 풀린다
    refreshAnomalies(subject);
    audit(ctx.me.id, subject.id, "doc.remove", `${doc.id} ${doc.docType}${gone ? ` case=${c!.id} removed` : ""}`);
    if (helper) {
      notify(
        subject.id, "doc", `${ctx.me.name} 님이 서류를 지웠어요`,
        `${josa(docName(doc), "을/를")} 지웠어요. 필요하면 다시 올릴 수 있어요.`,
        c && !gone ? `/gaps/${c.id}` : "/gaps",
      );
    }
  });
  return { ok: true, case: c && !gone ? caseView(ctx, c.id) : null };
}

/** 서류 한 장의 자세한 판독 결과 (확인 화면용). 지금 보고 있는 사람의 서류가 아니면 404 */
export function docDetail(ctx: Ctx, docId: string): DocDetail {
  const doc = getDoc(String(docId ?? ""), ctx.subject.id);
  if (!doc) throw new AppError("그 서류를 찾지 못했어요.", 404);
  return toDetail(doc);
}

/**
 * 아직 어느 진료 건에도 붙지 못한 '확인 필요' 서류 — 병원 이름·진료일이 확인 대상이라 건을 만들지도 찾지도 못한 서류다
 * (등록된 병원·약국 목록에서 찾지 못한 이름, 영수증보다 먼저 올린 통원확인서 등). 사람이 확인(confirmDoc)하면 건에 붙거나 새 건이 생긴다.
 * ('목록에 없는 진료 올리기' 화면이 '아래 서류에서 확정을 눌러 주세요'라고 하는데 그 서류를 내주는 함수가 없었다.)
 * 읽기 전용. 지금 보고 있는 사람(ctx.subject)의 서류만, 최근에 올린 것부터. 거절됐거나 지운 서류·읽는 중인 서류·실손24 로 받은 서류는 넣지 않는다
 */
export function looseDocs(ctx: Ctx): DocDetail[] {
  return docsOfUser(ctx.subject.id)
    .filter((d) => !d.caseId && !d.claimId && d.status === "review" && d.readState === "done")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .map(toDetail);
}

/**
 * 서류의 원본 이미지. 지금 보고 있는 사람의 서류가 아니면 404.
 * 지운·거부·중복 서류와 아직 읽는 중인 서류는 이미지를 보관하지 않아 404 (전에는 지운 서류의 이미지가 그대로 내려받아졌다)
 */
export function docImage(ctx: Ctx, docId: string): { image: Buffer; mime: string } {
  const id = imageDocId(ctx, docId);
  return getDocImage(id, ctx.subject.id) ?? missingImage();
}

/** docImage 의 비동기판 — S3 보관(BLOB_STORE=s3)에서 읽는 동안 주 스레드를 멈추지 않는다. 이미지 API 가 쓴다. 권한·404 규칙은 같다 */
export async function docImageAsync(ctx: Ctx, docId: string): Promise<{ image: Buffer; mime: string }> {
  const id = imageDocId(ctx, docId);
  return (await getDocImageAsync(id, ctx.subject.id)) ?? missingImage();
}

function imageDocId(ctx: Ctx, docId: string): string {
  const id = String(docId ?? "");
  const doc = getDoc(id, ctx.subject.id);
  if (!doc) throw new AppError("그 서류를 찾지 못했어요.", 404);
  if (doc.status === "rejected" || !hasDocImage(id, ctx.subject.id)) {
    throw new AppError(
      doc.readState === "pending" ? "아직 읽는 중이라 사진을 보여 드릴 수 없어요."
        // S3 에 사진을 쓰지 못해 받지 않은 서류 — 사용자가 지운 것이 아니다 (검증 VDB-2)
        : doc.issues[0] === STORE_FAILED_TEXT ? `${STORE_FAILED_TEXT}.`
        : "지웠거나 쓸 수 없는 서류라 사진을 보관하지 않았어요.",
      404,
    );
  }
  return id;
}

/** 열에는 가리킴이 있는데 S3 에 객체가 없다(밖에서 지워짐) — 서버 오류가 아니라 '사진 없음' */
function missingImage(): never {
  throw new AppError("보관한 사진을 찾지 못했어요.", 404);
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
  if (!model) throw new AppError(`이 진료에서는 ${josa(DOC_LABEL[docType] ?? "그 서류", "을/를")} 뗄 수 없어요.`);
  return { png: renderDoc(model), visit };
}

function ownCase(ctx: Ctx, caseId: string): CaseRow {
  const c = getCase(String(caseId ?? ""), ctx.subject.id);
  if (!c) throw new AppError("그 진료 건을 찾지 못했어요.", 404);
  return c;
}

/**
 * [시연 편의] 이 건의 병원 기록에서 뗄 수 있는 서류 종류 — 화면이 '병원 앱에서 받기'·'사진 찍기' 단추를 서류마다 보여 줄 때 쓴다.
 * 병원 기록에서 진료를 찾지 못하면 빈 배열. 남의 건이면 404
 */
export function demoDocTypes(ctx: Ctx, caseId: string): DocType[] {
  const c = ownCase(ctx, caseId);
  const visit = visitOfCase(ctx.subject, c);
  return visit ? docTypesOf(visit.id) : [];
}

/**
 * 시연 단추의 선택 인자. ticket: 화면이 만든 판독 대기표 — uploadDoc 의 ticket 과 같다.
 * 주면 판독을 기다리는 동안 uploadProgress(ctx, ticket) 로 '차례를 기다려요 (앞에 N장)'를 물을 수 있다
 */
export interface DemoOptions {
  ticket?: string;
}
const ticketOf = (opts: DemoOptions | undefined): Pick<UploadOptions, "ticket"> =>
  (typeof opts?.ticket === "string" && opts.ticket ? { ticket: opts.ticket } : {});

const asLevel = (level: unknown): 0 | 1 | 2 | 3 => (level === 0 || level === 1 || level === 2 || level === 3 ? level : 1);

/**
 * [시연 편의] 병원 자체 앱(hasApp)에서 서류 이미지를 받아 올린다 — 깨끗한 이미지가 온다.
 * 앱이 없는 병원이면 400 (그때는 demoPhoto 로 종이 사진을 흉내 낸다).
 */
export async function fetchFromHospitalApp(ctx: Ctx, caseId: string, docType: DocType, opts: DemoOptions = {}): Promise<UploadResult> {
  needDraft(ctx);
  const c = ownCase(ctx, caseId);
  const hospital = c.hospitalId ? getHospital(c.hospitalId) : undefined;
  if (!hospital) throw new AppError("등록된 병원이 아니라 앱에서 서류를 받을 수 없어요.");
  if (!hospital.hasApp) throw new AppError("이 병원은 앱에서 서류를 받을 수 없어요. 창구에서 종이로 받아 사진을 찍어 올려 주세요.");
  const { png } = demoImage(ctx.subject, c, docType);
  return uploadDoc(ctx, png, "app", { caseId: c.id, ...ticketOf(opts) });
}

/**
 * [시연 편의] 창구에서 받은 종이 서류를 휴대전화로 찍은 사진을 흉내 내어 올린다.
 * level: 0 깨끗함 … 3 어두운 곳에서 급히 찍음 (docs.simulatePhoto). 같은 건·서류·단계는 늘 같은 사진이 된다.
 */
export async function demoPhoto(ctx: Ctx, caseId: string, docType: DocType, level: 0 | 1 | 2 | 3 = 1, opts: DemoOptions = {}): Promise<UploadResult> {
  needDraft(ctx);
  const c = ownCase(ctx, caseId);
  const { png, visit } = demoImage(ctx.subject, c, docType);
  const photo = await simulatePhoto(png, asLevel(level), hashSeed(`${visit.id}:${docType}`));
  return uploadDoc(ctx, photo, "photo", { caseId: c.id, ...ticketOf(opts) });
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
export async function demoPhotoOfVisit(ctx: Ctx, visitId: string, docType: DocType, level: 0 | 1 | 2 | 3 = 1, opts: DemoOptions = {}): Promise<UploadResult> {
  needDraft(ctx);
  const visit = visitsOfPatient(ctx.subject).find((v) => v.id === String(visitId ?? ""));
  if (!visit) throw new AppError("병원 기록에서 그 진료를 찾지 못했어요.", 404);
  const model = buildDoc(visit.id, docType);
  if (!model) throw new AppError(`이 진료에서는 ${josa(DOC_LABEL[docType] ?? "그 서류", "을/를")} 뗄 수 없어요.`);
  const photo = await simulatePhoto(renderDoc(model), asLevel(level), hashSeed(`${visit.id}:${docType}`));
  return uploadDoc(ctx, photo, "photo", ticketOf(opts));
}
