import fs from "node:fs";
import path from "node:path";
import { EvalSummary } from "@/components/lab/EvalSummary";
import { LabBench } from "@/components/lab/LabBench";
import type { EvalReport } from "./_lib/eval-report";
import { fixtureList, hospitalVisits } from "./_lib/samples";

export const dynamic = "force-dynamic";

/** 평가 결과 파일. 없거나 깨졌으면 null (화면이 "먼저 실행하세요"를 보여 준다) */
function loadEval(): EvalReport | null {
  try {
    const raw = fs.readFileSync(path.join(process.cwd(), "docs", "ocr-eval.json"), "utf8");
    const j = JSON.parse(raw) as EvalReport;
    return j && j.version === 1 && Array.isArray(j.levels) ? j : null;
  } catch {
    return null;
  }
}

export default function LabPage() {
  const report = loadEval();
  return (
    <>
      <nav className="lab-jump" aria-label="이 화면의 구역">
        <a href="#bench">① 서류 한 장 읽어 보기</a>
        <a href="#eval">② 평가 요약 (믿어도 되는가)</a>
      </nav>

      <section id="bench" aria-labelledby="bench-h">
        <h1 id="bench-h">서류 한 장 읽어 보기</h1>
        <p className="muted">
          서류를 고르고 ‘읽기’를 누르면, 청구이음이 서류를 받을 때와 같은 함수(<span className="mono">readDocument → assessDoc</span>)로 읽어
          어느 칸에서 무엇을 읽었는지, 얼마나 확신하는지, 통과시키는지 사람에게 넘기는지를 보여 줍니다.
        </p>
        <LabBench fixtures={fixtureList()} hospitals={hospitalVisits()} />
      </section>

      <section id="eval" aria-labelledby="eval-h">
        <h1 id="eval-h">평가 요약 — 이 OCR 을 믿어도 되는가</h1>
        <EvalSummary report={report} />
      </section>
    </>
  );
}
