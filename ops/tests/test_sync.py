"""
증분 맞추기와 지움 반영 — 앱의 도메인 함수(서류 지우기·'다른 곳에서 청구' 되돌리기·동의 거두기)로 자료를 바꾼 뒤 맞춘다.
이 파일은 자료를 바꾸므로 끝나면 처음 장면으로 다시 만들고 전체를 다시 넣는다.
"""
import pytest
from elasticsearch import helpers

from search import es, indexer

from .conftest import run_app, search

pytestmark = pytest.mark.django_db


@pytest.fixture(scope="module", autouse=True)
def restore(django_db_setup, django_db_blocker, scenario_holder):
    yield
    with django_db_blocker.unblock():
        scenario_holder.reseed()
        indexer.sync(full=True)


def ids(kind: str, user: str) -> set[str]:
    q = {"query": {"term": {"userId": user}}, "_source": False}
    return {h["_id"] for h in helpers.scan(es.client(), index=es.index_name(kind), query=q)}


def source(kind: str, id_: str) -> dict:
    return es.client().get(index=es.index_name(kind), id=id_)["_source"]


def test_nothing_changed_nothing_sent(scenario):
    out = indexer.sync("u_kim")
    assert (out["indexed"], out["deleted"]) == (0, 0) and out["took"] >= 0


def test_removed_doc_leaves_index_and_case_updates(api, scenario):
    doc, case = scenario["kim"]["certDoc"], scenario["kim"]["orthoCase"]
    assert doc in ids("docs", "u_kim") and source("cases", case)["diagnosis"] == "상세불명의 무릎관절증"
    run_app("remove-doc", "u_kim", doc)
    out = indexer.sync("u_kim")
    assert out["deleted"] >= 1 and out["indexed"] >= 1
    assert doc not in ids("docs", "u_kim")
    assert source("cases", case)["diagnosis"] is None
    assert not search(api, "무릎관절증")["hits"]


def test_elsewhere_mark_and_undo(scenario):
    case = scenario["jung"]["elsewhereCase"]
    assert source("cases", case)["claimedElsewhere"] is True
    run_app("elsewhere", "u_jung", case, "undo")
    out = indexer.sync("u_jung")
    assert (out["indexed"], out["deleted"]) == (1, 0)
    assert source("cases", case)["claimedElsewhere"] is False


def test_revoked_consent_removes_found_cases_and_docs(api, scenario):
    before = ids("cases", "u_kim")
    run_app("revoke", "u_kim")
    out = indexer.sync("u_kim")
    after = ids("cases", "u_kim")
    # 동의를 거두면 찾아 둔 건·올린 서류·작성 중 청구서가 지워진다 — 보낸 청구의 건과 서류는 남는다
    assert after < before and scenario["kim"]["s24Case"] in after
    assert out["deleted"] >= len(before - after)
    assert scenario["kim"]["editedDoc"] not in ids("docs", "u_kim")
    assert {h["fields"]["hospitalName"] for h in search(api, "정형외과")["hits"] if h["type"] == "cases"} == set()
    # 보낸 청구서는 그대로 찾힌다
    assert [h["id"] for h in search(api, scenario["kim"]["receiptNo"])["hits"] if h["type"] == "claims"] == [scenario["kim"]["claimId"]]
    # 다른 사람의 색인은 건드리지 않았다
    lee = indexer.sync("u_lee")
    assert (lee["indexed"], lee["deleted"]) == (0, 0)


def test_full_reindexes_everything(scenario):
    out = indexer.sync(full=True)
    total = sum(len(ids(k, u)) for k in ("cases", "claims", "docs") for u in ("u_kim", "u_lee", "u_jung", "u_han", "u_parkms"))
    assert out["indexed"] == total + 15  # + 가상 병원·약국 15곳
