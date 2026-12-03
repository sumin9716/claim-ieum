/**
 * 시작할 때 설정 검사 (6차 A16). 환경변수가 틀렸는데 조용히 다른 값으로 돌던 것을 시작할 때 말한다.
 * 예: DEMO_TODAY=2026-13-01 이면 지금까지는 아무 말 없이 오늘 날짜로 가상 데이터를 만들어, 문서와 다른 건수·금액이 나왔다.
 *
 *   startupCheck(env?)  → { ok, errors, warnings }   검사만 한다(쓰기·파일 만들기 없음)
 *   assertStartup(env?) → 오류가 있으면 한국어로 무엇이 틀렸는지 담아 던진다. 경고는 로그(JSON 한 줄)로
 *
 * 부르는 곳: src/instrumentation.ts(서버가 뜰 때 한 번) — 합칠 때 잇는다. 이 파일은 내보내기만 한다.
 */
import fs from "node:fs";
import path from "node:path";
import { parseRate, parseSwitch } from "../limits/config";
import { log } from "./log";

type Env = Record<string, string | undefined>;

export interface StartupReport {
  ok: boolean;
  /** 이대로 띄우면 안 되는 것 */
  errors: string[];
  /** 띄울 수는 있지만 알아야 하는 것 */
  warnings: string[];
}

/** OCR_JOB_TIMEOUT_MS 가 이보다 짧으면 경고한다 (모의 규칙, 밀리초). 기본값 30000 의 6분의 1 */
export const OCR_JOB_TIMEOUT_WARN_BELOW = 5000;

/** 달력에 있는 날짜인가 (2026-02-30 은 아니다) */
function isDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

const intIn = (raw: string, min: number, max: number): boolean => /^\d{1,9}$/.test(raw.trim()) && Number(raw) >= min && Number(raw) <= max;

/** 가장 가까운 있는 상위 폴더에 쓸 수 있는가 (폴더를 만들지 않고 본다) */
function writableDirFor(file: string): boolean {
  let dir = path.dirname(path.resolve(file));
  for (;;) {
    if (fs.existsSync(dir)) {
      try {
        fs.accessSync(dir, fs.constants.W_OK);
        return true;
      } catch {
        return false;
      }
    }
    const up = path.dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

export function startupCheck(env: Env = process.env): StartupReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const set = (k: string) => env[k] !== undefined && env[k]!.trim() !== "";

  // Node 22.13 부터 node:sqlite 가 플래그 없이 열린다 (README)
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 13)) errors.push(`Node.js 22.13 이상이 필요해요 (지금 ${process.versions.node}).`);

  if (set("DEMO_TODAY") && !isDate(env.DEMO_TODAY!.trim())) {
    errors.push(`DEMO_TODAY 는 2026-11-27 처럼 달력에 있는 날짜로 적어 주세요 (지금 '${env.DEMO_TODAY}'). 틀린 값이면 오늘 날짜로 자료를 만들어 문서와 달라져요.`);
  }
  if (set("DB_PATH") && env.DB_PATH !== ":memory:" && !writableDirFor(env.DB_PATH!)) {
    errors.push(`DB_PATH 의 폴더에 쓸 수 없어요 (${env.DB_PATH}).`);
  }
  if (set("DOC_FONT_DIR") && !fs.existsSync(env.DOC_FONT_DIR!)) {
    errors.push(`DOC_FONT_DIR 폴더가 없어요 (${env.DOC_FONT_DIR}). 비우면 assets/fonts 를 써요.`);
  }
  // 아래 둘은 src/lib/ocr/engine.ts 가 틀린 값을 조용히 고쳐 쓴다(숫자가 아니면 기본값, 범위 밖이면 끝값) — 그래서 경고만
  if (set("OCR_WORKERS") && !intIn(env.OCR_WORKERS!, 1, 4)) warnings.push(`OCR_WORKERS 는 1~4 예요 (지금 '${env.OCR_WORKERS}') — 숫자가 아니면 2, 범위 밖이면 가까운 끝값으로 돌아요.`);
  // OCR_JOB_TIMEOUT_MS 는 인식 한 번의 시간 제한이고 워커가 준비된 뒤부터 센다(워커 시작은 엔진이 따로 넉넉히 막는다).
  // 서류 한 장은 인식 수십 번이라, 한 번이 이 값을 두 번 넘기면 그 서류의 판독이 실패하고 넘길 때마다 워커를 새로 띄운다.
  // 그래서 OCR_JOB_TIMEOUT_WARN_BELOW 보다 짧으면 받아 쓰되 경고한다 (모의 규칙 — 경고 기준일 뿐 엔진은 100 까지 그대로 쓴다)
  if (set("OCR_JOB_TIMEOUT_MS") && !intIn(env.OCR_JOB_TIMEOUT_MS!, 100, 3_600_000)) {
    warnings.push(`OCR_JOB_TIMEOUT_MS 는 인식 한 번(잘라 낸 한 줄·한 칸)의 최대 시간이에요 — 밀리초, 기본 30000, 워커가 준비된 뒤부터 세요 (지금 '${env.OCR_JOB_TIMEOUT_MS}'). 숫자가 아니거나 0 이면 30000, 100 보다 작으면 100 으로 돌아요.`);
  } else if (set("OCR_JOB_TIMEOUT_MS") && Number(env.OCR_JOB_TIMEOUT_MS) < OCR_JOB_TIMEOUT_WARN_BELOW) {
    warnings.push(`OCR_JOB_TIMEOUT_MS=${env.OCR_JOB_TIMEOUT_MS} 은 짧아요 — 인식 한 번(워커가 준비된 뒤)이 이 시간을 넘으면 워커를 끄고 새로 띄워 다시 읽고, 두 번 넘으면 그 서류의 판독이 실패해요(자동 다시 읽기까지 실패하면 '읽지 못함'). 기계가 바쁘면 한 번이 길어지니 ${OCR_JOB_TIMEOUT_WARN_BELOW} 이상을 권해요. 워커 시작 시간은 이 값에 들지 않아요.`);
  }
  if (set("SETTLE_TICK_MS") && !intIn(env.SETTLE_TICK_MS!, 0, 86_400_000)) {
    errors.push(`SETTLE_TICK_MS 는 0(끔) 또는 밀리초 수예요 (지금 '${env.SETTLE_TICK_MS}').`);
  }

  if (set("RATE_LIMIT") && parseSwitch(env.RATE_LIMIT) === null) errors.push(`RATE_LIMIT 은 off(모두 끔) 또는 on 이에요 (지금 '${env.RATE_LIMIT}').`);
  else if (parseSwitch(env.RATE_LIMIT) === false) warnings.push("RATE_LIMIT=off — 요청 수 제한을 모두 껐어요.");
  for (const key of Object.keys(env).filter((k) => /^RATE_LIMIT_[A-Z]+$/.test(k))) {
    if (env[key]!.trim() !== "" && parseRate(env[key]!) === null) errors.push(`${key} 는 '30'(분당) 또는 '30/10'(분당/한꺼번에)·off 로 적어 주세요 (지금 '${env[key]}').`);
    if (!["RATE_LIMIT_UPLOAD", "RATE_LIMIT_ASSISTANT", "RATE_LIMIT_FIND"].includes(key)) warnings.push(`${key} 는 쓰지 않는 이름이에요 (UPLOAD·ASSISTANT·FIND).`);
  }

  if (set("DEMO_CONSOLES") && parseSwitch(env.DEMO_CONSOLES) === null) errors.push(`DEMO_CONSOLES 는 on 또는 off 예요 (지금 '${env.DEMO_CONSOLES}').`);
  if (env.NODE_ENV === "production" && parseSwitch(env.DEMO_CONSOLES) !== false) {
    warnings.push("운영 빌드인데 가상 기관·실험실·시연 도우미가 켜져 있어요(로그인 없음). 실제 배포라면 DEMO_CONSOLES=off.");
  }
  for (const k of ["DEMO_OPERATOR_TOKEN", "INTERNAL_TICK_TOKEN"]) {
    if (set(k) && env[k]!.trim().length < 16) warnings.push(`${k} 가 짧아요(16자 미만) — 짐작하기 어려운 긴 값을 쓰세요.`);
  }
  if (set("LOG_REQUESTS") && parseSwitch(env.LOG_REQUESTS) === null) warnings.push(`LOG_REQUESTS 는 on 또는 off 예요 (지금 '${env.LOG_REQUESTS}').`);

  return { ok: errors.length === 0, errors, warnings };
}

/** 오류가 있으면 던진다(서버가 뜨지 않게). 경고는 로그로 남긴다 */
export function assertStartup(env: Env = process.env): StartupReport {
  const r = startupCheck(env);
  for (const w of r.warnings) log({ ev: "startup", lvl: "warn", msg: w });
  if (!r.ok) {
    for (const e of r.errors) log({ ev: "startup", lvl: "error", msg: e });
    throw new Error(`청구이음 설정이 틀렸어요:\n- ${r.errors.join("\n- ")}`);
  }
  return r;
}
