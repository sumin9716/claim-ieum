"""
pytest 설정: 실제 PostgreSQL(DATABASE_URL)과 실제 Elasticsearch(ELASTICSEARCH_URL)로 돈다.
안전: 앱 스키마는 언제나 새 임시 스키마(opst_<프로세스>)라 DATABASE_SCHEMA 가 가리키는 운영·개발 스키마를 건드리지 않는다.
색인 접두사는 OPS_TEST_INDEX_PREFIX(기본 opstest). 끝나면 스키마 둘과 색인을 지운다(tests/conftest.py).
"""
import os

if not os.environ.get("DATABASE_URL") or not os.environ.get("ELASTICSEARCH_URL"):
    raise SystemExit(
        "ops 시험은 실제 PostgreSQL 과 Elasticsearch 로 돌아요 — DATABASE_URL 과 ELASTICSEARCH_URL 을 주세요 "
        "(예: DATABASE_URL=postgres://postgres@127.0.0.1:5432/claimieum ELASTICSEARCH_URL=http://127.0.0.1:9200)."
    )
os.environ["DATABASE_SCHEMA"] = f"opst_{os.getpid()}"
os.environ.pop("OPS_DB_SCHEMA", None)
os.environ["SEARCH_INDEX_PREFIX"] = os.environ.get("OPS_TEST_INDEX_PREFIX", "opstest")
os.environ["OPS_SERVICE_TOKEN"] = "test-service-token-0123456789abcdef"
os.environ["DJANGO_SECRET_KEY"] = "test-only-secret-key-not-for-production-0123456789"
os.environ["DJANGO_ALLOWED_HOSTS"] = "testserver,localhost"
os.environ["DEMO_TODAY"] = "2026-11-27"
os.environ.pop("OPS_ADMIN_USER", None)
os.environ.pop("OPS_ADMIN_PASSWORD", None)

from .settings import *  # noqa: E402,F401,F403

PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]
STORAGES = {**STORAGES, "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"}}  # noqa: F405
# 시험에서는 정적 파일을 모으지 않는다 (collectstatic 은 배포 이미지에서)
MIDDLEWARE = [x for x in MIDDLEWARE if "whitenoise" not in x]  # noqa: F405
