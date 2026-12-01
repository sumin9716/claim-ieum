/**
 * 요청 입구의 경로 표 (6차 A13·A16). 본문 한도·받는 형식·요청 수 제한·가상 기관 경로를 **한 곳**에서 정한다.
 * 이 표를 읽는 곳은 둘뿐이다 — src/proxy.ts(모든 요청의 첫 관문)와 src/lib/http.ts 의 handler(청구이음 API).
 * route 파일은 이 표를 모르고, 바꿀 일도 없다.
 *
 * 순수한 값과 함수만 둔다(DB·node 전용 모듈을 끌어오지 않는다) — proxy 에서도 읽기 때문이다.
 * 숫자는 모두 **모의 규칙**이다(실제 서비스의 값이 아니다). 근거는 아래 각 상수의 주석.
 */

/** 본문의 형식 */
export type BodyKind = "json" | "multipart";

/** 요청 수 제한의 묶음 이름 — 환경변수 RATE_LIMIT_<이름 대문자> 로 바꾼다 (limits/config.ts) */
export type RateKey = "upload" | "assistant" | "find";

export interface RouteRule {
  /** 로그·지표에 적는 경로 이름 (번호 칸은 [id]) */
  name: string;
  /**
   * 쓰기 요청(POST·PUT·PATCH·DELETE)의 본문: 받는 형식과 한도(바이트). selfCount 면 route 가 스트림을 직접 세며 읽으므로 handler 가 미리 받아 두지 않는다.
   * tooLarge: 한도를 넘었을 때의 안내(없으면 '보낸 내용이 너무 커요.')
   */
  body: { kinds: BodyKind[]; max: number; selfCount?: boolean; tooLarge?: string };
  /** 이 방법의 요청을 사람(로그인한 사람)마다 센다 */
  rate?: { methods: string[]; key: RateKey };
  /** 가상 기관·실험실·시연 도우미 — DEMO_CONSOLES=off 면 없는 주소(404) */
  console?: boolean;
  /** 운영자 토큰(DEMO_OPERATOR_TOKEN)이 있으면 'Authorization: Bearer <토큰>' 을 요구한다 */
  operator?: boolean;
}

/** JSON 본문 한도 64KB (모의 규칙 — 청구이음 API 의 가장 큰 JSON 은 도우미 대화 기록으로 수 KB 다) */
export const JSON_MAX = 64 * 1024;
/** 사진 한 장 10MB + multipart 머리·경계 몫 64KB — 서류 올리기(api/docs)·실험실(api/lab/read)의 기존 한도와 같다 */
export const UPLOAD_MAX = 10 * 1024 * 1024 + 64 * 1024;
/** 사진이 한도를 넘었을 때의 안내 (서류 올리기 route 의 말과 같다) */
export const PHOTO_TOO_LARGE = "사진이 너무 커요. 10MB 이하로 올려 주세요.";

const JSON_ONLY = { kinds: ["json"] as BodyKind[], max: JSON_MAX };

/**
 * 가상 기관·실험실 화면의 경로 머리 (DEMO_CONSOLES=off 면 404).
 * /mydata 는 아직 없는 화면이지만 생기면 같은 스위치를 따른다.
 */
export const CONSOLE_PAGES = ["/hospital", "/silson24", "/insurer", "/lab", "/mydata"];

interface Entry extends Partial<RouteRule> {
  test: RegExp;
}

/** 위에서부터 처음 맞는 줄을 쓴다. 맞는 줄이 없으면 기본(JSON 64KB, 제한 없음) */
const TABLE: Entry[] = [
  // ── 서류 올리기: 사진 10MB. route 가 본문을 세며 읽는다(크기를 밝히지 않은 chunked 도) ─────────────
  { test: /^\/api\/docs$/, name: "/api/docs", body: { kinds: ["multipart"], max: UPLOAD_MAX, selfCount: true, tooLarge: PHOTO_TOO_LARGE }, rate: { methods: ["POST"], key: "upload" } },
  // ── 시연 도우미: 가상 서류를 사진처럼 만들어 올린다 → 판독(OCR)을 돌리므로 서류 올리기와 같은 묶음으로 센다 ──
  { test: /^\/api\/demo\/(photo|hospital-app|wrong-doc)$/, console: true, rate: { methods: ["POST"], key: "upload" } },
  { test: /^\/api\/demo\/(reset|prepare)$/, console: true, operator: true },
  { test: /^\/api\/demo(\/|$)/, console: true },
  // ── 도우미·찾기 ────────────────────────────────────────────────────────
  { test: /^\/api\/assistant$/, rate: { methods: ["POST"], key: "assistant" } },
  { test: /^\/api\/gaps$/, rate: { methods: ["POST"], key: "find" } },
  // ── 가상 기관·실험실 API (로그인 없음 — handler 를 거치지 않으므로 proxy 가 본문 한도를 지킨다) ─────────
  { test: /^\/api\/lab\/read$/, name: "/api/lab/read", console: true, body: { kinds: ["json", "multipart"], max: UPLOAD_MAX, selfCount: true, tooLarge: PHOTO_TOO_LARGE } },
  { test: /^\/api\/(hospital|insurer|lab)(\/|$)/, console: true },
];

/** 주소의 한 칸이 번호처럼 보이면 [id] 로 (숫자·밑줄·% 가 있거나 25자 넘게 길면) — 로그에 개인 번호를 남기지 않는다 */
const ID_LIKE = /[0-9_%]|^.{25,}$/;

/** 로그에 적을 경로 이름: /api/claims/cl_1a2b/send → /api/claims/[id]/send (물음표 뒤는 버린다) */
export function routeName(pathname: string): string {
  const path = pathname.split("?")[0] || "/";
  return path
    .split("/")
    .map((seg) => (seg && ID_LIKE.test(seg) ? "[id]" : seg))
    .join("/") || "/";
}

/** 그 경로의 규칙 (맞는 줄이 없어도 기본값을 채워 돌려준다) */
export function ruleFor(pathname: string): RouteRule {
  const hit = TABLE.find((e) => e.test.test(pathname));
  return {
    name: hit?.name ?? routeName(pathname),
    body: hit?.body ?? JSON_ONLY,
    ...(hit?.rate ? { rate: hit.rate } : {}),
    ...(hit?.console ? { console: true } : {}),
    ...(hit?.operator ? { operator: true } : {}),
  };
}

/** 가상 기관·실험실·시연 경로인가 (화면·API 모두) */
export function isConsolePath(pathname: string): boolean {
  if (CONSOLE_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return true;
  return pathname.startsWith("/api/") && ruleFor(pathname).console === true;
}

/** 본문을 바꾸는 요청인가 */
export const isWrite = (method: string): boolean => method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
