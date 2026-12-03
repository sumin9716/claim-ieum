"""
화면에 보이는 말 (앱의 것을 옮긴 표시용 값 — 규칙이 아니다). 앱에서 바뀌면 tests/test_labels.py 가 알려 준다.
  DOC_LABEL        src/lib/types.ts DOC_LABEL
  TYPE_LABEL·LINK_LABEL·KIND_LABEL   src/components/consoles/labels.ts
  EDITED_NAME_TAG  src/components/cases/text.ts EDITED_NAME_TAG — 사람이 고친(등록되지 않은) 병원 이름 뒤에 붙는 말
  DEAD_SKIP        src/lib/claims/board.ts DEAD — 다시 살아나지 않는 건너뜀
"""

DOC_LABEL = {
    "receipt": "진료비 계산서·영수증",
    "simple_receipt": "간이 외래 영수증",
    "pharmacy_receipt": "약제비 계산서·영수증",
    "detail": "진료비 세부내역서",
    "prescription": "처방전",
    "admission_cert": "입·퇴원확인서",
    "visit_cert": "통원확인서",
    "card_slip": "카드 매출전표",
    "unknown": "알 수 없는 서류",
}

TYPE_LABEL = {"tertiary": "상급종합병원", "general": "종합병원", "hospital": "병원", "clinic": "의원", "pharmacy": "약국"}
LINK_LABEL = {"linked": "연계 완료", "in_progress": "연계 절차 중", "unlinked": "미연계"}
KIND_LABEL = {"outpatient": "외래", "inpatient": "입원", "pharmacy": "조제"}

STAGE_LABEL = {
    "found": "찾음",
    "reading": "서류 읽는 중",
    "review": "확인 필요",
    "ready": "청구 준비됨",
    "drafted": "청구서에 담김",
    "claimed": "청구함",
    "skipped": "청구 대상 아님",
}
ROUTE_LABEL = {"s24": "실손24", "paper": "종이 서류"}
CLAIM_STATE_LABEL = {"draft": "작성 중", "sending": "보내는 중", "sent": "보냄"}
DOC_STATUS_LABEL = {"ok": "확인됨", "review": "확인 필요", "rejected": "거절·지움"}
ANOMALY_LABEL = {
    "same_visit": "같은 진료 기록이 다른 건에도",
    "receipt_reused": "같은 영수증 번호",
    "duplicate_suspect": "같은 진료로 보이는 건",
    "id_edited": "고친 병원 정보",
    "unregistered_high": "등록되지 않은 기관의 큰 금액",
}

#: 화면이 고친 이름 뒤에 괄호로 붙이는 말 (text.ts shownName 과 같은 모양: '이름 (직접 고친 이름 — 확인 전)')
EDITED_NAME_TAG = "직접 고친 이름 — 확인 전"


def shown_name(name: str, edited: bool) -> str:
    return f"{name} ({EDITED_NAME_TAG})" if edited else name

#: 다시 살아나지 않는 건너뜀 (이미 청구함 · 기한 지남 · 계약 없음 · 5세대 · 다른 곳에서 청구했다고 표시)
DEAD_SKIP = ("claimed", "expired", "no_policy", "plan_not_modeled", "claimed_elsewhere")

#: 지금 청구 대상으로 세는 단계 (board.ts isClaimable)
CLAIMABLE_STAGES = ("found", "reading", "review", "ready")


def label(table: dict, key: str | None) -> str:
    return table.get(key or "", key or "")
