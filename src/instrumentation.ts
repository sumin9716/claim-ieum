/**
 * 서버가 뜰 때 한 번 (Next.js instrumentation). 6차 A04: '때가 된 일'(claims.settleDueClaims)을 서버 안에서 30초마다 돌린다 —
 * 누가 화면을 열지 않아도 지급 알림·기한 알림이 가게.
 *
 * Node.js 런타임에서만 돈다(Edge 에는 DB 가 없다). import 를 `NEXT_RUNTIME === "nodejs"` 조건 안에 두어야 Edge 묶음에 서버 전용 모듈
 * (node:sqlite·sharp·resvg)이 들어가지 않는다(Next.js 문서의 방식). 빌드 중에는 돌지 않는다. 개발 서버가 모듈을 다시 읽어도(HMR) 타이머는
 * 하나다(claims/ticker.ts 가 globalThis 에 하나만 둔다). vitest 는 이 파일을 부르지 않는다.
 * 주기는 SETTLE_TICK_MS(기본 30000, 0 이면 끔)로 바꿀 수 있다.
 * 먼저 시작할 때 설정 검사(obs.assertStartup — DEMO_TODAY 같은 값이 잘못이면 한국어로 멈춘다, 경고는 로그로)를 한다.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.NEXT_PHASE === "phase-production-build") return;
    const { assertStartup } = await import("./lib/obs");
    assertStartup();
    const { startDueTicker } = await import("./lib/claims/ticker");
    startDueTicker();
  }
}
