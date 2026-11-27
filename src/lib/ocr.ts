/**
 * 영수증 OCR — Tesseract(한국어+영어)를 서버 안에서 돌린다. 외부 API 호출 없음.
 * recognize(): 이미지 → 글자, parseReceipt(): 글자 → 영수증 항목 (순수 함수).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWorker, type Worker } from "tesseract.js";

interface State {
  worker: Promise<Worker>;
  queue: Promise<unknown>;
}
const g = globalThis as unknown as { __claimIeumOcr?: State };

/** 언어 데이터는 언어별 npm 패키지에 흩어져 있어, Tesseract 가 읽을 수 있게 한 폴더로 모은다 */
function langDir(): string {
  const dir = path.join(os.tmpdir(), "claim-ieum-tessdata");
  fs.mkdirSync(dir, { recursive: true });
  for (const lang of ["kor", "eng"]) {
    const to = path.join(dir, `${lang}.traineddata.gz`);
    if (!fs.existsSync(to)) {
      fs.copyFileSync(
        path.join(process.cwd(), "node_modules", "@tesseract.js-data", lang, "4.0.0_best_int", `${lang}.traineddata.gz`),
        to,
      );
    }
  }
  return dir;
}

export async function recognize(image: Buffer): Promise<{ text: string; confidence: number }> {
  const st = (g.__claimIeumOcr ??= {
    worker: createWorker(["kor", "eng"], 1, { langPath: langDir(), gzip: true, cacheMethod: "none" }),
    queue: Promise.resolve(),
  });
  // 워커는 한 번에 한 장씩만 읽으므로 줄을 세운다
  const job = st.queue.then(async () => (await st.worker).recognize(image));
  st.queue = job.catch(() => undefined);
  try {
    const { data } = await job;
    return { text: data.text, confidence: Math.round(data.confidence) };
  } catch (e) {
    g.__claimIeumOcr = undefined; // 워커가 죽었으면 다음 요청에서 새로 만든다
    throw e;
  }
}

export async function terminateOcr() {
  const st = g.__claimIeumOcr;
  g.__claimIeumOcr = undefined;
  if (st) await (await st.worker).terminate();
}

export interface ReceiptFields {
  hospitalCode: string | null;
  receiptNo: string | null;
  patientName: string | null;
  birth: string | null;
  date: string | null;
  kindText: string | null;
  diagnosis: string | null;
  covered: number | null;
  noncovered: number | null;
  total: number | null;
}

const DATE = "(\\d{4})\\s*[-.]\\s*(\\d{1,2})\\s*[-.]\\s*(\\d{1,2})";

export function parseReceipt(raw: string): ReceiptFields {
  // OCR 이 섞어 내는 여러 가지 줄표를 하이픈으로 통일한다
  const text = raw.replace(/[‐‑‒–—―ㅡ]/g, "-");
  const pick = (re: RegExp) => text.match(re)?.[1]?.trim() || null;
  const date = (label: string) => {
    const m = text.match(new RegExp(`${label}\\s*${DATE}`));
    return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
  };
  const amount = (re: RegExp) => {
    const digits = pick(re)?.replace(/\D/g, "");
    return digits ? Number(digits) : null;
  };
  const receipt = text.match(/R\s*-\s*(\d{8})\s*-\s*(\d{4})/);
  return {
    hospitalCode: pick(/요양기관\s*기호\s*(\d{8})(?!\d)/),
    receiptNo: receipt ? `R-${receipt[1]}-${receipt[2]}` : null,
    patientName: pick(/환자\s*성명\s*([가-힣]{2,5})/),
    birth: date("생년월일"),
    date: date("진료일"),
    kindText: pick(/진료\s*구분\s*([가-힣]+)/),
    diagnosis: pick(/진료\s*내용\s*(.+)/),
    covered: amount(/(?<!비)급여\s*본인\s*부담금\s*([\d,. ]*\d)/),
    noncovered: amount(/비\s*급여\s*([\d,. ]*\d)/),
    total: amount(/환자\s*부담\s*총액\s*([\d,. ]*\d)/),
  };
}
