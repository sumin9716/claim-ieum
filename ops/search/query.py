"""
검색·자동완성 질의 만들기와 결과 모양.

안전: 사용자의 글은 query_string 같은 연산자 문법에 넣지 않는다 — match(낱말)·wildcard(이스케이프한 글자)·term 만 쓴다.
사람별 색인(cases·claims·docs)은 bool.filter 의 term userId 로 언제나 거른다(질의 글과 상관없이).

질의 풀기
  날짜   '2026년 4월 16일'·'2026-04-16'·'2026.4.16'·'2026년 4월'·'4월 16일'·'4/16'·'4월'·'2026년'·'올해'·'작년'·'재작년'
         → 문서의 날짜 열쇠(y·m·ym·md·ymd)에 맞아야 한다 (병원·약국 색인에는 날짜가 없어 날짜 질의면 나오지 않는다)
  낱말   띄어쓰기로 나눈 낱말마다 '어느 필드에든 맞아야' 한다(AND). 낱말 끝의 조사('에서'·'에'·'을' …)를 뗀 꼴도 함께 본다(OR).
         두 글자 이상은 n-gram(부분 일치) + 본문 분석기(nori 가 있으면 nori), 한 글자는 와일드카드 '*글자*'.
"""
from __future__ import annotations

import datetime as dt
import html
import re

from django.conf import settings

from appdata.labels import CLAIMABLE_STAGES

from .analysis import USER_KINDS

PARTICLES = ("에서는", "에서", "에게", "으로", "까지", "부터", "이랑", "하고", "에는", "에", "의", "을", "를", "은", "는", "이", "가", "도", "로", "와", "과", "랑")

#: 필드와 가중치 (본문 분석기 필드·n-gram 하위 필드 모두)
FIELDS = {
    "cases": ["hospitalName^4", "diagnosis^3", "dept^2", "search_text"],
    "claims": ["hospitalNames^4", "preparedByName^2", "search_text"],
    "docs": ["hospitalName^3", "diagnosis^3", "docLabel^2", "items", "search_text"],
    "hospitals": ["name^4", "dept^2", "typeLabel", "search_text"],
}
#: 정확히 맞으면 크게 올리는 keyword 필드 (접수번호·질병분류기호)
EXACT = {"cases": ["kcd"], "claims": ["receiptNo"], "docs": ["receiptNo", "kcd"], "hospitals": []}

MAX_Q = 100


def today() -> dt.date:
    if settings.DEMO_TODAY:
        try:
            return dt.date.fromisoformat(settings.DEMO_TODAY)
        except ValueError:
            pass
    return dt.date.today()


_FULL = re.compile(r"(\d{4})\s*(?:년|[-./])\s*(\d{1,2})\s*(?:월|[-./])\s*(\d{1,2})\s*일?")
_YM = re.compile(r"(\d{4})\s*년\s*(\d{1,2})\s*월")
_MD = re.compile(r"(?<!\d)(\d{1,2})\s*월\s*(\d{1,2})\s*일")
_SLASH = re.compile(r"(?<![\d/])(\d{1,2})/(\d{1,2})(?![\d/])")
_Y = re.compile(r"(\d{4})\s*년")
_M = re.compile(r"(?<!\d)(\d{1,2})\s*월")
_REL = {"재작년": 2, "작년": 1, "지난해": 1, "올해": 0, "금년": 0}


def _ok_md(mo: int, d: int | None = None) -> bool:
    return 1 <= mo <= 12 and (d is None or 1 <= d <= 31)


def parse(q: str) -> tuple[list[dict], list[str]]:
    """질의 → (날짜 조건 [{field: value}], 낱말들)."""
    q = (q or "")[:MAX_Q]
    dates: list[dict] = []

    def take(rx, fn):
        nonlocal q
        def sub(mt):
            cond = fn(*mt.groups())
            if cond is None:
                return mt.group(0)
            dates.append(cond)
            return " "
        q = rx.sub(sub, q)

    take(_FULL, lambda y, mo, d: {"ymd": f"{int(y):04d}-{int(mo):02d}-{int(d):02d}"} if _ok_md(int(mo), int(d)) else None)
    take(_YM, lambda y, mo: {"ym": f"{int(y):04d}-{int(mo):02d}"} if _ok_md(int(mo)) else None)
    take(_MD, lambda mo, d: {"md": f"{int(mo):02d}-{int(d):02d}"} if _ok_md(int(mo), int(d)) else None)
    take(_SLASH, lambda mo, d: {"md": f"{int(mo):02d}-{int(d):02d}"} if _ok_md(int(mo), int(d)) else None)
    take(_Y, lambda y: {"y": f"{int(y):04d}"})
    take(_M, lambda mo: {"m": f"{int(mo):02d}"} if _ok_md(int(mo)) else None)
    for word, back in _REL.items():
        if word in q:
            q = q.replace(word, " ")
            dates.append({"y": f"{today().year - back:04d}"})
    words = [w for w in re.split(r"[\s,·]+", q) if w]
    # 질의에 섞인 따옴표·괄호 같은 부호만 떼어 낸다 (글자·숫자·-·_ 는 남긴다 — 접수번호 'EP-20261127-00001')
    words = [re.sub(r"^[^\w]+|[^\w]+$", "", w) for w in words]
    return dates, [w for w in words if w][:8]


def variants(word: str) -> list[str]:
    out = [word]
    for p in PARTICLES:
        if word.endswith(p) and len(word) - len(p) >= 2:
            out.append(word[: -len(p)])
            break
    return out


def _wild(s: str) -> str:
    return re.sub(r"([*?\\])", r"\\\1", s.lower())


def word_clause(kind: str, word: str) -> dict:
    should: list[dict] = []
    for v in variants(word):
        if len(v) >= 2:
            should.append({"multi_match": {"query": v, "type": "best_fields", "operator": "and",
                                           "fields": [f.replace("^", ".ngram^") if "^" in f else f"{f}.ngram" for f in FIELDS[kind]]}})
            should.append({"multi_match": {"query": v, "type": "best_fields", "operator": "and", "fields": FIELDS[kind], "boost": 2}})
        else:
            for f in FIELDS[kind]:
                name = f.split("^")[0]
                should.append({"wildcard": {f"{name}.kw": {"value": f"*{_wild(v)}*", "case_insensitive": True}}})
        for f in EXACT[kind]:
            should.append({"term": {f: {"value": v.lower(), "boost": 10}}})
    return {"bool": {"should": should, "minimum_should_match": 1}}


def search_body(kind: str, dates: list[dict], words: list[str], subject: str | None) -> dict | None:
    if kind == "hospitals" and dates:
        return None
    must = [word_clause(kind, w) for w in words]
    must += [{"term": cond} for cond in dates]
    filters = [{"term": {"userId": subject}}] if kind in USER_KINDS else []
    hl_words = [v for w in words for v in variants(w) if len(v) >= 2]
    # 같은 점수면 지금 청구할 수 있는 건을 위로 (저장된 단계만 본다 — 순위만 바꾸고 거르지 않는다)
    prefer = [{"terms": {"stage": list(CLAIMABLE_STAGES), "boost": 0.5}}] if kind == "cases" else []
    body: dict = {
        "query": {"bool": {"must": must or [{"match_all": {}}], "filter": filters, "should": prefer}},
        "sort": ["_score", {"date": {"order": "desc", "missing": "_last", "unmapped_type": "date"}}],
        "track_total_hits": True,
    }
    if hl_words:
        body["highlight"] = {
            "encoder": "html", "pre_tags": ["<em>"], "post_tags": ["</em>"], "require_field_match": False,
            "fields": {"summary.ngram": {"number_of_fragments": 0, "highlight_query": {
                "bool": {"should": [{"match": {"summary.ngram": {"query": v, "operator": "and"}}} for v in hl_words]}}}},
        }
    return body


_ADJ = re.compile(r"</em><em>")


def snippet(src: dict, hit: dict) -> str:
    hl = (hit.get("highlight") or {}).get("summary.ngram")
    if hl:
        return _ADJ.sub("", hl[0])
    return html.escape(src.get("summary") or "", quote=True)


def title_of(kind: str, s: dict) -> str:
    if kind == "cases":
        return s.get("hospitalLabel") or s.get("hospitalName") or ""
    if kind == "claims":
        return "청구서 — " + (", ".join(s.get("hospitalLabels") or []) or "진료 없음")
    if kind == "docs":
        return f"{s.get('docLabel')} — {s.get('hospitalLabel')}" if s.get("hospitalLabel") else s.get("docLabel") or ""
    return s.get("name") or ""


#: 결과의 fields 에 싣는 값 (색인의 저장된 값 그대로)
FIELD_KEYS = {
    "cases": ["hospitalId", "hospitalName", "hospitalLabel", "nameEdited", "date", "endDate", "kind", "dept", "kcd", "diagnosis", "paid",
              "stage", "route", "skipReason", "claimedElsewhere", "anomalyKind", "inTotal", "suspect", "claimId"],
    "claims": ["state", "receiptNo", "sentAt", "createdAt", "estAmount", "estLow", "estHigh", "hospitalNames", "hospitalLabels", "nameEdited",
               "caseIds", "visitDates", "draftedBy", "draftedByName", "revisedBy", "revisedByName", "preparedBy", "preparedByName", "reviewState"],
    "docs": ["caseId", "claimId", "docType", "docLabel", "status", "hospitalName", "hospitalLabel", "nameEdited", "periodStart", "periodEnd",
             "diagnosis", "kcd", "receiptNo"],
    "hospitals": ["name", "type", "typeLabel", "dept", "linkStatus", "linkLabel", "hasApp", "online"],
}


def hit_of(kind: str, hit: dict) -> dict:
    s = hit.get("_source") or {}
    return {
        "type": kind,
        "id": hit["_id"],
        "title": title_of(kind, s),
        "snippet": snippet(s, hit),
        "date": s.get("date"),
        "score": round(float(hit.get("_score") or 0), 4),
        "fields": {k: s.get(k) for k in FIELD_KEYS[kind]},
    }


def suggest_body(kind: str, q: str, subject: str | None) -> dict:
    fields = {"hospitals": ["name"], "cases": ["hospitalName", "diagnosis", "dept"], "docs": ["diagnosis"]}[kind]
    should = []
    for f in fields:
        should.append({"match": {f"{f}.ac": {"query": q, "operator": "and", "boost": 3}}})
        if len(q) >= 2:
            should.append({"match": {f"{f}.ngram": {"query": q, "operator": "and"}}})
    filters = [{"term": {"userId": subject}}] if kind in USER_KINDS else []
    return {"query": {"bool": {"should": should, "minimum_should_match": 1, "filter": filters}}, "size": 20,
            "_source": fields + ["nameEdited"]}
