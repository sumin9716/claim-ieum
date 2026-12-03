"""
검색 API (서비스 토큰 `Authorization: Bearer <OPS_SERVICE_TOKEN>` — web 서버만 부른다, 인터넷에 열지 않는다).

  GET  /ops/api/search?q=&subject=<userId>&types=cases,claims,docs,hospitals&limit=20
  GET  /ops/api/suggest?q=&subject=
  POST /ops/api/index/sync      {"subject"?: "u_kim", "full"?: false}
  GET  /ops/api/stats/overview

오류는 모두 {"error": {"code", "message"}} — 400 bad_request · 401 unauthorized · 503 not_configured / search_unavailable / index_missing / search_error.
"""
from __future__ import annotations

import hmac
import re
import time

from django.conf import settings
from rest_framework.response import Response
from rest_framework.views import APIView

from appdata.labels import EDITED_NAME_TAG
from appdata.stats import overview

from . import es as es_mod
from . import indexer
from .analysis import KINDS, USER_KINDS
from .errors import ApiError
from .query import hit_of, parse, search_body, suggest_body

SUBJECT = re.compile(r"^[A-Za-z0-9_.\-]{1,64}$")


class ServiceView(APIView):
    """서비스 토큰을 확인한다. 서버에 토큰이 없으면 503(not_configured), 요청의 토큰이 없거나 틀리면 401."""

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        want = settings.OPS_SERVICE_TOKEN
        if not want:
            raise ApiError(503, "not_configured", "OPS_SERVICE_TOKEN 이 설정되지 않아 검색 API 를 열지 않았어요.")
        got = request.headers.get("Authorization", "")
        token = got[7:] if got.startswith("Bearer ") else ""
        if not token or not hmac.compare_digest(token.encode(), want.encode()):
            raise ApiError(401, "unauthorized", "서비스 토큰이 없거나 맞지 않아요.")

    def handle_exception(self, exc):
        r = super().handle_exception(exc)
        if r.status_code == 401:
            r["WWW-Authenticate"] = 'Bearer realm="ops"'
        return r


def _subject(raw: str | None, required: bool) -> str | None:
    s = (raw or "").strip()
    if not s:
        if required:
            raise ApiError(400, "bad_request", "subject(사용자 id)가 있어야 해요 — 진료 건·청구서·서류는 그 사람 것만 찾아요.")
        return None
    if not SUBJECT.match(s):
        raise ApiError(400, "bad_request", "subject 모양이 이상해요.")
    return s


def _q(raw: str | None) -> str:
    q = (raw or "").strip()
    if not q:
        raise ApiError(400, "bad_request", "q(찾을 말)가 비었어요.")
    if len(q) > 100:
        raise ApiError(400, "bad_request", "q 는 100자까지예요.")
    return q


class SearchView(ServiceView):
    def get(self, request):
        q = _q(request.query_params.get("q"))
        types = [t.strip() for t in (request.query_params.get("types") or ",".join(KINDS)).split(",") if t.strip()]
        bad = [t for t in types if t not in KINDS]
        if bad or not types:
            raise ApiError(400, "bad_request", f"types 는 {','.join(KINDS)} 가운데에서 골라요 (모르는 것: {','.join(bad)}).")
        subject = _subject(request.query_params.get("subject"), required=any(t in USER_KINDS for t in types))
        try:
            limit = max(1, min(50, int(request.query_params.get("limit") or 20)))
        except ValueError as e:
            raise ApiError(400, "bad_request", "limit 은 숫자예요.") from e
        t0 = time.monotonic()
        dates, words = parse(q)
        if not dates and not words:
            raise ApiError(400, "bad_request", "찾을 낱말이 없어요.")
        searches, kinds = [], []
        for kind in dict.fromkeys(types):
            body = search_body(kind, dates, words, subject)
            if body is None:
                continue
            searches += [{"index": es_mod.index_name(kind)}, {**body, "size": limit}]
            kinds.append(kind)
        hits, counts = [], {k: 0 for k in dict.fromkeys(types)}
        if searches:
            try:
                res = es_mod.client().msearch(searches=searches)
            except Exception as e:  # noqa: BLE001
                raise es_mod.unavailable(e) from e
            for kind, r in zip(kinds, res["responses"]):
                if "error" in r:
                    err = r["error"]
                    if isinstance(err, dict) and err.get("type") == "index_not_found_exception":
                        raise es_mod.SearchUnavailable("검색 색인이 아직 없어요 — search_setup 과 search_sync --full 을 먼저 하세요.", "index_missing")
                    raise es_mod.SearchUnavailable(f"Elasticsearch 오류: {err.get('type') if isinstance(err, dict) else err}", "search_error")
                counts[kind] = r["hits"]["total"]["value"]
                hits += [hit_of(kind, h) for h in r["hits"]["hits"]]
        return Response({
            "engine": "elasticsearch",
            "took": int((time.monotonic() - t0) * 1000),
            "total": sum(counts.values()),
            "counts": counts,
            "hits": hits,
        })


class SuggestView(ServiceView):
    def get(self, request):
        q = _q(request.query_params.get("q"))[:30]
        subject = _subject(request.query_params.get("subject"), required=False)
        t0 = time.monotonic()
        kinds = (["cases", "docs"] if subject else []) + ["hospitals"]
        searches = []
        for kind in kinds:
            searches += [{"index": es_mod.index_name(kind)}, suggest_body(kind, q, subject)]
        try:
            res = es_mod.client().msearch(searches=searches)
        except Exception as e:  # noqa: BLE001
            raise es_mod.unavailable(e) from e
        out, seen = [], set()
        ql = q.lower()

        def add(text: str | None, kind: str, source: str, edited: bool = False):
            if not text or (text, kind) in seen:
                return
            seen.add((text, kind))
            out.append({"text": text, "kind": kind, "source": source, "nameEdited": edited,
                        "label": f"{text} ({EDITED_NAME_TAG})" if edited else text})

        for kind, r in zip(kinds, res["responses"]):
            if "error" in r:
                raise es_mod.SearchUnavailable("검색 색인이 아직 없어요 — search_setup 과 search_sync --full 을 먼저 하세요.", "index_missing")
            for h in r["hits"]["hits"]:
                s = h["_source"]
                if kind == "hospitals":
                    add(s.get("name"), "hospital", kind)
                    continue
                for field, what in (("hospitalName", "hospital"), ("diagnosis", "diagnosis"), ("dept", "dept")):
                    v = s.get(field)
                    if isinstance(v, str) and ql in v.lower():
                        add(v, what, kind, what == "hospital" and bool(s.get("nameEdited")))
        # 앞부분이 맞는 것 → 그 사람의 진료·서류에서 나온 것 → 병원 이름 순
        out.sort(key=lambda x: (not x["text"].lower().startswith(ql), x["source"] == "hospitals", x["kind"] != "hospital", x["text"]))
        return Response({"engine": "elasticsearch", "took": int((time.monotonic() - t0) * 1000), "suggestions": out[:10]})


class SyncView(ServiceView):
    def post(self, request):
        data = request.data if isinstance(request.data, dict) else {}
        subject = _subject(data.get("subject") if isinstance(data.get("subject"), str) else None, required=False)
        if data.get("subject") is not None and not isinstance(data.get("subject"), str):
            raise ApiError(400, "bad_request", "subject 는 글자여야 해요.")
        full = data.get("full", False)
        if not isinstance(full, bool):
            raise ApiError(400, "bad_request", "full 은 true/false 예요.")
        return Response(indexer.sync(subject, full=full, trigger="api"))


class StatsView(ServiceView):
    def get(self, request):
        return Response(overview())
