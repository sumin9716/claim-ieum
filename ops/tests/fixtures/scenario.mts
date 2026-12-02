/**
 * ops 시험의 앱 자료 만들기 — 앱의 도메인 함수(찾기·서류 올리기·확인·청구서·보내기·동의 거두기)를 그대로 불러
 * PostgreSQL 의 한 스키마에 가상 인물의 실제 자료를 만든다. ops 는 이 자료를 읽어 색인·검색·집계만 한다.
 * 판독(Tesseract)만 앱 시험과 같은 대역(ocr-standin.mts — 병원이 그린 서류의 정답을 그대로 읽은 결과)을 쓴다.
 *
 *   DATABASE_URL=… DATABASE_SCHEMA=… DEMO_TODAY=2026-11-27 \
 *   node --experimental-transform-types --no-warnings --import ./scripts/lib/ts-register.mjs \
 *        --import ./ops/tests/fixtures/ocr-standin-register.mjs ops/tests/fixtures/scenario.mts <명령> [인자…]
 *
 * 명령 (끝나면 표준 출력에 JSON 한 줄)
 *   seed                       시연 자료를 처음으로 되돌린 뒤 아래 장면을 만든다 → 만든 것의 id 와 앱 화면 값(views)
 *   views                      다섯 인물의 앱 화면 값 (건마다 nameEdited·이상 신호·단계, 요약의 기한 임박 수)
 *   remove-doc <user> <doc>    서류 지우기 (앱의 removeDoc — 가족이 아니라 본인으로)
 *   elsewhere <user> <case> [undo]   '이미 다른 곳에서 청구했어요' 표시 / 되돌리기
 *   revoke <user>              동의 거두기 (작성 중 청구서·찾아 둔 건·올린 서류를 지움)
 *
 * 장면 (seed)
 *   ① 다섯 인물 모두 찾기
 *   ② 김영자: 달구벌대학교병원 2026-04-16 (실손24) 건을 청구서로 → 보내기 → 접수번호, 받은 서류 검토까지
 *   ③ 김영자: 수성튼튼정형외과의원 건에 통원확인서(병명이 적힌 서류)를 사진으로 올림
 *   ④ 김영자: 미소가득치과의원 2026-08-24 영수증의 식별 칸을 지운 사진을 올리고 병원 이름을 '가상치과의원'으로 고침 → 등록되지 않은 새 건(고친 이름 — 확인 전)
 *   ⑤ 이순돌: 딸 최은서가 청구서를 준비(작성 중, 준비한 사람 = 최은서)
 *   ⑥ 정만복: 한 건을 '이미 다른 곳에서 청구했어요'로 표시
 */
import { createHash } from "node:crypto";
import process from "node:process";
import sharp from "sharp";
import {
  casesOf, confirmDoc, draftClaim, findGaps, flushJobs, markClaimedElsewhere, removeDoc, revokeConsent, sendClaim, settleDueClaims, summaryFor, uploadDoc,
} from "../../../src/lib/claims/index.ts";
import { activeDelegation, getUser, type Ctx } from "../../../src/lib/core.ts";
import { closeDb, dbDriver, resetDemo } from "../../../src/lib/db.ts";
import { renderDoc } from "../../../src/lib/docs/index.ts";
import { buildDoc, docTypesOf, findHospitalByName, visitsOfPatient } from "../../../src/lib/hospital/index.ts";
import { transmittableDocs } from "../../../src/lib/silson24/index.ts";
import type { DocModel, DocType, FieldKey, OcrField, ParsedDoc } from "../../../src/lib/types.ts";
import { standinTable } from "./ocr-standin.mts";

const PERSONAS = ["u_kim", "u_lee", "u_jung", "u_han", "u_parkms"];

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const family = (seniorId: string, delegateId: string): Ctx => {
  const d = activeDelegation(seniorId, delegateId)!;
  return { me: getUser(delegateId)!, subject: getUser(seniorId)!, delegation: d, canDraft: d.scope === "claim", canSend: false };
};

// ───────────────────────── 판독 대역 (tests/fixa.v6.test.ts 와 같은 모양) ─────────────────────────

const KEYS: FieldKey[] = ["hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal"];
function perfect(m: DocModel): ParsedDoc {
  const t = m.truth as unknown as Record<string, string | number | null>;
  const fields: Partial<Record<FieldKey, OcrField<string | number>>> = {};
  for (const k of KEYS) if (t[k] !== null && t[k] !== undefined) fields[k] = { value: t[k]!, confidence: 95, bbox: { x0: 1, y0: 1, x1: 9, y1: 9 }, raw: String(t[k]), origin: "ocr" };
  const money = m.truth.totalAmount !== null;
  return {
    docType: m.docType, typeConfidence: 95, kind: m.truth.kind, fields,
    rows: (m.truth.rows ?? []).map((r) => ({ ...r, confidence: 92 })), drugs: (m.truth.drugs ?? []).map((d) => ({ ...d })),
    checks: [
      { id: "quality", label: "사진 품질", ok: true, detail: "" },
      ...(money ? [{ id: "sum_total", label: "진료비 총액", ok: true, detail: "" }] : []),
      ...(money && m.docType !== "detail" ? [{ id: "sum_patient", label: "환자부담 총액", ok: true, detail: "" }] : []),
      ...(m.docType === "detail" ? [{ id: "rows_sum", label: "줄의 합", ok: true, detail: "" }, { id: "row_split", label: "줄 검산", ok: true, detail: "" }] : []),
    ],
    confidence: 91, width: 1654, height: 2339, angle: 0, lines: [], ms: 3,
  } as ParsedDoc;
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** 병원 기록 한 건의 서류를 대역이 알게 한다. bend 가 있으면 다르게 읽힌 사진(지문이 다르다)으로 */
async function teachVisit(visitId: string, types: readonly DocType[], bend?: (t: DocType, p: ParsedDoc) => void): Promise<Map<DocType, Buffer>> {
  const out = new Map<DocType, Buffer>();
  for (const t of types) {
    const m = buildDoc(visitId, t);
    if (!m) continue;
    let img = renderDoc(m);
    const p = perfect(m);
    if (bend) {
      bend(t, p);
      img = await sharp(img).png({ compressionLevel: 1 }).toBuffer();
    }
    standinTable().set(sha(img), p);
    out.set(t, img);
  }
  return out;
}

const visitOf = (uid: string, hospital: string, date: string) => {
  const h = findHospitalByName(hospital);
  if (!h) throw new Error(`병원이 없다: ${hospital}`);
  const v = visitsOfPatient(getUser(uid)!).find((x) => x.hospitalId === h.id && x.date === date);
  if (!v) throw new Error(`진료가 없다: ${uid} ${hospital} ${date}`);
  return v;
};
const caseOf = (uid: string, pred: (c: ReturnType<typeof casesOf>[number]) => boolean, what: string) => {
  const c = casesOf(uid).find(pred);
  if (!c) throw new Error(`건이 없다: ${uid} ${what}`);
  return c;
};

// ───────────────────────── 장면 ─────────────────────────

async function seed() {
  resetDemo();
  for (const id of PERSONAS) findGaps(self(id));
  const kim = self("u_kim");

  // ② 실손24 건 청구 → 접수 → 받은 서류 검토
  const s24 = caseOf("u_kim", (x) => x.hospitalName === "달구벌대학교병원" && x.date === "2026-04-16", "달구벌 2026-04-16");
  await teachVisit(s24.visitId!, transmittableDocs(s24.visitId!));
  const d = draftClaim(kim, [s24.id]);
  const sent = await sendClaim(kim, d.id);
  if (!sent.sent) throw new Error(`보내지 못함: ${JSON.stringify(sent)}`);
  await flushJobs();
  settleDueClaims();

  // ③ 정형외과 건에 통원확인서 사진
  const ortho = caseOf("u_kim", (x) => x.hospitalName === "수성튼튼정형외과의원" && x.open, "수성튼튼정형외과의원");
  const orthoVisit = ortho.visitId ?? visitOf("u_kim", ortho.hospitalName, ortho.date).id;
  const certImgs = await teachVisit(orthoVisit, ["visit_cert"]);
  const cert = certImgs.get("visit_cert");
  if (!cert) throw new Error("통원확인서를 그리지 못함");
  const up = await uploadDoc(kim, cert, "photo", { caseId: ortho.id });

  // ④ 식별 칸을 지운 영수증 → 이름을 고쳐 확인 → 등록되지 않은 새 건
  const dental = visitOf("u_kim", "미소가득치과의원", "2026-08-24");
  const imgs = await teachVisit(dental.id, docTypesOf(dental.id), (_t, p) => {
    p.fields.hospitalName = { value: "가상", confidence: 30, bbox: null, raw: "가상", origin: "ocr" };
    delete p.fields.bizNo;
    delete p.fields.hospitalCode;
  });
  const rcpt = [...imgs.entries()].find(([t]) => /receipt/.test(t))![1];
  const loose = await uploadDoc(kim, rcpt, "photo");
  const edited = confirmDoc(kim, loose.doc.id, { hospitalName: "가상치과의원" });
  if (!edited.case?.nameEdited) throw new Error("고친 이름 건이 생기지 않음");

  // ⑤ 이순돌: 딸 최은서가 청구서를 준비
  const choi = family("u_lee", "u_choi");
  const leeCase = casesOf("u_lee").find((x) => x.open && x.nextAction === "send") ?? casesOf("u_lee").find((x) => x.open && x.route === "s24");
  let leeDraft: string | null = null;
  if (leeCase) leeDraft = draftClaim(choi, [leeCase.id]).id;

  // ⑥ 정만복: '이미 다른 곳에서 청구했어요'
  const jungCase = caseOf("u_jung", (x) => x.open, "정만복의 청구 대상 건");
  markClaimedElsewhere(self("u_jung"), jungCase.id);

  return {
    driver: dbDriver(),
    kim: { s24Case: s24.id, claimId: d.id, receiptNo: sent.receiptNo, orthoCase: ortho.id, certDoc: up.doc.id, editedCase: edited.case!.id, editedDoc: loose.doc.id },
    lee: { draftClaim: leeDraft, draftCase: leeCase?.id ?? null },
    jung: { elsewhereCase: jungCase.id },
    views: views(),
  };
}

/** 앱 화면 값 — ops 의 색인·통계가 화면과 같은지 견주려고 */
function views() {
  const out: Record<string, unknown> = {};
  for (const id of PERSONAS) {
    const s = summaryFor(id);
    out[id] = {
      cases: casesOf(id).map((c) => ({
        id: c.id, hospitalName: c.hospitalName, date: c.date, stage: c.stage, skipReason: c.skipReason ?? null, open: c.open,
        nameEdited: c.nameEdited, anomaly: c.anomaly ? { kind: c.anomaly.kind, inTotal: c.anomaly.inTotal } : null,
        mayNotPay: !!c.mayNotPay, daysLeft: c.daysLeft, urgent: c.urgent,
      })),
      summary: s ? { open: s.open, urgent: s.urgent } : null,
    };
  }
  return out;
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  let out: unknown;
  if (cmd === "seed") out = await seed();
  else if (cmd === "views") out = views();
  else if (cmd === "remove-doc") out = removeDoc(self(args[0]), args[1]).ok;
  else if (cmd === "elsewhere") out = markClaimedElsewhere(self(args[0]), args[1], args[2] === "undo").stage;
  else if (cmd === "revoke") out = revokeConsent(self(args[0]));
  else throw new Error(`모르는 명령: ${cmd}`);
  await flushJobs();
  console.log(JSON.stringify({ ok: true, result: out }));
}

main().then(
  () => { closeDb(); process.exit(0); },
  (e) => { console.error(e); try { closeDb(); } catch { /* 닫힌 때 */ } process.exit(1); },
);
