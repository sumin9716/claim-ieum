/**
 * 영수증 이미지 → OCR → 검증 → 진료내역 등록.
 * 실손24 가 중계한 서류와 가입자가 직접 올린 사진이 같은 길을 지난다.
 */
import { all, get, run, today } from "./db";
import { getHospital } from "./hospital";
import { parseReceipt, recognize, type ReceiptFields } from "./ocr";
import { AppError, audit, type Ctx } from "./service";
import type { Hospital, Kind, User } from "./types";

/** 이 값보다 인식 신뢰도가 낮으면 등록하지 않고 다시 찍게 한다 */
export const MIN_CONFIDENCE = 60;

/** 글자 수가 같고 한 글자까지만 다른 이름 — OCR 이 받침 하나를 잘못 읽는 경우(돌→둘)를 받아 준다 */
function nameWithinOneSyllable(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff += 1;
  return diff <= 1;
}

/**
 * @param identityVerified 실손24 가 병원 기록의 이름·생년월일로 이미 본인임을 확인하고 넘긴 서류면 true.
 *   이때는 OCR 로 읽은 이름이 조금 틀려도 버리지 않는다.
 */
export function validate(
  f: ReceiptFields, confidence: number, subject: User, hospital: Hospital | undefined, identityVerified = false,
): string[] {
  const issues: string[] = [];
  const missing = f.hospitalCode === null || f.receiptNo === null || f.date === null ||
    f.covered === null || f.noncovered === null || f.total === null || f.patientName === null;
  if (missing || confidence < MIN_CONFIDENCE) {
    issues.push("영수증 글씨를 다 읽지 못했어요. 밝은 곳에서 영수증 전체가 나오게 다시 찍어 주세요.");
    return issues;
  }
  if (!hospital) issues.push(`등록되지 않은 병원이에요 (요양기관기호 ${f.hospitalCode}).`);
  const name = f.patientName!.replace(/\s/g, "");
  // 생년월일(숫자)은 OCR 이 잘 읽으므로 그것이 맞을 때만 이름 한 글자 차이를 봐준다
  const isSubject = f.birth === null ? name === subject.name : f.birth === subject.birth && nameWithinOneSyllable(name, subject.name);
  if (!identityVerified && !isSubject) {
    issues.push(`영수증의 환자(${f.patientName})가 ${subject.name} 님과 달라요. 본인 영수증만 올릴 수 있어요.`);
  }
  if (f.covered! + f.noncovered! !== f.total) {
    issues.push("읽은 금액의 합계가 맞지 않아요. 숫자가 잘 보이게 다시 찍어 주세요.");
  }
  if (Number.isNaN(Date.parse(f.date!)) || f.date! > today()) issues.push("진료일을 읽지 못했어요.");
  if (f.receiptNo && get("SELECT 1 FROM treatments WHERE id = ?", `t_${f.receiptNo}`)) {
    issues.push("이미 등록된 영수증이에요.");
  }
  return issues;
}

export interface DocResult {
  docId: string;
  status: "pending" | "registered" | "rejected";
  confidence: number;
  fields: ReceiptFields;
  hospitalName: string | null;
  issues: string[];
}

async function readAndStore(subject: User, uploader: User, image: Buffer, source: "silson24" | "upload"): Promise<DocResult> {
  const { text, confidence } = await recognize(image);
  const fields = parseReceipt(text);
  const hospital = getHospital(fields.hospitalCode);
  const issues = validate(fields, confidence, subject, hospital, source === "silson24");
  const docId = `doc_${crypto.randomUUID().slice(0, 12)}`;
  const status = issues.length ? "rejected" : "pending";
  run(
    "INSERT INTO documents VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    docId, subject.id, uploader.id, source, status, image, text, confidence,
    JSON.stringify(fields), JSON.stringify(issues), new Date().toISOString(),
  );
  return { docId, status, confidence, fields, hospitalName: hospital?.name ?? null, issues };
}

function register(docId: string, subject: User): boolean {
  const doc = get<{ fields: string; confidence: number; source: string }>(
    "SELECT fields, confidence, source FROM documents WHERE id = ? AND userId = ? AND status = 'pending'", docId, subject.id,
  );
  if (!doc) throw new AppError("등록할 영수증을 찾지 못했어요. 다시 올려 주세요.", 404);
  const f = JSON.parse(doc.fields) as ReceiptFields;
  const h = getHospital(f.hospitalCode)!;
  const kind: Kind = h.type === "pharmacy" ? "pharmacy" : f.kindText?.includes("입원") ? "inpatient" : "outpatient";
  // 병원 이름·종류는 OCR 글자가 아니라 요양기관기호로 찾은 등록 정보를 쓴다
  const r = run(
    "INSERT OR IGNORE INTO treatments VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    `t_${f.receiptNo}`, subject.id, f.date, h.name, h.type, kind, h.dept, f.diagnosis ?? "진료",
    f.covered, f.noncovered, doc.source === "silson24" ? 1 : 0, f.receiptNo, docId, doc.confidence,
  );
  const ok = Number(r.changes) > 0;
  run("UPDATE documents SET status = ? WHERE id = ?", ok ? "registered" : "rejected", docId);
  return ok;
}

/** 실손24 가 중계한 서류: 문제가 없으면 바로 등록한다 */
export async function ingestRelayed(subject: User, actor: User, image: Buffer): Promise<DocResult> {
  const res = await readAndStore(subject, actor, image, "silson24");
  if (res.status === "pending" && register(res.docId, subject)) res.status = "registered";
  return res;
}

/** 가입자가 올린 영수증 사진: 읽은 내용을 보여 주고, 확인을 받은 뒤에 등록한다 */
export async function uploadReceipt(ctx: Ctx, image: Buffer): Promise<DocResult> {
  if (!ctx.canClaim) throw new AppError("내역 확인만 허락받은 상태라 영수증을 올릴 수 없어요.", 403);
  const res = await readAndStore(ctx.subject, ctx.me, image, "upload");
  audit(ctx.me.id, ctx.subject.id, "receipt.upload", `${res.docId} ${res.status} conf=${res.confidence}`);
  return res;
}

export function confirmReceipt(ctx: Ctx, docId: string) {
  if (!ctx.canClaim) throw new AppError("내역 확인만 허락받은 상태라 영수증을 올릴 수 없어요.", 403);
  if (!register(String(docId), ctx.subject)) throw new AppError("이미 등록된 영수증이에요.", 409);
  run("UPDATE users SET linked = 1 WHERE id = ?", ctx.subject.id);
  audit(ctx.me.id, ctx.subject.id, "receipt.register", docId);
}

export const documentImage = (docId: string, userId: string) =>
  get<{ image: Uint8Array }>("SELECT image FROM documents WHERE id = ? AND userId = ?", docId, userId)?.image;

export const knownReceipts = (userId: string) =>
  new Set(all<{ receiptNo: string }>("SELECT receiptNo FROM treatments WHERE userId = ?", userId).map((r) => r.receiptNo));
