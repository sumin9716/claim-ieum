/**
 * 화면별 SQL 문장 수와 쓰기 0 (6차 A16·A17 · STACK-SPEC B03 'PG 수용 기준'). 두 드라이버 모두에서 돈다(기본 실행 = SQLite, npm run test:pg = PostgreSQL).
 *   ① 주요 화면(/home, /gaps, /claims)과 입구를 그릴 때(GET) DB 에 쓰지 않고 DDL 도 없다
 *   ② 화면마다 요청당 문장 수를 재서 적는다(DB_BUDGET_OUT 이 있으면 그 파일에 JSON 으로) — 두 드라이버의 수가 같아야 한다(옮김은 문장 수를 바꾸지 않는다)
 *   ③ 화면 하나를 그리는 시간(20번의 p50·p95)을 적는다 — PostgreSQL 에서 /home p95 가 SQLite 보다 얼마나 늘었는지 보고하려고(B03 목표 ≤20ms).
 *      시간은 기계·부하에 따라 흔들리므로 시험은 크게 어긋날 때만(2초) 실패한다. 견준 수치는 보고서에 적는다
 */
import fs from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`NEXT_REDIRECT ${to}`); },
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

import Entrance from "@/app/page";
import ClaimsPage from "@/app/(app)/claims/page";
import Gaps from "@/app/(app)/gaps/page";
import Home from "@/app/(app)/home/page";
import { casesOf, draftClaim, findGaps } from "@/lib/claims";
import { getUser, type Ctx } from "@/lib/core";
import { countStatements, dbDriver, resetDemo } from "@/lib/db";

const DDL = /\b(CREATE|ALTER|DROP|TRUNCATE)\b/i;
const self = (id: string): Ctx => {
  const u = getUser(id)!;
  return { me: u, subject: u, delegation: null, canDraft: true, canSend: true };
};
const SCREENS: Record<string, () => Promise<unknown>> = {
  "/": async () => renderToStaticMarkup(Entrance()),
  "/home": async () => renderToStaticMarkup(await Home()),
  "/gaps": async () => renderToStaticMarkup(await Gaps({ searchParams: Promise.resolve({}) })),
  "/claims": async () => renderToStaticMarkup(await ClaimsPage()),
};
const result: Record<string, unknown> = { driver: "", screens: {} };

beforeAll(() => {
  resetDemo();
  for (const id of ["u_kim", "u_lee"]) findGaps(self(id));
  // 작성 중 청구서 하나 — /claims·/home 이 그것까지 그리게
  const c = casesOf("u_kim").find((x) => x.hospitalName === "달구벌대학교병원" && x.date === "2026-04-16");
  draftClaim(self("u_kim"), [c!.id]);
  jar.cookies.set("sid", "u_kim");
  result.driver = dbDriver();
});

describe("화면별 문장 수 · 쓰기 0", () => {
  for (const [route, draw] of Object.entries(SCREENS)) {
    it(`${route}: GET 이 쓰지 않고(DDL 0) 문장 수가 정해져 있다`, async () => {
      await draw(); // 연결·첫 그리기
      const { statements, writes } = await countStatements(draw);
      expect(writes).toEqual([]);
      expect(statements.filter((s) => DDL.test(s))).toEqual([]);
      expect(statements.length).toBeGreaterThan(0);
      const again = await countStatements(draw);
      expect(again.statements.length).toBe(statements.length);
      const ms: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t0 = performance.now();
        await draw();
        ms.push(performance.now() - t0);
      }
      ms.sort((a, b) => a - b);
      const p50 = ms[9], p95 = ms[18];
      (result.screens as Record<string, unknown>)[route] = { statements: statements.length, p50: Math.round(p50 * 10) / 10, p95: Math.round(p95 * 10) / 10 };
      expect(p95).toBeLessThan(2000);
    });
  }
  it("수치를 적는다", () => {
    console.log(`[db.budget] ${JSON.stringify(result)}`);
    if (process.env.DB_BUDGET_OUT) fs.writeFileSync(process.env.DB_BUDGET_OUT, JSON.stringify(result, null, 2));
    expect(Object.keys(result.screens as object)).toHaveLength(Object.keys(SCREENS).length);
  });
});
