"""합성 결과를 한 번 만들어 시험들이 나눠 쓴다. 자격 증명·계정 조회 없이 합성되는지도 여기서 확인한다."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest

INFRA = Path(__file__).resolve().parent.parent
REPO = INFRA.parent
sys.path.insert(0, str(INFRA))

import aws_cdk as cdk  # noqa: E402
from aws_cdk.assertions import Template  # noqa: E402

from app import build  # noqa: E402

# 자격 증명이 없는 상태로 합성한다 (명세 §8)
for k in list(os.environ):
    if k.startswith("AWS_") or k in ("CDK_DEFAULT_ACCOUNT", "CDK_DEFAULT_REGION"):
        os.environ.pop(k, None)


def synth(context: dict | None = None):
    app = cdk.App(context=context or {})
    edge, main = build(app)
    assembly = app.synth()
    return app, edge, main, assembly


@pytest.fixture(scope="session")
def default_synth():
    return synth()


@pytest.fixture(scope="session")
def main_t(default_synth) -> Template:
    return Template.from_stack(default_synth[2])


@pytest.fixture(scope="session")
def edge_t(default_synth) -> Template:
    return Template.from_stack(default_synth[1])


@pytest.fixture(scope="session")
def main_json(main_t) -> dict:
    return main_t.to_json()


@pytest.fixture(scope="session")
def edge_json(edge_t) -> dict:
    return edge_t.to_json()


def resources(tpl: dict, rtype: str) -> dict[str, dict]:
    return {k: v for k, v in tpl["Resources"].items() if v["Type"] == rtype}


def one(tpl: dict, rtype: str, prefix: str = "") -> tuple[str, dict]:
    hits = [(k, v) for k, v in resources(tpl, rtype).items() if k.startswith(prefix)]
    assert len(hits) == 1, f"{rtype} {prefix}: {[h[0] for h in hits]}"
    return hits[0]


def option_settings(env_res: dict) -> dict[tuple[str, str], object]:
    return {(o["Namespace"], o["OptionName"]): o["Value"] for o in env_res["Properties"]["OptionSettings"]}


def dumps(x) -> str:
    return json.dumps(x, ensure_ascii=False)
