/**
 * 병원 환자용 자체 앱(가상) 화면의 제목 구조 (v3 2차 검토 R2-7 · ux-12 c).
 * 다른 가상 기관 화면처럼 화면 제목이 h1 하나이고, 앱 안의 단계 제목(본인확인·내 진료내역·진료 서류)은 h2 여야 한다.
 * 서버 컴포넌트를 직접 불러 나온 요소 트리를 정적 HTML 로 그려 본다.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); } }));
import PatientApp from "@/app/hospital/[id]/app/page";
import { resetDemo } from "@/lib/db";
import { visitsAt } from "@/lib/hospital";

const CLINIC = "37300015"; // 수성튼튼정형외과의원 (자체 앱 있음)

async function html(id: string, q: Record<string, string> = {}) {
  const el = await PatientApp({ params: Promise.resolve({ id }), searchParams: Promise.resolve(q) });
  return renderToStaticMarkup(el);
}
const tags = (s: string, t: string) => [...s.matchAll(new RegExp(`<${t}[^>]*>(.*?)</${t}>`, "g"))].map((m) => m[1].replace(/<[^>]+>/g, ""));

beforeAll(() => resetDemo());

describe("환자용 자체 앱 화면의 제목", () => {
  it("본인확인 단계: h1 이 하나 있고 병원 이름과 '환자용 자체 앱'을 말한다. 단계 제목은 h2", async () => {
    const s = await html(CLINIC);
    const h1 = tags(s, "h1");
    expect(h1).toHaveLength(1);
    expect(h1[0]).toContain("수성튼튼정형외과의원");
    expect(h1[0]).toContain("환자용 자체 앱");
    expect(tags(s, "h2").some((t) => t.includes("본인확인"))).toBe(true);
  });

  it("내 진료내역과 서류 단계에서도 h1 은 하나다", async () => {
    const v = visitsAt(CLINIC).find((x) => x.patientName === "정만복")!;
    for (const q of [{ p: "u_jung" }, { p: "u_jung", v: v.id }] as Record<string, string>[]) {
      const s = await html(CLINIC, q);
      expect(tags(s, "h1"), JSON.stringify(q)).toHaveLength(1);
      expect(tags(s, "h2").length, JSON.stringify(q)).toBeGreaterThan(0);
    }
  });

  it("자체 앱이 없는 병원 안내 화면에도 h1 이 있다", async () => {
    const s = await html("37200026"); // 칠곡효사랑병원
    expect(tags(s, "h1")).toHaveLength(1);
  });
});
