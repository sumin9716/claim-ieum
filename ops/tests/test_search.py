"""
검색 품질과 사용자 구분 — 가상 인물의 실제 자료(앱의 찾기·서류·청구서·보내기로 만든 것)로.
색인의 C07·B10 필드(고친 이름·같은 진료 의심·다른 곳에서 청구·준비한 사람)는 앱 화면 값(views)과 견준다.
"""
import pytest

from appdata import models as m
from appdata.labels import DEAD_SKIP

from .conftest import search

pytestmark = pytest.mark.django_db

KIM, LEE = "u_kim", "u_lee"


def hits(res, kind):
    return [h for h in res["hits"] if h["type"] == kind]


def owner(kind: str, id_: str) -> str:
    model = {"cases": m.Case, "claims": m.Claim, "docs": m.Doc}[kind]
    return model.objects.values_list("user_id", flat=True).get(id=id_)


# ───────────────────────── 품질 ─────────────────────────

def test_partial_hospital_name(api, scenario):
    r = search(api, "정형외과")
    cases = hits(r, "cases")
    assert cases and all(h["fields"]["hospitalName"] == "수성튼튼정형외과의원" for h in cases)
    assert {h["title"] for h in hits(r, "hospitals")} == {"수성튼튼정형외과의원"}
    # 강조는 <em>, 나머지는 HTML 이스케이프한 글
    assert "<em>정형외과</em>" in cases[0]["snippet"]
    assert scenario["kim"]["orthoCase"] in {h["id"] for h in cases}


def test_hospital_name_prefix_and_claim(api, scenario):
    r = search(api, "달구벌")
    assert {h["fields"]["hospitalName"] for h in hits(r, "cases")} == {"달구벌대학교병원"}
    claims = hits(r, "claims")
    assert [h["id"] for h in claims] == [scenario["kim"]["claimId"]]
    assert claims[0]["fields"]["receiptNo"] == scenario["kim"]["receiptNo"]
    # 실손24 로 받아 서류 검토로 읽은 서류도
    assert hits(r, "docs") and all("달구벌" in h["title"] for h in hits(r, "docs"))


def test_diagnosis_from_uploaded_certificate(api, scenario):
    r = search(api, "무릎관절증")
    cases = hits(r, "cases")
    assert [h["id"] for h in cases] == [scenario["kim"]["orthoCase"]]
    assert cases[0]["fields"]["diagnosis"] == "상세불명의 무릎관절증" and cases[0]["fields"]["kcd"] == "M17.9"
    assert [h["id"] for h in hits(r, "docs")] == [scenario["kim"]["certDoc"]]
    # 질병분류기호로도
    assert scenario["kim"]["orthoCase"] in {h["id"] for h in hits(search(api, "M17.9"), "cases")}
    # 조사가 붙어도
    assert scenario["kim"]["orthoCase"] in {h["id"] for h in hits(search(api, "무릎관절증으로"), "cases")}


def test_month_query(api, scenario):
    r = search(api, "4월")
    cases = hits(r, "cases")
    assert cases
    for h in cases:
        f = h["fields"]
        assert f["date"][5:7] == "04" or (f["endDate"] or "")[5:7] == "04"
    assert scenario["kim"]["s24Case"] in {h["id"] for h in cases}
    assert hits(r, "hospitals") == []  # 병원 목록에는 날짜가 없다
    both = search(api, "4월 달구벌")
    assert {h["fields"]["hospitalName"] for h in hits(both, "cases")} == {"달구벌대학교병원"}
    assert all(h["fields"]["date"][5:7] == "04" for h in hits(both, "cases"))


def test_full_date_forms(api, scenario):
    for q in ("2026년 4월 16일", "2026-04-16", "2026.4.16", "4월 16일", "4/16"):
        ids = {h["id"] for h in hits(search(api, q), "cases")}
        assert scenario["kim"]["s24Case"] in ids, q
        assert all(h["fields"]["date"].endswith("04-16") for h in hits(search(api, q), "cases")), q


def test_receipt_number(api, scenario):
    r = search(api, scenario["kim"]["receiptNo"])
    claims = hits(r, "claims")
    assert claims[0]["id"] == scenario["kim"]["claimId"]
    assert claims[0]["fields"]["state"] == "sent"


def test_one_character_query(api, scenario):
    # n-gram 은 두 글자부터 — 한 글자는 와일드카드로 (사용자 구분은 그대로)
    r = search(api, "치")
    assert {h["fields"]["hospitalName"] for h in hits(r, "cases")} >= {"미소가득치과의원"}
    assert all(owner("cases", h["id"]) == KIM for h in hits(r, "cases"))


def test_snippet_is_escaped_text(api, scenario):
    r = search(api, "정형외과")
    for h in r["hits"]:
        s = h["snippet"].replace("<em>", "").replace("</em>", "")
        assert "<" not in s and ">" not in s


def test_response_shape(api, scenario):
    r = search(api, "달구벌", limit=2)
    assert r["engine"] == "elasticsearch" and isinstance(r["took"], int)
    assert set(r["counts"]) == {"cases", "claims", "docs", "hospitals"}
    assert r["total"] == sum(r["counts"].values())
    assert len(hits(r, "cases")) <= 2
    h = r["hits"][0]
    assert set(h) == {"type", "id", "title", "snippet", "date", "score", "fields"}


# ───────────────────────── C07 · B10 필드 = 화면 ─────────────────────────

def indexed_cases(api, user):
    """그 사람의 색인된 건 전부 (색인을 직접 훑는다) → {id: {"fields": 원본}}"""
    from elasticsearch import helpers

    from search import es

    q = {"query": {"term": {"userId": user}}}
    return {h["_id"]: {"fields": h["_source"]} for h in helpers.scan(es.client(), index=es.index_name("cases"), query=q)}


def test_case_fields_match_screen(api, scenario):
    for user, view in scenario["views"].items():
        got = indexed_cases(api, user)
        expected = {c["id"]: c for c in view["cases"]
                    if not (c["stage"] == "skipped" and c["skipReason"] in DEAD_SKIP and c["skipReason"] != "claimed_elsewhere")}
        assert set(got) == set(expected), user
        for cid, c in expected.items():
            f = got[cid]["fields"]
            assert f["nameEdited"] == c["nameEdited"], cid
            assert f["suspect"] == bool(c["anomaly"] and not c["anomaly"]["inTotal"]), cid
            assert f["anomalyKind"] == (c["anomaly"]["kind"] if c["anomaly"] else None), cid
            assert f["claimedElsewhere"] == (c["skipReason"] == "claimed_elsewhere"), cid


def test_edited_name_carries_unconfirmed_tag(api, scenario):
    r = search(api, "가상치과")
    cases = hits(r, "cases")
    assert [h["id"] for h in cases] == [scenario["kim"]["editedCase"]]
    assert cases[0]["title"] == "가상치과의원 (직접 고친 이름 — 확인 전)"
    assert cases[0]["fields"]["nameEdited"] is True
    assert "직접 고친 이름 — 확인 전" in cases[0]["snippet"]
    docs = hits(r, "docs")
    assert docs and docs[0]["fields"]["nameEdited"] is True and docs[0]["title"].endswith("(직접 고친 이름 — 확인 전)")
    # 같은 진료로 보이는 쪽(합계에서 빠짐)
    assert cases[0]["fields"]["suspect"] is True and cases[0]["fields"]["inTotal"] is False


def test_family_prepared_draft(api, scenario):
    draft = scenario["lee"]["draftClaim"]
    assert draft
    r = search(api, "최은서", subject=LEE, types="claims")
    claims = hits(r, "claims")
    assert [h["id"] for h in claims] == [draft]
    f = claims[0]["fields"]
    assert f["state"] == "draft" and f["draftedBy"] == "u_choi" and f["preparedBy"] == "u_choi" and f["preparedByName"] == "최은서"
    assert "준비한 사람 <em>최은서</em>" in claims[0]["snippet"]


def test_claimed_elsewhere_flag(api, scenario):
    case = scenario["jung"]["elsewhereCase"]
    got = indexed_cases(api, "u_jung")
    assert got[case]["fields"]["claimedElsewhere"] is True and got[case]["fields"]["skipReason"] == "claimed_elsewhere"


# ───────────────────────── 사용자 구분 ─────────────────────────

ATTACKS = [
    "*", "?", "달구벌*", "*:*", "userId:u_kim", "u_kim", "gc_00011", "OR 1=1", '" OR "1"="1', "\\", "달구벌 OR 정형외과",
    "{\"match_all\":{}}", "_id:gc_00011", "수성튼튼정형외과의원", "EP-20261127-00001", "무릎관절증", "가상치과", "2026년", "4월", "치",
]


@pytest.mark.parametrize("q", ATTACKS)
def test_other_users_records_never_appear(api, scenario, q):
    # 이순돌로 김영자의 병원·접수번호·건 번호·연산자·와일드카드를 넣어 찾아도 이순돌의 것만
    r = api.get("/ops/api/search", {"q": q, "subject": LEE, "limit": 50})
    assert r.status_code in (200, 400), r.content
    if r.status_code == 400:
        return
    for h in r.json()["hits"]:
        if h["type"] != "hospitals":
            assert owner(h["type"], h["id"]) == LEE, (q, h)


def test_kim_records_not_found_for_lee(api, scenario):
    for q in (scenario["kim"]["receiptNo"], "무릎관절증", "가상치과의원"):
        r = search(api, q, subject=LEE)
        assert not [h for h in r["hits"] if h["type"] != "hospitals"], q


def test_subject_required_for_personal_types(api, scenario):
    r = api.get("/ops/api/search", {"q": "달구벌"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "bad_request"
    # 병원 목록만이면 subject 없이도
    r = api.get("/ops/api/search", {"q": "달구벌", "types": "hospitals"})
    assert r.status_code == 200 and {h["type"] for h in r.json()["hits"]} == {"hospitals"}
    for bad in ({"q": "달구벌", "subject": "u_kim' OR 1"}, {"q": "", "subject": KIM}, {"q": "달구벌", "subject": KIM, "types": "cases,users"}):
        assert api.get("/ops/api/search", bad).status_code == 400, bad


def test_suggest(api, scenario):
    r = api.get("/ops/api/suggest", {"q": "수성", "subject": KIM})
    assert r.status_code == 200
    texts = [s["text"] for s in r.json()["suggestions"]]
    assert texts[0] == "수성튼튼정형외과의원"
    r = api.get("/ops/api/suggest", {"q": "무릎", "subject": KIM}).json()
    assert {"text": "상세불명의 무릎관절증", "kind": "diagnosis"}.items() <= next(s for s in r["suggestions"] if s["kind"] == "diagnosis").items()
    # 다른 사람의 병명·고친 이름은 후보에 나오지 않는다
    assert not [s for s in api.get("/ops/api/suggest", {"q": "무릎", "subject": LEE}).json()["suggestions"] if s["kind"] == "diagnosis"]
    assert not api.get("/ops/api/suggest", {"q": "가상치과", "subject": LEE}).json()["suggestions"]
    edited = api.get("/ops/api/suggest", {"q": "가상치과", "subject": KIM}).json()["suggestions"]
    assert edited and edited[0]["nameEdited"] is True and edited[0]["label"] == "가상치과의원 (직접 고친 이름 — 확인 전)"
