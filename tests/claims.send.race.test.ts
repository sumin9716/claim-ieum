/**
 * 청구서 보내기 — 보내는 도중의 지우기·빼기·실패·서버 멈춤 (v3 2차 검토 R2-1).
 *
 * sendClaim 은 실손24 가 서류를 그리는 동안 이벤트 루프를 내준다(v3 flow-8). 그 사이에 같은 청구서를 지우거나 고치면
 * 접수는 됐는데 청구 내역에는 없고, 건은 '청구함'인데 청구서 번호가 없는 어긋난 상태가 됐다
 * (재현: fix/verify/flow/race.test.ts — 정만복 13건을 보내는 300ms 시점에 discardDraft → {ok:true}).
 * 판독은 대역으로 늘 실패하게 해 빨리 끝낸다(이 시험은 보내기만 본다).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sw = vi.hoisted(() => ({ breakReceive: false }));
vi.mock("@/lib/ocr", async (orig) => {
  const real = await orig<typeof import("@/lib/ocr")>();
  return { ...real, readDocument: async () => { throw new Error("대역: 읽지 않음"); } };
});
vi.mock("@/lib/insurer", async (orig) => {
  const real = await orig<typeof import("@/lib/insurer")>();
  return {
    ...real,
    receiveClaim: (...args: Parameters<typeof real.receiveClaim>) => {
      if (sw.breakReceive) throw new Error("접수 시스템에 연결하지 못했습니다");
      return real.receiveClaim(...args);
    },
  };
});

import { casesOf, claimView, claimsOf, discardDraft, draftClaim, findGaps, flushJobs, removeFromDraft, sendClaim } from "@/lib/claims";
import { getClaimRow, updateClaim } from "@/lib/claims/store";
import { markSending } from "@/lib/claims/claim";
import { AppError, getUser, type Ctx } from "@/lib/core";
import { resetDemo } from "@/lib/db";
import { setOnline } from "@/lib/hospital";
import { claimsOf as insurerClaimsOf } from "@/lib/insurer";

const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const statusOf = (fn: () => unknown): { status: number; message: string } => {
  try {
    fn();
  } catch (e) {
    return { status: (e as AppError).status ?? 0, message: (e as Error).message };
  }
  return { status: 200, message: "" };
};
const until = async (cond: () => boolean) => {
  for (let i = 0; i < 2000 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  if (!cond()) throw new Error("기다리던 일이 일어나지 않았다");
};

/** 정만복의 실손24 로 바로 보낼 수 있는 건 전부 (13건, 서류 26장) */
function jungDraft() {
  const jung = self("u_jung");
  findGaps(jung);
  const ids = casesOf("u_jung").filter((c) => c.open && c.route === "s24" && c.nextAction === "send").map((c) => c.id);
  return { jung, ids, draft: draftClaim(jung, ids) };
}

beforeEach(() => {
  resetDemo();
  sw.breakReceive = false;
});
afterEach(async () => {
  await flushJobs();
});

describe("R2-1 보내는 도중에는 청구서를 지우거나 고칠 수 없다", () => {
  it("보내는 중의 지우기·빼기는 409, 보내기는 끝까지 가고 접수 1건 = 청구 내역 1건, 건의 단계·청구서 번호가 맞다", async () => {
    const { jung, ids, draft } = jungDraft();
    expect(ids.length).toBeGreaterThan(5);
    const p = sendClaim(jung, draft.id);
    // 잠금은 보내기를 누른 그 순간(첫 await 전)에 DB 에 걸린다
    expect(getClaimRow(draft.id)!.state).toBe("sending");
    await new Promise((r) => setTimeout(r, 300));

    const disc = statusOf(() => discardDraft(jung, draft.id));
    expect(disc.status).toBe(409);
    expect(disc.message).toContain("이 청구서를 보내고 있어요");
    const cut = statusOf(() => removeFromDraft(jung, draft.id, [ids[0]]));
    expect(cut.status).toBe(409);
    expect(cut.message).toContain("이 청구서를 보내고 있어요");
    // 보내는 중인 청구서도 화면에서 사라지지 않는다 — '보내는 중'으로 보인다
    const mid = claimView(jung, draft.id);
    expect(mid).toMatchObject({ sending: true, statusLabel: "보내는 중" });
    expect(claimsOf("u_jung").map((c) => c.id)).toEqual([draft.id]);

    const s = await p;
    expect(s.sent).toBe(true);
    if (!s.sent) return;
    const inbox = insurerClaimsOf("u_jung");
    expect(inbox).toHaveLength(1);
    expect(inbox[0].cases).toHaveLength(ids.length);
    const mine = claimsOf("u_jung");
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: draft.id, state: "sent", receiptNo: s.receiptNo, sending: false });
    for (const c of casesOf("u_jung").filter((x) => ids.includes(x.id))) {
      expect([c.stage, c.claimId]).toEqual(["claimed", draft.id]);
    }
    // 보낸 뒤에 지우기는 '이미 보낸 청구서'
    expect(statusOf(() => discardDraft(jung, draft.id)).status).toBe(409);
  }, 120_000);

  it("뺀 건은 접수되지 않는다 — 보내기는 잠금을 잡은 뒤 DB 의 건 목록을 다시 읽는다", async () => {
    const { jung, ids, draft } = jungDraft();
    const out = ids.slice(0, 3);
    removeFromDraft(jung, draft.id, out);
    const s = await sendClaim(jung, draft.id);
    expect(s.sent).toBe(true);
    const inbox = insurerClaimsOf("u_jung");
    expect(inbox).toHaveLength(1);
    expect(inbox[0].cases).toHaveLength(ids.length - 3);
    const left = casesOf("u_jung").filter((c) => out.includes(c.id));
    expect(left.every((c) => c.stage !== "claimed" && c.claimId === null)).toBe(true);
  }, 120_000);

  it("실손24 전송이 실패하면 청구서는 '본인 보내기 대기'로 돌아가고 지우기가 다시 된다", async () => {
    const { jung, ids, draft } = jungDraft();
    const hid = casesOf("u_jung").find((c) => c.id === ids[0])!.hospitalId!;
    setOnline(hid, false);
    const s = await sendClaim(jung, draft.id);
    expect(s.sent).toBe(false);
    // 돌려주는 청구서 보기도 이미 '본인 보내기 대기'다 (보내는 중으로 보이지 않는다)
    expect(s.claim).toMatchObject({ sending: false, statusLabel: "본인 보내기 대기", waitingForOwner: true });
    expect(getClaimRow(draft.id)!.state).toBe("draft");
    expect(claimView(jung, draft.id)).toMatchObject({ sending: false, waitingForOwner: true });
    expect(insurerClaimsOf("u_jung")).toHaveLength(0);
    expect(discardDraft(jung, draft.id)).toEqual({ ok: true });
  }, 120_000);

  it("접수 단계에서 예외가 나도 청구서는 '본인 보내기 대기'로 돌아가고 건은 청구서에 그대로 담겨 있다", async () => {
    const { jung, ids, draft } = jungDraft();
    sw.breakReceive = true;
    await expect(sendClaim(jung, draft.id)).rejects.toThrow("접수 시스템에 연결하지 못했습니다");
    expect(getClaimRow(draft.id)!.state).toBe("draft");
    expect(insurerClaimsOf("u_jung")).toHaveLength(0);
    expect(casesOf("u_jung").filter((c) => ids.includes(c.id)).every((c) => c.stage === "drafted" && c.claimId === draft.id)).toBe(true);
    // 다시 보내면 된다
    sw.breakReceive = false;
    const again = await sendClaim(jung, draft.id);
    expect(again.sent).toBe(true);
    expect(insurerClaimsOf("u_jung")).toHaveLength(1);
  }, 120_000);

  it("서버가 보내는 중에 멈춰 '보내는 중'에 남은 청구서는, 오래되면 접수 기록을 보고 '본인 보내기 대기'로 되돌린다", async () => {
    const { jung, draft } = jungDraft();
    // 다른(멈춘) 프로세스가 5분 전에 잡은 잠금처럼 꾸민다
    markSending(draft.id, jung.me.id, new Date(Date.now() - 5 * 60_000), "dead-process");
    expect(getClaimRow(draft.id)!.state).toBe("sending");
    const v = claimView(jung, draft.id);
    expect(v).toMatchObject({ sending: false, waitingForOwner: true, state: "draft" });
    expect(v.lastError).toContain("접수되지 않았어요");
    expect(getClaimRow(draft.id)!.state).toBe("draft");
    const s = await sendClaim(jung, draft.id);
    expect(s.sent).toBe(true);
  }, 120_000);

  it("방금 잡은 다른 프로세스의 잠금은 되돌리지 않는다 (아직 보내는 중일 수 있다)", () => {
    const { jung, draft } = jungDraft();
    markSending(draft.id, jung.me.id, new Date(), "other-process");
    expect(claimView(jung, draft.id).sending).toBe(true);
    expect(statusOf(() => discardDraft(jung, draft.id)).status).toBe(409);
  });

  it("접수까지 마친 뒤 멈췄으면(우체국보험에 접수 기록이 있으면) '보냄'으로 잇는다", async () => {
    const { jung, draft } = jungDraft();
    const s = await sendClaim(jung, draft.id);
    expect(s.sent).toBe(true);
    if (!s.sent) return;
    // 접수 기록은 있는데 청구서만 '보내는 중'에 남은 상태를 꾸민다
    updateClaim(draft.id, { state: "sending" as never });
    markSending(draft.id, jung.me.id, new Date(Date.now() - 5 * 60_000), "dead-process");
    const v = claimView(jung, draft.id);
    expect(v).toMatchObject({ state: "sent", receiptNo: s.receiptNo, sending: false });
    expect(insurerClaimsOf("u_jung")).toHaveLength(1);
  }, 120_000);
});
