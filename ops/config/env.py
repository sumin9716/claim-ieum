"""환경변수 읽기 (STACK-SPEC §2 의 이름). 설정(settings.py)과 시험이 함께 쓴다."""
from __future__ import annotations

import os
import re
from urllib.parse import parse_qsl, unquote, urlsplit

from django.core.exceptions import ImproperlyConfigured

SCHEMA_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,50}$")


def flag(name: str, default: bool = False) -> bool:
    v = os.environ.get(name)
    if v is None or v == "":
        return default
    return v.strip().lower() in ("1", "true", "yes", "on")


def csv(name: str, default: str = "") -> list[str]:
    return [x.strip() for x in os.environ.get(name, default).split(",") if x.strip()]


def schema(name: str, default: str) -> str:
    s = os.environ.get(name) or default
    if not SCHEMA_NAME.match(s):
        raise ImproperlyConfigured(f"{name} 는 영문자·숫자·밑줄만 (50자까지): {s!r}")
    return s


def app_schema() -> str:
    """앱(web)의 표가 있는 스키마 — web 과 같은 DATABASE_SCHEMA (기본 public)."""
    return schema("DATABASE_SCHEMA", "public")


def ops_schema() -> str:
    """
    Django 자기 표(auth·admin·세션·ops_*)를 두는 스키마. 기본 '<앱 스키마>_ops'.
    앱 스키마에 두지 않는 까닭: web 의 PostgreSQL 드라이버는 앱 스키마의 모든 표를 앱 표로 본다 —
    db:reset 이 스키마의 표를 모두 지우고, 판 표 없이 다른 표가 있는 스키마는 시작을 거부한다.
    """
    return schema("OPS_DB_SCHEMA", f"{app_schema()}_ops")


def database(url: str | None) -> dict:
    """DATABASE_URL(postgres://사용자:비밀번호@호스트:포트/DB?sslmode=…) → Django DATABASES 항목. search_path = ops 스키마, 앱 스키마."""
    if not url:
        raise ImproperlyConfigured(
            "DATABASE_URL 이 없어요. ops 는 web 과 같은 PostgreSQL 을 읽어요 — 예: postgres://사용자@호스트:5432/claimieum "
            "(DATABASE_SCHEMA 는 web 과 같은 값)."
        )
    u = urlsplit(url)
    if u.scheme not in ("postgres", "postgresql"):
        raise ImproperlyConfigured(f"DATABASE_URL 은 postgres:// 로 시작해야 해요 (지금 {u.scheme}://)")
    opts: dict[str, str] = dict(parse_qsl(u.query))
    path = f"-c search_path={ops_schema()},{app_schema()}"
    opts["options"] = f"{opts['options']} {path}" if opts.get("options") else path
    return {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": unquote(u.path.lstrip("/")) or "postgres",
        "USER": unquote(u.username or ""),
        "PASSWORD": unquote(u.password or ""),
        "HOST": u.hostname or "",
        "PORT": str(u.port or ""),
        "OPTIONS": opts,
        "CONN_MAX_AGE": 60,
        "CONN_HEALTH_CHECKS": True,
    }
