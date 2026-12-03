#!/bin/sh
# ops 컨테이너 입구. OPS_MIGRATE_ON_START=1(기본)이면 gunicorn 전에 migrate 한다:
#   Django 자기 표(스키마 '<DATABASE_SCHEMA>_ops')와, OPS_ADMIN_USER·OPS_ADMIN_PASSWORD 가 있으면 운영자 계정 한 번.
# migrate 가 실패해도(아직 DB 계정·앱 스키마가 없을 때 — 처음 배포 직후) 서버는 띄운다: /ops/healthz 가 DB 상태를 알려 주고,
# 준비가 끝난 뒤 컨테이너를 다시 시작하면(EB: restart-app-server) 다시 migrate 한다.
# 첫 인자가 gunicorn 이 아니면(일회성 명령 — manage.py search_setup 등) migrate 없이 그 명령만 돈다.
set -e
case "$*" in
  *gunicorn*)
    if [ "${OPS_MIGRATE_ON_START:-1}" = "1" ]; then
      python manage.py migrate --noinput || echo '{"ev":"ops.migrate_failed","msg":"migrate 실패 — DB 계정·앱 스키마(npm run db:init)를 확인한 뒤 컨테이너를 다시 시작하세요"}' >&2
    fi
    ;;
esac
exec "$@"
