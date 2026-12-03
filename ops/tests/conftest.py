"""
시험 준비 (세션에 한 번):
  1) 앱의 도메인 함수로 임시 스키마에 가상 인물의 실제 자료를 만든다 (tests/fixtures/scenario.mts seed — node 로 앱 코드를 그대로 부른다)
  2) Django 자기 표를 '<앱 스키마>_ops' 에 마이그레이션
  3) 색인을 새로 만들고 전체를 넣는다
끝나면 스키마 둘(DROP SCHEMA … CASCADE)과 색인을 지운다.
"""
from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest
from django.conf import settings
from django.core.management import call_command
from django.db import connection
from django.test import Client

REPO = Path(__file__).resolve().parents[2]
SCENARIO = ["node", "--experimental-transform-types", "--no-warnings", "--import", "./scripts/lib/ts-register.mjs",
            "--import", "./ops/tests/fixtures/ocr-standin-register.mjs", "ops/tests/fixtures/scenario.mts"]
TOKEN = "test-service-token-0123456789abcdef"


def run_app(*args: str) -> object:
    """앱의 도메인 함수를 node 로 부른다 (같은 DB·스키마). 돌려줌: 표준 출력의 JSON 의 result."""
    env = {**os.environ, "DATABASE_SCHEMA": settings.APP_SCHEMA, "DEMO_TODAY": settings.DEMO_TODAY}
    env.pop("DB_PATH", None)
    p = subprocess.run(SCENARIO + list(args), cwd=REPO, env=env, capture_output=True, text=True, timeout=300)
    if p.returncode != 0:
        raise RuntimeError(f"앱 시나리오 실패 ({' '.join(args)}):\n{p.stderr[-3000:]}")
    return json.loads(p.stdout.strip().splitlines()[-1])["result"]


class Scenario(dict):
    """seed 결과 (다시 seed 하면 제자리에서 바뀐다 — 서류·청구서 id 는 실행마다 다르다)."""

    def reseed(self) -> None:
        self.clear()
        self.update(run_app("seed"))


@pytest.fixture(scope="session")
def scenario_holder() -> Scenario:
    return Scenario()


@pytest.fixture(scope="session")
def django_db_setup(django_db_blocker, scenario_holder):
    from search import es, indexer

    with django_db_blocker.unblock():
        scenario_holder.reseed()
        assert scenario_holder["driver"] == "postgres"
        call_command("migrate", verbosity=0)
        es.setup(recreate=True)
        indexer.sync(full=True)
    yield
    with django_db_blocker.unblock():
        try:
            es.drop_all()
        finally:
            connection.close()
            import psycopg

            url = os.environ["DATABASE_URL"]
            with psycopg.connect(url, autocommit=True) as c:
                c.execute(f'DROP SCHEMA IF EXISTS "{settings.OPS_SCHEMA}" CASCADE')
                c.execute(f'DROP SCHEMA IF EXISTS "{settings.APP_SCHEMA}" CASCADE')


@pytest.fixture
def scenario(scenario_holder, db) -> Scenario:
    return scenario_holder


@pytest.fixture
def api() -> Client:
    return Client(HTTP_AUTHORIZATION=f"Bearer {TOKEN}")


def search(api: Client, q: str, subject: str | None = "u_kim", **params) -> dict:
    args = {"q": q, **({"subject": subject} if subject else {}), **params}
    r = api.get("/ops/api/search", args)
    assert r.status_code == 200, r.content.decode()
    return r.json()
