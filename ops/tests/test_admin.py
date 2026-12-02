"""운영 콘솔: 읽기 전용(추가·수정·삭제 없음), 머리말 '(모의)', 서류 이미지는 내보내지 않음, 통계 한 장."""
import pytest
from django.contrib import admin
from django.contrib.admin.utils import quote
from django.contrib.auth import get_user_model
from django.test import Client
from django.urls import reverse

from appdata.models import AppTable

pytestmark = pytest.mark.django_db


@pytest.fixture
def operator():
    User = get_user_model()
    User.objects.create_superuser("op-test", "", "op-test-password-123")
    c = Client()
    assert c.login(username="op-test", password="op-test-password-123")
    return c


def app_admins():
    return [(m, a) for m, a in admin.site._registry.items() if issubclass(m, AppTable)]


def test_login_required():
    r = Client().get("/ops/admin/")
    assert r.status_code == 302 and "/ops/admin/login/" in r["Location"]
    assert Client().get("/ops/admin/stats/").status_code == 302


def test_header_says_mock(operator):
    html = operator.get("/ops/admin/").content.decode()
    assert "청구이음 운영 콘솔 (모의)" in html
    assert "읽기 전용" in html


def test_required_screens_registered():
    tables = {m._meta.db_table for m, _ in app_admins()}
    for t in ("users", "delegations", "ci_cases", "ci_claims", "ci_docs", "notifications", "audit", "ins_claims", "s24_transmissions"):
        assert t in tables


def test_every_app_screen_is_read_only(operator, scenario):
    for model, ma in app_admins():
        info = (model._meta.app_label, model._meta.model_name)
        url = reverse("admin:%s_%s_changelist" % info)
        r = operator.get(url)
        assert r.status_code == 200, url
        assert reverse("admin:%s_%s_add" % info) not in r.content.decode()
        assert operator.get(reverse("admin:%s_%s_add" % info)).status_code == 403
        obj = model.objects.first()
        if obj is None:
            continue
        change = reverse("admin:%s_%s_change" % info, args=[quote(obj.pk)])
        page = operator.get(change)
        assert page.status_code == 200, change
        assert 'type="submit" value="저장' not in page.content.decode()
        # 저장·지우기 요청은 막힌다
        assert operator.post(change, {}).status_code == 403
        assert operator.post(reverse("admin:%s_%s_delete" % info, args=[quote(obj.pk)]), {"post": "yes"}).status_code == 403


def test_doc_screen_shows_reading_not_image(operator, scenario):
    doc = scenario["kim"]["certDoc"]
    html = operator.get(reverse("admin:appdata_doc_change", args=[quote(doc)])).content.decode()
    assert "무릎관절증" in html  # 판독 결과
    assert "field-image" not in html and "data:image" not in html
    lst = operator.get(reverse("admin:appdata_doc_changelist"), {"q": "수성튼튼"}).content.decode()
    assert "통원확인서" in lst


def test_filters_and_search(operator, scenario):
    r = operator.get(reverse("admin:appdata_case_changelist"), {"stage__exact": "found", "q": "정형외과"})
    assert r.status_code == 200 and "수성튼튼정형외과의원" in r.content.decode()
    r = operator.get(reverse("admin:appdata_claim_changelist"), {"q": scenario["kim"]["receiptNo"]})
    assert scenario["kim"]["claimId"] in r.content.decode()


def test_stats_page(operator, api, scenario):
    html = operator.get("/ops/admin/stats/").content.decode()
    s = api.get("/ops/api/stats/overview").json()
    assert "운영 통계 (모의)" in html
    assert f"{s['unclaimed']['cases']}건" in html and f"{s['urgent']['cases']}건" in html
    assert "이상 신호" in html and "다른 곳에서 청구" in html
