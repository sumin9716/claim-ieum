/**
 * 청구이음 — 시간 알림과 알림 문구 규칙 (6차 A14r: 줄인 범위 — FINAL-PLAN 2절).
 *
 *   - 청구 기한 D-30 · D-14 · D-7 알림(본인과 연결된 가족). 같은 날 settle 을 두 번 불러도 1개, 같은 날 여러 건은 한 알림으로.
 *   - 준비된 청구서를 3일 동안 보내지 않으면 다시 알림 — 하루 한 번까지, 3일마다, 세 번까지(모의 규칙).
 *   - 알림 문구 규칙: 링크·단축 주소·전화번호·계좌번호·주민등록번호를 넣지 않는다 — '청구이음을 직접 열어 확인'.
 *     (사칭 문자와 구분하는 기준. 모든 notify 호출을 소스에서 훑고, 흐름을 돌려 쌓인 알림도 모두 검사한다.)
 * 날짜를 넘기는 것은 DEMO_TODAY 를 바꿔 흉내 낸다(시연 시계 — db.today()).
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ocr = vi.hoisted(() => ({ table: new Map<string, unknown>() }));
vi.mock("@/lib/ocr", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/ocr")>();
  const { createHash: hash } = await import("node:crypto");
  return {
    ...real,
    readDocument: async (image: Buffer) => {
      const parsed = ocr.table.get(hash("sha256").update(image).digest("hex"));
      if (!parsed) throw new Error("대역이 모르는 이미지");
      return JSON.parse(JSON.stringify(parsed));
    },
  };
});

import {
  casesOf, claimsOf, demoPhoto, draftClaim, findGaps, flushJobs, noticeProblem, removeDoc, sendClaim, settleDueClaims, type CaseView,
} from "@/lib/claims";
import {
  activeDelegation, decideDelegation, getUser, listUsers, notificationsFor, requestDelegation, type Ctx,
} from "@/lib/core";
import { addDays } from "@/lib/dates";
import { resetDemo } from "@/lib/db";
import { renderDoc } from "@/lib/docs";
import { buildDoc } from "@/lib/hospital";
import { PAID_AFTER_SEC } from "@/lib/insurer";
import { transmittableDocs } from "@/lib/silson24";
import type { DocModel, FieldKey, OcrField, ParsedDoc } from "@/lib/types";

const BASE_DAY = "2026-11-27";
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
/** helper 가 senior 의 '청구서 작성까지' 허락을 받은 상태 */
function helper(seniorId: string, helperId: string): Ctx {
  const senior = getUser(seniorId)!, me = getUser(helperId)!;
  if (!activeDelegation(seniorId, helperId)) decideDelegation(senior, requestDelegation(me, senior.phone, "가족", "claim"), "approve");
  const d = activeDelegation(seniorId, helperId)!;
  return { me, subject: senior, delegation: d, canDraft: true, canSend: false };
}
const setDay = (day: string) => { process.env.DEMO_TODAY = day; };
const notes = (user: string, kind: string) => notificationsFor(user).filter((n) => n.kind === kind);
const at = (user: string, hospital: string, date: string) => casesOf(user).find((c) => c.hospitalName === hospital && c.date === date)!;
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const KEYS: FieldKey[] = [
  "hospitalName", "hospitalCode", "bizNo", "receiptNo", "patientName", "chartNo", "periodStart", "periodEnd", "dept", "kcd", "diagnosis", "rxNo",
  "coveredSelf", "coveredInsurer", "fullSelf", "noncovered", "totalAmount", "patientTotal",
];
function perfect(m: DocModel): ParsedDoc {
  const t = m.truth as unknown as Record<string, string | number | null>;
  const fields: Partial<Record<FieldKey, OcrField<string | number>>> = {};
  for (const k of KEYS) if (t[k] !== null && t[k] !== undefined) fields[k] = { value: t[k], confidence: 95, bbox: { x0: 1, y0: 1, x1: 9, y1: 9 }, raw: String(t[k]), origin: "ocr" };
  const money = m.truth.totalAmount !== null;
  return {
    docType: m.docType, typeConfidence: 95, kind: m.truth.kind, fields,
    rows: (m.truth.rows ?? []).map((r) => ({ ...r, confidence: 92 })),
    drugs: (m.truth.drugs ?? []).map((d) => ({ ...d })),
    checks: [
      { id: "quality", label: "사진 품질", ok: true, detail: "" },
      ...(money ? [{ id: "sum_total", label: "진료비 총액", ok: true, detail: "" }] : []),
      ...(money && m.docType !== "detail" ? [{ id: "sum_patient", label: "환자부담 총액", ok: true, detail: "" }] : []),
      ...(m.docType === "detail" ? [{ id: "rows_sum", label: "줄의 합", ok: true, detail: "" }, { id: "row_split", label: "줄 검산", ok: true, detail: "" }] : []),
    ],
    confidence: 91, width: 1654, height: 2339, angle: 0, lines: [], ms: 3,
  };
}
const teach = (c: CaseView) => {
  for (const docType of transmittableDocs(c.visitId!)) {
    const model = buildDoc(c.visitId!, docType)!;
    ocr.table.set(sha(renderDoc(model)), perfect(model));
  }
};

beforeEach(() => {
  setDay(BASE_DAY);
  resetDemo();
  ocr.table.clear();
});
afterEach(async () => {
  vi.useRealTimers();
  await flushJobs();
  setDay(BASE_DAY);
});

describe("A14r — 청구 기한 D-30 · D-14 · D-7 알림", () => {
  it("김영자(기한 46일 남은 건): 30·14·7일 전에 한 번씩, 같은 날 두 번 settle 해도 1개 — 연결된 가족에게도", async () => {
    const kim = self("u_kim");
    findGaps(kim);
    helper("u_kim", "u_park");
    const c = at("u_kim", "수성튼튼정형외과의원", "2024-01-12");
    expect(c.daysLeft).toBe(46);
    // 그다음 가까운 건은 182일 — 이 시험 동안 기한 알림에 걸리는 것은 이 건 하나다
    expect(casesOf("u_kim").filter((v) => v.open && v.id !== c.id).every((v) => v.daysLeft > 46 + 30)).toBe(true);

    const deadline = (n: number) => notes("u_kim", "deadline").length === n && notes("u_park", "deadline").length === n;
    setDay(addDays(c.deadline, -31));
    settleDueClaims();
    expect(deadline(0)).toBe(true);
    setDay(addDays(c.deadline, -30));
    settleDueClaims();
    settleDueClaims();
    expect(deadline(1)).toBe(true);
    const first = notes("u_kim", "deadline")[0];
    expect(first.title).toContain("30일");
    expect(first.body).toContain("수성튼튼정형외과의원");
    expect(first.body).toContain("청구이음");
    expect(first.href).toBe("/gaps");
    expect(notes("u_park", "deadline")[0].title).toContain("김영자 님");
    expect(notes("u_park", "deadline")[0].href).toBe("/family");
    setDay(addDays(c.deadline, -20));
    settleDueClaims();
    expect(deadline(1)).toBe(true);
    setDay(addDays(c.deadline, -14));
    settleDueClaims();
    settleDueClaims();
    expect(deadline(2)).toBe(true);
    expect(notes("u_kim", "deadline")[0].title).toContain("14일");
    setDay(addDays(c.deadline, -7));
    settleDueClaims();
    expect(deadline(3)).toBe(true);
    expect(notes("u_kim", "deadline")[0].title).toContain("7일");
    setDay(addDays(c.deadline, -2));
    settleDueClaims();
    expect(deadline(3)).toBe(true);
    // 기한이 지나면 더 알리지 않는다
    setDay(addDays(c.deadline, 1));
    settleDueClaims();
    expect(deadline(3)).toBe(true);
  });

  it("같은 날 여러 건이 걸리면 한 알림으로 — 이순돌(16일 남은 건 2개), 늦게 찾았으면 지난 단계는 건너뛴다", () => {
    findGaps(self("u_lee"));
    const soon = casesOf("u_lee").filter((v) => v.open && v.daysLeft <= 30);
    expect(soon.length).toBe(2);
    settleDueClaims();
    const mine = notes("u_lee", "deadline");
    expect(mine).toHaveLength(1);
    expect(mine[0].title).toContain("16일");
    expect(mine[0].body).toContain("2건");
    // 연결된 딸에게도 한 번
    expect(notes("u_choi", "deadline")).toHaveLength(1);
    // 이틀 뒤 D-14 — 두 건이 함께 다음 단계로
    setDay(addDays(BASE_DAY, 2));
    settleDueClaims();
    expect(notes("u_lee", "deadline")).toHaveLength(2);
    // 청구서에 담아 두고 보내지 않은 진료의 기한이 다가오면 '청구서를 보내 주세요'라고 말한다 — 처음 알리는 때가 7일 전이면 30·14일 단계는 건너뛴다
    setDay(BASE_DAY);
    // 내당내과의원 2026-02-23(실손24 로 바로 보낼 수 있음, 같은 날 약국 건이 함께 담긴다). 그 기한 7일 전에는 다른 건이 30일 안에 없다
    const later = at("u_lee", "내당내과의원", "2026-02-23");
    expect(later.daysLeft).toBe(819);
    draftClaim(self("u_lee"), [later.id]);
    const before = notes("u_lee", "deadline").length;
    setDay(addDays(later.deadline, -7));
    settleDueClaims();
    settleDueClaims();
    expect(notes("u_lee", "deadline")).toHaveLength(before + 1);
    const last = notes("u_lee", "deadline")[0];
    expect(last.title).toContain("7일");
    expect(last.body).toContain("청구서");
    expect(last.href).toBe("/claims");
  });
});

describe("A14r — 준비된 청구서를 3일 동안 보내지 않으면 다시 알린다", () => {
  it("딸이 준비한 청구서: 3일째에 본인에게 한 번(같은 날 두 번 불러도 1개), 3일마다, 세 번까지. 보내면 멈춘다", async () => {
    const choi = helper("u_lee", "u_choi");
    findGaps(choi);
    const out = at("u_lee", "내당내과의원", "2026-08-22");
    const fill = at("u_lee", "내당약국", "2026-08-22");
    const draft = draftClaim(choi, [out.id, fill.id]);
    const reminders = () => notes("u_lee", "remind");
    setDay(addDays(BASE_DAY, 2));
    settleDueClaims();
    expect(reminders()).toHaveLength(0);
    setDay(addDays(BASE_DAY, 3));
    settleDueClaims();
    settleDueClaims();
    expect(reminders()).toHaveLength(1);
    expect(reminders()[0].title).toContain("아직 보내지 않았어요");
    expect(reminders()[0].body).toContain("최은서 님이 준비한");
    expect(reminders()[0].body).toContain("청구이음");
    expect(reminders()[0].href).toBe("/claims");
    // 준비한 딸에게도 '아직 보내지 않으셨어요'
    expect(notes("u_choi", "remind")).toHaveLength(1);
    setDay(addDays(BASE_DAY, 4));
    settleDueClaims();
    expect(reminders()).toHaveLength(1);
    setDay(addDays(BASE_DAY, 6));
    settleDueClaims();
    expect(reminders()).toHaveLength(2);
    setDay(addDays(BASE_DAY, 9));
    settleDueClaims();
    setDay(addDays(BASE_DAY, 12));
    settleDueClaims();
    expect(reminders()).toHaveLength(3);
    // 보낸 청구서는 다시 알리지 않는다 (다시 만든 경우로 확인)
    setDay(BASE_DAY);
    teach(out);
    teach(fill);
    const sent = await sendClaim(self("u_lee"), draft.id);
    expect(sent.sent).toBe(true);
    setDay(addDays(BASE_DAY, 15));
    settleDueClaims();
    expect(reminders()).toHaveLength(3);
  });
});

describe("A14r — 알림 문구 규칙: 링크·전화번호·계좌번호를 넣지 않는다", () => {
  it("noticeProblem 이 링크·단축 주소·전화번호·계좌번호·주민등록번호를 찾고, 금액·날짜·접수번호는 그대로 둔다", () => {
    for (const bad of [
      "자세한 내용은 https://claim.example.kr 에서", "www.example.com 을 눌러", "bit.ly/3abcd 로 확인", "앱 받기 claim-ieum.app",
      "문의 010-1234-5678", "문의 02-123-4567", "고객센터 1588-1900", "우체국 7014**-02-***123 계좌로", "110-123-456789 로 보내",
      "주민번호 480312-2345678",
    ]) expect(noticeProblem(bad), bad).not.toBeNull();
    for (const good of [
      "보험금 18,160원이 들어왔어요", "수성튼튼정형외과의원 2024-01-12 진료", "접수번호 EP-20261127-00001", "기한은 2027년 1월 12일까지예요",
      "서류 7장 가운데 3장을 읽었어요", "청구이음을 열어 확인해 주세요", "본인 명의 계좌로 지급됐어요",
    ]) expect(noticeProblem(good), good).toBeNull();
  });

  it("소스의 모든 notify 호출: 계좌·전화번호·주소를 끼워 넣지 않고, 고정 글도 규칙을 지킨다", () => {
    const root = path.resolve(import.meta.dirname, "../src");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e.name)) files.push(p);
      }
    };
    walk(root);
    const calls: { file: string; text: string }[] = [];
    for (const file of files) {
      const src = fs.readFileSync(file, "utf8");
      const re = /\bnotify\(/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src))) {
        // 정의(function notify(…)) 는 건너뛴다
        if (/function\s+$/.test(src.slice(Math.max(0, m.index - 10), m.index))) continue;
        let depth = 0, i = m.index + "notify".length;
        for (; i < src.length; i++) {
          if (src[i] === "(") depth++;
          else if (src[i] === ")" && --depth === 0) break;
        }
        calls.push({ file: path.relative(root, file), text: src.slice(m.index, i + 1) });
      }
    }
    // 알림을 보내는 곳은 여럿이다 — 하나도 찾지 못했다면 훑는 방식이 틀린 것이다
    expect(calls.length).toBeGreaterThan(15);
    for (const c of calls) {
      // 계좌·전화번호·주소를 알림 글에 끼워 넣지 않는다
      expect(c.text, `${c.file}: ${c.text.slice(0, 80)}`).not.toMatch(/\$\{[^}]*\b(account|phone|maskPhone|url|link)\b/i);
      // 고정 글(따옴표 안)도 규칙을 지킨다
      for (const lit of c.text.match(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g) ?? []) {
        expect(noticeProblem(lit.replace(/\$\{[^}]*\}/g, "")), `${c.file}: ${lit}`).toBeNull();
      }
    }
  });

  it("흐름을 돌려 쌓인 알림을 모두 검사한다 (찾기·가족 작성·서류 지우기·보내기·서류 읽기·지급·기한·미전송·가족 연결)", async () => {
    // 가족 연결 요청·허락·거절
    const yoon = getUser("u_yoon")!, han = getUser("u_han")!, park = getUser("u_park")!, kimU = getUser("u_kim")!;
    decideDelegation(han, requestDelegation(yoon, han.phone, "손녀", "view"), "reject");
    decideDelegation(kimU, requestDelegation(park, kimU.phone, "아들", "claim"), "approve");
    // 가족이 찾고, 서류를 올렸다 지우고, 청구서를 준비 → 본인이 보내기 → 서류 읽기 → 지급
    const son = helper("u_kim", "u_park");
    findGaps(son);
    const paper = casesOf("u_kim").find((c) => c.open && c.route === "paper" && c.hospitalId)!;
    const up = await demoPhoto(son, paper.id, "receipt", 0).catch(() => null);
    if (up && up.doc.status !== "rejected") removeDoc(son, up.doc.id);
    const choi = helper("u_lee", "u_choi");
    findGaps(choi);
    const out = at("u_lee", "내당내과의원", "2026-08-22");
    const fill = at("u_lee", "내당약국", "2026-08-22");
    teach(out);
    teach(fill);
    const d = draftClaim(choi, [out.id, fill.id]);
    await sendClaim(self("u_lee"), d.id);
    await flushJobs();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + (PAID_AFTER_SEC + 5) * 1000);
    settleDueClaims();
    claimsOf("u_lee");
    vi.useRealTimers();
    // 기한·미전송 알림
    draftClaim(son, [casesOf("u_kim").find((c) => c.open && c.nextAction === "send")!.id]);
    setDay(addDays(BASE_DAY, 16));
    settleDueClaims();
    setDay(addDays(BASE_DAY, 40));
    settleDueClaims();

    const all = listUsers().flatMap((u) => notificationsFor(u.id));
    const kinds = new Set(all.map((n) => n.kind));
    for (const k of ["gap", "claim", "ocr", "paid", "delegation", "deadline", "remind"]) expect(kinds, k).toContain(k);
    expect(all.length).toBeGreaterThan(15);
    for (const n of all) expect(noticeProblem(`${n.title} ${n.body}`), `${n.kind}: ${n.title} / ${n.body}`).toBeNull();
  }, 60_000);
});
