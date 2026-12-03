"""/ops/healthz (로드 밸런서용, 로그인 없음, 쓰기 없음)와 운영 콘솔의 통계 한 장."""
from __future__ import annotations

import json

from django.contrib import admin
from django.db import connection
from django.http import JsonResponse
from django.template.response import TemplateResponse
from django.views.decorators.http import require_GET

from .stats import overview


@require_GET
def healthz(request):
    """{ok, db:{ok}, search:{engine, ok, analyzer}} — DB 를 읽지 못하면 503. 검색이 꺼져도 200(검색은 web 이 내장 검색으로 대신한다)."""
    db = {"ok": True}
    try:
        with connection.cursor() as cur:
            cur.execute("SELECT MAX(version) FROM schema_version")
            cur.fetchone()
    except Exception as e:  # noqa: BLE001
        db = {"ok": False, "error": type(e).__name__}
    search: dict = {"engine": "elasticsearch", "ok": False}
    try:
        from search import es

        client = es.client()
        search["ok"] = bool(client.options(request_timeout=2).ping())
        if search["ok"]:
            search["analyzer"] = es.analyzer_in_use()
    except Exception as e:  # noqa: BLE001
        search["error"] = getattr(e, "code", type(e).__name__)
    return JsonResponse({"ok": db["ok"], "service": "ops", "db": db, "search": search}, status=200 if db["ok"] else 503)


def stats_page(request):
    data = overview()
    ctx = {
        **admin.site.each_context(request),
        "title": "운영 통계 (모의)",
        "s": data,
        "raw": json.dumps(data, ensure_ascii=False, indent=2),
    }
    return TemplateResponse(request, "admin/appdata/stats.html", ctx)
