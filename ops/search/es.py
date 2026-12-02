"""Elasticsearch 연결·색인 이름·색인 만들기."""
from __future__ import annotations

import functools

from django.conf import settings
from elasticsearch import Elasticsearch
from elasticsearch import exceptions as es_exc

from .analysis import KINDS, index_body


class SearchUnavailable(Exception):
    """Elasticsearch 에 닿지 않거나 색인이 없다 — API 는 503 과 이 까닭을 돌려준다."""

    def __init__(self, reason: str, code: str = "search_unavailable"):
        super().__init__(reason)
        self.reason = reason
        self.code = code


@functools.lru_cache(maxsize=8)
def _client(url: str) -> Elasticsearch:
    return Elasticsearch(url, request_timeout=5, max_retries=1, retry_on_timeout=False)


def client() -> Elasticsearch:
    url = settings.ELASTICSEARCH_URL
    if not url:
        raise SearchUnavailable("ELASTICSEARCH_URL 이 설정되지 않았어요.", "not_configured")
    return _client(url)


def index_name(kind: str) -> str:
    return f"{settings.SEARCH_INDEX_PREFIX}-{kind}"


def has_nori(es: Elasticsearch) -> bool:
    """클러스터의 모든 노드에 analysis-nori 가 있는가 (`_cat/plugins`)."""
    rows = es.cat.plugins(format="json")
    nodes = {r.get("name") for r in es.cat.nodes(format="json", h="name")}
    with_nori = {r.get("name") for r in rows if r.get("component") == "analysis-nori"}
    return bool(nodes) and nodes <= with_nori


def unavailable(e: Exception) -> SearchUnavailable:
    if isinstance(e, SearchUnavailable):
        return e
    if isinstance(e, es_exc.NotFoundError):
        return SearchUnavailable("검색 색인이 아직 없어요 — python manage.py search_setup 과 search_sync --full 을 먼저 하세요.", "index_missing")
    if isinstance(e, (es_exc.ConnectionError, es_exc.ConnectionTimeout)):
        return SearchUnavailable(f"Elasticsearch 에 닿지 않아요 ({settings.ELASTICSEARCH_URL}).")
    if isinstance(e, es_exc.ApiError):
        return SearchUnavailable(f"Elasticsearch 가 오류를 돌려줬어요 ({e.meta.status} {e.message}).", "search_error")
    return SearchUnavailable(f"검색 중 오류: {type(e).__name__}", "search_error")


def setup(recreate: bool = False) -> dict:
    """색인 4개를 만든다(있으면 그대로, recreate 면 지우고 다시). 돌려줌: {analyzer, created: [...], kept: [...]}"""
    es = client()
    try:
        nori = has_nori(es)
        created, kept = [], []
        for kind in KINDS:
            name = index_name(kind)
            if es.indices.exists(index=name):
                if not recreate:
                    kept.append(name)
                    continue
                es.indices.delete(index=name)
            es.indices.create(index=name, **index_body(kind, nori))
            created.append(name)
        return {"analyzer": "nori" if nori else "standard+ngram", "created": created, "kept": kept}
    except Exception as e:  # noqa: BLE001 — 까닭을 붙여 다시 던진다
        raise unavailable(e) from e


def drop_all() -> None:
    es = client()
    for kind in KINDS:
        es.indices.delete(index=index_name(kind), ignore_unavailable=True)


def analyzer_in_use() -> str | None:
    """지금 색인이 쓰는 분석기 (_meta.analyzer). 색인이 없으면 None."""
    es = client()
    try:
        m = es.indices.get_mapping(index=index_name("cases"))
    except es_exc.NotFoundError:
        return None
    for v in m.body.values():
        return v["mappings"].get("_meta", {}).get("analyzer")
    return None
