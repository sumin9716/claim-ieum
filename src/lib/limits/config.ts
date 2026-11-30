/**
 * 입구 설정을 환경변수에서 읽는다 (6차 A13·A16). 순수 함수 — proxy 에서도 읽는다. 모두 선택이고, 없으면 기본값이다.
 *
 *   RATE_LIMIT=off                 요청 수 제한을 모두 끈다 (부하 시험·평가용)
 *   RATE_LIMIT_UPLOAD=30           서류 올리기(+시연 사진) 분당 장수. '30/30' 처럼 '분당/한꺼번에' 로도 쓴다. 0 이면 그 묶음만 끔
 *   RATE_LIMIT_ASSISTANT=20/10     도우미 질문
 *   RATE_LIMIT_FIND=10/6           찾기(POST /api/gaps)
 *   DEMO_CONSOLES=on|off           가상 기관·실험실·시연 도우미 화면과 API (기본 on)
 *   DEMO_OPERATOR_TOKEN=...        있으면 '시연 자료 되돌리기'에 'Authorization: Bearer <토큰>' 을 요구하고 입구의 단추를 숨긴다
 */
import type { RateKey } from "./routes";

type Env = Record<string, string | undefined>;

export interface RateConfig {
  /** 분당 채워지는 수 */
  perMin: number;
  /** 한꺼번에 쓸 수 있는 수 (토큰 통의 크기) */
  burst: number;
}

/**
 * 기본 한도 (모의 규칙). 사람마다(로그인한 사람 — 가족이 어르신 화면에서 해도 가족 본인으로) 센다. 토큰 통이라 60초 동안 많게는 burst + perMin 번.
 * 정한 근거: 기본 설정으로 e2e 67단계·10분 대본 리허설·eval:ocr --quick 이 429 를 한 번도 받지 않는 값 가운데 낮은 쪽.
 *   실측(6차, 요청 로그로 사람·묶음별로 셈): e2e 67단계 — 올리기 한 사람 60초에 최대 9번(5초에 4번), 찾기 60초에 2번, 도우미 0번.
 *   10분 대본 리허설(대본보다 6배 빠르게 누름) — 올리기 60초에 4번, 찾기 2번. eval:ocr 은 HTTP 를 거치지 않는다.
 *   - upload 30/30: 위의 세 배 넘게. 본체 시험(tests/claims.upload.async — 한 사람이 몇 초에 21·24장)도 막지 않는다.
 *     같은 사진을 1초에 20번 보내는 몰아치기는 본체의 '한 사람 대기 3장'(claims, 6차 A05)이 먼저 막는다 — 이 한도는 오래 이어지는 남용용.
 *   - assistant 20/10: 사람이 묻고 읽는 속도(한 번에 10초 넘게)보다 넉넉하다. Claude 호출 비용을 묶는 뜻이 크다.
 *   - find 10/6: 찾기는 '다시 찾기'를 누를 때만 — 실측 60초에 2번.
 */
export const RATE_DEFAULTS: Record<RateKey, RateConfig> = {
  upload: { perMin: 30, burst: 30 },
  assistant: { perMin: 20, burst: 10 },
  find: { perMin: 10, burst: 6 },
};

const OFF = new Set(["0", "off", "false", "no"]);
const ON = new Set(["1", "on", "true", "yes"]);

/** '30' · '30/10' → {perMin, burst}. 'off'·'0' → "off". 형식이 틀리면 null */
export function parseRate(raw: string): RateConfig | "off" | null {
  const v = raw.trim().toLowerCase();
  if (OFF.has(v)) return "off";
  const m = /^(\d{1,6})(?:\s*\/\s*(\d{1,6}))?$/.exec(v);
  if (!m) return null;
  const perMin = Number(m[1]);
  const burst = m[2] === undefined ? perMin : Number(m[2]);
  if (perMin <= 0 || burst <= 0) return "off";
  return { perMin, burst };
}

/** 그 묶음의 한도. 끄면 null. 형식이 틀린 값은 기본값으로 (시작 검사 startupCheck 가 따로 알린다) */
export function rateFor(key: RateKey, env: Env = process.env): RateConfig | null {
  const all = env.RATE_LIMIT;
  if (all !== undefined && OFF.has(all.trim().toLowerCase())) return null;
  const raw = env[`RATE_LIMIT_${key.toUpperCase()}`];
  if (raw === undefined || raw.trim() === "") return RATE_DEFAULTS[key];
  const parsed = parseRate(raw);
  if (parsed === "off") return null;
  return parsed ?? RATE_DEFAULTS[key];
}

/** on/off 스위치 값. 형식이 틀리면 null */
export function parseSwitch(raw: string | undefined): boolean | null {
  if (raw === undefined || raw.trim() === "") return null;
  const v = raw.trim().toLowerCase();
  if (ON.has(v)) return true;
  if (OFF.has(v)) return false;
  return null;
}

/** 가상 기관·실험실·시연 도우미를 켜 두는가 (기본 on — 이 저장소는 시연용이다. 운영 배포에서는 off) */
export function consolesEnabled(env: Env = process.env): boolean {
  return parseSwitch(env.DEMO_CONSOLES) ?? true;
}

/** 운영자 토큰. 없으면 null */
export function operatorToken(env: Env = process.env): string | null {
  const t = env.DEMO_OPERATOR_TOKEN?.trim();
  return t ? t : null;
}

/** 'Authorization: Bearer <토큰>' 이 맞는가 (길이가 달라도 시간 차이를 줄이게 끝까지 견준다) */
export function bearerMatches(h: Headers, want: string): boolean {
  const got = (h.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!got) return false;
  let diff = got.length ^ want.length;
  for (let i = 0; i < Math.max(got.length, want.length); i++) diff |= (got.charCodeAt(i) || 0) ^ (want.charCodeAt(i) || 0);
  return diff === 0;
}
