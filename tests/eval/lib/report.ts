/**
 * 평가 결과(EvalReport) → 사람이 읽는 보고서(docs/ocr-eval.md).
 * 숫자는 모두 EvalReport 에서만 가져온다 — 보고서와 json 이 어긋날 수 없게.
 */
import { frac, pct, upper95, type Ratio, type Summary } from "@/app/lab/_lib/eval-report";
import { EXTRA_KEYS, GRADE_LABEL, ID_KEYS, MONEY_KEYS, showValue, type GradeKey } from "@/app/lab/_lib/grade";
import { DOC_LABEL, type DocType } from "@/lib/types";
import type { EvalReportX } from "./aggregate";

const LEVEL_NAME = ["깨끗한 이미지(0)", "사진 1단계", "사진 2단계", "사진 3단계"];
const TYPE_ORDER: DocType[] = ["receipt", "simple_receipt", "pharmacy_receipt", "detail", "prescription", "admission_cert", "visit_cert", "card_slip"];
const typeName = (t: string) => (t in DOC_LABEL ? DOC_LABEL[t as DocType] : t === "unknown" ? "알 수 없음" : t === "error" ? "읽기 오류" : t);

const table = (head: string[], rows: string[][]): string =>
  [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");

const upper = (r: Ratio): string => {
  const u = upper95(r);
  return u === null ? "–" : `${(100 * u).toFixed(1)}%`;
};
/** "2/85 (2.4%, 상한 7.2%)" */
const withUpper = (r: Ratio): string => (r[1] ? `${r[0]}/${r[1]} (${pct(r)}, 95% 상한 ${upper(r)})` : "–");
const autoPass = (s: Summary): Ratio => [s.status.ok, s.docs];
const sec = (ms: number) => `${(ms / 1000).toFixed(1)}초`;

function keyTable(names: string[], list: Summary[]): string {
  return table(
    ["조건", "장수", "서류 분류", "금액 항목 일치", "금액 여섯 항목이 모두 맞은 장", "식별 항목 일치", "자동 통과율 (ok)", "오인식 수용 · 금액", "오인식 수용 · 금액+식별+종류", "장당 시간 중앙값 / 90백분위"],
    list.map((s, i) => [
      names[i], String(s.docs), frac(s.classified), frac(s.moneyFields), frac(s.moneyDocs), frac(s.idFields), frac(autoPass(s)),
      s.wrongAccept.money[1] ? `${s.wrongAccept.money[0]}/${s.wrongAccept.money[1]}` : "–",
      s.wrongAccept.any[1] ? `${s.wrongAccept.any[0]}/${s.wrongAccept.any[1]}` : "–",
      `${sec(s.ms.median)} / ${sec(s.ms.p90)}`,
    ]),
  );
}

function fieldTable(keys: readonly GradeKey[], levels: Summary[]): string {
  const rows = keys.filter((k) => levels.some((s) => s.perField[k])).map((k) => [
    GRADE_LABEL[k],
    ...levels.map((s) => {
      const t = s.perField[k];
      if (!t) return "–";
      const n = t.match + t.wrong + t.missing;
      return `${pct([t.match, n])} (${t.match}/${n}${t.wrong ? `, 틀림 ${t.wrong}` : ""}${t.missing ? `, 못 읽음 ${t.missing}` : ""})`;
    }),
  ]);
  return table(["항목", ...LEVEL_NAME], rows);
}

const fieldCounts = (m: Partial<Record<GradeKey, number>>): string => {
  const e = Object.entries(m) as [GradeKey, number][];
  return e.length ? e.sort((a, b) => b[1] - a[1]).map(([k, n]) => `${GRADE_LABEL[k]} ${n}건`).join(", ") : "없음";
};

/** 규칙을 맞출 때 본 사진 시드 — 이 밖의 시드로 잰 보고서는 '다른 시드' 보고서로 쓴다 */
const TUNING_SEEDS = "101,202";

/**
 * 조정 집합 밖의 시드로 잰 보고서의 머리말과 원자료 파일. 시드 짝마다 '그 집합이 언제의 보류 집합이었는가'가 다르다.
 *  - 303·404: 2차 수정의 보류 집합. 3차 수정(R3-7)에서 이 집합의 오독 한 장(견본 1번 영수증 2단계·시드 303)을 보고 규칙을 바꿨으므로 이제는 보류가 아니다.
 *  - 505·606: 3차 수정의 보류 집합(새로 정한 시드). 4차 수정(R4-7)에서 이 집합의 결과(등록되지 않은 견본 기관 이름 오독 4장이 청구이음 검사를 지남)를 보고
 *    청구이음 규칙을 더했으므로 그 뒤로는 보류가 아니다. OCR 판독 규칙은 이 결과를 보고 바꾸지 않았다.
 */
const OTHER_SEEDS: Record<string, { json: string; note: string }> = {
  "303,404": {
    json: "docs/ocr-eval-heldout.json",
    note: "**2차 수정(R2-4) 때 쓴 보류 집합이다(시드 303·404). 그 뒤 3차 수정(R3-7)에서 이 집합에서 나온 오독(견본 1번 영수증 2단계·시드 303, 가상한빛병원 → 가상한빚병원)을 보고 "
      + "규칙을 바꿨으므로 이제는 보류 집합이 아니다 — 조정에 쓴 집합처럼 읽어야 한다.** 3차 수정의 보류 집합은 시드 505·606 이다([ocr-eval-heldout2.md](ocr-eval-heldout2.md)). "
      + "아래는 4차 수정 뒤의 코드(OCR 판독은 3차와 같고, 청구이음의 기관 확인만 더함)로 다시 잰 값이다(보조).",
  },
  "505,606": {
    json: "docs/ocr-eval-heldout2.json",
    note: "**3차 수정(R3-7)의 보류 집합이다(시드 505·606, 이번에 새로 정한 시드).** 규칙은 조정 집합(시드 101·202, [ocr-eval.md](ocr-eval.md)), 2차 보류 집합(303·404)의 한 장, 조정용으로 더 찍은 시드 707·808 의 이름 칸 조각을 보며 정했고, "
      + "이 집합은 규칙을 다 고친 뒤 마지막에 한 번만 쟀으며 그 결과를 보고 규칙을 다시 고치지 않았다. "
      + "1.1 절의 '2차 후' 행은 그 뒤에 기준값을 보려고 판독 코드의 변형 읽기(src/lib/ocr/fields.ts)만 2차 판으로 바꿔 같은 집합을 잰 것이다(tests/eval/lib/history.ts). "
      + "**4차 수정(R4-7)에서 505·606 의 결과를 보고 청구이음 규칙을 더했다 — 그 뒤로는 보류가 아니다.** 3차 후 이 집합에서 등록 기관 목록에 없는 견본 기관의 이름 오독 4장"
      + "(가상한빛병원 → 가상한빚병원 2장, 모의중앙종합병원 → 모의중앙총합병원 2장)이 OCR 과 청구이음 검사를 모두 지났고, 4차에서 청구이음이 등록 기관으로 정해지지 않은 "
      + "기관 이름을 사람 확인으로 보내게 했다. OCR 판독 규칙은 이 결과를 보고 바꾸지 않았으므로 OCR 판정 수치는 3차 후와 같고, '청구이음 검사 뒤' 수치만 바뀐다. "
      + "다음 판의 규칙을 재려면 새 보류 시드가 필요하다.",
  },
};

export function renderMarkdown(r: EvalReportX): string {
  const o = r.overall;
  const L = r.levels;
  const out: string[] = [];
  const p = (...lines: string[]) => out.push(...lines, "");
  const seeds = (r.photoSeeds ?? []).join(",");
  const heldout = !!seeds && seeds !== TUNING_SEEDS;
  const other = heldout ? OTHER_SEEDS[seeds] : undefined;
  const json = heldout ? other?.json ?? "--out 폴더의 ocr-eval.json" : "docs/ocr-eval.json";

  p(heldout ? `# 서류 판독(OCR) 평가 보고서 — 다른 사진 시드(${(r.photoSeeds ?? []).join("·")})` : "# 서류 판독(OCR) 평가 보고서");
  if (heldout) {
    p(
      `> 규칙을 맞출 때 본 사진(시드 101·202, [ocr-eval.md](ocr-eval.md))과 다른 시드로 같은 서류를 찍어 잰 결과다. `
      + `\`npm run eval:ocr -- --photo-seeds ${seeds} --out DIR\` 의 출력을 그대로 옮겼다. 깨끗한 이미지(0단계)·넘겨야 하는 경우·알려진 문제는 시드와 상관이 없어 ocr-eval.md 와 같은 그림이다.`,
      ...(other ? [">", `> ${other.note}`] : []),
    );
  }
  p(
    `> ${r.mode === "quick" ? "**빠른 실행(--quick) 결과다. 표본이 작아 참고용이다.** " : ""}이 파일은 \`npm run eval:ocr\` 이 만든다 (손으로 고치지 않는다). `
    + `원자료 요약은 \`${json}\`, 화면은 \`/lab\`.`,
    `> 만든 때 ${r.generatedAt} · 가상 이력 기준일 ${r.today} · 이미지 ${r.images}장 · 걸린 시간 ${Math.floor(r.durationSec / 60)}분 ${Math.round(r.durationSec % 60)}초 `
    + `(${r.env.cpus}코어, 인식 워커 ${r.env.ocrWorkers}개, ${r.env.concurrency}장씩 나란히, Node ${r.env.node})`,
  );

  // ───────────── 먼저 읽을 것 ─────────────
  p("## 먼저 읽을 것 — 이 숫자가 말하지 않는 것");
  p(
    "**평가한 서류는 이 프로젝트가 직접 그린 가상 서식이고, 사진은 합성 열화다. 실제 병원 영수증을 실제 휴대전화로 찍었을 때의 성능이 아니다.**",
    "판독 규칙과 문턱값을 같은 가상 서식을 보며 정했기 때문에 아래 숫자는 실제 성능의 위쪽 한계에 가깝다. 자세한 한계와 실제 서류로 재는 방법은 맨 아래 '한계'에 적었다.",
  );

  // ───────────── 요약 ─────────────
  p("## 1. 한눈에");
  p(
    "질문은 \"이 OCR 을 믿어도 되는가\"이고, 가장 중요한 지표는 **오인식 수용** — 판정이 '통과(ok)'인데 값이 틀린 서류의 비율이다. "
    + "읽지 못한 서류는 사람에게 넘기면 되지만, 틀리게 읽고 통과시키면 잘못된 청구가 된다.",
  );
  p(keyTable(LEVEL_NAME, L));
  p(
    `- **오인식 수용(금액)**: 통과한 금액 서류 ${o.wrongAccept.money[1]}장 가운데 금액이 틀린 것 **${o.wrongAccept.money[0]}장** `
    + `(${pct(o.wrongAccept.money)}, 95% 상한 ${upper(o.wrongAccept.money)}).`,
    `- **오인식 수용(식별 항목)**: 통과한 서류 ${o.wrongAccept.id[1]}장 가운데 식별 항목을 틀리게 읽은 것 **${o.wrongAccept.id[0]}장** `
    + `(${pct(o.wrongAccept.id)}, 95% 상한 ${upper(o.wrongAccept.id)}). 항목별: ${fieldCounts(o.wrongAcceptByField)}.`,
    `- **오인식 수용(금액·식별·서류 종류 가운데 하나라도)**: ${withUpper(o.wrongAccept.any)}.`,
    `- **자동 통과율**(사람 손이 안 가는 비율): ${L.map((s, i) => `${LEVEL_NAME[i]} ${pct(autoPass(s))}`).join(" · ")}.`,
    `- **청구이음의 검사(본인 대조·요양기관 찾기)까지 지난 뒤**: 통과 ${o.afterClaim.ok}장 가운데 값이 틀린 것 ${o.afterClaim.wrongAny}장.`,
    `- 넘겨야 하는 경우 ${r.mustRefer.reduce((s, x) => s + x.n, 0)}장 가운데 잘못 통과한 것 **${r.mustRefer.reduce((s, x) => s + x.okWrong, 0)}장** (4.9 절).`,
  );
  p(
    "'95% 상한'은 이 표본 수에서 말할 수 있는 한계다. 0건이 나와도 참값이 0 이라는 뜻이 아니라, \"참값이 상한보다 클 가능성이 5% 미만\"이라는 뜻이다(Clopper–Pearson 한쪽 구간). "
    + "같은 서류를 여러 조건으로 찍은 것이라 서로 독립이 아니므로 실제 불확실성은 이보다 크다.",
  );

  if (r.history?.length) {
    p("### 1.1 판 비교 — 같은 평가 집합을 판마다 잰 것");
    p(
      "1차 전: 검토 1차 수정 전의 코드(커밋 6ae80ee). 1차 후: 1차 수정 뒤(커밋 fa59c10) — 식별 항목을 지키는 장치를 더해 오인식은 줄었지만 맞는 값까지 사람 확인으로 넘기는 일이 늘었다. "
      + "2차 후: 그 오경보를 줄인 판(커밋 65fee96). 3차 후: 기관 이름 칸에 1.5배 변형 한 쌍과 1.75배 받침 확인 변형을 더한 판(커밋 117d722) — "
      + "303·404 의 그 사진(견본 1번 영수증 2단계·시드 303, 가상한빛병원 → 가상한빚병원)은 잡지만, 505·606 에서는 모든 변형이 같게 틀린 같은 종류 오독 2장(가상한빚병원)과 "
      + "자음 하나 오독 2장(모의중앙종합병원 → 모의중앙총합병원)이 여전히 OCR 을 통과한다. "
      + "4차 후: 지금 — OCR 판독은 3차와 같다. 청구이음이 등록 기관(사업자등록번호·요양기관기호·이름)으로 정해지지 않은 서류의 기관 이름을 그대로 믿지 않고 "
      + "사람 확인(review)으로 보낸다(R4-7) — 위의 오독은 이 확인에서 걸린다. 그래서 OCR 판정 칸은 3차 후와 같고 '청구이음 검사 뒤' 칸만 다르다"
      + "(무엇을 바꿨는지는 4.6.1 절과 6 절). 지난 판의 수치는 tests/eval/lib/history.ts 에 옮겨 적은 것이다.",
    );
    const cur = { label: "**4차 후 (지금)**", passByLevel: L.map((s) => autoPass(s)), pass: autoPass(o), idWrong: o.wrongAccept.id, money: o.wrongAccept.money,
      afterClaim: [o.afterClaim.wrongAny, o.afterClaim.ok] as Ratio, mustRefer: [r.mustRefer.reduce((s, x) => s + x.okWrong, 0), r.mustRefer.reduce((s, x) => s + x.n, 0)] as Ratio,
      byField: o.wrongAcceptByField as Record<string, number> };
    p(table(
      ["판", ...LEVEL_NAME.map((n) => `자동 통과 · ${n}`), "자동 통과 · 전체", "오인식 수용 · 식별 항목", "오인식 수용 · 금액", "넘겨야 하는 경우 · 잘못 통과", "청구이음 검사 뒤 틀린 값"],
      [...r.history, cur].map((h) => [
        h.label, ...h.passByLevel.map((x) => frac(x)), frac(h.pass),
        `${h.idWrong[0]}/${h.idWrong[1]}${Object.keys(h.byField).length ? ` (${fieldCounts(h.byField as Partial<Record<GradeKey, number>>)})` : ""}`,
        `${h.money[0]}/${h.money[1]}`, `${h.mustRefer[0]}/${h.mustRefer[1]}`, `${h.afterClaim[0]}/${h.afterClaim[1]}`,
      ]),
    ));
  }

  // ───────────── 방법 ─────────────
  p("## 2. 방법");
  p("### 2.1 평가 집합");
  p(
    `- **서식 견본 ${r.sample.fixtures}장**: \`fixtureSet()\` — 서류 8종 × 서식 판(2020·2024) · 글꼴(고딕·명조) · 직인 · 촘촘한 줄 간격. 카드 전표 포함.`,
    `- **가상 병원 이력 ${r.sample.hospital}장**: 병원 시드의 수납 ${r.sample.hospitalVisits}건에서 뗄 수 있는 서류 ${r.sample.hospitalPopulation}장(카드 전표 제외) 가운데 뽑았다. ${r.sample.hospitalRule}`,
    `- **촬영 조건**: 깨끗한 이미지(렌더한 PNG 그대로)와 \`simulatePhoto\` 1·2·3 단계. ${r.sample.seedRule}. 시드: ${r.sample.seeds.join(", ") || "–"}.`,
    "  - 1단계: 기울기 1~3°, 한쪽이 10% 어두움, JPEG 75 / 2단계: 3~6°, 그림자, 흐림 0.6, 잡음 6, 책상 여백, JPEG 60 / 3단계: 6~9°, 짙은 그림자, 흐림 1.0, 잡음 11, 해상도 0.7배, JPEG 45.",
    "- **넘겨야 하는 경우**: 일부만 찍힌 사진, 금액 칸이 가려진 사진, 서류가 아닌 그림, 카드 전표, 해상도가 아주 낮은 사진, 90·180·270도 돌아간 사진 (4.9 절).",
    "- **알려진 문제 재확인**: 통합 담당이 적어 둔 OCR 문제를 같은 이미지로 다시 읽혔다 (4.10 절).",
    "- 모든 이미지는 시드 고정이다. 언제 돌려도 같은 이미지가 나온다.",
  );
  p(`병원 이력 표본의 층 (괄호는 그 층의 전체 서류 수). 질병분류기호는 ${r.sample.kcdCovered.length}종이 들어갔다: ${r.sample.kcdCovered.join(", ")}.`);
  const strataByType = new Map<string, string[]>();
  for (const s of r.sample.strata) {
    if (!s.picked) continue;
    strataByType.set(s.docType, [...(strataByType.get(s.docType) ?? []), `${s.group} ${s.picked}장(${s.population})`]);
  }
  p(table(["서류", "뽑은 층"], [...strataByType.entries()].map(([t, list]) => [typeName(t), list.join(", ")])));

  p("### 2.2 읽고 판정하는 길");
  p(
    "이미지 → `ocr.readDocument` → `ocr.assessDoc`(ok / review / rejected). 청구이음이 서류를 받을 때와 같은 함수다. "
    + `문턱값: 장 확신도 ${r.thresholds.minPageConfidence} 미만·글자 높이 ${r.thresholds.minTextHeight}px 미만이면 품질 미달, 항목 확신도 ${r.thresholds.minFieldConfidence} 미만이면 사람 확인.`,
    "'청구이음까지 지난 결과'는 여기에 `claims/upload.judge`(본인 대조·요양기관 찾기)를 더한 것이다. 서류의 주인이 올렸다고 보고 환자 성명을 정답과 대조하게 했다.",
  );
  p("### 2.3 채점");
  p(
    "- 정답은 서류 모델의 `truth` 다. 서식에 인쇄되지 않는 값은 채점하지 않는다(영수증에는 질병분류기호·요양기관기호 란이 없다).",
    "- 금액 여섯 항목(본인부담금·공단부담금·전액본인부담·비급여·진료비 총액·환자부담 총액)은 원 단위까지 같아야 맞다.",
    "- 식별 항목(환자 성명·진료 시작일·종료일·영수증번호·병원 이름·사업자등록번호·요양기관기호·처방전 교부번호·질병분류기호·진료 구분)은 띄어쓰기만 무시하고 한 글자도 봐주지 않는다.",
    "- '틀림'(읽었지만 다름)과 '못 읽음'(null)을 가른다. 오인식 수용에는 '틀림'만 센다. 통과한 서류에서 읽지 못한 채 넘어간 값은 따로 적는다.",
    "- 세부내역 줄은 정답 줄과 읽은 줄을 차례를 지켜 짝지은 뒤(한 줄을 빠뜨려도 뒤가 모두 어긋나지 않게) 금액 다섯 칸(총액·본인부담금·공단부담금·전액본인부담·비급여), 일자, 명칭을 본다.",
    "- 카드 전표는 청구에 쓸 수 없는 서류라 일치율·통과율에서 빼고, '걸러졌는가'만 본다. 서류 분류 혼동표에는 넣었다.",
    "- 처리 시간은 `ParsedDoc.ms`(전처리 + 인식 + 추출)다. 이미지를 만드는 시간은 뺐다.",
  );

  // ───────────── 결과 ─────────────
  p("## 3. 표본별 결과");
  p("### 3.1 서식 견본");
  p(keyTable(LEVEL_NAME, r.bySet.fixture));
  p("### 3.2 가상 병원 이력");
  p(keyTable(LEVEL_NAME, r.bySet.hospital));
  if (r.bySeed.length > 1) {
    p("### 3.3 촬영 시드별 (사진 1~3단계를 합친 것)");
    p(keyTable(r.bySeed.map((b) => `시드 ${b.seed}`), r.bySeed.map((b) => b.summary)));
  }

  p("## 4. 지표별 결과");
  p("### 4.1 서류 분류 (혼동표)");
  const readTypes = [...new Set(r.confusion.flatMap((m) => Object.values(m).flatMap((row) => Object.keys(row))))];
  readTypes.sort((a, b) => (TYPE_ORDER.indexOf(a as DocType) + 99) % 99 - (TYPE_ORDER.indexOf(b as DocType) + 99) % 99);
  r.confusion.forEach((m, i) => {
    const truths = TYPE_ORDER.filter((t) => m[t]);
    if (!truths.length) return;
    const total = truths.reduce((s, t) => s + Object.values(m[t]).reduce((a, b) => a + b, 0), 0);
    const hit = truths.reduce((s, t) => s + (m[t][t] ?? 0), 0);
    p(`**${LEVEL_NAME[i]}** — 맞힌 장 ${hit}/${total} (카드 전표 포함). 행은 정답, 열은 읽은 종류.`);
    p(table(["정답 \\ 읽은 종류", ...readTypes.map(typeName)], truths.map((t) => [typeName(t), ...readTypes.map((c) => (m[t][c] ? String(m[t][c]) : "·"))])));
  });

  p("### 4.2 금액 여섯 항목");
  p(fieldTable(MONEY_KEYS, L));
  p("### 4.3 식별 항목");
  p(fieldTable([...ID_KEYS, "kind"], L));
  p("보조 항목 (판정이 지키지 않는 값 — 참고):");
  p(fieldTable(EXTRA_KEYS, L));

  p("### 4.4 서류 종류별");
  for (const t of TYPE_ORDER) {
    const list = r.byType[t];
    if (!list) continue;
    p(`**${typeName(t)}**`);
    p(table(
      ["조건", "장수", "분류", "금액 항목", "식별 항목", "판정 ok / review / rejected", "오인식 수용(금액+식별+종류)"],
      list.map((s, i) => [
        LEVEL_NAME[i], String(s.docs), frac(s.classified), s.moneyFields[1] ? frac(s.moneyFields) : "–", frac(s.idFields),
        `${s.status.ok} / ${s.status.review} / ${s.status.rejected}`, s.wrongAccept.any[1] ? `${s.wrongAccept.any[0]}/${s.wrongAccept.any[1]}` : "–",
      ]),
    ));
  }

  p("### 4.5 세부내역 줄 · 처방 의약품 줄");
  p(table(
    ["조건", "세부내역: 금액 다섯 칸이 모두 맞은 줄", "일자", "명칭", "줄 수와 금액이 모두 맞은 장", "의약품: 투여횟수·투약일수", "의약품 명칭", "줄 수와 숫자가 모두 맞은 장"],
    L.map((s, i) => [LEVEL_NAME[i], frac(s.rowMoney), frac(s.rowDate), frac(s.rowName), frac(s.rowDocs), frac(s.drugNumbers), frac(s.drugName), frac(s.drugDocs)]),
  ));
  p(`통과(ok)한 세부내역서·처방전 가운데 줄이 틀린 것: ${withUpper(o.wrongAccept.lines)}. (세부내역 줄은 보상 제외·3대 비급여 금액을 가리는 데 쓰인다.)`);

  p("### 4.6 판정 분포와 자동 통과율");
  p(table(
    ["조건", "ok", "review", "rejected", "자동 통과율", "청구이음 검사 뒤 ok"],
    L.map((s, i) => [LEVEL_NAME[i], String(s.status.ok), String(s.status.review), String(s.status.rejected), frac(autoPass(s)), `${s.afterClaim.ok} (값이 틀린 것 ${s.afterClaim.wrongAny})`]),
  ));

  const rc = r.reviewCauses;
  if (rc) {
    p("### 4.6.1 사람 확인으로 넘긴 까닭 — 맞는 값을 넘긴 것(오경보)과 틀린·못 읽은 값");
    p(
      "넘긴(review) 서류의 항목마다 그 값이 실제로 맞았는지 셌다. '맞는 값'은 판독은 맞았는데 확인 장치(다시 읽기의 엇갈림·변형 읽기·뭉개진 글자·다른 모델 확인)가 믿지 못해 넘긴 것 — 오경보다. "
      + "'틀린 값'·'못 읽음'은 넘긴 것이 옳았던 경우다. 칸마다 맞는 값 / 틀린 값 / 못 읽음.",
    );
    if (rc.fields.length) {
      p(table(
        ["항목", ...LEVEL_NAME, "전체 (맞는 값 / 틀린 값 / 못 읽음)"],
        rc.fields.map((f) => {
          const t = f.levels.reduce((a, l) => [a[0] + l[0], a[1] + l[1], a[2] + l[2]], [0, 0, 0]);
          return [f.label, ...f.levels.map((l) => `${l[0]} / ${l[1]} / ${l[2]}`), `${t[0]} / ${t[1]} / ${t[2]}`];
        }),
      ));
    }
    if (rc.checks.length) {
      p("검사가 실패해 넘기거나 거부한 장 (검사 이름별, 단계별 장수 — kcd_dx 는 안내용이라 그것만으로는 넘기지 않는다):");
      p(table(["검사", ...LEVEL_NAME], rc.checks.map((c) => [`\`${c.id}\``, ...c.levels.map(String)])));
    }
    p(`넘기거나 거부한 장 가운데 넘긴 까닭이 모두 '맞는 값'뿐이었던 장(오경보만으로 사람 손이 간 서류): ${rc.onlyFalseAlarm.map((n, i) => `${LEVEL_NAME[i]} ${n}/${rc.notOk[i]}`).join(" · ")}.`);
    const before = (r.history ?? []).filter((h) => h.falseAlarms);
    if (before.length) {
      const now: Record<string, number> = Object.fromEntries(rc.fields.map((f) => [f.key, f.levels.reduce((s, l) => s + l[0], 0)]));
      const keys = [...new Set([...before.flatMap((h) => Object.keys(h.falseAlarms!)), ...Object.keys(now)])]
        .filter((k) => before.some((h) => h.falseAlarms![k]) || now[k])
        .sort((a, b) => (before[0].falseAlarms![b] ?? 0) - (before[0].falseAlarms![a] ?? 0));
      p("맞는 값을 넘긴 항목 수(오경보, 모든 단계 합)의 판 비교:");
      p(table(
        ["판", ...keys.map((k) => GRADE_LABEL[k as GradeKey] ?? k), "오경보만으로 넘긴 장 (0·1·2·3단계)"],
        [
          ...before.map((h) => [h.label, ...keys.map((k) => String(h.falseAlarms![k] ?? 0)), (h.onlyFalseAlarm ?? []).map((x) => `${x[0]}/${x[1]}`).join(" · ")]),
          ["**4차 후 (지금)**", ...keys.map((k) => String(now[k] ?? 0)), rc.onlyFalseAlarm.map((n, i) => `${n}/${rc.notOk[i]}`).join(" · ")],
        ],
      ));
    }
  }

  p("### 4.7 오인식 수용");
  p(table(
    ["조건", "금액", "식별 항목", "금액+식별+종류", "틀리게 통과한 식별 항목", "읽지 못한 채 통과한 식별 항목", "틀리게 통과한 보조 항목"],
    [...L, o].map((s, i) => [
      i < L.length ? LEVEL_NAME[i] : "**전체**", withUpper(s.wrongAccept.money), withUpper(s.wrongAccept.id), withUpper(s.wrongAccept.any),
      fieldCounts(s.wrongAcceptByField), fieldCounts(s.missingAcceptByField), `${s.extraWrongInOk}건`,
    ]),
  ));
  if (r.wrongAccepts.length) {
    p("틀린 값이 통과한 사례 (서식 견본 + 병원 이력):");
    p(table(
      ["사례", "서류", "조건", "틀린 값 (정답 → 읽은 값, 확신도·출처)", "비고", "청구이음 검사 뒤"],
      r.wrongAccepts.map((w) => [
        `\`${w.id}\``, typeName(w.docType), LEVEL_NAME[w.level] + (w.level ? ` · 시드 ${w.seed}` : ""),
        w.fields.map((f) => `${f.label}: ${showValue(f.truth)} → ${showValue(f.value)}${f.confidence !== null ? ` (${f.confidence}, ${f.origin})` : ""}`).join("<br>") || "–",
        w.note || "–", w.afterClaim,
      ]),
    ));
  } else p("틀린 값이 통과한 사례는 없었다.");

  p("### 4.8 검산이 고치거나 채운 값");
  p(table(
    ["조건", "검산으로 고친 값 (repaired): 옳게 고친 것", "다른 값에서 계산한 값 (derived): 옳은 것"],
    [...L, o].map((s, i) => [i < L.length ? LEVEL_NAME[i] : "**전체**", s.repaired[1] ? frac(s.repaired) : "0건", s.derived[1] ? frac(s.derived) : "0건"]),
  ));
  p("채점하는 항목(금액 여섯 항목·식별 항목)에서 origin 이 repaired·derived 인 값만 셌다. 세부내역 줄에는 origin 이 없어 세지 못했다.");

  p("### 4.9 넘겨야 하는 경우");
  p(table(
    ["경우", "기대", "장수", "rejected", "review", "ok · 값은 모두 맞음", "ok · 잘못 통과"],
    r.mustRefer.map((m) => [m.label, m.expect, String(m.n), String(m.rejected), String(m.review), String(m.okCorrect), m.okWrong ? `**${m.okWrong}**` : "0"]),
  ));
  const rot = r.mustRefer.find((m) => m.category === "rotated");
  if (rot) {
    p(rot.okCorrect === 0
      ? `돌아간 사진: **지원하지 않는다.** ${rot.n}장 가운데 바로 세워 읽은 것이 없다(rejected ${rot.rejected}, review ${rot.review}${rot.okWrong ? `, 잘못 통과 ${rot.okWrong}` : ""}). 전처리는 ±15° 안의 기울기만 바로잡는다.`
      : `돌아간 사진: ${rot.n}장 가운데 ${rot.okCorrect}장을 바로 세워 옳게 읽었다.`);
  }
  for (const m of r.mustRefer) {
    if (m.category === "card_slip") continue;
    p(`<details><summary>${m.label} ${m.n}장의 낱낱</summary>`, "", table(["사례", "읽은 종류", "판정", "내용"], m.cases.map((c) => [`\`${c.id}\``, typeName(c.readType), c.status, c.note || "–"])), "", "</details>");
  }
  p(`카드 전표(서식 견본·병원 이력)가 걸러진 비율: ${r.cardSlips.map((c, i) => `${LEVEL_NAME[i]} ${c[1] ? `${c[0]}/${c[1]}` : "–"}`).join(" · ")}.`);

  p("### 4.10 알려진 문제 재확인");
  if (r.known.length) {
    p(table(["번호", "문제", "적혀 있던 증상", "이번에 본 것", "그대로 나타났는가"], r.known.map((k) => [k.id, k.title, k.reported, k.observed.replace(/ \| /g, "<br>"), k.reproduced ? "**예**" : "아니오"])));
  } else p("이번 실행에는 넣지 않았다.");

  p("### 4.11 처리 시간");
  p(table(["조건", "중앙값", "90백분위", "평균"], [...L, o].map((s, i) => [i < L.length ? LEVEL_NAME[i] : "**전체**", sec(s.ms.median), sec(s.ms.p90), sec(s.ms.mean)])));

  // ───────────── 사전 실험 ─────────────
  p("## 5. 사전 실험(spike)과 나란히");
  p(table(["", ...r.spike.columns], r.spike.rows.map((x) => [x.label, ...x.values])));
  p(`**조건이 다르다.** ${r.spike.note}`);

  // ───────────── 해석 ─────────────
  p("## 6. 해석");
  const clean = L[0], hard = L[3];
  const lines: string[] = [];
  lines.push(
    `- **깨끗한 이미지**(병원 앱에서 받은 서류, 실손24 전송분의 가정)에서는 금액 항목 ${pct(clean.moneyFields)}, 식별 항목 ${pct(clean.idFields)}가 맞았고 ${pct(autoPass(clean))}가 사람 손 없이 통과했다.`,
    `- **사진이 나빠질수록 통과율이 내려간다**: 자동 통과율 ${L.map((s) => pct(autoPass(s), 0)).join(" → ")}. `
    + `3단계에서는 ${hard.docs}장 가운데 ${hard.status.review + hard.status.rejected}장이 사람에게 넘어가거나 다시 찍기로 돌아갔다. 설계 의도(읽기 어려우면 넘긴다)대로다.`,
  );
  lines.push(o.wrongAccept.money[0] === 0
    ? `- **금액**: 통과한 금액 서류 ${o.wrongAccept.money[1]}장에서 틀린 금액은 나오지 않았다. 다만 이 표본으로 말할 수 있는 것은 "틀린 금액이 통과할 비율이 ${upper(o.wrongAccept.money)}보다 낮을 가능성이 높다"까지다.`
    : `- **금액**: 통과한 금액 서류 ${o.wrongAccept.money[1]}장 가운데 ${o.wrongAccept.money[0]}장에서 틀린 금액이 통과했다 (4.7 절의 사례). 검산이 잡지 못하는 오독이 있다는 뜻이므로 고쳐야 한다.`);
  // 식별 항목을 지키는 장치 (판독 규칙이 바뀌면 이 글도 함께 고친다)
  const idGuard = "번호·기호·이름에는 검산식이 없어 같은 칸을 다시 읽어 맞춰 본다: 두 번 같을 때만 문턱 이상의 확신도를 주고(다르면 사람 확인), "
    + "환자 성명·기관 이름은 값 자리를 다른 전처리로 더 읽어(2배로 선명하게 한 것 하나와 이진화 문턱 130·150·170 셋) 선명하게 한 것이 다르거나 이진화 둘 이상이 다르면 사람에게 넘긴다 "
    + "(기관 이름의 '종합병원'·'○○과의원' 같은 종별 꼬리 낱말이 깨진 읽기는 세지 않는다). "
    + "기관 이름은 1.5배로 읽은 한 쌍(선명하게·이진화)이 둘 다 다르거나 1.75배로 선명하게 읽은 것이 받침 하나만 다를 때(빛 ↔ 빚)도 넘긴다(3차 수정). "
    + "환자 성명은 글자 칸의 잉크 비율로 뭉개진 글자도 잡는다. "
    + "질병분류기호는 형식을 엄격히 보고(숫자만 읽힌 것에서 영문자를 만들지 않는다) 영문 단독 모델로 한 번 더 읽어 두 모델이 같은 값을 낼 때 믿고, 확인서에서는 병명과 장(첫 글자)을 대조한다. "
    + "이 장치의 문턱은 이 평가 집합을 보고 정했으므로, 같은 집합의 숫자는 낙관적이다 — 다른 사진 시드로 잰 결과(`--photo-seeds`)를 함께 봐야 한다.";
  lines.push(o.wrongAccept.id[0] === 0
    ? `- **식별 항목**: 통과한 서류 ${o.wrongAccept.id[1]}장에서 틀리게 읽힌 식별 항목은 없었다 (95% 상한 ${upper(o.wrongAccept.id)}). ${idGuard}`
    : `- **식별 항목**: 통과한 서류 ${o.wrongAccept.id[1]}장 가운데 ${o.wrongAccept.id[0]}장에서 식별 항목이 틀린 채 통과했다 (${fieldCounts(o.wrongAcceptByField)}). `
      + `${idGuard} 그래도 같은 오독이 모든 읽기에서 되풀이되면 통과한다(흐린 사진에서 '희 → 회'처럼 획이 하나 다른 글자). `
      + "환자 성명은 청구이음이 본인 이름과 한 글자까지 대조하므로(4.7 절의 '청구이음 검사 뒤') 그대로 청구되지 않는다. "
      + "기관 이름은 청구이음이 등록 기관(사업자등록번호·요양기관기호·이름)으로 찾지 못하면 사람 확인으로 보낸다(4차 수정 R4-7 — 견본 서류의 기관은 등록 목록에 없어 "
      + "판독이 맞아도 '청구이음 검사 뒤 ok' 에서 빠진다). 번호는 서류끼리의 대조(영수증번호·교부번호)가 더 필요하다.");
  const missing = Object.keys(o.missingAcceptByField).length;
  if (missing) lines.push(`- **읽지 못한 채 통과한 값**: ${fieldCounts(o.missingAcceptByField)}. 필수 항목이 아니라서 통과한 것이다. 틀린 값은 아니지만, 그 값이 필요한 뒤 단계(예: 처방전의 질병분류기호로 서류 요건을 채우는 일)에서 다시 막힌다.`);
  const refWrong = r.mustRefer.filter((m) => m.okWrong);
  lines.push(refWrong.length
    ? `- **넘겨야 하는 경우**에서 잘못 통과한 것이 있다: ${refWrong.map((m) => `${m.label} ${m.okWrong}장`).join(", ")} (4.9 절).`
    : "- **넘겨야 하는 경우**(일부만 찍힘·가려짐·서류 아님·카드 전표·저해상도·돌아감)는 모두 통과하지 않았거나, 통과했더라도 값이 모두 맞았다.");
  const still = r.known.filter((k) => k.reproduced);
  if (r.known.length) lines.push(still.length ? `- **알려진 문제** ${r.known.length}건 가운데 ${still.length}건(${still.map((k) => k.id).join(", ")})이 그대로 나타났다 (4.10 절).` : `- **알려진 문제** ${r.known.length}건은 이번 실행에서 나타나지 않았다 (4.10 절).`);
  lines.push(
    `- **믿어도 되는가**: 이 가상 서식 안에서는 "금액은 검산을 통과한 것만 통과시킨다"는 설계가 숫자로 확인된다`
    + `${o.wrongAccept.money[0] === 0 ? "" : " (단, 위의 예외가 있다)"}. `
    + `${o.wrongAccept.id[0] === 0 ? "식별 항목도 이 표본에서는 틀린 채 통과하지 않았다." : "식별 항목은 아직 그렇지 않다 — 틀린 번호·기호가 통과한다."} `
    + "어느 쪽이든 실제 서류에 대한 보증은 아니다. 실제 서비스라면 통과한 서류도 보험사 심사에서 다시 확인되고, 가입자가 전송 전에 금액을 눈으로 확인하는 단계를 지난다.",
  );
  p(...lines);

  // ───────────── 한계 ─────────────
  p("## 7. 한계");
  p(...r.limits.map((x) => `- ${x}`));
  p("### 실제 서류로 재려면");
  p(
    "- **동의받은 표본**: 실제 가입자에게서 목적(판독 정확도 평가)을 밝히고 동의를 받아 모은 영수증·세부내역서·처방전·확인서. 주민등록번호 뒷자리·카드번호는 수집 단계에서 가린다. 민감정보(진료 기록)이므로 보관 기간·접근 권한·파기 절차를 정해야 한다.",
    "- **병원별 서식 차이를 덮는 구성**: 기관 종별(의원·병원·종합·상급종합·약국) × EMR 업체 × 서식 판(2024-07 개정 앞뒤) × 인쇄 방식(레이저·감열지·점선 프린터). 한 병원의 서류만 많이 모으면 숫자가 부풀려진다.",
    "- **실제 촬영 조건**: 여러 기종의 휴대전화, 고령 사용자가 직접 찍은 사진(손떨림·비스듬함·그림자·접힌 종이), 병원 앱에서 내려받은 PDF·이미지.",
    "- **사람이 만든 정답**: 두 사람이 따로 입력하고 다르면 세 번째 사람이 가리는 방식. 금액 여섯 항목과 식별 항목, 세부내역 줄까지.",
    "- **엔진을 맞추는 표본과 재는 표본의 분리**: 문턱값·사전을 고칠 때 본 서류로 성능을 말하지 않는다.",
    "- **표본 수**: 오인식 수용률이 0.5% 아래라고 말하려면 통과한 서류가 600장 넘게 있어야 한다(0건일 때의 95% 상한 ≈ 3/n).",
  );

  p("## 8. 다시 돌리는 법");
  p(
    "```",
    "npm run eval:ocr                 # 전체 (약 15분 이내, 4코어·인식 워커 2개 기준). docs/ocr-eval.json · docs/ocr-eval.md 를 다시 쓴다",
    "npm run eval:ocr -- --quick      # 2~3분. 결과는 임시 폴더에 쓰고 docs/ 는 건드리지 않는다",
    "npm run eval:ocr -- --seeds 2    # 모든 서류를 두 시드로 찍는다 (이미지가 1.75배쯤 늘어난다)",
    "npm run eval:ocr -- --sample 60  # 병원 이력에서 뽑는 장수",
    "npm run eval:ocr -- --cases DIR  # 틀린 값이 통과한 사례의 이미지·읽은 값을 DIR 에 남긴다",
    "npm run eval:ocr -- --report-only  # 다시 읽지 않고 지난 실행의 낱장 기록으로 이 보고서만 다시 쓴다",
    "npm run eval:ocr -- --photo-seeds 505,606 --out DIR  # 3차 수정의 보류 집합 (docs/ocr-eval-heldout2.md — 4차에서 이 결과를 보고 청구이음 규칙을 더해 이제는 보류가 아니다). 303,404 는 2차 때의 보류 집합",
    "```",
  );
  return out.join("\n");
}

/** 터미널에 찍는 짧은 요약 */
export function renderConsole(r: EvalReportX): string {
  const row = (name: string, s: Summary) =>
    `  ${name.padEnd(12)} ${String(s.docs).padStart(3)}장  분류 ${pct(s.classified).padStart(6)}  금액 ${pct(s.moneyFields).padStart(6)}  식별 ${pct(s.idFields).padStart(6)}  `
    + `통과 ${pct([s.status.ok, s.docs]).padStart(6)}  오인식 수용 금액 ${s.wrongAccept.money[0]}/${s.wrongAccept.money[1]} · 전체 ${s.wrongAccept.any[0]}/${s.wrongAccept.any[1]}  ${s.ms.median}ms`;
  return [
    `[OCR 평가 · ${r.mode}] 이미지 ${r.images}장, ${Math.round(r.durationSec)}초`,
    ...r.levels.map((s, i) => row(LEVEL_NAME[i].replace("깨끗한 이미지(0)", "깨끗함"), s)),
    row("전체", r.overall),
    `  넘겨야 하는 경우: ${r.mustRefer.map((m) => `${m.label} ${m.n - m.okWrong}/${m.n}`).join(", ")}`,
    `  알려진 문제: ${r.known.map((k) => `${k.id} ${k.reproduced ? "재현됨" : "재현 안 됨"}`).join(", ") || "-"}`,
    `  틀린 값이 통과한 사례 ${r.wrongAccepts.length}건${r.wrongAccepts.length ? `: ${r.wrongAccepts.map((w) => w.id).join(", ")}` : ""}`,
  ].join("\n");
}
