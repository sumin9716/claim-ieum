/**
 * 6차 A16·A19 — 시연 화면 정비:
 *   - 가상 기관·실험실 화면은 모두 첫 화면 맨 위에 '가상' 띠와 "실제 ○○와 연결되지 않습니다"가 있다 (모든 page 가 그 틀 아래에 있다)
 *   - 우체국보험 접수함의 시연 안내 — 실제 시간이 아님을 먼저 밝힌다
 *   - 입구의 '진료 한 건의 여정' — 단계마다 그 화면으로, 실제 기관 로고·이미지 없음
 *   - 입구 스위치: DEMO_CONSOLES=off 면 가상 기관으로 가는 길을 감추고, DEMO_OPERATOR_TOKEN 이 있으면 되돌리기 단추를 감춘다
 */
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NOT_FOUND"); },
  redirect: (to: string) => { throw new Error(`NEXT_REDIRECT ${to}`); },
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

import Entrance from "@/app/page";
import HospitalLayout from "@/app/hospital/layout";
import InsurerLayout from "@/app/insurer/layout";
import LabLayout from "@/app/lab/layout";
import Silson24Layout from "@/app/silson24/layout";
import InsurerInbox from "@/app/insurer/page";
import { resetDemo } from "@/lib/db";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const ROOT = path.resolve(import.meta.dirname, "..");

beforeEach(() => resetDemo());
afterEach(() => vi.unstubAllEnvs());

describe("'가상' 띠", () => {
  const MARK = "@@본문@@";
  const layouts = [
    ["/hospital", HospitalLayout, "실제 병원·약국 전산과 연결되지 않습니다"],
    ["/silson24", Silson24Layout, "실제 실손24·보험개발원과 연결되지 않습니다"],
    ["/insurer", InsurerLayout, "실제 우체국보험·우체국금융개발원과 연결되지 않습니다"],
    ["/lab", LabLayout, "가상 서식"],
  ] as const;

  it.each(layouts)("%s 의 틀: 본문보다 먼저 '가상' 표시와 연결되지 않는다는 말", (_p, Layout, notice) => {
    const html = renderToStaticMarkup(createElement(Layout, { children: MARK }));
    const t = text(html);
    const band = t.search(/(^| )(실험실 · )?가상 /);
    expect(band).toBeGreaterThanOrEqual(0);
    expect(t.indexOf(notice)).toBeGreaterThan(band);
    expect(t.indexOf(notice)).toBeLessThan(t.indexOf(MARK));
    expect(t).toContain("청구이음 입구로");
    // 실제 기관의 로고·그림을 쓰지 않는다
    expect(html).not.toMatch(/<img\b/i);
  });

  it("가상 기관·실험실의 모든 화면(page·not-found)은 그 틀 아래에 있다 — 틀 없이 열리는 화면이 없다", () => {
    const pages: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/^(page|not-found)\.tsx$/.test(e.name)) pages.push(path.relative(ROOT, p));
      }
    };
    for (const top of ["hospital", "silson24", "insurer", "lab"]) {
      const layout = fs.readFileSync(path.join(ROOT, "src/app", top, "layout.tsx"), "utf8");
      expect(layout, top).toMatch(/<(ConsoleShell|LabShell)\b/);
      walk(path.join(ROOT, "src/app", top));
    }
    expect(pages.length).toBeGreaterThanOrEqual(10);
    // 하위 폴더가 자기 layout 으로 틀을 바꾸지 않는다
    for (const p of pages) {
      let dir = path.dirname(path.join(ROOT, p));
      while (!/src\/app\/(hospital|silson24|insurer|lab)$/.test(dir)) {
        expect(fs.existsSync(path.join(dir, "layout.tsx")), `${p} 위에 다른 layout`).toBe(false);
        dir = path.dirname(dir);
      }
    }
  });
});

describe("우체국보험 접수함의 시연 안내", () => {
  it("실제 시간이 아님을 먼저 밝히고, 보내기 전에 옆 창에 열어 두라고, 20초·60초·담당자 확인(모의)을 말한다", () => {
    const t = text(renderToStaticMarkup(InsurerInbox()));
    const guide = t.indexOf("시연 안내");
    expect(guide).toBeGreaterThanOrEqual(0);
    // 접수 현황(숫자 칸)보다 먼저 — 화면 위쪽
    expect(guide).toBeLessThan(t.indexOf("지급액 합계"));
    expect(t).toContain("실제 시간이 아니에요");
    expect(t).toContain("‘보내기’를 누르기 전에 이 화면을 옆 창에 열어 두세요");
    expect(t).toMatch(/20초 뒤 ‘심사 중’ → 60초 뒤 ‘지급 완료’/);
    expect(t).toContain("‘담당자 확인 필요(모의)’");
    expect(t).toContain("10분 넘게");
    expect(t).toContain("모의 규칙");
  });
});

describe("입구", () => {
  it("'진료 한 건의 여정': 수납 → 기록 → 찾기 → 서류 → 청구 → 접수 → 지급, 바깥 기관 단계는 그 가상 화면으로", () => {
    const html = renderToStaticMarkup(Entrance());
    const t = text(html);
    const steps = ["병원 창구에서 진료비를 내요", "결제와 진료 기록이 남아요", "놓친 보험금을 찾아요", "서류를 모아요", "청구서를 만들고 본인이 보내요", "보험사가 접수하고 심사해요", "보험금이 본인 계좌로 들어와요"];
    let at = t.indexOf("진료 한 건의 여정");
    expect(at).toBeGreaterThanOrEqual(0);
    for (const s of steps) {
      const i = t.indexOf(s, at);
      expect(i, s).toBeGreaterThan(at);
      at = i;
    }
    for (const href of ["/hospital", "/silson24", "/lab", "/insurer"]) expect(html).toContain(`href="${href}"`);
    expect(t).toContain("바깥의 기관은 모두 가상이에요");
    expect(html).not.toMatch(/<img\b/i);
  });

  it("DEMO_CONSOLES=off: 가상 기관으로 가는 링크·병원 시나리오·되돌리기를 감춘다 (여정 글은 남는다)", () => {
    vi.stubEnv("DEMO_CONSOLES", "off");
    const html = renderToStaticMarkup(Entrance());
    for (const href of ["/hospital", "/silson24", "/insurer", "/lab"]) expect(html).not.toContain(`href="${href}"`);
    const t = text(html);
    expect(t).not.toContain("시연 자료를 처음으로 되돌려요");
    expect(t).not.toContain("병원에서 새로 수납");
    expect(t).toContain("진료 한 건의 여정");
    expect(t).toContain("김영자 님으로 시작하기");
  });

  it("DEMO_OPERATOR_TOKEN 이 있으면 되돌리기 단추 대신 '운영자만' 안내", () => {
    expect(text(renderToStaticMarkup(Entrance()))).toContain("시연 자료 처음으로 되돌리기");
    vi.stubEnv("DEMO_OPERATOR_TOKEN", "operator-secret-0123456789");
    const t = text(renderToStaticMarkup(Entrance()));
    expect(t).not.toContain("시연 자료 처음으로 되돌리기");
    expect(t).toContain("시연 자료 되돌리기는 운영자만 할 수 있게 해 두었어요");
  });
});
