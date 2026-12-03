"""색인 설정 만들기 (클러스터 없이). nori 경로는 이 환경의 클러스터에 플러그인이 없어 설정 모양만 여기서 확인한다."""
import json

from search import analysis, es


def test_nori_settings_when_plugin_present():
    body = analysis.index_body("cases", nori=True)
    a = body["settings"]["analysis"]
    assert a["tokenizer"]["ci_nori"] == {"type": "nori_tokenizer", "decompound_mode": "mixed", "discard_punctuation": True}
    assert a["analyzer"]["ci_text"]["tokenizer"] == "ci_nori"
    assert body["mappings"]["_meta"]["analyzer"] == "nori"
    # 부분 일치(2~3-gram)·자동완성(edge n-gram)은 nori 가 있어도 함께
    assert a["tokenizer"]["ci_ngram"]["min_gram"] == 2 and a["tokenizer"]["ci_ngram"]["max_gram"] == 3
    assert a["tokenizer"]["ci_edge"]["type"] == "edge_ngram"
    assert body["mappings"]["properties"]["hospitalName"]["fields"]["ac"]["analyzer"] == "ci_edge"


def test_fallback_settings_never_mention_nori():
    for kind in analysis.KINDS:
        body = analysis.index_body(kind, nori=False)
        assert "nori" not in json.dumps(body["settings"])
        assert body["settings"]["analysis"]["analyzer"]["ci_text"]["tokenizer"] == "standard"
        assert body["mappings"]["_meta"]["analyzer"] == "standard+ngram"
        assert body["mappings"]["dynamic"] == "strict"


def test_user_indices_have_user_field_and_no_computed_money():
    for kind in analysis.USER_KINDS:
        assert analysis.PROPERTIES[kind]["userId"] == {"type": "keyword"}
    cases = analysis.PROPERTIES["cases"]
    # 앱이 볼 때마다 계산하고 저장하지 않는 값은 색인하지 않는다
    for computed in ("estimate", "estLow", "estHigh", "mayNotPay", "daysLeft", "urgent", "priority", "nextAction"):
        assert computed not in cases
    # B10·C07 의 저장된 값
    for stored in ("claimedElsewhere", "anomalyKind", "inTotal", "suspect", "nameEdited", "hospitalLabel"):
        assert stored in cases
    for stored in ("draftedBy", "revisedBy", "preparedBy", "preparedByName"):
        assert stored in analysis.PROPERTIES["claims"]


class FakeCat:
    def __init__(self, plugins, nodes):
        self._p, self._n = plugins, nodes

    def plugins(self, **_):
        return self._p

    def nodes(self, **_):
        return self._n


class FakeEs:
    def __init__(self, plugins, nodes):
        self.cat = FakeCat(plugins, nodes)


def test_has_nori_reads_cat_plugins():
    nodes = [{"name": "n1"}, {"name": "n2"}]
    assert es.has_nori(FakeEs([{"name": "n1", "component": "analysis-nori"}, {"name": "n2", "component": "analysis-nori"}], nodes))
    # 한 노드에만 있으면 쓰지 않는다 (샤드가 다른 노드에 가면 색인 만들기가 실패한다)
    assert not es.has_nori(FakeEs([{"name": "n1", "component": "analysis-nori"}], nodes))
    assert not es.has_nori(FakeEs([], nodes))
