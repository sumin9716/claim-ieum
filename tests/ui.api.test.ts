/**
 * 청구이음 화면 API(src/app/api/{docs,claims,…})의 v3 검토 회귀 테스트:
 *   access-6  올리기 API 가 본문 크기를 읽기 전에 본다
 *   TODO      '그 진료만 빼고 보내기'(/api/claims/[id]/without)가 removeFromDraft 를 써서 청구서·작성한 사람을 그대로 둔다
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`NEXT_REDIRECT ${to}`); } }));

import { resetDemo } from "@/lib/db";
import { activeDelegation, decideDelegation, getUser, notificationsFor, requestDelegation } from "@/lib/core";
import { casesOf, claimView, draftClaim, findGaps } from "@/lib/claims";
import { POST as docsPost } from "@/app/api/docs/route";
import { POST as withoutPost } from "@/app/api/claims/[id]/without/route";

const login = (id: string | null, acting?: string) => {
  jar.cookies.clear();
  if (id) jar.cookies.set("sid", id);
  if (acting) jar.cookies.set("acting", acting);
};

/** 읽히면 실패로 기록하는 본문 — '본문을 읽기 전에 거절했는가'를 본다 */
function tripwire(): { stream: ReadableStream<Uint8Array>; read: () => number } {
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls++;
      controller.enqueue(new Uint8Array(1024 * 1024));
    },
  });
  return { stream, read: () => pulls };
}

beforeEach(() => {
  resetDemo();
  login("u_jung");
});

describe("access-6 올리기 API 의 크기 검사", () => {
  it("밝힌 크기(content-length)가 한도를 넘으면 본문을 읽지 않고 413", async () => {
    const t = tripwire();
    const req = new Request("http://localhost:3000/api/docs", {
      method: "POST", body: t.stream, duplex: "half",
      headers: { "content-type": "multipart/form-data; boundary=x", "content-length": String(50 * 1024 * 1024) },
    } as RequestInit);
    const res = await docsPost(req);
    expect(res.status).toBe(413);
    expect((await res.json()).error).toContain("10MB");
    // ReadableStream 은 처음에 한 번 미리 당겨 둘 수 있다 — 그 이상 읽었으면 본문을 받은 것이다
    expect(t.read()).toBeLessThanOrEqual(1);
  });

  it("크기를 밝히지 않은 본문은 읽으면서 세다가 한도를 넘는 순간 멈춘다", async () => {
    const t = tripwire();
    const req = new Request("http://localhost:3000/api/docs", {
      method: "POST", body: t.stream, duplex: "half", headers: { "content-type": "multipart/form-data; boundary=x" },
    } as RequestInit);
    const res = await docsPost(req);
    expect(res.status).toBe(413);
    // 10MB + 64KB 를 넘는 순간(1MB 조각 11~12개) 멈춘다 — 끝없는 본문을 다 받지 않는다
    expect(t.read()).toBeLessThan(16);
  });

  it("한도 안의 올바른 요청은 그대로 처리된다 (사진이 아니면 400)", async () => {
    const form = new FormData();
    form.append("image", new File([Buffer.from("not an image at all")], "a.txt", { type: "text/plain" }));
    const res = await docsPost(new Request("http://localhost:3000/api/docs", { method: "POST", body: form }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("사진 파일");
  });

  it("형식이 multipart 가 아니면 415 — 6차 A13: 받지 않는 형식은 handler 의 입구 검사가 먼저 막는다(예전 기대는 400)", async () => {
    const res = await docsPost(new Request("http://localhost:3000/api/docs", { method: "POST", body: "hello", headers: { "content-type": "text/plain" } }));
    expect(res.status).toBe(415);
  });
});

describe("TODO '그 진료만 빼고 보내기' 는 같은 청구서에서 그 건만 뺀다 (removeFromDraft)", () => {
  it("가족이 준비한 청구서를 본인이 고쳐도 청구서 번호·준비한 사람이 그대로이고 '지워졌어요' 알림이 가지 않는다", async () => {
    const yoon = getUser("u_yoon")!, han = getUser("u_han")!;
    decideDelegation(han, requestDelegation(yoon, han.phone, "손녀", "claim"), "approve");
    const helper = { me: yoon, subject: han, delegation: activeDelegation("u_han", "u_yoon")!, canDraft: true, canSend: false };
    findGaps(helper);
    const picks = casesOf("u_han").filter((c) => c.open && c.nextAction === "send").slice(0, 2);
    expect(picks).toHaveLength(2);
    const draft = draftClaim(helper, picks.map((c) => c.id));

    login("u_han");
    const res = await withoutPost(
      new Request(`http://localhost:3000/api/claims/${draft.id}/without`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ exclude: [picks[1].id] }),
      }),
      { params: Promise.resolve({ id: draft.id }) },
    );
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.claim).toMatchObject({ id: draft.id, caseIds: [picks[0].id], draftedBy: "u_yoon" });
    expect(j.removed).toEqual([picks[1].id]);
    const own = { me: han, subject: han, delegation: null, canDraft: true, canSend: true };
    expect(claimView(own, draft.id).draftedBy).toBe("u_yoon");
    expect(notificationsFor("u_yoon").map((n) => n.title)).not.toContain("준비해 둔 청구서가 지워졌어요");
  });

  it("다 빼면 409 로 거절하고 청구서는 그대로 남는다", async () => {
    const kim = getUser("u_kim")!;
    const own = { me: kim, subject: kim, delegation: null, canDraft: true, canSend: true };
    findGaps(own);
    const c = casesOf("u_kim").find((x) => x.open && x.nextAction === "send")!;
    const draft = draftClaim(own, [c.id]);
    login("u_kim");
    const res = await withoutPost(
      new Request(`http://localhost:3000/api/claims/${draft.id}/without`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ exclude: [c.id] }),
      }),
      { params: Promise.resolve({ id: draft.id }) },
    );
    expect(res.status).toBe(409);
    expect(claimView(own, draft.id).caseIds).toEqual([c.id]);
  });
});
