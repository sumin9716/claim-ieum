/**
 * 서류 분류 — 제목과 특징 라벨로 서류 종류를 정한다.
 * 제목만 보면 OCR 이 큰 글씨 제목을 틀리게 읽었을 때 길을 잃고, 라벨만 보면 비슷한 서식(영수증 3종)을 가르기 어렵다.
 * 그래서 둘을 합쳐 점수를 낸다: 제목 0.55 + 특징 라벨 0.45. 어느 것도 0.4 를 넘지 못하면 "unknown".
 */
import type { DocType } from "../types";
import type { Layout } from "./layout";
import { labelForm, similarity } from "./lexicon";

interface Spec {
  /** 제목에 나오는 말 (여러 표기) */
  titles: string[];
  /** 이 서류에만(또는 주로) 나오는 라벨·낱말 */
  features: string[];
  /** 있으면 이 서류가 아닌 낱말 */
  against?: string[];
}

const SPECS: Record<DocType, Spec> = {
  receipt: {
    titles: ["진료비계산서영수증"],
    features: ["진료기간", "금액산정내용", "납부할금액", "환자부담총액", "진료비총액", "본인부담금", "공단부담금", "요양기관종류"],
    against: ["간이외래", "약제비", "세부산정내역"],
  },
  simple_receipt: {
    titles: ["간이외래진료비계산서영수증", "간이외래진료비계산서"],
    features: ["진료일", "환자부담총액", "진료비총액", "본인부담금", "공단부담금", "사업자등록번호", "진찰료"],
    against: ["약제비", "금액산정내용", "세부산정내역"],
  },
  pharmacy_receipt: {
    titles: ["약제비계산서영수증", "약제비계산서"],
    features: ["조제일", "약제비총액", "약품비", "조제기본료", "복약지도료", "조제료", "투약일수", "본인부담금"],
    against: ["진료비총액", "세부산정내역"],
  },
  detail: {
    titles: ["진료비세부산정내역", "진료비세부내역서", "세부산정내역"],
    features: ["코드", "명칭", "횟수", "일수", "총액", "일자", "본인부담금", "공단부담금"],
  },
  prescription: {
    titles: ["처방전"],
    features: ["요양기관기호", "질병분류기호", "처방의약품의명칭", "1회투약량", "1일투여횟수", "총투약일수", "용법", "면허번호", "사용기간"],
  },
  admission_cert: {
    titles: ["입퇴원확인서", "입원확인서", "입퇴원사실확인서"],
    features: ["입원일", "퇴원일", "입원일수", "병명", "질병분류기호", "진료과", "용도"],
    against: ["통원일"],
  },
  visit_cert: {
    titles: ["통원확인서", "통원치료확인서", "외래진료확인서"],
    features: ["통원일", "통원일수", "병명", "질병분류기호", "진료과", "용도"],
    against: ["입원일", "퇴원일"],
  },
  card_slip: {
    titles: ["신용카드매출전표", "카드매출전표", "매출전표"],
    features: ["가맹점명", "승인번호", "카드번호", "결제금액", "거래일시", "카드종류", "부가세", "면세금액"],
  },
};

/** 글 안에 낱말이 (조금 틀리게라도) 들어 있는 정도 0~1 */
export function containsScore(text: string, word: string): number {
  const t = labelForm(text), w = labelForm(word);
  if (!t || !w) return 0;
  if (t.includes(w)) return 1;
  let best = 0;
  for (let len = Math.max(1, w.length - 1); len <= w.length + 1; len++) {
    for (let i = 0; i + len <= t.length; i++) {
      const s = similarity(t.slice(i, i + len), w);
      if (s > best) best = s;
    }
  }
  return best;
}

export interface Classified {
  docType: DocType | "unknown";
  /** 0~100 */
  confidence: number;
  scores: Record<DocType, number>;
}

export function classify(layout: Layout): Classified {
  const cells = layout.cells.filter((c) => c.lines.length);
  // 제목은 종이 위쪽 3분의 1 에 있는 큰 글씨다. 큰 글씨만 고르면 본문의 같은 낱말(안내문의 '계산서·영수증')에 속지 않는다
  const top = cells.filter((c) => c.ink.y0 < layout.height * 0.35);
  const big = top.filter((c) => !c.bounded && (c.ink.y1 - c.ink.y0) / Math.max(1, c.bands.length) > layout.charH * 1.25);
  const titleText = (big.length ? big : top.filter((c) => !c.bounded)).map((c) => c.text).join(" ");
  // 짧은 라벨은 칸(줄) 단위로 견준다 — 긴 글 속에서 찾으면 우연히 비슷한 곳이 생긴다
  const lineForms = cells.flatMap((c) => c.lines.map((l) => labelForm(l.text))).filter(Boolean);
  const has = (word: string): number => {
    const w = labelForm(word);
    let best = 0;
    for (const f of lineForms) {
      if (f.length < w.length - 1) continue;
      // 줄의 앞머리가 그 낱말이거나, 줄 전체가 그 낱말
      const s = Math.max(similarity(f.slice(0, w.length), w), f.length <= w.length + 1 ? similarity(f, w) : 0);
      if (s > best) best = s;
      if (best === 1) break;
    }
    const min = w.length <= 2 ? 0.99 : 0.8;
    return best >= min ? best : 0;
  };

  const scores = {} as Record<DocType, number>;
  for (const [type, spec] of Object.entries(SPECS) as [DocType, Spec][]) {
    const title = Math.max(...spec.titles.map((t) => containsScore(titleText, t)));
    const titleScore = title >= 0.72 ? title : 0;
    const feat = spec.features.reduce((s, f) => s + (has(f) > 0 ? 1 : 0), 0) / spec.features.length;
    const against = (spec.against ?? []).some((a) => containsScore(titleText, a) >= 0.85 || has(a) > 0);
    scores[type] = Math.max(0, 0.55 * titleScore + 0.45 * feat - (against ? 0.3 : 0));
  }
  const ranked = (Object.entries(scores) as [DocType, number][]).sort((a, b) => b[1] - a[1]);
  const [best, second] = ranked;
  if (best[1] < 0.4) return { docType: "unknown", confidence: Math.round(Math.max(0, 0.4 - best[1]) * 250), scores };
  // 확신도: 점수 자체와 2위와의 차이를 함께 본다
  const margin = best[1] - second[1];
  const confidence = Math.round(100 * Math.min(1, best[1] * 0.75 + Math.min(0.25, margin)));
  return { docType: best[0], confidence, scores };
}
