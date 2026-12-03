/**
 * 글자 인식 엔진 — Tesseract(tesseract.js) 워커를 서버 안에서 돌린다. 외부 API·네트워크를 쓰지 않는다.
 *
 * - 언어 데이터는 npm 패키지(@tesseract.js-data/*)에 언어별로 흩어져 있어 임시 폴더 한 곳에 모아 읽힌다.
 * - 워커는 globalThis 에 두고 다시 쓴다(개발 서버가 모듈을 다시 읽어도 워커가 쌓이지 않게).
 * - kor+eng 워커 2개를 기본으로 둔다. 실측(4코어)에서 인식만 보면 워커 수에 거의 비례해 빨라지지만
 *   워커마다 메모리가 110MB 쯤 늘고, 전처리가 메인 스레드를 쓰기 때문에 3개부터는 이득이 줄었다.
 * - 질병분류기호(영문 + 숫자)는 kor+eng 가 첫 글자 E·J 를 숫자 6·7 로, R 을 B 로 읽는 일이 있어 eng 단독 워커(1개, 처음 쓸 때 만든다)로
 *   한 번 더 읽어 견준다. kor 단독 워커도 둘 수 있지만, 한글만 있는 줄에서는 kor+eng 와 결과가 같아 지금은 쓰지 않는다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWorker, type Worker } from "tesseract.js";
import type { BBox, OcrLine, OcrWord } from "../types";

export type Lang = "kor+eng" | "kor" | "eng";

/** 페이지 분할 방식. 6: 한 덩어리의 글 / 7: 한 줄 / 8: 낱말 하나 / 11: 흩어진 글 */
export type Psm = "4" | "6" | "7" | "8" | "11" | "12";

/** 단어와 그 안의 글자 하나하나의 위치 (계약의 OcrWord 에 글자 위치를 덧붙인 것 — 모듈 안에서만 쓴다) */
export interface WordEx extends OcrWord {
  symbols?: { text: string; bbox: BBox }[];
}

export interface Recognized {
  lines: OcrLine[];
  words: WordEx[];
  /** 장(조각) 전체의 평균 확신도 0~100 */
  confidence: number;
  text: string;
}

interface Slot {
  /** 준비된 워커. 시작이 WORKER_START_TIMEOUT_MS 를 넘거나 실패하면 WorkerStartError 로 거부된다 */
  worker: Promise<Worker>;
  /** 이 워커에 줄 서 있는 일 */
  queue: Promise<unknown>;
  pending: number;
  psm: Psm | null;
  dead: boolean;
  /** 지금 돌고 있는 일을 실패로 끝낸다 (워커가 죽었을 때) */
  abort: ((e: Error) => void) | null;
}

/** 줄 서 있던 워커가 죽어 다른 워커로 다시 보내야 하는 일의 표시 */
const MOVED: unique symbol = Symbol("moved");

type Result = Awaited<ReturnType<Worker["recognize"]>>;

/**
 * 한 번의 인식(서류 한 장 또는 잘라 낸 한 줄·한 칸)에 주는 시간. 워커가 준비된 뒤부터 센다 — 워커 시작은 아래 WORKER_START_TIMEOUT_MS 가 따로 막는다.
 * 칸 하나는 20~100ms, 장 전체도 10초 안쪽이다.
 * 죽은 워커는 답도 오류도 주지 않고 멈춰 있으므로(실측), 이 시간을 넘기면 죽은 것으로 보고 새 워커에서 다시 한다.
 */
const jobTimeout = () => Math.max(100, Number(process.env.OCR_JOB_TIMEOUT_MS) || 30000);

/**
 * 워커 시작(작업 스레드·wasm·언어 데이터 읽기와 첫 설정)에 주는 시간 (모의 규칙).
 * 실측 시작 시간은 한가한 4코어에서 0.2초 남짓, 코어를 모두 바쁘게 해도 0.3~0.5초라 넉넉히 잡았다.
 * 이것을 넘기면 그 워커만 버리고(늦게라도 뜨면 그때 끈다) 그 워커를 기다리던 작업 하나만 실패로 끝낸다 — 같은 작업 안에서 워커를 또 만들지 않는다.
 */
export const WORKER_START_TIMEOUT_MS = 60_000;

/** 워커가 시작하지 못함 (시작 제한을 넘김 또는 시작 중 오류). 같은 작업 안에서 다시 하지 않는다 */
class WorkerStartError extends Error {}

interface State {
  slots: Record<Lang, Slot[]>;
}

const g = globalThis as unknown as { __claimIeumOcrV3?: State };

const MAX_WORKERS: Record<Lang, number> = {
  "kor+eng": Math.max(1, Math.min(4, Number(process.env.OCR_WORKERS) || 2)),
  kor: 1,
  eng: 1,
};

let langDirCache: string | null = null;

/** 언어 데이터를 한 폴더로 모은다. 네트워크에서 내려받지 않는다 — 없으면 오류로 알린다 */
function langDir(): string {
  if (langDirCache && fs.existsSync(path.join(langDirCache, "kor.traineddata.gz"))) return langDirCache;
  const dir = path.join(os.tmpdir(), "claim-ieum-tessdata-v3");
  fs.mkdirSync(dir, { recursive: true });
  for (const lang of ["kor", "eng"]) {
    const to = path.join(dir, `${lang}.traineddata.gz`);
    if (fs.existsSync(to) && fs.statSync(to).size > 0) continue;
    const from = path.join(process.cwd(), "node_modules", "@tesseract.js-data", lang, "4.0.0_best_int", `${lang}.traineddata.gz`);
    if (!fs.existsSync(from)) {
      throw new Error(`OCR 언어 데이터를 찾을 수 없습니다: ${from} (@tesseract.js-data/${lang} 패키지를 설치하세요)`);
    }
    // 여러 프로세스가 동시에 복사해도 반쯤 쓴 파일을 읽지 않게, 다른 이름으로 쓴 뒤 바꿔 놓는다
    const tmp = `${to}.${process.pid}.tmp`;
    fs.copyFileSync(from, tmp);
    fs.renameSync(tmp, to);
  }
  langDirCache = dir;
  return dir;
}

/** 준비를 기다리되 WORKER_START_TIMEOUT_MS 를 넘기거나 시작이 실패하면 WorkerStartError 로 거부한다 */
function withStartLimit(ready: Promise<Worker>): Promise<Worker> {
  return new Promise<Worker>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new WorkerStartError(`인식 워커가 ${Math.round(WORKER_START_TIMEOUT_MS / 1000)}초 안에 준비되지 않았습니다`)),
      WORKER_START_TIMEOUT_MS,
    );
    ready.then(
      (w) => { clearTimeout(timer); resolve(w); },
      (e) => { clearTimeout(timer); reject(new WorkerStartError(`인식 워커를 시작하지 못했습니다: ${e instanceof Error ? e.message : String(e)}`)); },
    );
  });
}

function newSlot(lang: Lang): Slot {
  const raw = createWorker(lang.split("+"), 1, {
    langPath: langDir(),
    gzip: true,
    cacheMethod: "none",
    // 워커 안에서 난 오류가 처리되지 않은 예외로 프로세스를 죽이지 않게 받아 둔다. 돌고 있던 일은 바로 실패로 끝내 다시 하게 한다
    errorHandler: (e: unknown) => {
      slot.dead = true;
      slot.abort?.(new Error(`인식 워커 오류: ${e instanceof Error ? e.message : String(e)}`));
    },
  });
  const ready = raw.then(async (w) => {
    // 한글이 섞인 줄에서 칸 사이의 넓은 공백을 그대로 남겨야 단어가 칸 단위로 갈린다
    // user_defined_dpi: 잘라 낸 칸은 해상도 정보가 없어 Tesseract 가 줄마다 경고("Invalid resolution")를 찍는다. 값을 정해 주면 조용하다
    await w.setParameters({ preserve_interword_spaces: "1", user_defined_dpi: "300" });
    return w;
  });
  const slot: Slot = {
    worker: withStartLimit(ready),
    queue: Promise.resolve(),
    pending: 0,
    psm: null,
    dead: false,
    abort: null,
  };
  // 시작하지 못한 워커는 버린다(다음 호출이 새로 만든다). 늦게라도 뜨면 그때 끈다 — 이 워커에는 첫 설정 말고는 일을 보내지 않았다
  slot.worker.catch(() => {
    slot.dead = true;
    raw.then((w) => w.terminate()).catch(() => undefined);
  });
  return slot;
}

function pickSlot(lang: Lang): Slot {
  const st = (g.__claimIeumOcrV3 ??= { slots: { "kor+eng": [], kor: [], eng: [] } });
  // 이 판의 코드가 올라오기 전에 만들어진 상태(개발 서버가 모듈만 다시 읽은 경우)에는 새 언어의 자리가 없을 수 있다
  const list = (st.slots[lang] = (st.slots[lang] ?? []).filter((s) => !s.dead));
  const idle = list.find((s) => s.pending === 0);
  if (idle) return idle;
  if (list.length < MAX_WORKERS[lang]) {
    const s = newSlot(lang);
    list.push(s);
    return s;
  }
  return list.reduce((a, b) => (b.pending < a.pending ? b : a));
}

const box = (b: { x0: number; y0: number; x1: number; y1: number }): BBox => ({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 });

/**
 * 워커 하나에서 인식 한 번. 시간을 넘기거나 워커가 오류를 내면 그 워커를 죽은 것으로 표시하고 실패한다.
 * 시간 제한은 워커가 준비된 뒤부터 센다 — 시작을 기다리는 동안은 WORKER_START_TIMEOUT_MS 만 본다(넘기면 WorkerStartError).
 */
async function run(slot: Slot, image: Buffer, psm: Psm): Promise<Result> {
  const worker = await slot.worker;
  // 시작을 기다리는 동안 워커가 오류를 냈으면 다른 워커에서 다시 하게 한다
  if (slot.dead) throw new Error("인식 워커가 준비 중에 멈췄습니다");
  return new Promise((resolve, reject) => {
    let done = false;
    const fail = (e: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      slot.abort = null;
      slot.dead = true;
      reject(e);
    };
    const timer = setTimeout(() => fail(new Error("인식 워커가 응답하지 않습니다")), jobTimeout());
    slot.abort = fail;
    (async () => {
      if (slot.psm !== psm) {
        await worker.setParameters({ tessedit_pageseg_mode: psm as never });
        // 이미 시간을 넘겨 끝난 일이면 이 워커에 더 보내지 않는다. 그 사이 워커를 껐을 수 있고, 끈 워커에 보낸 일은
        // tesseract.js 가 답 없이 버리며 처리 안 된 거부(postMessage of null)를 남긴다 (끈 뒤에도 이미 보낸 일의 답은 늦게 올 수 있다)
        if (done) return null;
        slot.psm = psm;
      }
      return worker.recognize(image, {}, { text: true, blocks: true });
    })().then(
      (r) => {
        if (done || !r) return;
        done = true;
        clearTimeout(timer);
        slot.abort = null;
        resolve(r);
      },
      (e) => fail(e instanceof Error ? e : new Error(String(e))),
    );
  });
}

/**
 * 이미지 한 장(또는 잘라 낸 조각)을 읽어 줄·단어의 글자, 위치, 확신도를 돌려준다.
 * 워커가 모두 바쁘면 가장 덜 밀린 워커 뒤에 줄을 선다. 워커가 죽으면 새 워커에서 한 번 더 해 본다.
 */
export async function recognize(image: Buffer, o: { lang?: Lang; psm?: Psm } = {}, attempt = 0): Promise<Recognized> {
  const lang = o.lang ?? "kor+eng";
  const psm = o.psm ?? "6";
  const slot = pickSlot(lang);
  slot.pending++;
  // 줄 서 있는 동안 워커가 죽었으면 다른 워커로 옮긴다
  const job = slot.queue.then<Result | typeof MOVED>(() => (slot.dead ? MOVED : run(slot, image, psm)));
  slot.queue = job.catch(() => undefined);
  let result: Result | typeof MOVED;
  try {
    result = await job;
  } catch (e) {
    // 워커가 죽었을 수 있다. 버리고 새 워커에서 한 번 더 한다 (이 일이 끝났으므로 run 은 이 워커에 더 보내지 않는다)
    slot.dead = true;
    void slot.worker.then((w) => w.terminate()).catch(() => undefined);
    // 워커가 시작 제한 안에 뜨지 못했으면 그 작업만 실패로 끝낸다 — 새 워커를 또 띄워 같은 시간을 다시 기다리지 않는다
    if (e instanceof WorkerStartError) throw new Error(`글자 인식에 실패했습니다: ${e.message}`);
    if (attempt < 1) return recognize(image, o, attempt + 1);
    throw new Error(`글자 인식에 실패했습니다: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    slot.pending--;
  }
  if (result === MOVED) return recognize(image, o, attempt);
  const { data } = result;
  const lines: OcrLine[] = [];
  const words: WordEx[] = [];
  for (const b of data.blocks ?? []) {
    for (const p of b.paragraphs) {
      for (const l of p.lines) {
        const ws: WordEx[] = l.words
          .filter((w) => w.text.trim())
          .map((w) => ({
            text: w.text.trim(), confidence: w.confidence, bbox: box(w.bbox),
            symbols: (w.symbols ?? []).map((sym) => ({ text: sym.text, bbox: box(sym.bbox) })),
          }));
        if (!ws.length) continue;
        words.push(...ws);
        lines.push({ text: l.text.trim(), confidence: l.confidence, bbox: box(l.bbox), words: ws });
      }
    }
  }
  return { lines, words, confidence: data.confidence, text: data.text };
}

/** 인식 워커를 모두 끈다 (테스트·스크립트 종료 시). 다음 recognize 호출은 워커를 새로 만든다 */
export async function terminateOcr(): Promise<void> {
  const st = g.__claimIeumOcrV3;
  g.__claimIeumOcrV3 = undefined;
  if (!st) return;
  const all = [...st.slots["kor+eng"], ...st.slots.kor, ...(st.slots.eng ?? [])];
  await Promise.all(
    all.map(async (s) => {
      try {
        // 죽은 워커는 줄이 끝나지 않을 수 있으니 기다리지 않는다
        if (!s.dead) await s.queue;
        await (await s.worker).terminate();
      } catch {
        // 이미 죽은 워커는 끌 것이 없다
      }
    }),
  );
}

/** 지금 떠 있는 워커 수 (테스트용) */
export function workerCount(): number {
  const st = g.__claimIeumOcrV3;
  return st ? [...st.slots["kor+eng"], ...st.slots.kor, ...(st.slots.eng ?? [])].filter((s) => !s.dead).length : 0;
}
