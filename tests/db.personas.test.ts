/**
 * 가상 인물의 휴대전화 번호 (v3 2차 검토 R2-15 · fidelity-12).
 * 010-1111-000x 는 실제로 배정될 수 있는 모양이라, 배정되지 않는 모양(010-0000-xxxx)으로 바꿨다.
 * 가족 연결 요청은 번호로 어르신을 찾으므로 번호가 서로 달라야 하고, 가린 표시(010-****-0001)도 그대로 돼야 한다.
 */
import { describe, expect, it } from "vitest";
import { PERSONAS } from "@/lib/personas";
import { getUser, maskPhone, requestDelegation } from "@/lib/core";
import { resetDemo } from "@/lib/db";

describe("가상 인물 휴대전화", () => {
  it("모두 배정되지 않는 모양 010-0000-xxxx 이고 서로 다르다", () => {
    for (const p of PERSONAS) expect(p.phone, p.name).toMatch(/^010-0000-\d{4}$/);
    expect(new Set(PERSONAS.map((p) => p.phone)).size).toBe(PERSONAS.length);
  });

  it("가린 표시는 끝 네 자리만 남긴다", () => {
    expect(maskPhone("010-0000-0001")).toBe("010-****-0001");
  });

  it("가족이 그 번호로 어르신에게 연결을 요청할 수 있다", () => {
    resetDemo();
    const park = getUser("u_park")!;
    const kim = PERSONAS.find((p) => p.id === "u_kim")!;
    expect(() => requestDelegation(park, kim.phone, "아들", "view")).not.toThrow();
  });
});
