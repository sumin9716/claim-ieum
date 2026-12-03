"""
infra/sql/roles.sql 을 실제 PostgreSQL 에 돌려 README '처음 한 번 하는 일' 1~3단계를 그 순서대로 확인한다 (검증 VA-01).

  1) 마스터 계정으로 `npm run db:init`  2) 같은 계정으로 roles.sql  3) 운영 계정으로 ops 의 `python manage.py migrate`

RDS 처럼 마스터 계정은 슈퍼유저가 아니다(CREATEROLE + DB 주인). 역할 이름은 클러스터 전체에서 하나뿐이라
이 시험은 roles.sql 의 claim_app·claim_ops 를 이 실행만의 이름으로 바꿔 돌리고, 끝나면 DB 와 역할을 모두 지운다.

INFRA_PG_URL(슈퍼유저로 붙는 주소, 예: postgres://postgres@127.0.0.1:55432/postgres — 암호 없이 붙는 로컬 PostgreSQL 16)이
있을 때만 돈다. 없으면 건너뛴다(기본 `pytest` 는 합성 검사만 한다).
"""
from __future__ import annotations

import os
import shutil
import subprocess
import uuid
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import pytest

INFRA = Path(__file__).resolve().parent.parent
REPO = INFRA.parent
ROLES_SQL = INFRA / "sql" / "roles.sql"
OPS = REPO / "ops"
OPS_PY = OPS / ".venv" / "bin" / "python"

ADMIN_URL = os.environ.get("INFRA_PG_URL", "")

pytestmark = [
    pytest.mark.skipif(not ADMIN_URL, reason="INFRA_PG_URL 이 없어 실제 PostgreSQL 시험을 건너뜀"),
    pytest.mark.skipif(shutil.which("psql") is None, reason="psql 이 없음"),
]


def url_as(user: str, dbname: str) -> str:
    u = urlsplit(ADMIN_URL)
    host = u.hostname or "127.0.0.1"
    netloc = f"{user}@{host}" + (f":{u.port}" if u.port else "")
    return urlunsplit((u.scheme, netloc, f"/{dbname}", "", ""))


def psql(url: str, *args: str, check: bool = True) -> subprocess.CompletedProcess:
    p = subprocess.run(
        ["psql", url, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", *args],
        capture_output=True, text=True, timeout=120,
    )
    if check and p.returncode != 0:
        raise AssertionError(f"psql {' '.join(args)} 실패:\n{p.stdout}\n{p.stderr}")
    return p


def denied(url: str, sql: str) -> str:
    p = psql(url, "-c", sql, check=False)
    assert p.returncode != 0, f"거부돼야 하는데 됐어요: {sql}"
    assert "permission denied" in p.stderr, p.stderr
    return p.stderr


@pytest.fixture(scope="module")
def db(tmp_path_factory):
    tag = f"ci_rt_{uuid.uuid4().hex[:8]}"
    names = {"db": tag, "master": f"{tag}_admin", "app": f"{tag}_app", "ops": f"{tag}_ops"}
    su = ADMIN_URL
    psql(su, "-c", f'CREATE ROLE "{names["master"]}" LOGIN CREATEROLE')
    psql(su, "-c", f'CREATE DATABASE "{names["db"]}" OWNER "{names["master"]}"')
    roles = ROLES_SQL.read_text(encoding="utf-8").replace("claim_app", names["app"]).replace("claim_ops", names["ops"])
    roles_file = tmp_path_factory.mktemp("roles") / "roles.sql"
    roles_file.write_text(roles, encoding="utf-8")
    master = url_as(names["master"], names["db"])
    ctx = {
        **names,
        "master_url": master,
        "app_url": url_as(names["app"], names["db"]),
        "ops_url": url_as(names["ops"], names["db"]),
        "roles_file": str(roles_file),
    }
    try:
        # 1) db:init — 마스터 계정(DDL 은 이 계정만)
        env = {k: v for k, v in os.environ.items() if k not in ("DATABASE_SCHEMA", "DB_PATH")}
        env.update(DATABASE_URL=master)
        p = subprocess.run(["npm", "run", "-s", "db:init"], cwd=REPO, env=env, capture_output=True, text=True, timeout=600)
        assert p.returncode == 0, f"db:init 실패:\n{p.stdout}\n{p.stderr}"
        # 2) roles.sql — 같은 마스터 계정
        run_roles(ctx)
        yield ctx
    finally:
        psql(su, "-c", f'DROP DATABASE IF EXISTS "{names["db"]}" WITH (FORCE)', check=False)
        for r in ("app", "ops", "master"):
            psql(su, "-c", f'DROP ROLE IF EXISTS "{names[r]}"', check=False)


def run_roles(ctx) -> subprocess.CompletedProcess:
    return psql(
        ctx["master_url"], "-v", "app_password=app-pw", "-v", "ops_password=ops-pw", "-v", "schema=public",
        "-f", ctx["roles_file"],
    )


def ops_migrate(ctx) -> subprocess.CompletedProcess:
    if not OPS_PY.exists():
        pytest.skip("ops/.venv 가 없어 Django migrate 를 돌리지 못함")
    env = {k: v for k, v in os.environ.items() if not k.startswith(("OPS_", "DJANGO_", "DATABASE_"))}
    env.update(DATABASE_URL=ctx["ops_url"], DATABASE_SCHEMA="public", DJANGO_SECRET_KEY="infra-roles-test", NO_PROXY="*",
               OPS_ADMIN_USER="infra_roles_admin", OPS_ADMIN_PASSWORD="infra-roles-test-pw")
    env.pop("ELASTICSEARCH_URL", None)
    return subprocess.run(
        [str(OPS_PY), "manage.py", "migrate", "--noinput"], cwd=OPS, env=env, capture_output=True, text=True, timeout=300,
    )


def test_ops_migrate_succeeds_after_roles_sql(db):
    """3) 운영 계정으로 migrate — Django 자기 표가 '<앱 스키마>_ops' 에 생긴다(앱 스키마에는 없다)."""
    p = ops_migrate(db)
    assert p.returncode == 0, f"migrate 실패:\n{p.stdout[-2000:]}\n{p.stderr[-3000:]}"
    tables = set(psql(db["master_url"], "-c", "SELECT tablename FROM pg_tables WHERE schemaname = 'public_ops'").stdout.split())
    assert {"django_migrations", "auth_user", "django_session", "django_admin_log", "ops_sync_run"} <= tables
    owners = set(psql(db["master_url"], "-c", "SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname = 'public_ops'").stdout.split())
    assert owners == {db["ops"]}
    in_app = psql(db["master_url"], "-c", "SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND (tablename LIKE 'django%' OR tablename LIKE 'auth%' OR tablename LIKE 'ops%')").stdout.strip()
    assert in_app == "0"
    # 운영자 계정이 migrate 때 만들어졌다 (운영 콘솔에 로그인할 수 있다)
    su = psql(db["ops_url"], "-c", "SELECT is_superuser FROM public_ops.auth_user WHERE username = 'infra_roles_admin'").stdout.strip()
    assert su == "t"


def test_ops_reads_app_tables_but_cannot_change_them(db):
    assert int(psql(db["ops_url"], "-c", "SELECT count(*) FROM public.schema_version").stdout.strip()) >= 1
    denied(db["ops_url"], "DELETE FROM public.schema_version")
    denied(db["ops_url"], "CREATE TABLE public.ops_should_not_be_here (i int)")
    denied(db["ops_url"], "CREATE SCHEMA ops_extra")


def test_app_account_is_dml_only(db):
    assert int(psql(db["app_url"], "-c", "SELECT count(*) FROM public.schema_version").stdout.strip()) >= 1
    denied(db["app_url"], "CREATE TABLE public.app_should_not_be_here (i int)")
    denied(db["app_url"], "CREATE TABLE public_ops.app_should_not_be_here (i int)")
    denied(db["app_url"], "SELECT count(*) FROM public_ops.django_migrations")


def test_roles_sql_and_migrate_can_run_again(db):
    run_roles(db)
    p = ops_migrate(db)
    assert p.returncode == 0, f"두 번째 migrate 실패:\n{p.stdout[-2000:]}\n{p.stderr[-3000:]}"
