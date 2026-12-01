/**
 * 청구이음 화면 문구의 v3 검토 회귀 테스트 (화면이 함께 쓰는 순수 함수와 상태 없는 부품):
 *   fidelity-3  입원 기한을 퇴원일부터 센 것은 모의 규칙이라고 밝힌다
 *   fidelity-5  찾기 결과·읽어 주기의 어림 단서
 *   fidelity-10 '다음 할 일'의 기한 문장이 하루 앞당겨 말하지 않는다
 *   fidelity-13 비급여 주사 특약 미가입 — 항암제·항생제 주사는 기본 보장
 *   ux-10       일부 건만 서류로 확인됐을 때의 덧말
 *   ux-11       없는 주소의 한국어 화면
 *   ux-12(d)    글씨 크기 단추가 '누르면 무엇이 되는지'를 말한다
 *   TODO        /gaps/[id] 계산 줄의 쉬운 말 · '가족이 한 일'(감사 기록) · 알림 링크가 어르신 자료를 여는가
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { ESTIMATE_CAVEAT, RIDER_MISSING, deadlineBasis, deadlineHint, estimateNote, fixJosa } from "@/components/cases/text";
import { familyActs, isSubjectPath } from "@/components/flow/text";
import { Calc } from "@/components/cases/parts";
import { fontSizeLabel } from "@/components/Actions";
import NotFound from "@/app/not-found";
import type { Estimate } from "@/lib/types";

const est = (exact: boolean) => ({ estimate: { exact } });

describe("ux-10 받을 돈 합계의 덧말", () => {
  it("하나도 확인하지 않았으면 '서류를 읽기 전의 어림'", () => {
    expect(estimateNote([est(false), est(false)])).toBe("서류를 읽기 전의 어림이에요. 영수증을 읽으면 정확해져요.");
  });
  it("일부만 확인했으면 몇 건이 확인됐는지 말한다", () => {
    expect(estimateNote([est(true), est(false), est(true)])).toBe("3건 가운데 2건은 서류로 확인한 금액이고, 나머지 1건은 서류를 읽기 전의 어림이에요.");
  });
  it("모두 확인했거나 건이 없으면 덧말이 없다", () => {
    expect(estimateNote([est(true)])).toBeNull();
    expect(estimateNote([])).toBeNull();
  });
});

describe("fidelity-10 '다음 할 일'의 기한 문장", () => {
  it("남은 날과 기한일을 함께 말하고, 'N일 뒤면 청구할 수 없어요'라고 하지 않는다", () => {
    const t = deadlineHint("수성튼튼정형외과의원", "2027-01-12", 46);
    expect(t).toBe("수성튼튼정형외과의원 진료는 2027년 1월 12일까지 청구할 수 있어요(46일 남음).");
    expect(t).not.toContain("뒤면");
  });
  it("0 이면 오늘이 마지막 날이다 (rules/deadline: 0 이면 오늘까지)", () => {
    expect(deadlineHint("가", "2026-11-27", 0)).toContain("오늘(2026년 11월 27일)까지 청구할 수 있어요");
  });
});

describe("fidelity-3 청구 기한의 기준", () => {
  it("입원은 퇴원일부터 센 모의 규칙이라고 밝힌다", () => {
    const t = deadlineBasis("inpatient");
    expect(t).toContain("퇴원한 날부터");
    expect(t).toContain("모의 규칙");
    expect(t).toContain("더 이를 수 있으니");
  });
  it("외래는 진료받은 날부터", () => {
    expect(deadlineBasis("outpatient")).toContain("진료받은 날부터");
    expect(deadlineBasis("outpatient")).not.toContain("퇴원");
  });
});

describe("fidelity-13 비급여 주사 특약 미가입", () => {
  it("항암제·항생제 주사는 기본 보장이라고 적는다", () => {
    expect(RIDER_MISSING.injection).toContain("항암제·항생제 주사는 기본 보장");
    expect(RIDER_MISSING.injection).not.toBe("가입하지 않았어요 (보험금이 나오지 않아요)");
  });
});

describe("fidelity-5 어림 단서", () => {
  it("서류와 심사에 따라 달라질 수 있다고 말한다", () => {
    expect(ESTIMATE_CAVEAT).toContain("어림");
    expect(ESTIMATE_CAVEAT).toContain("달라질 수");
  });
});

describe("조사 다듬기 (화면과 본체가 한 규칙)", () => {
  it("받침에 맞는 조사", () => {
    expect(fixJosa("통원확인서이(가) 필요해요")).toBe("통원확인서가 필요해요");
    expect(fixJosa("영수증은(는) 있어요")).toBe("영수증은 있어요");
  });
});

describe("/gaps/[id] 계산 줄은 쉬운 말", () => {
  it("'공제'·'급여' 대신 '내가 내는 몫'·'건강보험이 되는 진료'", () => {
    const estimate: Estimate = {
      low: 8_000, high: 8_000, exact: true, notes: [],
      lines: [
        { label: "급여 본인부담 (영수증)", amount: 20_000 },
        { label: "통원 공제 (1만원과 20% 가운데 큰 금액)", amount: -10_000 },
        { label: "예상 보험금", amount: 8_000 },
      ],
    } as unknown as Estimate;
    const html = renderToStaticMarkup(createElement(Calc, { paid: 20_000, estimate, planLabel: null }));
    expect(html).toContain("건강보험이 되는 진료");
    expect(html).toContain("통원 — 내가 내는 몫");
    expect(html).not.toContain("통원 공제");
  });
});

describe("ux-11 없는 주소", () => {
  it("한국어 안내와 돌아갈 링크", () => {
    const html = renderToStaticMarkup(createElement(NotFound));
    expect(html).toContain("찾는 화면이 없어요");
    expect(html).toContain('href="/home"');
    expect(html).toContain('href="/"');
  });
});

describe("ux-12(d) 글씨 크기 단추", () => {
  it("단추 글은 누르면 되는 크기를, 접근 이름은 지금 크기도 말한다", () => {
    expect(fontSizeLabel(0).text).toBe("글씨 크게");
    expect(fontSizeLabel(1).text).toBe("글씨 더 크게");
    expect(fontSizeLabel(2).text).toBe("글씨 보통으로");
    // (6차 A03 · S10) 접근 이름은 보이는 글로 시작한다 — 전에는 '글씨 크기 바꾸기 — 지금 아주 크게, 누르면 보통'이라
    // 음성 조작('글씨 보통으로 눌러')이 단추를 찾지 못했다(axe label-content-name-mismatch). 지금 크기를 함께 말하는 뜻은 그대로다
    expect(fontSizeLabel(2).aria).toBe("글씨 보통으로 — 지금 아주 크게");
    for (const i of [0, 1, 2]) expect(fontSizeLabel(i).aria.startsWith(fontSizeLabel(i).text)).toBe(true);
  });
});

describe("'가족이 한 일' (감사 기록)", () => {
  const rows = [
    { at: "2026-11-27T05:00:00.000Z", actorId: "u_choi", actorName: "최은서", action: "doc.upload", detail: "d_1 visit_cert ok source=photo conf=90 case=gc_1" },
    { at: "2026-11-27T04:59:00.000Z", actorId: "u_lee", actorName: "이순돌", action: "doc.upload", detail: "d_2 receipt ok" },
    { at: "2026-11-27T04:58:00.000Z", actorId: "system", actorName: "청구이음", action: "claim.review", detail: "cl_1" },
    { at: "2026-11-27T04:57:00.000Z", actorId: "u_choi", actorName: "최은서", action: "acting.start", detail: "" },
    { at: "2026-11-27T04:56:00.000Z", actorId: "u_choi", actorName: "최은서", action: "doc.upload", detail: "d_3 receipt rejected duplicate-image" },
    { at: "2026-11-27T04:55:00.000Z", actorId: "u_choi", actorName: "최은서", action: "claim.draft", detail: "cl_2 cases=gc_1" },
  ];
  it("본인과 청구이음이 한 일은 빼고, 가족이 한 일을 쉬운 말로", () => {
    const acts = familyActs(rows, "u_lee");
    expect(acts.map((a) => a.what)).toEqual([
      "통원확인서 사진을 올렸어요", "내 화면에 들어와 봤어요", "영수증 사진을 올렸어요 (쓸 수 없는 서류였어요)", "청구서를 준비했어요",
    ]);
    expect(acts.every((a) => a.who === "최은서")).toBe(true);
    // 내부 번호는 보여 주지 않는다
    expect(JSON.stringify(acts)).not.toMatch(/d_1|cl_2|gc_1/);
  });
});

describe("알림 링크가 그 사람의 자료를 여는가", () => {
  it("받을 돈·청구 화면은 어르신 화면에서 열면 그분의 자료가 된다", () => {
    for (const h of ["/gaps", "/gaps/gc_1", "/claims", "/claims/cl_1", "/claim/cl_1", "/home", "/upload"]) expect(isSubjectPath(h)).toBe(true);
    for (const h of ["/family", "/alerts", "/claimsx", "/"]) expect(isSubjectPath(h)).toBe(false);
  });
});
