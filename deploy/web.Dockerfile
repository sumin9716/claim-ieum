# 청구이음 web (Next.js) 이미지 — 빌드 → 실행 두 단계.
#
#   docker build -f deploy/web.Dockerfile -t claim-ieum-web .
#
# 같은 파일이 Elastic Beanstalk 소스 번들(deploy/eb/web/Dockerfile, `npm run bundle:eb` 이 만든다)에도 들어간다.
# EB 가 인스턴스에서 그대로 빌드하므로 BuildKit 전용 문법(RUN --mount, COPY --chmod)은 쓰지 않는다.
#
# 빌드 인자 (모두 선택):
#   NODE_IMAGE     기반 이미지. 기본 node:22-bookworm-slim (예: mirror.gcr.io/library/node:22-bookworm-slim)
#   RDS_CA_URL     RDS CA 묶음을 받을 주소 → /etc/ssl/certs/rds-global-bundle.pem (DATABASE_URL 의 sslrootcert).
#                  빈 값이면 받지 않는다(로컬 compose 처럼 TLS 없는 PostgreSQL 에 붙을 때).
#   EXTRA_CA_CERT  빌드 중 npm 이 거치는 사내 프록시의 CA(PEM 글). 빌드 단계에서만 쓰고 실행 이미지에는 남기지 않는다.
#
# 실행 이미지에 들어가는 것: .next(빌드 산출물), 실행 의존성(node_modules, devDependencies 제외),
#   assets/fonts(서류 그림 글꼴), @tesseract.js-data(OCR 언어 데이터 — node_modules 안),
#   src/lib/db/pg-worker.cjs·src/lib/blob/s3-worker.cjs(실행 때 경로로 여는 작업 스레드 파일),
#   src·scripts(db:init·db:reset·blob:sweep 을 이 이미지로 돌리기 위해), docs/ocr-eval.json(/lab 화면).
# 실행: 0.0.0.0:3000 (PORT), NODE_ENV=production, `next start`. 헬스 체크는 GET /api/health (쓰기 없음).

ARG NODE_IMAGE=node:22-bookworm-slim

# ── 1) 의존성 + 빌드 ──────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ARG EXTRA_CA_CERT=""
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN set -e; \
    if [ -n "$EXTRA_CA_CERT" ]; then printf '%s\n' "$EXTRA_CA_CERT" > /tmp/extra-ca.crt; export NODE_EXTRA_CA_CERTS=/tmp/extra-ca.crt; fi; \
    npm ci --no-audit --no-fund; \
    rm -f /tmp/extra-ca.crt
COPY . .
# NEXT_DIST_DIR 이 바깥에서 새어 들어오지 않게 기본 .next 로 빌드한다
RUN NEXT_DIST_DIR=.next npm run build \
 && npm prune --omit=dev --no-audit --no-fund \
 && rm -rf .next/cache

# ── 2) 실행 ──────────────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS run
WORKDIR /app
ARG RDS_CA_URL=https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN set -e; \
    if [ -n "$RDS_CA_URL" ]; then \
      NODE_USE_ENV_PROXY=1 node -e "fetch(process.argv[1]).then(async r=>{if(!r.ok)throw new Error('HTTP '+r.status);require('fs').writeFileSync('/etc/ssl/certs/rds-global-bundle.pem',await r.text())}).catch(e=>{console.error('RDS CA 를 받지 못했어요:',e.message);process.exit(1)})" "$RDS_CA_URL"; \
      chmod 644 /etc/ssl/certs/rds-global-bundle.pem; \
    fi
COPY --from=build --chown=node:node /app/package.json /app/package-lock.json /app/next.config.ts /app/tsconfig.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build --chown=node:node /app/src ./src
COPY --from=build --chown=node:node /app/scripts ./scripts
COPY --from=build --chown=node:node /app/assets ./assets
COPY --from=build --chown=node:node /app/docs/ocr-eval.json ./docs/ocr-eval.json
# DATABASE_URL 없이 띄우면 SQLite(.data/app.db) — 쓸 수 있게 만들어 둔다
RUN mkdir -p .data && chown node:node .data
USER node
EXPOSE 3000
CMD ["node", "node_modules/next/dist/bin/next", "start", "-H", "0.0.0.0"]
