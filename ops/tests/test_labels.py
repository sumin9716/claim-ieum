"""ops 가 옮겨 둔 화면 말·작은 판단이 앱 원본과 같은가 (앱 원본이 바뀌면 여기서 알린다)."""
import re
from pathlib import Path

from appdata import labels

SRC = Path(__file__).resolve().parents[2] / "src"


def ts_object(path: str, name: str) -> dict[str, str]:
    text = (SRC / path).read_text(encoding="utf-8")
    m = re.search(rf"{name}[^=]*=\s*\{{(.*?)\}};", text, re.S)
    assert m, f"{path} 에서 {name} 를 찾지 못함"
    body = re.sub(r"//[^\n]*", "", m.group(1))
    return dict(re.findall(r"(\w+):\s*\"([^\"]*)\"", body))


def test_doc_labels_match_app():
    app = ts_object("lib/types.ts", "export const DOC_LABEL")
    mine = {k: v for k, v in labels.DOC_LABEL.items() if k != "unknown"}
    assert mine == app


def test_console_labels_match_app():
    assert labels.TYPE_LABEL == ts_object("components/consoles/labels.ts", "export const TYPE_LABEL")
    assert labels.LINK_LABEL == ts_object("components/consoles/labels.ts", "export const LINK_LABEL")
    assert labels.KIND_LABEL == ts_object("components/consoles/labels.ts", "export const KIND_LABEL")


def test_edited_name_tag_and_dead_list_match_app():
    text = (SRC / "components/cases/text.ts").read_text(encoding="utf-8")
    assert f'export const EDITED_NAME_TAG = "{labels.EDITED_NAME_TAG}";' in text
    board = (SRC / "lib/claims/board.ts").read_text(encoding="utf-8")
    m = re.search(r"const DEAD: readonly SkipReason\[\] = \[(.*?)\];", board)
    assert m and tuple(re.findall(r'"(\w+)"', m.group(1))) == labels.DEAD_SKIP
    m = re.search(r"export const isClaimable = .*?=>(.*?);\n", board)
    assert m and tuple(re.findall(r'"(\w+)"', m.group(1))) == labels.CLAIMABLE_STAGES


def test_shown_name_like_screen():
    assert labels.shown_name("가상안과", True) == "가상안과 (직접 고친 이름 — 확인 전)"
    assert labels.shown_name("달구벌대학교병원", False) == "달구벌대학교병원"
