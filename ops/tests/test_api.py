"""서비스 토큰·오류 모양·Elasticsearch 가 없을 때·헬스 체크·통계."""
import pytest
from django.test import Client

from .conftest import TOKEN

pytestmark = pytest.mark.django_db

URLS = [("get", "/ops/api/search", {"q": "달구벌", "subject": "u_kim"}), ("get", "/ops/api/suggest", {"q": "달구"}),
        ("post", "/ops/api/index/sync", {}), ("get", "/ops/api/stats/overview", {})]


@pytest.mark.parametrize("method,url,args", URLS)
def test_token_required(method, url, args, scenario):
    for headers in ({}, {"HTTP_AUTHORIZATION": "Bearer wrong-token"}, {"HTTP_AUTHORIZATION": TOKEN}, {"HTTP_AUTHORIZATION": f"Basic {TOKEN}"}):
        c = Client(**headers)
        r = c.get(url, args) if method == "get" else c.post(url, args, content_type="application/json")
        assert r.status_code == 401, (url, headers)
        assert r.json()["error"]["code"] == "unauthorized"
        assert r["WWW-Authenticate"].startswith("Bearer")


def test_server_without_token_refuses(settings, scenario):
    settings.OPS_SERVICE_TOKEN = ""
    r = Client(HTTP_AUTHORIZATION=f"Bearer {TOKEN}").get("/ops/api/search", {"q": "달구벌", "subject": "u_kim"})
    assert r.status_code == 503 and r.json()["error"]["code"] == "not_configured"


def test_elasticsearch_down_gives_503_with_reason(api, settings, scenario):
    settings.ELASTICSEARCH_URL = "http://127.0.0.1:9"
    r = api.get("/ops/api/search", {"q": "달구벌", "subject": "u_kim"})
    assert r.status_code == 503
    e = r.json()["error"]
    assert e["code"] == "search_unavailable" and "닿지 않아요" in e["message"]
    r = api.post("/ops/api/index/sync", {"subject": "u_kim"}, content_type="application/json")
    assert r.status_code == 503 and r.json()["error"]["code"] == "search_unavailable"
    assert api.get("/ops/api/suggest", {"q": "달구"}).status_code == 503
    # 헬스 체크는 DB 가 되면 200 (검색이 꺼지면 web 이 내장 검색으로 대신한다)
    h = Client().get("/ops/healthz")
    assert h.status_code == 200 and h.json()["ok"] is True and h.json()["search"]["ok"] is False
    # 통계는 Elasticsearch 없이도
    assert api.get("/ops/api/stats/overview").status_code == 200


def test_missing_index_gives_503(api, settings, scenario):
    settings.SEARCH_INDEX_PREFIX = "opstest-none"
    r = api.get("/ops/api/search", {"q": "달구벌", "subject": "u_kim"})
    assert r.status_code == 503 and r.json()["error"]["code"] == "index_missing"


def test_elasticsearch_not_configured(api, settings, scenario):
    settings.ELASTICSEARCH_URL = ""
    r = api.get("/ops/api/search", {"q": "달구벌", "subject": "u_kim"})
    assert r.status_code == 503 and r.json()["error"]["code"] == "not_configured"


def test_healthz(scenario):
    r = Client().get("/ops/healthz")
    assert r.status_code == 200
    d = r.json()
    assert d == {"ok": True, "service": "ops", "db": {"ok": True}, "search": {"engine": "elasticsearch", "ok": True, "analyzer": "standard+ngram"}}


def test_sync_api(api, scenario):
    r = api.post("/ops/api/index/sync", {"subject": "u_kim"}, content_type="application/json")
    assert r.status_code == 200
    d = r.json()
    assert set(d) == {"indexed", "deleted", "took"} and d["indexed"] == 0 and d["deleted"] == 0 and isinstance(d["took"], int)
    r = api.post("/ops/api/index/sync", {}, content_type="application/json")
    assert r.status_code == 200 and r.json()["indexed"] == 0
    for bad in ({"subject": 3}, {"full": "yes"}, {"subject": "a b"}):
        assert api.post("/ops/api/index/sync", bad, content_type="application/json").status_code == 400, bad
    assert api.post("/ops/api/index/sync", "not json", content_type="application/json").status_code == 400
    assert api.get("/ops/api/index/sync").status_code == 405


def test_stats_match_screen(api, scenario):
    s = api.get("/ops/api/stats/overview").json()
    views = scenario["views"]
    assert s["mock"] is True and s["today"] == "2026-11-27"
    # 기한 임박 = 다섯 인물의 첫 화면 '기한 임박' 수의 합
    assert s["urgent"]["cases"] == sum(v["summary"]["urgent"] for v in views.values())
    # 미청구 건수 = 화면의 청구할 수 있는 건 수의 합에서 같은 진료 의심 쪽을 한 번만 센 것
    open_ = [c for v in views.values() for c in v["cases"] if c["open"]]
    assert s["unclaimed"]["cases"] + s["unclaimed"]["suspectNotCounted"] == len(open_)
    assert s["unclaimed"]["suspectNotCounted"] == sum(1 for c in open_ if c["anomaly"] and not c["anomaly"]["inTotal"])
    assert s["anomalies"] == {"total": 2, "byKind": {"duplicate_suspect": 2}, "suspect": 1}
    assert s["elsewhere"]["cases"] == 1
    assert s["claims"] == {"draft": 1, "sent": 1}
    assert s["insurer"]["received"] == 1 and s["insurer"]["reviewed"] == 1
    assert s["docs"]["status"].get("ok", 0) >= 3
    assert s["unclaimed"]["paidSum"] > 0
