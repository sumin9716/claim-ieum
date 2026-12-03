# 청구이음 ops (Django) 이미지 — gunicorn, 정적 파일은 빌드 때 collectstatic(whitenoise 가 /ops/static/ 으로 낸다).
#
#   docker build -f deploy/ops.Dockerfile -t claim-ieum-ops .
#
# 같은 파일이 Elastic Beanstalk 소스 번들(deploy/eb/ops/Dockerfile, `npm run bundle:eb`)에도 들어간다.
# EB 가 인스턴스에서 그대로 빌드하므로 BuildKit 전용 문법은 쓰지 않는다.
#
# 빌드 인자 (모두 선택):
#   PYTHON_IMAGE   기반 이미지. 기본 python:3.13-slim (예: mirror.gcr.io/library/python:3.13-slim)
#   RDS_CA_URL     RDS CA 묶음 → /etc/ssl/certs/rds-global-bundle.pem. 빈 값이면 받지 않는다(로컬 compose)
#   EXTRA_CA_CERT  빌드 중 pip 가 거치는 사내 프록시의 CA(PEM 글). 이미지에는 남기지 않는다
#
# 실행: 0.0.0.0:8000 (PORT), gunicorn 일꾼 GUNICORN_WORKERS(기본 2).
# 시작할 때 OPS_MIGRATE_ON_START=1(기본)이면 `manage.py migrate`(Django 자기 표 + OPS_ADMIN_* 운영자 계정)를 먼저 한다 — deploy/ops/entrypoint.sh.
# 같은 이미지로 일회성 명령도 돌린다: docker run … claim-ieum-ops python manage.py search_setup | search_sync --full | search_sync --loop --interval 5

ARG PYTHON_IMAGE=python:3.13-slim
FROM ${PYTHON_IMAGE}
ARG EXTRA_CA_CERT=""
ARG RDS_CA_URL=https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PORT=8000
WORKDIR /srv/ops
COPY ops/requirements.txt ./requirements.txt
RUN set -e; \
    if [ -n "$EXTRA_CA_CERT" ]; then printf '%s\n' "$EXTRA_CA_CERT" > /tmp/extra-ca.crt; export PIP_CERT=/tmp/extra-ca.crt SSL_CERT_FILE=/tmp/extra-ca.crt; fi; \
    pip install -r requirements.txt; \
    if [ -n "$RDS_CA_URL" ]; then \
      python -c "import sys,urllib.request; open('/etc/ssl/certs/rds-global-bundle.pem','wb').write(urllib.request.urlopen(sys.argv[1], timeout=60).read())" "$RDS_CA_URL" \
        || { echo 'RDS CA 를 받지 못했어요' >&2; exit 1; }; \
      chmod 644 /etc/ssl/certs/rds-global-bundle.pem; \
    fi; \
    rm -f /tmp/extra-ca.crt
COPY ops/ ./
COPY deploy/ops/wsgi_healthz.py deploy/ops/entrypoint.sh ./
# collectstatic 은 DB 에 붙지 않는다 — 값은 설정을 읽게만 하는 자리 표시
RUN DJANGO_SECRET_KEY=build-only DATABASE_URL=postgres://build@localhost/build python manage.py collectstatic --noinput \
 && rm -rf tests .venv .pytest_cache \
 && chmod 755 entrypoint.sh \
 && useradd --system --uid 10001 --home /srv/ops ops
USER ops
EXPOSE 8000
ENTRYPOINT ["./entrypoint.sh"]
CMD ["sh", "-c", "exec gunicorn wsgi_healthz:application -b 0.0.0.0:${PORT:-8000} -w ${GUNICORN_WORKERS:-2} --access-logfile - --graceful-timeout 20 --no-control-socket"]
