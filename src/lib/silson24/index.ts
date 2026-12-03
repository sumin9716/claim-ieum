/**
 * 실손24 중계(가상)의 공개 함수.
 *
 * 실제 제도의 원칙을 코드로 강제한다:
 *  - 연계된 요양기관만, 가입자가 요청한 진료 건의 서류만 보험사로 전송한다.
 *  - 중계기관은 서류 내용을 열람·보관하지 않는다(전송 이력에는 암호문의 지문·크기 같은 메타데이터만).
 *  - 진료내역 조회는 병원 시스템에 실시간으로 묻는 것이라 병원이 응답하지 않으면 볼 수 없다.
 *  - 가족(제3자)은 조회와 청구서 작성까지만 돕고, 최종 전송은 언제나 본인이 한다(나의부모/제3자 청구).
 *
 * 가상 설정: 실제 실손24 와 연동하지 않는다. 전자서류의 실제 포맷은 공개 자료가 없어 이미지(PNG)로 가정했다.
 */
import { AppError } from "../core";
import { addYears } from "../dates";
import { all, demoNow, get, run, today, tx } from "../db";
import { renderDocAsync } from "../docs";
import { buildDoc, docTypesOf, getHospital, getVisit, listHospitals, visitsOfPatient } from "../hospital";
import { DOC_LABEL, TRANSMITTABLE, patientTotal } from "../types";
import type { DocType, Hospital, HospitalType, S24Block, User, Visit, VisitRef } from "../types";
import { open, seal, sha256Hex, type EnvelopeLabel } from "./envelope";

/** 전산 청구 시행일: 병상 30개 이상 병원·보건소 / 의원·약국 */
export const LAUNCH_HOSPITAL = "2024-10-25";
export const LAUNCH_CLINIC = "2025-10-25";
/** 진료내역은 최근 3년까지 조회된다 (실손24 공식 안내. 청구권 소멸시효 3년과 같다) */
export const LOOKBACK_YEARS = 3;
/** 한 번에 보낼 수 있는 진료 건수 — 잘못된 요청을 막는 모의 한도 */
export const MAX_VISITS_PER_TRANSMISSION = 40;
/** 청구이음은 네이버·토스·우체국보험 앱처럼 실손24 에 붙은 '연계 채널'로 본다 (가상 설정) */
export const DEFAULT_CHANNEL = "청구이음";
export const DEFAULT_INSURER = "우체국보험(모의)";

/** 그 종별의 전산 청구 시행일 */
export function launchDateOf(type: HospitalType): string {
  return type === "clinic" || type === "pharmacy" ? LAUNCH_CLINIC : LAUNCH_HOSPITAL;
}

/**
 * 이 병원의 이 진료일 건을 실손24 로 보낼 수 없는 사유. 보낼 수 있으면 null (순수 함수).
 * 입원은 입원일을 넣는다 — 진료기간 전체가 시행일·연계일 이후여야 전산 청구가 된다고 본다(모의 규칙).
 * 연계일 전 진료분이 실제로 조회되는지는 공개 자료로 확인하지 못해 '안 된다'로 정했다(모의 규칙).
 */
export function blockReason(h: Hospital, visitDate: string): S24Block | null {
  if (h.linkStatus === "in_progress") return "LINK_IN_PROGRESS";
  if (h.linkStatus !== "linked") return "NOT_LINKED";
  if (visitDate < launchDateOf(h.type)) return "BEFORE_LAUNCH";
  // 연계 완료인데 연계일을 모르면 보낼 수 있다고 보지 않는다
  if (!h.linkedSince || visitDate < h.linkedSince) return "BEFORE_LINK";
  if (!h.online) return "HOSPITAL_OFFLINE";
  return null;
}

/** 전송 실패 사유. S24Block 에 더해 요청 자체가 잘못된 경우와 병원이 서류를 내지 못한 경우 */
export type TransmitFailure = S24Block | "NOT_PATIENT_VISIT" | "OUT_OF_RANGE" | "ISSUE_FAILED";

/** 사유를 화면에 보여 줄 말 */
export const FAILURE_LABELS: Record<TransmitFailure, string> = {
  NOT_LINKED: "실손24에 연계되지 않은 기관이에요",
  LINK_IN_PROGRESS: "실손24 연계 절차를 밟고 있는 기관이에요",
  BEFORE_LAUNCH: "실손24 전산 청구가 시작되기 전의 진료예요",
  BEFORE_LINK: "이 기관이 실손24에 연계되기 전의 진료예요",
  HOSPITAL_OFFLINE: "병원 전산이 지금 응답하지 않아요 (운영시간 외·점검 중)",
  NOT_PATIENT_VISIT: "본인의 진료 기록이 아니에요",
  OUT_OF_RANGE: "3년이 지난 진료예요",
  ISSUE_FAILED: "병원 전산에서 서류를 발급하지 못했어요",
};

const S24_BLOCKS: readonly string[] = ["NOT_LINKED", "LINK_IN_PROGRESS", "BEFORE_LAUNCH", "BEFORE_LINK", "HOSPITAL_OFFLINE"];
const asBlock = (code: string | null): S24Block | null => (code && S24_BLOCKS.includes(code) ? (code as S24Block) : null);

/** 이 진료에서 전자 전송되는 서류 (영수증·세부산정내역·처방전). 확인서류·카드 전표는 전송 대상이 아니다 */
export function transmittableDocs(visitId: string): DocType[] {
  return docTypesOf(visitId).filter((t) => TRANSMITTABLE.includes(t));
}

/** 중계 화면에서 이름을 가려 보여 줄 때 쓴다: 김영자 → 김*자 */
export function maskName(name: string): string {
  const chars = [...name];
  if (chars.length <= 1) return name;
  if (chars.length === 2) return `${chars[0]}*`;
  return chars[0] + "*".repeat(chars.length - 2) + chars[chars.length - 1];
}

const isOwn = (v: Visit, p: Pick<User, "name" | "birth">) => v.patientName === p.name && v.patientBirth === p.birth;

// ───────────────────────── 진료내역 조회 ─────────────────────────

export interface InquiryGroup {
  hospitalId: string;
  hospitalName: string;
  /** ok: 조회됨 / 그 밖: 조회하지 못한 사유 */
  status: "ok" | S24Block;
  /** 전산 청구가 가능한 진료만 (최근 3년) */
  visits: VisitRef[];
}

/**
 * 연계 기관들에 가입자의 진료내역을 묻는다. 금액은 환자부담 총액만 돌아온다(급여·비급여 구분은 서류를 받아야 안다).
 *
 * 실제로는 가입자가 다녀온 병원을 골라 묻는다. 대역에서는 그 사람의 기록이 있는 연계 기관을 '고른 병원'으로 본다.
 *  - 병원이 응답하지 않으면 그 병원은 HOSPITAL_OFFLINE 과 빈 목록으로 나온다(무엇이 있는지 알 수 없다).
 *  - 응답했지만 전산 청구할 수 있는 진료가 없는 병원, 기록이 없는 병원은 결과에서 뺀다.
 * 본인이 아니어도 조회는 된다 — 가족이 작성을 도울 때 쓰며, 허락을 받았는지는 호출자(청구이음)가 확인한다.
 */
export function inquire(patient: User, requester: User): InquiryGroup[] {
  const since = addYears(today(), -LOOKBACK_YEARS);
  // 병원 창구 본인확인(이름 + 생년월일)의 대역. 병원마다 따로 물은 것으로 치고 병원별로 나눈다
  const records = new Map<string, Visit[]>();
  for (const v of visitsOfPatient(patient)) records.set(v.hospitalId, [...(records.get(v.hospitalId) ?? []), v]);

  const groups: InquiryGroup[] = [];
  for (const h of listHospitals()) {
    if (h.linkStatus !== "linked") continue;
    const mine = records.get(h.id);
    if (!mine) continue;
    if (!h.online) {
      groups.push({ hospitalId: h.id, hospitalName: h.name, status: "HOSPITAL_OFFLINE", visits: [] });
      continue;
    }
    const visits = mine
      .filter((v) => v.endDate >= since && blockReason(h, v.date) === null)
      .map((v): VisitRef => ({
        visitId: v.id, hospitalId: h.id, hospitalName: h.name, hospitalType: h.type, receiptNo: v.receiptNo,
        date: v.date, endDate: v.endDate, kind: v.kind, dept: v.dept,
        patientTotal: patientTotal(v), docTypes: transmittableDocs(v.id),
      }));
    if (visits.length) groups.push({ hospitalId: h.id, hospitalName: h.name, status: "ok", visits });
  }

  run(
    "INSERT INTO s24_inquiries (at,requesterId,requesterName,patientId,patientName,hospitals,offline,visits) VALUES (?,?,?,?,?,?,?,?)",
    // 화면에 보이는 시각이라 시연 시계로 적는다 (날짜가 today() 와 같다)
    demoNow().toISOString(), requester.id, requester.name, patient.id, patient.name,
    groups.filter((g) => g.status === "ok").length, groups.filter((g) => g.status !== "ok").length,
    groups.reduce((n, g) => n + g.visits.length, 0),
  );
  return groups;
}

export interface InquiryLog {
  id: number;
  at: string;
  requesterId: string;
  requesterName: string;
  patientId: string;
  patientName: string;
  /** 응답한 병원 수 · 응답하지 않은 병원 수 · 조회된 진료 건수 */
  hospitals: number;
  offline: number;
  visits: number;
}
/** 조회 이력 (누가 누구 것을 언제), 최근 것부터 */
export function listInquiries(limit = 50): InquiryLog[] {
  return all<InquiryLog>("SELECT * FROM s24_inquiries ORDER BY id DESC LIMIT ?", clampLimit(limit));
}

// ───────────────────────── 서류 전송 ─────────────────────────

export interface ReceivedDoc {
  visitId: string;
  docType: DocType;
  /** 전송 봉투(암호문)의 지문. 실손24 전송 이력에 남은 값과 같아서 두 시스템의 기록을 맞춰 볼 수 있다 */
  sha256: string;
  /** 보험사가 봉투를 열어 얻은 서류 이미지 (PNG) */
  image: Buffer;
  /** 연 이미지 자체의 지문 (계약에 덧붙인 선택 항목) */
  imageSha256?: string;
}
export interface Transmission {
  /** 전송번호 (S24-YYYYMMDD-일련번호) */
  id: string;
  at: string;
  patientName: string;
  /** 전송한 사람 — 언제나 본인이다. 가족이 작성해 둔 청구서였다면 draftedByName 에 그 이름이 있다 */
  requesterName: string;
  channel: string;
  insurer: string;
  status: "sent" | "failed";
  /** 실패 사유가 전산 청구 불가(S24Block)일 때. 그 밖의 실패는 failureCode 를 본다 */
  failure: S24Block | null;
  items: { visitId: string; hospitalId: string; hospitalName: string; docTypes: DocType[]; bytes: number }[];
  // ── 아래는 계약에 덧붙인 선택 항목 ──
  patientId?: string;
  /** 대리 작성 후 본인 전송이면 작성한 사람 이름 */
  draftedByName?: string | null;
  failureCode?: TransmitFailure | null;
  /** 사람이 읽는 실패 사유 한 줄 */
  failureDetail?: string | null;
  /** 보내지 못한 진료와 사유 (실패했을 때만 채워진다) */
  blocked?: { visitId: string; reason: TransmitFailure }[];
  /** 요청한 진료 건수 */
  requested?: number;
}

export interface TransmitOptions {
  /** 청구서를 작성한 사람. 본인이 아니면 '대리 작성 후 본인 전송'으로 기록한다 */
  draftedBy?: Pick<User, "id" | "name"> | null;
  channel?: string;
  insurer?: string;
}

interface Target { visit: Visit; hospital: Hospital; docTypes: DocType[] }
interface DocMeta { visitId: string; hospitalId: string; hospitalName: string; docType: DocType; sha256: string; bytes: number }

/** 다음 차례까지 이벤트 루프를 한 번 내준다 — 서류 사이에 다른 요청이 끼어들 수 있게 */
const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * 요청한 진료 건의 전송 가능 서류를 병원에서 받아 보험사(호출자)에게 넘긴다.
 * 하나라도 보낼 수 없으면 아무것도 보내지 않고 status "failed" 와 사유를 돌려준다(이 시도도 이력에 남는다).
 * 본인이 아닌 사람이 전송하려 하면 AppError(403) 로 거부한다(돌려준 Promise 가 거부된다).
 *
 * 비동기 함수다: 서류를 한 장씩 작업 스레드에서 그리고(docs.renderDocAsync) 장 사이에 이벤트 루프를 내준다.
 * 예전에는 동기로 그려서 40건(최대 100장 남짓)을 보내는 동안 서버 전체가 수십 초 멈췄다 (v3 검토 flow-8).
 * 그래서 같은 청구를 두 번 보내는 것을 막는 일은 부르는 쪽이 따로 해야 한다(동기성에 기댈 수 없다).
 */
export async function transmit(
  patient: User, requester: User, visitIds: string[], opts: TransmitOptions = {},
): Promise<{ transmission: Transmission; docs: ReceivedDoc[] }> {
  // 나의부모/제3자 청구: 타인은 청구서를 작성해 줄 수 있을 뿐, 전송은 본인이 직접 해야 완료된다
  if (requester.id !== patient.id) throw new AppError("본인만 전송할 수 있어요", 403);
  if (!Array.isArray(visitIds)) throw new AppError("보낼 진료를 골라 주세요.");
  const ids = [...new Set(visitIds.map((x) => String(x ?? "").trim()).filter(Boolean))];
  if (ids.length === 0) throw new AppError("보낼 진료를 골라 주세요.");
  if (ids.length > MAX_VISITS_PER_TRANSMISSION) {
    throw new AppError(`한 번에 ${MAX_VISITS_PER_TRANSMISSION}건까지 보낼 수 있어요. 나누어 보내 주세요.`);
  }

  const head = {
    patient,
    requesterName: requester.name,
    draftedByName: opts.draftedBy && opts.draftedBy.id !== patient.id ? opts.draftedBy.name : null,
    channel: opts.channel?.trim() || DEFAULT_CHANNEL,
    insurer: opts.insurer?.trim() || DEFAULT_INSURER,
    requested: ids.length,
  };

  // ① 중계: 요청한 건이 모두 본인의 기록이고 전산 청구가 되는지 확인한다
  const since = addYears(today(), -LOOKBACK_YEARS);
  const targets: Target[] = [];
  const blocked: { visitId: string; reason: TransmitFailure; where: string | null }[] = [];
  for (const id of ids) {
    const visit = getVisit(id);
    const hospital = visit && getHospital(visit.hospitalId);
    // 없는 기록과 남의 기록을 구별해 답하지 않는다 — 남의 진료가 있는지조차 알려 주지 않으려고
    if (!visit || !hospital || !isOwn(visit, patient)) {
      blocked.push({ visitId: id, reason: "NOT_PATIENT_VISIT", where: null });
      continue;
    }
    const where = `${hospital.name} ${visit.date} 진료`;
    const reason: TransmitFailure | null = blockReason(hospital, visit.date) ?? (visit.endDate < since ? "OUT_OF_RANGE" : null);
    if (reason) {
      blocked.push({ visitId: id, reason, where });
      continue;
    }
    const docTypes = transmittableDocs(id);
    if (docTypes.length === 0) blocked.push({ visitId: id, reason: "ISSUE_FAILED", where });
    else targets.push({ visit, hospital, docTypes });
  }
  if (blocked.length) {
    const first = blocked[0];
    const detail = (first.where ? `${first.where}: ` : "요청한 진료 가운데 ") + FAILURE_LABELS[first.reason]
      + (blocked.length > 1 ? ` (보낼 수 없는 진료 ${blocked.length}건)` : "");
    return { transmission: record(head, [], first.reason, detail, blocked.map(({ visitId, reason }) => ({ visitId, reason }))), docs: [] };
  }

  // ② 병원 시스템: 요청받은 건의 서류만 발급해 보험사 키로 봉한다. 봉한 뒤에는 중계가 내용을 볼 수 없다
  const envelopes: { label: EnvelopeLabel; hospitalName: string; docType: DocType; sealed: Buffer }[] = [];
  let at: { target: Target; docType: DocType } | null = null;
  try {
    for (const t of targets) {
      for (const docType of t.docTypes) {
        at = { target: t, docType };
        const model = buildDoc(t.visit.id, docType);
        if (!model) throw new Error(`${t.hospital.name}에서 ${docType} 서류를 뗄 수 없습니다.`);
        const label: EnvelopeLabel = { insurer: head.insurer, hospitalId: t.hospital.id, visitId: t.visit.id, docType };
        envelopes.push({ label, hospitalName: t.hospital.name, docType, sealed: seal(await renderDocAsync(model), label) });
        await yieldToLoop();
      }
    }
  } catch (e) {
    // 한 장이라도 발급하지 못하면 아무것도 보내지 않는다. 사유는 숨기지 않되(어느 병원·어느 서류인지), 내부 오류 문구는
    // 서버 경로·라이브러리 이름이 섞일 수 있어 이력과 화면에 싣지 않고 서버 기록에만 남긴다
    console.error("실손24 전송: 병원 서류 발급 실패", at?.target.visit.id, at?.docType, e);
    const where = at ? `${at.target.hospital.name} ${at.target.visit.date} 진료의 ${DOC_LABEL[at.docType]}` : "요청한 진료의 서류";
    const detail = `${FAILURE_LABELS.ISSUE_FAILED}: ${where}`;
    return { transmission: record(head, [], "ISSUE_FAILED", detail, targets.map((t) => ({ visitId: t.visit.id, reason: "ISSUE_FAILED" }))), docs: [] };
  }

  // ③ 중계: 봉투를 열지 않고 지문과 크기만 적은 뒤 그대로 넘긴다 (실시간 바이패스 — 봉투도 보관하지 않는다)
  const metas: DocMeta[] = envelopes.map((e) => ({
    visitId: e.label.visitId, hospitalId: e.label.hospitalId, hospitalName: e.hospitalName, docType: e.docType,
    sha256: sha256Hex(e.sealed), bytes: e.sealed.length,
  }));
  const transmission = record(head, metas, null, null, []);

  // ④ 보험사: 자기 키로 봉투를 연다
  const docs = envelopes.map((e, i): ReceivedDoc => {
    const image = open(e.sealed, e.label);
    return { visitId: e.label.visitId, docType: e.docType, sha256: metas[i].sha256, image, imageSha256: sha256Hex(image) };
  });
  return { transmission, docs };
}

/** 전송 시도 한 건을 이력에 적고 전송번호를 발급한다 (성공·실패 모두) */
function record(
  head: { patient: User; requesterName: string; draftedByName: string | null; channel: string; insurer: string; requested: number },
  metas: DocMeta[], failureCode: TransmitFailure | null, failureDetail: string | null,
  blocked: { visitId: string; reason: TransmitFailure }[],
): Transmission {
  // 화면에 보이는 전송 시각은 시연 시계로 적는다 — 전송번호의 날짜(today)와 같은 날이 되게
  const at = demoNow().toISOString();
  const id = tx(() => {
    // 번호의 날짜는 시연 기준일(today)이다. 일련번호는 그날 안에서 1부터 센다
    const prefix = `S24-${today().replaceAll("-", "")}-`;
    const last = get<{ n: number | null }>(
      "SELECT MAX(CAST(SUBSTR(id, ?) AS INTEGER)) AS n FROM s24_transmissions WHERE id LIKE ?", prefix.length + 1, `${prefix}%`,
    )?.n ?? 0;
    const no = prefix + String(last + 1).padStart(5, "0");
    run(
      "INSERT INTO s24_transmissions (id,at,patientId,patientName,requesterName,draftedByName,channel,insurer,status,failureCode,failureDetail,blocked,requested)"
      + " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      no, at, head.patient.id, head.patient.name, head.requesterName, head.draftedByName, head.channel, head.insurer,
      failureCode ? "failed" : "sent", failureCode, failureDetail, JSON.stringify(blocked), head.requested,
    );
    metas.forEach((m, i) => run(
      "INSERT INTO s24_transmission_docs (transmissionId,seq,visitId,hospitalId,hospitalName,docType,sha256,bytes) VALUES (?,?,?,?,?,?,?,?)",
      no, i + 1, m.visitId, m.hospitalId, m.hospitalName, m.docType, m.sha256, m.bytes,
    ));
    return no;
  });
  return getTransmission(id)!;
}

// ───────────────────────── 전송 이력 ─────────────────────────

interface TransmissionRow {
  id: string; at: string; patientId: string; patientName: string; requesterName: string; draftedByName: string | null;
  channel: string; insurer: string; status: "sent" | "failed"; failureCode: TransmitFailure | null; failureDetail: string | null;
  blocked: string; requested: number;
}

/** 전송 이력의 서류 한 장 (메타데이터뿐이다) */
export interface TransmittedDoc {
  transmissionId: string;
  seq: number;
  visitId: string;
  hospitalId: string;
  hospitalName: string;
  docType: DocType;
  /** 암호문의 지문과 크기 */
  sha256: string;
  bytes: number;
}
/** 그 전송에서 지나간 봉투들 */
export function transmissionDocs(transmissionId: string): TransmittedDoc[] {
  return all<TransmittedDoc>("SELECT * FROM s24_transmission_docs WHERE transmissionId = ? ORDER BY seq", transmissionId);
}

function toTransmission(r: TransmissionRow): Transmission {
  const items: Transmission["items"] = [];
  for (const d of transmissionDocs(r.id)) {
    let item = items.find((x) => x.visitId === d.visitId);
    if (!item) items.push(item = { visitId: d.visitId, hospitalId: d.hospitalId, hospitalName: d.hospitalName, docTypes: [], bytes: 0 });
    item.docTypes.push(d.docType);
    item.bytes += d.bytes;
  }
  return {
    id: r.id, at: r.at, patientName: r.patientName, requesterName: r.requesterName, channel: r.channel, insurer: r.insurer,
    status: r.status, failure: asBlock(r.failureCode), items,
    patientId: r.patientId, draftedByName: r.draftedByName, failureCode: r.failureCode, failureDetail: r.failureDetail,
    blocked: JSON.parse(r.blocked) as { visitId: string; reason: TransmitFailure }[], requested: r.requested,
  };
}

export function getTransmission(id: string): Transmission | undefined {
  const r = id ? get<TransmissionRow>("SELECT * FROM s24_transmissions WHERE id = ?", id) : undefined;
  return r && toTransmission(r);
}

const clampLimit = (limit: number | undefined) => Math.min(500, Math.max(1, Math.floor(Number(limit)) || 50));

/** 한 진료 건이 전송 이력에 남긴 기록: 서류가 지나간 전송(item)과 그 건 때문에 막힌 전송(blocked) */
export interface VisitTransmission {
  transmission: Transmission;
  /** 이 진료의 서류가 지나갔으면 그 기록 (종류·크기만) */
  item: Transmission["items"][number] | null;
  /** 이 진료가 보내지지 못한 사유 (실패한 전송일 때) */
  blocked: TransmitFailure | null;
}
/**
 * 그 진료 건이 지나간(또는 막힌) 전송, 최근 것부터. 병원 화면이 '실손24 전송됨'을 보여 줄 때 쓴다.
 * 예전에는 화면이 최근 500건을 모두 읽어 거르는 바람에 그보다 오래된 전송은 빠졌다.
 */
export function transmissionsOfVisit(visitId: string): VisitTransmission[] {
  if (!visitId) return [];
  const rows = all<TransmissionRow>(
    // 막힌 진료 목록(blocked)은 JSON.stringify 로 적은 [{visitId, reason}] 이라 '"visitId":"<id>"' 글자를 찾는다 — json_each 없이
    // 두 방언(SQLite·PostgreSQL)에서 같은 뜻으로 돈다(STACK-SPEC §4). id 안의 %·_·\ 는 글자 그대로 찾게 ESCAPE. 정확한 짝은 아래에서 다시 본다
    `SELECT * FROM s24_transmissions t
      WHERE EXISTS (SELECT 1 FROM s24_transmission_docs d WHERE d.transmissionId = t.id AND d.visitId = ?)
         OR t.blocked LIKE ? ESCAPE '\\'
      ORDER BY t.rowid DESC`,
    visitId, `%${JSON.stringify({ visitId }).slice(1, -1).replace(/[\\%_]/g, (c) => `\\${c}`)}%`,
  );
  return rows.map((r) => {
    const transmission = toTransmission(r);
    return {
      transmission,
      item: transmission.items.find((i) => i.visitId === visitId) ?? null,
      blocked: transmission.blocked?.find((b) => b.visitId === visitId)?.reason ?? null,
    };
  }).filter((v) => v.item || v.blocked); // LIKE 는 영문 대소문자를 가리지 않으므로 정확히 같은 id 만 남긴다
}

/** 전송이 끝난(성공한) 진료 건 id — 병원 수납 목록에 '전송됨'을 표시할 때 쓴다 */
export function sentVisitIds(visitIds?: readonly string[]): Set<string> {
  const rows = all<{ visitId: string }>(
    "SELECT DISTINCT d.visitId FROM s24_transmission_docs d JOIN s24_transmissions t ON t.id = d.transmissionId WHERE t.status = 'sent'",
  );
  const set = new Set(rows.map((r) => r.visitId));
  return visitIds ? new Set(visitIds.filter((id) => set.has(id))) : set;
}

/** 전송 이력, 최근 것부터. patientId 를 주면 그 가입자의 것만 (실손24 의 '청구이력'에 해당) */
export function listTransmissions(limit = 50, patientId?: string): Transmission[] {
  const rows = patientId
    ? all<TransmissionRow>("SELECT * FROM s24_transmissions WHERE patientId = ? ORDER BY rowid DESC LIMIT ?", patientId, clampLimit(limit))
    : all<TransmissionRow>("SELECT * FROM s24_transmissions ORDER BY rowid DESC LIMIT ?", clampLimit(limit));
  return rows.map(toTransmission);
}

// ───────────────────────── 화면용 요약 ─────────────────────────

const TYPE_LABELS: Record<HospitalType, string> = {
  tertiary: "상급종합병원", general: "종합병원", hospital: "병원", clinic: "의원", pharmacy: "약국",
};

export interface LinkStat {
  /** 종별. 전체 합계는 "all" */
  type: HospitalType | "all";
  label: string;
  /** 그 종별의 전산 청구 시행일 (전체 합계는 null) */
  launch: string | null;
  total: number;
  linked: number;
  inProgress: number;
  unlinked: number;
  /** 연계 완료 비율 0~1 (기관이 없으면 0) */
  ratio: number;
}
/** 가상 요양기관의 종별 연계 현황 (중계 화면의 '참여 현황') */
export function linkStats(): { byType: LinkStat[]; all: LinkStat } {
  const hospitals = listHospitals();
  const stat = (type: LinkStat["type"], label: string, launch: string | null, hs: Hospital[]): LinkStat => {
    const linked = hs.filter((h) => h.linkStatus === "linked").length;
    const inProgress = hs.filter((h) => h.linkStatus === "in_progress").length;
    return {
      type, label, launch, total: hs.length, linked, inProgress, unlinked: hs.length - linked - inProgress,
      ratio: hs.length ? Math.round((linked / hs.length) * 1000) / 1000 : 0,
    };
  };
  const byType = (Object.keys(TYPE_LABELS) as HospitalType[])
    .map((t) => stat(t, TYPE_LABELS[t], launchDateOf(t), hospitals.filter((h) => h.type === t)));
  return { byType, all: stat("all", "전체", null, hospitals) };
}

/**
 * 실제 실손24 의 연계 현황 — 가상 병원 15곳의 비율 옆에 견줄 참고 수치.
 * 근거(research_silson24.md): 금융위원회 점검회의 보도 2026.11.18 기준 57,258곳·54.2%.
 * 그 보도는 대상 기관 수를 함께 밝히지 않았다. 조사에서 확인한 가장 최근 대상 수는 2026.9.28 의 105,643곳이고
 * (57,258 / 105,643 ≈ 54.2% 로 비율과 맞는다), 2단계 시행 때(2025.10.25)의 104,541곳과는 기준일이 달라
 * 한 문장에 섞으면 나눗셈이 맞지 않는다 — 그래서 대상 수에는 기준일을 따로 단다 (v3 검토 fidelity-8).
 */
export const REAL_LINK_STATUS = {
  asOf: "2026-11-18",
  linked: 57258,
  percent: 54.2,
  /** 대상 요양기관 수와 그 기준일 */
  target: 105643,
  targetAsOf: "2026-09-28",
} as const;
