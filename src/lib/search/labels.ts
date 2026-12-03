/**
 * 검색 문서의 요약 글에 쓰는 말 — ops(Django)의 색인 문서(ops/appdata/labels.py)와 **같은 글**을 만들려고 같은 표를 둔다.
 * 내장 검색과 Elasticsearch 검색의 제목·요약이 엔진과 상관없이 같은 모양이 되게 한다(tests/search.builtin.test.ts 가 ops 표와 견준다).
 * 앱의 원본: DOC_LABEL(lib/types.ts) · TYPE_LABEL·LINK_LABEL·KIND_LABEL(components/consoles/labels.ts) · EDITED_NAME_TAG(components/cases/text.ts)
 *          · DEAD(claims/board.ts)
 */
import { DOC_LABEL as APP_DOC_LABEL } from "@/lib/types";
import { KIND_LABEL as CONSOLE_KIND_LABEL, LINK_LABEL as CONSOLE_LINK_LABEL, TYPE_LABEL as CONSOLE_TYPE_LABEL } from "@/components/consoles/labels";

export const DOC_LABEL: Record<string, string> = { ...APP_DOC_LABEL, unknown: "알 수 없는 서류" };
export const TYPE_LABEL: Record<string, string> = CONSOLE_TYPE_LABEL;
export const LINK_LABEL: Record<string, string> = CONSOLE_LINK_LABEL;
export const KIND_LABEL: Record<string, string> = CONSOLE_KIND_LABEL;

export const STAGE_LABEL: Record<string, string> = {
  found: "찾음", reading: "서류 읽는 중", review: "확인 필요", ready: "청구 준비됨", drafted: "청구서에 담김", claimed: "청구함", skipped: "청구 대상 아님",
};
export const ROUTE_LABEL: Record<string, string> = { s24: "실손24", paper: "종이 서류" };
export const CLAIM_STATE_LABEL: Record<string, string> = { draft: "작성 중", sending: "보내는 중", sent: "보냄" };
export const DOC_STATUS_LABEL: Record<string, string> = { ok: "확인됨", review: "확인 필요", rejected: "거절·지움" };
export const ANOMALY_LABEL: Record<string, string> = {
  same_visit: "같은 진료 기록이 다른 건에도",
  receipt_reused: "같은 영수증 번호",
  duplicate_suspect: "같은 진료로 보이는 건",
  id_edited: "고친 병원 정보",
  unregistered_high: "등록되지 않은 기관의 큰 금액",
};

/** 화면이 사람이 고친 병원 이름 뒤에 붙이는 말 (components/cases/text.ts EDITED_NAME_TAG 와 같은 글) */
export const EDITED_NAME_TAG = "직접 고친 이름 — 확인 전";
export const shownName = (name: string, edited: boolean) => (edited ? `${name} (${EDITED_NAME_TAG})` : name);

/** 다시 살아나지 않는 건너뜀 (claims/board.ts DEAD) — 색인에서 빼되 '다른 곳에서 청구'는 본인이 되돌릴 수 있어 남긴다 */
export const DEAD_SKIP: readonly string[] = ["claimed", "expired", "no_policy", "plan_not_modeled", "claimed_elsewhere"];
/** 지금 청구 대상으로 세는 단계 (claims/board.ts isClaimable) */
export const CLAIMABLE_STAGES: readonly string[] = ["found", "reading", "review", "ready"];

export const label = (table: Record<string, string>, key: string | null | undefined): string => table[key ?? ""] ?? key ?? "";
