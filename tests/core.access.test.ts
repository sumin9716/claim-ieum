/**
 * 바탕(core·session·http·format)의 v3 검토 회귀 테스트:
 *   access-2  연결이 끊긴 뒤 남은 acting 쿠키 · access-4 전화번호로 이름이 드러남 · access-5 거절·해제 뒤의 반복
 *   access-10 시연 초기화 보호 · access-11 Cache-Control · flow-11 null 본문 · money-10 남은 기한 문구
 *   TODO: auditOf · decideDelegation 의 권한 인자 · markRead · josa
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

/** next/headers 의 cookies() 대역: 테스트가 정한 쿠키를 돌려준다 */
const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));
const nav = vi.hoisted(() => ({ redirected: [] as string[] }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    nav.redirected.push(to);
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

import {
  AppError, activeDelegation, auditOf, decideDelegation, delegationsOf, getUser, markRead, maskPhone, notificationsFor, notify, requestDelegation,
  unreadCount,
} from "@/lib/core";
import { all, resetDemo } from "@/lib/db";
import { daysLeftText, fixJosa, josa } from "@/lib/format";
import { body, handler } from "@/lib/http";
import { getCtx, requireCtx } from "@/lib/session";
import { POST as resetPost } from "@/app/api/demo/reset/route";
import { GET as actingGet } from "@/app/api/acting/route";
import { POST as delegationsPost, GET as delegationsGet } from "@/app/api/delegations/route";
import { PATCH as delegationPatch } from "@/app/api/delegations/[id]/route";
import { POST as notificationsPost } from "@/app/api/notifications/route";
import { POST as gapsPost } from "@/app/api/gaps/route";

const login = (id: string | null, acting?: string) => {
  jar.cookies.clear();
  if (id) jar.cookies.set("sid", id);
  if (acting) jar.cookies.set("acting", acting);
};
const req = (url: string, init: RequestInit & { json?: unknown } = {}) => {
  const { json, ...rest } = init;
  return new Request(`http://localhost:3000${url}`, json === undefined ? rest : {
    ...rest, body: JSON.stringify(json), headers: { "content-type": "application/json", ...(rest.headers ?? {}) },
  });
};
const statusOf = (fn: () => unknown): number => {
  try {
    fn();
  } catch (e) {
    if (e instanceof AppError) return e.status;
    throw e;
  }
  return 0;
};
const notes = (userId: string) => notificationsFor(userId).map((n) => n.title);

beforeEach(() => {
  resetDemo();
  jar.cookies.clear();
  nav.redirected = [];
});

describe("access-2 — 가족 연결이 끊긴 뒤 남은 어르신 화면 쿠키", () => {
  const connect = () => {
    const han = getUser("u_han")!, kim = getUser("u_kim")!;
    const id = requestDelegation(han, kim.phone, "이웃", "claim");
    decideDelegation(kim, id, "approve");
    return { han, kim, id };
  };

  it("연결이 살아 있으면 어르신 화면, 끊기면 표시가 붙고 API 는 403 과 함께 쿠키를 지운다 (내 계정으로 조용히 바뀌지 않는다)", async () => {
    const { kim, id } = connect();
    login("u_han", "u_kim");
    expect(await getCtx()).toMatchObject({ subject: { id: "u_kim" }, canDraft: true, canSend: false });
    expect((await getCtx())!.actingExpired).toBeUndefined();

    decideDelegation(kim, id, "revoke");
    const ctx = (await getCtx())!;
    expect(ctx).toMatchObject({ actingExpired: true, subject: { id: "u_han" } });

    // 끊긴 뒤 열어 둔 화면에서 찾기·서류 올리기를 눌러도 내(u_han) 계정에서 처리하지 않는다
    const before = all<{ n: number }>("SELECT COUNT(*) AS n FROM ci_docs")[0].n;
    const run = handler(() => ({ shouldNot: "run" }));
    const res = await run();
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain("가족 연결이 끊어져");
    expect(res.headers.get("set-cookie") ?? "").toMatch(/acting=;/);
    const gaps = await gapsPost(req("/api/gaps", { method: "POST", json: { consents: ["card", "history", "s24"] } }));
    expect(gaps.status).toBe(403);
    expect(all<{ n: number }>("SELECT COUNT(*) AS n FROM ci_docs")[0].n).toBe(before);
    expect(all<{ n: number }>("SELECT COUNT(*) AS n FROM ci_cases WHERE userId = 'u_han'")[0].n).toBe(0);
  });

  it("화면(requireCtx)은 쿠키를 지우는 주소를 거쳐 가족 화면으로 보낸다", async () => {
    const { kim, id } = connect();
    decideDelegation(kim, id, "revoke");
    login("u_han", "u_kim");
    await expect(requireCtx()).rejects.toThrow(/NEXT_REDIRECT/);
    expect(nav.redirected).toEqual(["/api/acting?ended=1"]);
    const res = await actingGet(req("/api/acting?ended=1"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://localhost:3000/family?acting=ended");
    expect(res.headers.get("set-cookie") ?? "").toMatch(/acting=;/);
  });

  it("쿠키가 없는 본인 화면은 그대로다", async () => {
    login("u_han");
    expect(await getCtx()).toMatchObject({ subject: { id: "u_han" }, canSend: true });
    expect((await getCtx())!.actingExpired).toBeUndefined();
    await expect(requireCtx()).resolves.toMatchObject({ me: { id: "u_han" } });
  });
});

describe("access-11 · flow-11 — handler() 응답과 본문", () => {
  it("성공·AppError·로그인 안 함 모두 Cache-Control: private, no-store", async () => {
    login("u_kim");
    const ok = await handler(() => ({ name: "김영자" }))();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
    const bad = await handler(() => { throw new AppError("없어요", 404); })();
    expect(bad.status).toBe(404);
    expect(bad.headers.get("cache-control")).toBe("private, no-store");
    login(null);
    const anon = await handler(() => 1)();
    expect(anon.status).toBe(401);
    expect(anon.headers.get("cache-control")).toBe("private, no-store");
  });

  it("본문이 null·배열·숫자·글자면 500 이 아니라 400 이다", async () => {
    for (const raw of ["null", "[]", "3", '"x"', "{"]) {
      const r = new Request("http://localhost/x", { method: "POST", body: raw, headers: { "content-type": "application/json" } });
      await expect(body(r)).rejects.toMatchObject({ status: 400, message: "요청 형식이 올바르지 않아요." });
    }
    await expect(body(new Request("http://localhost/x", { method: "POST", body: "{\"a\":1}" }))).resolves.toEqual({ a: 1 });
    login("u_kim");
    const res = await gapsPost(new Request("http://localhost/api/gaps", { method: "POST", body: "null", headers: { "content-type": "application/json" } }));
    expect(res.status).toBe(400);
  });
});

describe("access-4 — 전화번호만으로 이름·사용자 번호가 드러나지 않는다", () => {
  it("가입한 번호와 가입하지 않은 번호의 요청 응답이 같고, 허락 전에는 이름 대신 가린 번호만 보인다", async () => {
    login("u_yoon");
    const known = await delegationsPost(req("/api/delegations", { method: "POST", json: { phone: "010-0000-0004", relation: "손녀", scope: "view" } }));
    const unknown = await delegationsPost(req("/api/delegations", { method: "POST", json: { phone: "010-9999-0004", relation: "손녀", scope: "view" } }));
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    const [a, b] = [await known.json(), await unknown.json()];
    expect(Object.keys(a)).toEqual(Object.keys(b));
    expect(a.id).toMatch(/^d_/);
    expect(b.id).toMatch(/^d_/);

    const list = await (await delegationsGet()).json() as { id: string; seniorId: string; seniorName: string; maskedPhone?: string; status: string }[];
    const mine = list.filter((d) => d.id === a.id || d.id === b.id);
    expect(mine).toHaveLength(2);
    for (const d of mine) {
      expect(d.status).toBe("pending");
      expect(d.seniorId).toBe("");
      expect(d.seniorName).toMatch(/^010-\*\*\*\*-0004$/);
      expect(d.maskedPhone).toBe(d.seniorName);
    }
    expect(JSON.stringify(list)).not.toContain("한옥분");
    expect(JSON.stringify(list)).not.toContain("u_han");

    // 어르신 쪽에서는 요청한 가족의 이름이 보이고, 허락하면 그때 요청한 쪽에도 이름이 보인다
    const han = getUser("u_han")!;
    expect(delegationsOf("u_han").find((d) => d.id === a.id)).toMatchObject({ delegateName: "윤서연", seniorName: "한옥분" });
    decideDelegation(han, a.id, "approve");
    expect(delegationsOf("u_yoon").find((d) => d.id === a.id)).toMatchObject({ seniorId: "u_han", seniorName: "한옥분", status: "active" });
    // 가입하지 않은 번호의 요청은 요청한 사람이 취소할 수 있다
    decideDelegation(getUser("u_yoon")!, b.id, "revoke");
    expect(delegationsOf("u_yoon").some((d) => d.id === b.id)).toBe(false);
  });

  it("거절 알림에는 어르신 이름이 가지 않는다 — 가린 번호도 넣지 않는다(6차 A14r 알림 문구 규칙: 전화번호 0)", () => {
    const yoon = getUser("u_yoon")!, han = getUser("u_han")!;
    const id = requestDelegation(yoon, han.phone, "손녀", "view");
    decideDelegation(han, id, "reject");
    const n = notificationsFor("u_yoon")[0];
    // 예전 기대: `${maskPhone(han.phone)} 번호로 보낸 요청이 거절됐어요` — 알림에 (가린) 전화번호를 넣지 않게 바꿨다. 어느 요청인지는 가족 화면에 가린 번호로 보인다
    expect(n.title).toBe("보낸 가족 연결 요청이 거절됐어요");
    expect(`${n.title} ${n.body}`).not.toContain(han.name);
    expect(`${n.title} ${n.body}`).not.toContain(maskPhone(han.phone));
  });

  it("번호는 하이픈이 없어도 같은 사람을 찾고, 본인 번호로는 요청할 수 없다", () => {
    const yoon = getUser("u_yoon")!, han = getUser("u_han")!;
    const id = requestDelegation(yoon, han.phone.replaceAll("-", ""), "손녀", "view");
    expect(delegationsOf("u_han").some((d) => d.id === id)).toBe(true);
    expect(statusOf(() => requestDelegation(yoon, yoon.phone, "나", "view"))).toBe(400);
  });
});

describe("access-5 — 끝난 연결을 다시 끊지 못하고, 거절이 잦으면 더 보내지 못한다", () => {
  it("거절·해제된 요청에 revoke 하면 409, 상태도 알림도 그대로다", () => {
    const park = getUser("u_park")!, jung = getUser("u_jung")!;
    const id = requestDelegation(park, jung.phone, "아들", "view");
    decideDelegation(jung, id, "reject");
    const before = notificationsFor("u_jung").length;
    expect(statusOf(() => decideDelegation(park, id, "revoke"))).toBe(409);
    expect(statusOf(() => decideDelegation(jung, id, "revoke"))).toBe(409);
    expect(all<{ status: string }>("SELECT status FROM delegations WHERE id = ?", id)[0].status).toBe("rejected");
    expect(notificationsFor("u_jung")).toHaveLength(before);

    // 연결했다가 끊은 것을 또 끊어도 409 — '연결이 끊어졌어요' 알림이 한 번만 간다
    const kim = getUser("u_kim")!;
    const id2 = requestDelegation(park, kim.phone, "아들", "claim");
    decideDelegation(kim, id2, "approve");
    decideDelegation(kim, id2, "revoke");
    expect(statusOf(() => decideDelegation(park, id2, "revoke"))).toBe(409);
    expect(statusOf(() => decideDelegation(park, id2, "revoke"))).toBe(409);
    expect(notes("u_kim").filter((t) => t === "가족 연결이 끊어졌어요")).toHaveLength(0);
    expect(notes("u_park").filter((t) => t === "가족 연결이 끊어졌어요")).toHaveLength(1);
  });

  it("기다리는 요청을 가족이 취소하면 어르신께 '요청을 취소했어요'가 간다 (연결이 끊어졌다는 말이 아니다)", () => {
    const park = getUser("u_park")!, jung = getUser("u_jung")!;
    const id = requestDelegation(park, jung.phone, "아들", "view");
    decideDelegation(park, id, "revoke");
    expect(notes("u_jung")[0]).toBe("박지훈 님이 요청을 취소했어요");
    expect(notes("u_jung")).not.toContain("가족 연결이 끊어졌어요");
    // 어르신은 기다리는 요청을 '거절'로 다룬다
    const id2 = requestDelegation(park, jung.phone, "아들", "view");
    expect(statusOf(() => decideDelegation(jung, id2, "revoke"))).toBe(409);
    // 두 사람이 아니면 요청이 있는지도 알려 주지 않는다
    expect(statusOf(() => decideDelegation(getUser("u_kim")!, id2, "revoke"))).toBe(404);
  });

  it("같은 분께 30일 안에 3번 거절되면 더 요청할 수 없다 (어르신께 알림이 쌓이지 않게 — 모의 규칙)", () => {
    const park = getUser("u_park")!, jung = getUser("u_jung")!;
    for (let i = 0; i < 3; i++) decideDelegation(jung, requestDelegation(park, jung.phone, "아들", "view"), "reject");
    const asked = notes("u_jung").filter((t) => t.includes("도와드리고 싶어 해요")).length;
    expect(statusOf(() => requestDelegation(park, jung.phone, "아들", "view"))).toBe(429);
    expect(notes("u_jung").filter((t) => t.includes("도와드리고 싶어 해요"))).toHaveLength(asked);
  });
});

describe("TODO — decideDelegation 의 권한 인자 · auditOf · markRead", () => {
  it("허락할 때 권한을 좁혀 정할 수 있고(API 가 직접 UPDATE 하지 않는다), 감사 기록에 남는다", async () => {
    const yoon = getUser("u_yoon")!;
    const id = requestDelegation(yoon, getUser("u_han")!.phone, "손녀", "claim");
    login("u_han");
    const res = await delegationPatch(req(`/api/delegations/${id}`, { method: "PATCH", json: { action: "approve", scope: "view" } }), { params: Promise.resolve({ id }) });
    expect(res.status).toBe(200);
    expect(activeDelegation("u_han", "u_yoon")).toMatchObject({ scope: "view" });
    const log = auditOf("u_han", 10);
    expect(log[0]).toMatchObject({ actorId: "u_han", actorName: "한옥분", action: "delegation.approve" });
    expect(log.some((a) => a.action === "delegation.scope" && a.detail.includes("claim→view"))).toBe(true);
    expect(log.some((a) => a.action === "delegation.request" && a.actorName === "윤서연")).toBe(true);
    expect(auditOf("u_han", 1)).toHaveLength(1);
    // 이미 정한 요청은 다시 허락·거절할 수 없다
    expect(statusOf(() => decideDelegation(getUser("u_han")!, id, "reject"))).toBe(409);
  });

  it("알림 하나만 읽음으로 — 남의 알림은 바꾸지 못한다", async () => {
    notify("u_kim", "t", "하나", "", "/");
    notify("u_kim", "t", "둘", "", "/");
    const [second, first] = notificationsFor("u_kim");
    expect(unreadCount("u_kim")).toBe(2);
    expect(markRead("u_lee", first.id)).toBe(false);
    expect(markRead("u_kim", first.id)).toBe(true);
    expect(unreadCount("u_kim")).toBe(1);
    login("u_kim");
    await notificationsPost(req("/api/notifications", { method: "POST", json: { id: second.id } }));
    expect(unreadCount("u_kim")).toBe(0);
    notify("u_kim", "t", "셋", "", "/");
    await notificationsPost(req("/api/notifications", { method: "POST" }));
    expect(unreadCount("u_kim")).toBe(0);
  });
});

describe("access-10 — 시연 초기화는 같은 출처에서만", () => {
  const sent = () => all<{ n: number }>("SELECT COUNT(*) AS n FROM notifications")[0].n;
  it("다른 사이트의 Origin · 폼 형식 · cross-site 요청은 403 이고 자료가 그대로다", async () => {
    notify("u_kim", "t", "남아 있어야 함", "", "/");
    const n = sent();
    const foreign = await resetPost(new Request("http://localhost:3000/api/demo/reset", { method: "POST", headers: { origin: "http://evil.example", host: "localhost:3000" } }));
    expect(foreign.status).toBe(403);
    const form = await resetPost(new Request("http://localhost:3000/api/demo/reset", {
      method: "POST", body: "", headers: { "content-type": "application/x-www-form-urlencoded", host: "localhost:3000" },
    }));
    expect(form.status).toBe(403);
    const site = await resetPost(new Request("http://localhost:3000/api/demo/reset", { method: "POST", headers: { "sec-fetch-site": "cross-site", host: "localhost:3000" } }));
    expect(site.status).toBe(403);
    expect(sent()).toBe(n);
  });

  it("같은 화면의 fetch(같은 Origin)와 Origin 없는 스크립트는 되돌린다", async () => {
    notify("u_kim", "t", "지워져야 함", "", "/");
    const n = sent();
    const same = await resetPost(new Request("http://localhost:3000/api/demo/reset", {
      method: "POST", headers: { origin: "http://localhost:3000", host: "localhost:3000", "sec-fetch-site": "same-origin" },
    }));
    expect(same.status).toBe(200);
    expect(sent()).toBeLessThan(n);
    const script = await resetPost(new Request("http://localhost:3000/api/demo/reset", { method: "POST" }));
    expect(script.status).toBe(200);
  });
});

describe("money-10 · 조사", () => {
  it("남은 기한을 달 수로 반올림한 뒤 연·달로 나눈다 ('12달'이 나오지 않는다)", () => {
    expect(daysLeftText(0)).toBe("오늘까지");
    expect(daysLeftText(46)).toBe("46일 남음");
    expect(daysLeftText(90)).toBe("약 3달 남음");
    expect(daysLeftText(359)).toBe("약 1년 남음");
    expect(daysLeftText(365)).toBe("약 1년 남음");
    expect(daysLeftText(400)).toBe("약 1년 1달 남음");
    expect(daysLeftText(729)).toBe("약 2년 남음");
    // 2026-11-27 → 2029-11-07 은 2년 11달 11일
    expect(daysLeftText(1076)).toBe("약 2년 11달 남음");
    expect(daysLeftText(1095)).toBe("약 3년 남음");
    for (let d = 60; d <= 1100; d++) expect(daysLeftText(d)).not.toMatch(/ 12달| 0달/);
  });

  it("josa 는 받침에 맞는 조사를 붙이고, fixJosa 는 '이(가)' 같은 표기를 고친다", () => {
    expect(josa("통원확인서", "이/가")).toBe("통원확인서가");
    expect(josa("입·퇴원확인서", "은/는")).toBe("입·퇴원확인서는");
    expect(josa("처방전", "이/가")).toBe("처방전이");
    expect(josa("세부내역서", "을/를")).toBe("세부내역서를");
    expect(josa("병원", "으로/로")).toBe("병원으로");
    expect(josa("서울", "으로/로")).toBe("서울로");
    expect(josa("63,300원", "이에요/예요")).toBe("63,300원이에요");
    expect(josa("MRI", "이/가")).toBe("MRI이(가)");
    expect(fixJosa("처방전 (없으면 통원확인서)이(가) 더 필요해요")).toBe("처방전 (없으면 통원확인서)가 더 필요해요");
    expect(fixJosa("영수증은(는) 병원이 보내요")).toBe("영수증은 병원이 보내요");
  });
});
