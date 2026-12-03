"""
청구이음 ops (Django) 설정. 값은 모두 환경변수에서 (STACK-SPEC §2):
  DATABASE_URL · DATABASE_SCHEMA(web 과 같은 값) · OPS_DB_SCHEMA(Django 자기 표, 기본 '<앱 스키마>_ops')
  ELASTICSEARCH_URL · SEARCH_INDEX_PREFIX(기본 ci) · OPS_SERVICE_TOKEN
  DJANGO_SECRET_KEY · DJANGO_ALLOWED_HOSTS · DJANGO_DEBUG(기본 0) · DJANGO_CSRF_TRUSTED_ORIGINS
  OPS_ADMIN_USER · OPS_ADMIN_PASSWORD (있으면 migrate 때 운영자 계정을 만든다) · DEMO_TODAY (통계의 기준일, web 과 같은 값)
"""
from __future__ import annotations

import os
import secrets
from pathlib import Path

from django.core.exceptions import ImproperlyConfigured

from . import env

BASE_DIR = Path(__file__).resolve().parent.parent

DEBUG = env.flag("DJANGO_DEBUG", False)
SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY", "")
if not SECRET_KEY:
    if not DEBUG:
        raise ImproperlyConfigured("DJANGO_SECRET_KEY 가 없어요 (DJANGO_DEBUG=1 일 때만 실행마다 새로 만듭니다).")
    SECRET_KEY = secrets.token_urlsafe(48)

ALLOWED_HOSTS = env.csv("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1")
CSRF_TRUSTED_ORIGINS = env.csv("DJANGO_CSRF_TRUSTED_ORIGINS")

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "rest_framework",
    "appdata",
    "search",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [BASE_DIR / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

DATABASES = {"default": env.database(os.environ.get("DATABASE_URL"))}
APP_SCHEMA = env.app_schema()
OPS_SCHEMA = env.ops_schema()
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator", "OPTIONS": {"min_length": 12}},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
]

LANGUAGE_CODE = "ko"
TIME_ZONE = "Asia/Seoul"
USE_I18N = True
USE_TZ = True

# 모든 주소는 /ops/ 아래 (CloudFront·ALB 가 경로로 web 과 나눈다)
STATIC_URL = "/ops/static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {
        "BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"
        if not DEBUG else "django.contrib.staticfiles.storage.StaticFilesStorage",
    },
}
LOGIN_URL = "/ops/admin/login/"

# 같은 도메인의 web(청구이음) 쿠키와 섞이지 않게 이름·경로를 나눈다
SESSION_COOKIE_NAME = "ops_sessionid"
SESSION_COOKIE_PATH = "/ops/"
CSRF_COOKIE_NAME = "ops_csrftoken"
CSRF_COOKIE_PATH = "/ops/"
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_AGE = 8 * 3600
SESSION_COOKIE_SECURE = not DEBUG
CSRF_COOKIE_SECURE = not DEBUG
# 로드 밸런서·CloudFront 뒤 (TLS 는 앞단에서 끝난다)
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "same-origin"
X_FRAME_OPTIONS = "DENY"

# 검색 (Elasticsearch)
ELASTICSEARCH_URL = os.environ.get("ELASTICSEARCH_URL", "")
SEARCH_INDEX_PREFIX = os.environ.get("SEARCH_INDEX_PREFIX") or "ci"
OPS_SERVICE_TOKEN = os.environ.get("OPS_SERVICE_TOKEN", "")
# 통계·날짜 질의의 기준일 (web 의 DEMO_TODAY 와 같은 값 — 없으면 오늘)
DEMO_TODAY = os.environ.get("DEMO_TODAY", "")

OPS_ADMIN_USER = os.environ.get("OPS_ADMIN_USER", "")
OPS_ADMIN_PASSWORD = os.environ.get("OPS_ADMIN_PASSWORD", "")

REST_FRAMEWORK = {
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_PERMISSION_CLASSES": [],
    "UNAUTHENTICATED_USER": None,
    "EXCEPTION_HANDLER": "search.errors.exception_handler",
}

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"line": {"format": "%(asctime)s %(levelname)s %(name)s %(message)s"}},
    "handlers": {"console": {"class": "logging.StreamHandler", "formatter": "line"}},
    "root": {"handlers": ["console"], "level": os.environ.get("LOG_LEVEL", "INFO")},
    "loggers": {"elastic_transport": {"level": "WARNING"}},
}
