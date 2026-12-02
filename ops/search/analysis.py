"""
색인 4개의 설정·매핑 (STACK-SPEC §5). 순수 함수 — 클러스터 없이 단위 시험한다(tests/test_analysis.py).

한국어 분석
  nori 있음  본문 필드 = nori_tokenizer(decompound_mode mixed — 복합어를 나누고 원래 낱말도 남김) + lowercase
  nori 없음  본문 필드 = standard 토크나이저 + lowercase (띄어쓰기 단위)
  둘 다       부분 일치용 하위 필드 `.ngram` = 2~3-gram(글자·숫자) + lowercase — '정형외과' 가 '수성튼튼정형외과의원' 에 걸린다
              자동완성용 하위 필드 `.ac` = edge n-gram(1~20) — 병원 이름·병명의 앞부분
              한 글자 검색용 하위 필드 `.kw` = keyword(소문자) — 와일드카드 '*눈*' (n-gram 은 두 글자부터라)
nori 여부는 색인을 만들 때 `_cat/plugins` 로 보고(es.has_nori) 색인의 _meta.analyzer 에 남긴다.
"""
from __future__ import annotations

MAPPING_VERSION = 1

KINDS = ("cases", "claims", "docs", "hospitals")
#: 사용자 구분이 있는 색인 (검색은 반드시 userId == subject 로 거른다)
USER_KINDS = ("cases", "claims", "docs")


def analysis(nori: bool) -> dict:
    tokenizers: dict = {
        "ci_ngram": {"type": "ngram", "min_gram": 2, "max_gram": 3, "token_chars": ["letter", "digit"]},
        "ci_edge": {"type": "edge_ngram", "min_gram": 1, "max_gram": 20, "token_chars": ["letter", "digit"]},
    }
    analyzers: dict = {
        "ci_ngram": {"type": "custom", "tokenizer": "ci_ngram", "filter": ["lowercase"]},
        "ci_edge": {"type": "custom", "tokenizer": "ci_edge", "filter": ["lowercase"]},
        "ci_edge_search": {"type": "custom", "tokenizer": "standard", "filter": ["lowercase"]},
    }
    if nori:
        tokenizers["ci_nori"] = {"type": "nori_tokenizer", "decompound_mode": "mixed", "discard_punctuation": True}
        analyzers["ci_text"] = {"type": "custom", "tokenizer": "ci_nori", "filter": ["lowercase"]}
    else:
        analyzers["ci_text"] = {"type": "custom", "tokenizer": "standard", "filter": ["lowercase"]}
    return {
        "tokenizer": tokenizers,
        "analyzer": analyzers,
        "normalizer": {"ci_lower": {"type": "custom", "filter": ["lowercase"]}},
    }


def text(ac: bool = False) -> dict:
    """한국어 본문 필드 (+ .ngram, .kw, ac 면 .ac)."""
    fields: dict = {
        "ngram": {"type": "text", "analyzer": "ci_ngram"},
        "kw": {"type": "keyword", "normalizer": "ci_lower", "ignore_above": 2000},
    }
    if ac:
        fields["ac"] = {"type": "text", "analyzer": "ci_edge", "search_analyzer": "ci_edge_search"}
    return {"type": "text", "analyzer": "ci_text", "fields": fields}


KW = {"type": "keyword"}
BOOL = {"type": "boolean"}
LONG = {"type": "long"}
DATE = {"type": "date", "format": "strict_date_optional_time||yyyy-MM-dd"}
# 날짜 질의용 열쇠 (여러 날짜를 가진 문서도 '연-월'을 한 덩이로 맞춘다)
DATE_KEYS = {"y": KW, "ym": KW, "md": KW, "ymd": KW, "m": KW}

COMMON = {
    "userId": KW,
    "digest": {"type": "keyword", "index": False},
    "summary": text(),
    "search_text": text(),
    "date": DATE,
    **DATE_KEYS,
}

PROPERTIES = {
    "cases": {
        **COMMON,
        "caseId": KW,
        "hospitalId": KW,
        "hospitalName": text(ac=True),
        "hospitalLabel": {"type": "keyword", "index": False},
        "nameEdited": BOOL,
        "hospitalType": KW,
        "endDate": DATE,
        "kind": KW,
        "dept": text(ac=True),
        "kcd": {"type": "keyword", "normalizer": "ci_lower"},
        "diagnosis": text(ac=True),
        "paid": LONG,
        "stage": KW,
        "route": KW,
        "foundBy": KW,
        "skipReason": KW,
        "claimedElsewhere": BOOL,
        "anomalyKind": KW,
        "inTotal": BOOL,
        "suspect": BOOL,
        "claimId": KW,
        "receiptNo": KW,
        "createdAt": DATE,
    },
    "claims": {
        **COMMON,
        "claimId": KW,
        "state": KW,
        "receiptNo": {"type": "keyword", "normalizer": "ci_lower"},
        "transmissionNo": KW,
        "sentAt": DATE,
        "createdAt": DATE,
        "estAmount": LONG,
        "estLow": LONG,
        "estHigh": LONG,
        "hospitalNames": text(ac=True),
        "hospitalLabels": {"type": "keyword", "index": False},
        "nameEdited": BOOL,
        "caseIds": KW,
        "visitDates": DATE,
        "draftedBy": KW,
        "draftedByName": text(),
        "revisedBy": KW,
        "revisedByName": text(),
        "preparedBy": KW,
        "preparedByName": text(),
        "sentBy": KW,
        "reviewState": KW,
    },
    "docs": {
        **COMMON,
        "docId": KW,
        "caseId": KW,
        "claimId": KW,
        "docType": KW,
        "docLabel": text(),
        "status": KW,
        "readState": KW,
        "source": KW,
        "hospitalName": text(ac=True),
        "hospitalLabel": {"type": "keyword", "index": False},
        "nameEdited": BOOL,
        "periodStart": DATE,
        "periodEnd": DATE,
        "diagnosis": text(ac=True),
        "kcd": {"type": "keyword", "normalizer": "ci_lower"},
        "dept": text(),
        "items": text(),
        "receiptNo": {"type": "keyword", "normalizer": "ci_lower"},
        "confidence": LONG,
        "uploadedBy": KW,
        "createdAt": DATE,
    },
    "hospitals": {
        "hospitalId": KW,
        "digest": {"type": "keyword", "index": False},
        "summary": text(),
        "search_text": text(),
        "name": text(ac=True),
        "type": KW,
        "typeLabel": text(),
        "dept": text(ac=True),
        "linkStatus": KW,
        "linkLabel": {"type": "keyword", "index": False},
        "hasApp": BOOL,
        "online": BOOL,
    },
}


def index_body(kind: str, nori: bool) -> dict:
    """색인 하나를 만드는 본문 (settings + mappings). 단일 노드라 복제본 0."""
    return {
        "settings": {"number_of_shards": 1, "number_of_replicas": 0, "analysis": analysis(nori)},
        "mappings": {
            "dynamic": "strict",
            "_meta": {"analyzer": "nori" if nori else "standard+ngram", "version": MAPPING_VERSION, "kind": kind},
            "properties": PROPERTIES[kind],
        },
    }
