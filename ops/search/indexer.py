"""
색인 맞추기. 앱 표에는 '바뀐 때' 열이 없으므로 증분은 내용 지문으로 한다:
  1) 범위(한 사람 또는 전체)의 문서를 앱 DB 에서 지금 모양으로 만든다 (documents.py)
  2) 색인에 있는 같은 범위의 문서 id·지문(digest)을 읽는다
  3) 지문이 다르거나 없는 문서만 다시 넣고, DB 에 없는(지운 건·지운 서류·되살아나지 않는 건너뜀) 문서는 색인에서 지운다
full=True 면 지문과 상관없이 모두 다시 넣는다(전체 다시 만들기). 색인 설정을 바꿨으면 search_setup --recreate 뒤 full.
"""
from __future__ import annotations

import logging
import time

from django.db import transaction
from elasticsearch import helpers

from . import es as es_mod
from .documents import BUILDERS, hospital_docs
from .models import SyncRun

log = logging.getLogger("ops.search")


def _existing(es, index: str, user_id: str | None) -> dict[str, str]:
    query = {"term": {"userId": user_id}} if user_id else {"match_all": {}}
    out: dict[str, str] = {}
    for hit in helpers.scan(es, index=index, query={"query": query, "_source": ["digest"]}, size=1000, preserve_order=False):
        out[hit["_id"]] = (hit.get("_source") or {}).get("digest", "")
    return out


def _actions(index: str, docs: dict, existing: dict[str, str], full: bool):
    put = [k for k, v in docs.items() if full or existing.get(k) != v["digest"]]
    gone = [k for k in existing if k not in docs]
    acts = [{"_op_type": "index", "_index": index, "_id": k, "_source": docs[k]} for k in put]
    acts += [{"_op_type": "delete", "_index": index, "_id": k} for k in gone]
    return acts, len(put), len(gone)


def sync(user_id: str | None = None, full: bool = False, trigger: str = "command") -> dict:
    """한 사람(user_id) 또는 전체를 맞춘다. 돌려줌: {indexed, deleted, took}(took = 밀리초). 사람 하나면 병원 색인은 건드리지 않는다."""
    t0 = time.monotonic()
    indexed = deleted = 0
    err = ""
    try:
        es = es_mod.client()
        actions = []
        # 한 번의 읽기 묶음 안에서 만든다 — 앱이 그 사이에 쓴 것이 반쯤만 보이지 않게(REPEATABLE READ 스냅숏)
        from django.db import connection

        outer = not connection.in_atomic_block
        with transaction.atomic():
            if outer:
                with connection.cursor() as cur:
                    cur.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            built = {kind: builder(user_id) for kind, builder in BUILDERS.items()}
            if not user_id:
                built["hospitals"] = hospital_docs()
        for kind, docs in built.items():
            index = es_mod.index_name(kind)
            existing = _existing(es, index, user_id if kind != "hospitals" else None)
            acts, n_put, n_gone = _actions(index, docs, existing, full)
            actions += acts
            indexed += n_put
            deleted += n_gone
        if actions:
            helpers.bulk(es, actions, refresh=True, raise_on_error=True, chunk_size=500)
    except Exception as e:  # noqa: BLE001
        err = str(getattr(e, "reason", e))[:500]
        _record(user_id, full, trigger, indexed, deleted, t0, err)
        raise es_mod.unavailable(e) from e
    return _record(user_id, full, trigger, indexed, deleted, t0, err)


def _record(user_id, full, trigger, indexed, deleted, t0, err) -> dict:
    took = int((time.monotonic() - t0) * 1000)
    try:
        SyncRun.objects.create(scope=user_id or "all", full=full, trigger=trigger, indexed=indexed if not err else 0,
                               deleted=deleted if not err else 0, took_ms=took, ok=not err, error=err)
    except Exception:  # noqa: BLE001 — 기록 실패가 색인 맞추기를 막지 않게
        log.exception("색인 맞추기 기록을 남기지 못함")
    return {"indexed": indexed, "deleted": deleted, "took": took}
