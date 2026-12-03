# 운영 구성 (풀스택) — PostgreSQL · S3 · Elasticsearch · Django · AWS

> **실제 AWS 배포는 하지 않았습니다.** 이 문서의 AWS 부분은 `cdk synth`(자격 증명 없이)로 만든 템플릿과 그 검사, 그리고 같은 구성 요소를
> 로컬에서 띄워 본 결과까지입니다. **한국어 형태소 분석기(nori)도 살아 있는 클러스터로 확인하지 못했습니다** — 검증 환경에서 플러그인을
> 내려받을 수 없어, 모든 실제 검색 시험은 대체 분석기(standard + 2~3-gram)로 했습니다. 확인한 것과 못 한 것은 아래 '검증'에 나눠 적었습니다.

기본 실행(`npm run dev`, 환경변수 없음)은 그대로 **SQLite 파일 하나 + 이미지도 DB 안 + 내장 검색**입니다. 아래 운영 구성은 환경변수로 켜며,
같은 코드가 두 구성으로 돕니다. 그래서 받은 사람은 설치 없이 시연할 수 있고, 운영 구성은 같은 코드로 올라갑니다.

## 구성

```
[브라우저] ─ CloudFront (+ WAF, HSTS) ─┬─ /_next/static/*   길게 캐시
                                        └─ 그 밖             캐시 없음 → Elastic Beanstalk "web" (EC2, Docker)
                                                                           │  Next.js 앱 (TypeScript) — 지금의 앱 그대로
                                                                           ├─ PostgreSQL 16 (RDS)        DATABASE_URL     ← SQLite 자리
                                                                           ├─ S3 서류 버킷 (비공개)       BLOB_STORE=s3    ← DB 안 이미지 자리
                                                                           └─ 검색 API ── Elastic Beanstalk "ops" (EC2, Docker, 내부 ALB)
                                                                                            Django (Python)
                                                                                            ├─ 같은 PostgreSQL (앱 표는 읽기만, 자기 표는 '<스키마>_ops')
                                                                                            └─ Elasticsearch 8 (EC2 한 대, Docker, nori)
EventBridge Scheduler (1분) → SSM Run Command → web 인스턴스 안 → POST /api/internal/tick
운영 콘솔 /ops/admin/ (읽기 전용, '모의' 표시) — 인터넷에 열지 않고 SSM 포트 포워딩으로만
```

| 구성 요소 | 언어·틀 | 하는 일 | 폴더 |
|---|---|---|---|
| web | TypeScript, Next.js 16 | 화면·API·도메인 규칙 전부(찾기·서류·청구서·산식·OCR·가상 기관). 바뀐 것은 DB 드라이버, 이미지 보관, 검색 화면·API, 헬스 체크뿐 | `src/` |
| ops | Python, Django 5.2 + DRF | 검색 색인·검색 API, 운영 콘솔(읽기 전용), 통계. **도메인 규칙을 다시 구현하지 않고** 앱이 저장한 값을 읽어 색인·조회·집계만 | `ops/` ([ops/README.md](../ops/README.md)) |
| infra | Python, AWS CDK | VPC·RDS·S3·Elasticsearch EC2·Beanstalk 두 환경·CloudFront·WAF·Secrets Manager·스케줄러·경보 | `infra/` ([infra/README.md](../infra/README.md)) |
| 묶음 | Dockerfile, compose | 이미지 셋, Beanstalk 소스 번들, 로컬에서 한 번에 띄우는 compose | `deploy/`, `docker-compose.yml` |

### 왜 이렇게 나눴나

- **도메인은 web 한 곳에.** 찾기·서류·청구서·산식·OCR 은 이미 시험으로 검증된 자산이라 다시 쓰지 않았습니다. ops 를 따로 둔 까닭은
  검색 색인(Elasticsearch)과 운영 콘솔이 앱의 요청 경로와 다른 수명·권한을 갖기 때문입니다 — ops 의 DB 계정은 앱 표를 **읽기만** 하고,
  콘솔에는 추가·수정·삭제가 없어 도메인 규칙을 건너뛸 길이 없습니다.
- **DB 접근은 동기 그대로.** 도메인 함수는 동기이고, 요청 하나가 끝까지 끼어들기 없이 도는 성질에 여러 검사가 기댑니다. 그래서 PostgreSQL 은
  작업 스레드(`src/lib/db/pg-worker.cjs`, node-postgres)가 연결을 잡고 주 스레드는 `Atomics.wait` 로 결과를 기다립니다. SQL 은 SQLite 방언으로
  한 벌만 적고 실행 직전에 옮깁니다(`src/lib/db/translate.ts` — 순수 함수, 단위 시험). 쓰기 묶음은 `BEGIN` + `pg_advisory_xact_lock` 으로
  SQLite 의 `BEGIN IMMEDIATE` 와 같은 뜻(인스턴스가 여럿이어도 한 번에 하나)입니다. 대가는 아래 '한계'에.
- **이미지는 S3, 읽기는 앱을 거쳐.** 서류 사진은 비공개 버킷(SSE-S3)에 두고 DB 열에는 가리키는 값만 둡니다. 화면은 지금처럼 앱의 이미지 API
  (권한 확인 뒤, 같은 출처)로 받으므로 CSP 의 `img-src` 를 넓히지 않았고, 공개 주소·미리 서명한 주소를 내보내지 않습니다.
- **검색은 있으면 쓰고, 없으면 내장.** web 은 `SEARCH_API_URL`·`SEARCH_API_TOKEN` 이 있을 때만 ops 에 묻고, 없거나 답이 없으면 내장 DB 검색으로
  같은 모양의 답을 냅니다(`engine` 만 다름). 검색은 서버 쪽(web → ops)이라 CSP 의 `connect-src` 도 그대로입니다.
- **ops 는 인터넷에서 닿지 않게.** 검색 API 는 서비스 토큰 하나로 모든 사람의 색인을 읽을 수 있어 web 만 내부 ALB 로 부르고, 운영 콘솔은 모든 사람의
  진료·청구 정보를 보여 주므로 SSM 포트 포워딩으로만 엽니다(이유는 infra/README.md '설계 결정').

## 환경변수

기본 실행에서 쓰던 변수(`DEMO_TODAY`, `DB_PATH`, `ANTHROPIC_API_KEY`, `SETTLE_TICK_MS`, `INTERNAL_TICK_TOKEN`, `RATE_LIMIT*`, `DEMO_CONSOLES`,
`DEMO_OPERATOR_TOKEN`, `LOG_REQUESTS`, `LOG_SALT`, `OCR_WORKERS`, `OCR_JOB_TIMEOUT_MS`, `DOC_FONT_DIR`, `NEXT_DIST_DIR`, `PORT`)는 README 의 표와 같습니다.
운영 구성에서 더하는 것(이름은 코드에서 확인한 그대로 — 예시는 [.env.example](../.env.example)):

**web**

| 이름 | 기본 | 뜻 |
|---|---|---|
| `DATABASE_URL` | 없음 → SQLite | 있으면 PostgreSQL. 예 `postgres://user:pw@localhost:5432/claimieum`. 운영(RDS)은 `?sslmode=verify-full&sslrootcert=/etc/ssl/certs/rds-global-bundle.pem` (이미지에 그 파일을 넣는다) |
| `DATABASE_SCHEMA` | `public` | PostgreSQL 스키마. 앱 표·시드 사본·판 표가 모두 이 안에 — 이 스키마의 **모든 표를 앱 표로 봅니다**(다른 표를 두지 않는다) |
| `DB_ALLOW_RESET` | 없음 | `1` 일 때만 판(표 구조 번호)이 다른 PostgreSQL 스키마를 지우고 다시 만듭니다(`npm run db:reset`). 없으면 시작을 거부하고 할 일을 말합니다 |
| `BLOB_STORE` | `db` | `s3` 면 서류 이미지를 S3 에. 열에는 `ci-blob:s3:<키>` 만 |
| `S3_BUCKET` | 없음 | `BLOB_STORE=s3` 면 필수 |
| `S3_PREFIX` | `docs/` | 객체 키 `<접두사><userId>/<docId>`. `resetDemo` 는 이 접두사 아래를 비웁니다 |
| `AWS_REGION` | `AWS_DEFAULT_REGION` → `ap-northeast-2` | 열쇠는 SDK 기본 순서(운영은 인스턴스 역할 — 열쇠를 주지 않는다) |
| `S3_ENDPOINT` | 없음 | 로컬 에뮬레이터(moto 등)만. 있으면 경로 방식 |
| `SEARCH_API_URL` | 없음 | ops 의 출처(경로 없이), 예 `http://localhost:8000`. 둘 다 있을 때만 ops 검색 |
| `SEARCH_API_TOKEN` | 없음 | ops 의 `OPS_SERVICE_TOKEN` 과 같은 값(16자 이상) |
| `NODE_OPTIONS` | — | 운영 인스턴스는 `--max-old-space-size=2048` (아래 '크기') |

**ops** (자세히는 [ops/README.md](../ops/README.md))

| 이름 | 기본 | 뜻 |
|---|---|---|
| `DATABASE_URL`, `DATABASE_SCHEMA` | (필수), `public` | **web 과 같은 DB·스키마** |
| `OPS_DB_SCHEMA` | `<DATABASE_SCHEMA>_ops` | Django 자기 표의 스키마 (web 의 스키마에 다른 표를 두지 않으려고 나눴다) |
| `ELASTICSEARCH_URL` | 없음 | 없으면 검색 API 가 503 `not_configured` → web 은 내장 검색 |
| `SEARCH_INDEX_PREFIX` | `ci` | 색인 `<접두사>-cases`·`-claims`·`-docs`·`-hospitals` |
| `OPS_SERVICE_TOKEN` | 없음 | 검색 API 의 Bearer 토큰 (= web `SEARCH_API_TOKEN`) |
| `DJANGO_SECRET_KEY`, `DJANGO_ALLOWED_HOSTS`, `DJANGO_CSRF_TRUSTED_ORIGINS`, `DJANGO_DEBUG` | | `DJANGO_DEBUG=0`(기본)이면 콘솔 쿠키가 Secure — HTTPS 로만 로그인 |
| `OPS_ADMIN_USER`, `OPS_ADMIN_PASSWORD` | 없음 | 있으면 `migrate` 때 운영자 계정을 한 번 만든다 |
| `DEMO_TODAY`, `LOG_LEVEL` | 오늘, `INFO` | |
| `OPS_MIGRATE_ON_START` | `1` | (이미지) 컨테이너가 gunicorn 전에 `migrate` 한다. 실패해도 서버는 뜨고 `/ops/healthz` 가 DB 상태를 알린다 |
| `GUNICORN_WORKERS`, `PORT` | `2`, `8000` | (이미지) |

**이미지 빌드 인자** — `NODE_IMAGE`(기본 `node:22-bookworm-slim`), `PYTHON_IMAGE`(`python:3.13-slim`), `ES_IMAGE`(`docker.elastic.co/elasticsearch/elasticsearch:8.17.0`),
`INSTALL_NORI`(`1`), `RDS_CA_URL`(RDS CA 묶음 주소 — 빈 값이면 받지 않음), `EXTRA_CA_CERT`(빌드 중 사내 프록시 CA, 실행 이미지에 남기지 않음).
기반 이미지를 미러에서 받으려면 `--build-arg NODE_IMAGE=mirror.gcr.io/library/node:22-bookworm-slim` 처럼 줍니다.

비밀값(`DATABASE_URL`, `SEARCH_API_TOKEN`/`OPS_SERVICE_TOKEN`, `INTERNAL_TICK_TOKEN`, `DEMO_OPERATOR_TOKEN`, `LOG_SALT`, `DJANGO_SECRET_KEY`,
`OPS_ADMIN_PASSWORD`, `ANTHROPIC_API_KEY`)은 운영에서 Secrets Manager 로 넣습니다(infra). 저장소에는 이름만 있습니다.

## 로컬에서 운영 구성으로 돌리기

### A. docker compose 로 한 번에

```bash
npm run stack:up        # deploy/.stack.env (무작위 비밀값, 처음 한 번) → docker compose up -d --build --wait
# http://localhost:3000 — 화면.  http://localhost:3000/api/health — db·blob·search 가 모두 ok 인지
npm run stack:down      # 끄기 (자료 볼륨은 남음). 볼륨까지 지우려면: node deploy/stack.mjs down -v
```

`docker-compose.yml` 이 띄우는 것: `postgres`(16) · `elasticsearch`(`deploy/elasticsearch.Dockerfile`, nori 포함) · `s3`(moto) · `ops` · `ops-sync`(`search_sync --loop`) · `web`,
그리고 처음 한 번 도는 `init`(web 이미지: `npm run db:init`, 서류 버킷 만들기) → `ops-init`(ops 이미지: `migrate`, `search_setup`, `search_sync --full`).
이미 되어 있으면 init 들은 그대로 두고 지나갑니다. 비밀값은 `deploy/.stack.env`(저장소에 올리지 않음)에 있고, 직접 부를 때는
`docker compose --env-file deploy/.stack.env up -d --build` 입니다. 같은 파일에 `WEB_PORT`, `OPS_PORT`, `DEMO_TODAY`, 기반 이미지(`NODE_IMAGE` 등),
`INSTALL_NORI=0`(nori 를 받을 수 없는 곳)을 적을 수 있습니다. 운영 콘솔은 `http://localhost:8000/ops/admin/`(로컬 http 로 로그인하려면 `DJANGO_DEBUG=1`).
compose 는 로컬 확인용이라 DB 계정 하나가 DDL·앱·ops 를 모두 맡고, PostgreSQL 은 TLS 없이, Elasticsearch 는 보안 없이 돕니다.
**S3 에뮬레이터(moto)는 자료를 메모리에만 둡니다** — `stack:down` 뒤 다시 띄우면 DB·색인은 남고 서류 이미지만 사라지므로, 입구의 '시연 자료 처음으로 되돌리기'를 누르거나
`node deploy/stack.mjs down -v` 로 모두 지우고 새로 띄웁니다. Elasticsearch 의 nofile 한도는 따로 올리지 않습니다(단일 노드는 부트스트랩 검사를 건너뜀 — 호스트 한도보다 큰 값을 적으면 컨테이너가 뜨지 않음).

### B. 직접 실행 (구성 요소를 하나씩)

미리: Node 22.13+, Python 3.12+, PostgreSQL 16, Elasticsearch 8.x, S3 에뮬레이터(moto). 아래 주소는 예시입니다.

```bash
# 0) 바탕 — 이미 있으면 건너뛴다
createdb -h localhost -U postgres claimieum
docker run -d --name es -p 9200:9200 -e discovery.type=single-node -e xpack.security.enabled=false \
  elasticsearch:8.17.0                              # nori 를 쓰려면: docker build -f deploy/elasticsearch.Dockerfile -t claim-ieum-es . 로 만든 이미지
python3 -m venv .moto && .moto/bin/pip install "moto[server]" && .moto/bin/moto_server -p 5000 &
curl -X PUT http://localhost:5000/claimieum-docs   # 서류 버킷 (앱은 버킷을 만들지 않는다)

# 1) 앱 표와 시연 자료 (이미 같은 판이 있으면 그대로). 시드는 이때의 기준일로 날짜를 만들므로 web·ops 와 같은 DEMO_TODAY 를 준다
#    (빼면 실제 오늘이 기준일이 되어 화면의 날짜·남은 날이 문서·e2e 와 어긋난다 — 그때는 입구의 '시연 자료 처음으로 되돌리기')
DEMO_TODAY=2026-11-27 DATABASE_URL=postgres://postgres@localhost:5432/claimieum DATABASE_SCHEMA=public npm run db:init

# 2) ops — Django 자기 표, 색인, 서버
cd ops && python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt   # 실행 의존성 + pytest(아래 '시험 명령'). 서버만이면 requirements.txt
export DATABASE_URL=postgres://postgres@localhost:5432/claimieum DATABASE_SCHEMA=public
export ELASTICSEARCH_URL=http://localhost:9200 SEARCH_INDEX_PREFIX=ci DEMO_TODAY=2026-11-27
export OPS_SERVICE_TOKEN=<짐작하기 어려운 값> DJANGO_SECRET_KEY=<짐작하기 어려운 값>
.venv/bin/python manage.py migrate
.venv/bin/python manage.py search_setup          # nori 가 있으면 nori, 없으면 대체 분석기 — 출력의 analyzer
.venv/bin/python manage.py search_sync --full
.venv/bin/python manage.py collectstatic --noinput   # DJANGO_DEBUG=0(기본)이면 꼭 — 없으면 운영 콘솔 화면이 500(정적 파일 목록 없음)
.venv/bin/gunicorn config.wsgi:application -b 127.0.0.1:8000 -w 2 &
# 운영 콘솔 http://127.0.0.1:8000/ops/admin/ 에 로그인하려면: migrate 전에 OPS_ADMIN_USER·OPS_ADMIN_PASSWORD 를 export(계정을 한 번 만든다),
# 그리고 로컬 http 에서는 DJANGO_DEBUG=1 (기본 0 은 쿠키가 Secure 라 HTTPS 로만 로그인)
cd ..

# 3) web — 빌드 서버(운영과 같이 CSP 강제)
export DATABASE_URL=postgres://postgres@localhost:5432/claimieum DATABASE_SCHEMA=public
export BLOB_STORE=s3 S3_BUCKET=claimieum-docs S3_PREFIX=docs/ S3_ENDPOINT=http://localhost:5000 AWS_REGION=ap-northeast-2
export AWS_ACCESS_KEY_ID=local AWS_SECRET_ACCESS_KEY=local      # 에뮬레이터는 아무 값이나 받는다
export SEARCH_API_URL=http://127.0.0.1:8000 SEARCH_API_TOKEN=<OPS_SERVICE_TOKEN 과 같은 값> DEMO_TODAY=2026-11-27
npm run build && npm start                         # http://localhost:3000

# 4) 확인
curl http://localhost:3000/api/health
#  {"ok":true,"status":"ok",…,"db":{"journal":"postgresql","driver":"postgres","ok":true},"blob":{"driver":"s3","ok":true},"search":{"engine":"elasticsearch","ok":true},…}
# 화면: 인물을 고른 뒤 /search 에서 '정형외과' → 결과 묶음(받을 돈·청구서·서류·병원·약국). 서류를 올리면 버킷의 docs/<사람>/ 아래에 객체가 생긴다
BASE=http://localhost:3000 node scripts/check-csp.mjs       # 25경로, 위반 0 이어야
BASE=http://localhost:3000 node scripts/rehearse-demo.mjs   # 10분 대본, 어긋남 0 이어야 (서버 자료를 되돌린다)
```

`/api/health` 의 `status` 는 `degraded` 일 수 있습니다(HTTP 200, `ok:true`): 이미지 보관이나 검색이 안 될 때입니다. 로드 밸런서는 HTTP 상태만 보고
(DB 가 되면 200), 경보는 `blob.ok`·`search.ok` 로 겁니다. ops 를 끄면 검색은 내장 검색으로 이어지고 화면 아래에 작은 한 줄로만 알립니다.

### 시험 명령

| 명령 | 무엇 |
|---|---|
| `npm run test:pg` | 기존 시험 전체를 PostgreSQL 로 (`DATABASE_URL` 필요, 파일마다 임시 스키마 `t_<pid>_<hex>`, 끝나면 지움). SQLite 파일 전용 시험 1개(`tests/core.dbfile.test.ts`)만 뺌 |
| `npm run test:s3` | 기존 시험 전체를 S3 보관으로 (`S3_ENDPOINT` 필요 — 에뮬레이터, `DATABASE_URL` 도 주면 PostgreSQL 과 함께) |
| `DATABASE_URL=… npm run e2e` | 전 구간 시험을 PostgreSQL 로 (스키마 `e2e_<pid>`). `SEARCH_API_URL`·`SEARCH_API_TOKEN` 을 주면 검색 단계가 ops 를 기대 |
| `DATABASE_URL=… npm run eval:gaps -- --holdout` | 미청구 탐지 평가를 PostgreSQL 로 (세트마다 스키마 `eval_<세트>_<pid>`) |
| `cd ops && .venv/bin/python -m pytest -q` | ops 시험 (실제 PostgreSQL·Elasticsearch, `DATABASE_URL`·`ELASTICSEARCH_URL`). 가상환경에 `requirements-dev.txt`(pytest·pytest-django)가 있어야 한다 — 위 B 2) 대로면 이미 있음 |
| `cd infra && .venv/bin/python -m pytest -q` | CDK 템플릿 시험 (자격 증명 없이) |

## 배포 묶음

| 파일 | 무엇 |
|---|---|
| `deploy/web.Dockerfile` | Node 22. 빌드 단계(`npm ci` → `next build` → 개발 의존성 빼기) → 실행 단계(`next start`, 0.0.0.0:3000, 사용자 `node`). 글꼴(`assets/fonts`), OCR 언어 데이터(`node_modules/@tesseract.js-data`), 작업 스레드 파일(`src/lib/db/pg-worker.cjs`, `src/lib/blob/s3-worker.cjs`), `db:init` 을 돌릴 `src`·`scripts`, RDS CA 묶음 |
| `deploy/ops.Dockerfile` | Python 3.13. `ops/requirements.txt`(고정판), 빌드 때 `collectstatic`(whitenoise 가 `/ops/static/`), 실행 gunicorn 0.0.0.0:8000(사용자 `ops`), RDS CA 묶음. 입구 `deploy/ops/entrypoint.sh`(시작 때 `migrate`), WSGI `deploy/ops/wsgi_healthz.py` |
| `deploy/elasticsearch.Dockerfile` | 공식 Elasticsearch 8.17.0 + `analysis-nori`. 이 파일 하나만으로 빌드된다 — infra 의 EC2 user data 가 S3 에서 이 파일만 받아 빌드한다 |
| `deploy/nginx/claim-ieum.conf` | Beanstalk 호스트 nginx: `client_max_body_size 11m`(기본 1MB 로는 10MB 사진이 413), 프록시 시간 120초 |
| `deploy/bundle-eb.mjs` (`npm run bundle:eb`) | Beanstalk 소스 번들 `deploy/eb/web/`, `deploy/eb/ops/` 를 만든다 — 루트에 `Dockerfile`, `.platform/nginx/conf.d/claim-ieum.conf`, 그리고 저장소와 같은 모양의 소스. 저장소에 올리지 않는다 |
| `docker-compose.yml`, `deploy/stack.mjs` (`npm run stack:up`/`stack:down`) | 위 'A' |
| `.dockerignore`, `deploy/*.Dockerfile.dockerignore` | `node_modules`·`.next*`·`.data`·`.env*`·가상환경·시험을 빌드 맥락에서 뺀다 |

**ops 헬스 체크의 Host.** 로드 밸런서는 헬스 체크의 Host 머리에 인스턴스 사설 IP 를 싣는데, Django 는 `DJANGO_ALLOWED_HOSTS` 에 없는 Host 를 400 으로
돌려보냅니다. 사설 IP 는 미리 알 수 없고 `*` 로 열면 다른 경로의 Host 검사까지 꺼지므로, 이미지의 WSGI 입구(`wsgi_healthz.py`)가 `/ops/healthz` 한 경로만
Host 를 `localhost` 로 바꿉니다(그 경로는 로그인·쓰기가 없습니다). 이미지로 확인: Host 가 IP 면 healthz 200·검색 API 400, Host 가 `localhost`·`*.elb.amazonaws.com` 이면 둘 다 200.

배포 순서(infra/README.md 에 자세히): `npm run bundle:eb` → `cd infra && npx aws-cdk@2 synth -c requireBundles=true`(번들이 없으면 멈춘다) →
`cdk bootstrap`(두 리전) → `cdk deploy --all -c requireBundles=true …`. 처음 한 번: 마스터 계정으로 `npm run db:init`(포트 포워딩) → `infra/sql/roles.sql`
→ ops 컨테이너 다시 시작(`migrate` 가 다시 돈다) → `python manage.py search_setup && python manage.py search_sync --full`. Beanstalk 은 번들의 Dockerfile 을
**인스턴스에서 빌드**합니다(`npm ci` + `next build` — 검증 기계(4코어)에서 web 이미지 57초~100초, t3.medium 에서는 재지 않음). 그래서 Dockerfile 은 BuildKit 전용 문법을 쓰지 않습니다.

## 작업·시간 (B01)

- '때가 된 일'(`settleDueClaims` — 지급·담당자 확인 알림, 멈춘 검토·보내기·올리기 되살리기, 기한 알림)은 두 길로 돕니다: 앱 안의 30초 주기(`SETTLE_TICK_MS`)와
  바깥 스케줄러의 `POST /api/internal/tick`(Bearer `INTERNAL_TICK_TOKEN`). 운영에서는 EventBridge Scheduler(1분) → SSM Run Command → web 인스턴스 안의
  `127.0.0.1` 로 부릅니다. Lambda 중계는 NAT 나 내부 ALB 가 더 필요해 비용이 들고, SSM 은 추가 비용·추가로 열린 길이 없습니다. `/api/internal/*` 는
  WAF 가 막아 CloudFront 로는 닿지 않습니다.
- **여러 인스턴스에서 돌아도 안전합니다.** 서류 검토·판독의 리스(`leaseOwner`·`leaseUntil`, 조건부 UPDATE)와 알림 중복 막기 표(`ci_notices`)가 DB 에 있고,
  PostgreSQL 에서는 쓰기 묶음이 스키마마다 advisory lock 으로 하나씩 돕니다. 두 인스턴스가 같은 서류를 두 번 읽지 않는 시험(`tests/claims.lease.test.ts`),
  토큰 버킷·알림 한 번만 시험이 PostgreSQL 에서도 통과합니다(`npm run test:pg`). '인스턴스 하나로 고정'은 안전장치가 아닙니다 — 배포 중에는 옛·새 인스턴스가 함께 돕니다.

## 판독 용량과 시간 제한 (B02)

- 시간 제한: CloudFront 출처 응답 60초·keep-alive 60초, ALB 유휴 120초, Beanstalk nginx 프록시 120초·본문 11MB. 서류 올리기는 202 로 바로 답하고
  판독은 뒤에서 하므로, 60초는 본문(최대 10MB)을 받는 시간에 넉넉합니다.
- 판독 처리량: 인스턴스당 약 25장/분(공유 4코어 실측, 한 번에 2장 — `OCR_WORKERS=2`). tick 이 판독 대기 수를 CloudWatch 지표(`OcrWaiting`)로 올리고,
  **4장 이상이 5분 이어지면(≈ 대기 10초) 경보**입니다. 판독 대기 p95 가 10초를 넘는 일이 이어지면 판독 작업자를 별도 Beanstalk 작업자 환경이나 SQS 로
  떼어 냅니다(지금은 web 안에서 돕니다).

## 크기 (B07)

- web 인스턴스 t3.medium(4GB) 이상, `NODE_OPTIONS=--max-old-space-size=2048`, `OCR_WORKERS=2`(워커 하나 약 110MB). 판독을 떼어 내면 2GB 급으로.
- web 이미지 1.26GB(디스크) — 그 가운데 실행 의존성 `node_modules` 599MB(개발 의존성 뺀 뒤), `.next` 73MB, 글꼴 12MB. ops 이미지 290MB.
- Next `output: 'standalone'` 은 쓰지 않았습니다: 작업 스레드 파일(`pg-worker.cjs`·`s3-worker.cjs`)과 OCR 언어 데이터·글꼴을 실행 때 경로로 열기 때문에,
  standalone 산출물에서 그 경로가 맞는지 따로 확인해야 합니다(확인하지 않음). 이미지 크기를 더 줄일 때의 다음 단계입니다.

## 서류 이미지 보관·파기 (B04)

- 쓸 수 있는 서류만 저장합니다. 거절·중복·남의 서류, 아직 읽는 중인 사진은 S3 에 쓰지 않습니다(판정 트랜잭션 뒤, 받아들였을 때만 put). 저장 전에 EXIF 를 지웁니다.
- 지우기·바꾸기·거절·동의 거두기 → 열을 비우고 객체를 지웁니다. 버킷 버전 관리의 이전 판은 30일 뒤 수명 주기 규칙으로 사라집니다.
- DB 행이 없는 고아 객체는 `npm run blob:sweep`(`-- --dry-run`, `-- --grace-min 60`)이 지웁니다 — 하루 한 번 돌려도 됩니다.
- 시연 되돌리기(`resetDemo`)의 객체 비우기는 뒤에서 돌며 행이 없는 객체를 지웁니다. 이 프로세스가 쓰고 아직 행에 붙이지 않은 객체(보낸 청구의 받은 서류 — 객체를 먼저 쓰고 행을 넣습니다)는 남깁니다. 다른 프로세스가 그 순간 쓰는 객체는 알 수 없습니다(남은 한계 — 비우기와 보내기가 겹치지 않게 되돌리기는 사용자가 없을 때).
- 이미지는 앱의 이미지 API 로만 읽습니다(권한 확인 뒤). 공개·미리 서명한 주소 없음, SSE-S3, 비공개 버킷·공개 차단·TLS 강제(infra). 남의 서류는 404(있는지도 알리지 않음).
- 키는 `<S3_PREFIX><userId>/<docId>`, `Cache-Control: private, no-store`.

## 백업·복구 (B08)

- 기본 실행: `npm run db:backup`(SQLite 파일을 그대로 떠 둔다, 서버를 멈추지 않음).
- PostgreSQL: `npm run db:backup` 은 SQLite 파일만 뜹니다(`DATABASE_URL` 을 보지 않음). 로컬은 `pg_dump --schema=<스키마>`, 운영은 RDS 자동 백업 7일(PITR)·지울 때 스냅샷·삭제 보호, S3 버전 관리 + 이전 판 30일.
  Elasticsearch 색인은 DB 에서 다시 만들 수 있어(`search_sync --full`) 백업하지 않습니다. 복원 연습 절차는 infra/README.md — **해 보지 않았습니다.**

## 관측성 (B06)

- 앱은 요청마다 JSON 한 줄(`{"ev":"req","route","status","ms"}`, 사람 번호는 `LOG_SALT` HMAC)을 표준 출력으로 냅니다. Beanstalk 이 CloudWatch 로그(30일)로 보내고,
  지표 필터 3개(5xx·요청 시간·도우미 5xx)와 경보 10개를 겁니다(infra). `LOG_SALT` 는 모든 인스턴스가 같은 값이어야 같은 사람이 같은 해시가 됩니다.
- 로드 밸런서·Beanstalk 헬스 체크는 쓰기 없는 `GET /api/health`(web)·`GET /ops/healthz`(ops) 만 씁니다. `/api/health` 의 모양:
  `{ok, status: "ok"|"degraded", time, today, db:{journal, driver, ok}, blob:{driver, ok}, search:{engine, ok}, consoles}`.

## 검증

수치는 각 담당의 마지막 실행과 묶음 담당이 직접 돌린 결과입니다(기준일 2026-11-27, 4코어 기계, 로컬 PostgreSQL 16·Elasticsearch 8.17.0·moto).
표의 처음 네 줄(`tsc`·`vitest`·`test:pg`·`test:s3`·ops `pytest`)은 검증 뒤 고치기를 마치고 main(`c719a23`, 6차 마지막 고침)을 합친 브랜치에서
다시 돌린 값입니다(`vitest`·`test:pg`·`test:s3` 는 그 뒤 되돌리기 비우기 경쟁을 고친 판). infra 줄은 infra 의 검증 뒤 고치기 때 값(main 합치기는 infra 를 바꾸지 않음), 그 아래 전 구간 시험·CSP·리허설·평가·이미지 줄은
합치기 전 같은 구성에서 돌린 값입니다(main 이 더한 것은 도우미 문장 규칙과 그 시험뿐).
'운영 구성'은 PostgreSQL + S3 에뮬레이터 + ops + Elasticsearch(대체 분석기)를 모두 켠 것입니다.

| 무엇 | 결과 |
|---|---|
| 기본 실행 `tsc --noEmit` · `vitest run` | 오류 0 · 103 파일 통과/4 건너뜀, 2,581 통과/51 건너뜀, 186초 (건너뜀은 `DATABASE_URL`·S3·ops 가 있어야 도는 시험과 원래부터 건너뛰는 2개) |
| `npm run test:pg` | 104 파일 통과/2 건너뜀, 2,596 통과/30 건너뜀, 251초, 끝난 뒤 남은 임시 스키마 0 (SQLite 파일 전용 시험 1개만 뺌). 건너뜀 30 은 S3 에뮬레이터가 있어야 도는 시험(`blob.*`), ops 가 있어야 도는 시험(`search.ops`), 원래부터 건너뛰는 2개 |
| S3 보관으로 전체 시험 (`test:s3`) | SQLite + S3 103 파일 통과/4 건너뜀, 2,587 통과/45 건너뜀(193초) · PostgreSQL + S3 104 파일 통과/2 건너뜀, 2,602 통과/24 건너뜀(262초), 모두 실패 0. 전에 PostgreSQL + S3 에서만 가끔 실패하던 `tests/claims.send.stuck.test.ts`(16번에 3번)는 되돌리기 뒤의 객체 비우기가 보내는 중인 받은 서류 객체를 지우던 경쟁이었고(아래 '서류 이미지 보관·파기'), 고친 뒤 그 파일을 PostgreSQL + S3 로 90번(바쁜 기계 20번 포함) 돌려 실패 0. 순서를 강제하는 시험(`tests/review.s3-order.test.ts`)은 고치기 전 네 구성 모두 실패, 고친 뒤 모두 통과 |
| ops `pytest` | 71 통과 (실제 PostgreSQL·Elasticsearch, 대체 분석기). 문서 B 2) 그대로 만든 가상환경에서 돌림 |
| infra `pytest` · `cfn-lint` · `cdk synth` | 48 통과/4 건너뜀(`INFRA_PG_URL` 을 주면 52 통과 — `roles.sql` 을 실제 PostgreSQL 에) · 두 템플릿 0(W3005 만 무시 — 이유는 infra) · 자원 Edge 6 / 본 103. 묶음 번들을 만든 뒤 `-c requireBundles=true` 로 다시 합성: 성공, 경고 0, web·ops 번들 자산에 `Dockerfile`·`.platform` 이 들어 있고 ES Dockerfile 자산이 `deploy/elasticsearch.Dockerfile` 과 같음 |
| 전 구간 시험 — 기본 실행 | 116/116 (107 + 검색 9) 개발 서버 8분 42초 · 빌드 서버(CSP 강제) 7분 23초 |
| 전 구간 시험 — PostgreSQL 만 | 107/107 개발 서버 9분 31초 · 빌드 서버 6분 24초 (검색 단계가 생기기 전) |
| 전 구간 시험 — PostgreSQL + ops + Elasticsearch | 116/116 개발 서버 8분 4초, 검색 단계는 모두 `engine: elasticsearch`·대신하기 0 |
| 전 구간 시험 — 운영 구성 전체(+ S3), 빌드 서버 | 116/116 (CSP 강제, 6분 49초) — PostgreSQL + S3 에뮬레이터 + ops + Elasticsearch, 검색 단계 `engine: elasticsearch` |
| CSP 강제 (`check-csp`, 빌드 서버) | 기본 실행 25경로 위반 0 · 운영 구성 전체(직접 실행) 25경로 위반 0(`enforce`, 머리 빠짐 0) · docker compose 구성 25경로 위반 0 |
| 시연 대본 (`rehearse-demo`, 빌드 서버) | 기본 실행 어긋남 0 · 운영 구성 전체 어긋남 0·429 0·5xx 0(47.7초 — 올린 서류가 버킷 `docs/<사람>/` 아래에 생김) · docker compose 구성 어긋남 0(53.9초) · web 이미지 컨테이너(SQLite) 어긋남 0(48.8초) |
| 미청구 탐지 평가 `eval:gaps --holdout` | 기본 실행과 `DATABASE_URL` 이 **같은 값**: 조정 정밀도 83.8%·NDCG@5 0.996, 보류 A 81.1%·0.898, 보류 B 76.2%·0.797 — [gaps-eval.md](gaps-eval.md) '6차 마지막' 줄과 같고, 두 결과 파일이 한 글자도 다르지 않음 |
| ops 꺼짐 | `/api/health` 200·`status: degraded`·`search.ok: false`, 검색은 내장으로(`fallback: unreachable`), 화면엔 작은 한 줄 |
| 이미지 빌드 | web 성공(1.26GB) · ops 성공(290MB, collectstatic 154파일) · Elasticsearch `INSTALL_NORI=0` 성공 · **nori 포함은 실패(검증 환경에서 artifacts.elastic.co 에 닿지 못함)** |
| docker compose (`npm run stack:up`) | 빈 상태에서 65초 만에 7개 서비스가 뜸(init: `db:init` created·버킷, ops-init: migrate·색인 4개·전체 색인) → `/api/health` db·blob·search 모두 ok, 검색 단계(S) 10/10 `engine: elasticsearch`. `stack:down` 뒤 다시 `stack:up`(45초): `db:init` created false·색인 kept — 처음 한 번 일이 되풀이돼도 안전 |
| Beanstalk 번들 | `npm run bundle:eb` → web 276파일 13.6MB · ops 48파일 0.2MB. 번들 폴더를 그대로 **예전 빌더(`DOCKER_BUILDKIT=0`)** 로 빌드: web 100초·ops 34초 성공(EB 호스트에 BuildKit 이 없어도 되는지), web 번들 이미지 `/api/health` 200 |
| ops 이미지 | `/ops/healthz` Host=사설 IP 200(검색 API 는 400 그대로), DB 에 닿지 못하면 `migrate` 실패를 알리고 서버는 떠서 healthz 503 |

PostgreSQL 드라이버의 비용(로컬 PostgreSQL, fsync 끔 — 실제 RDS 는 네트워크 왕복이 더해진다): 질의당 12µs(SQLite) 대 121µs, 쓰기 묶음 22µs 대 530µs,
화면당 SQL 문장 수(두 드라이버 같음) `/home` 128 · `/gaps` 112 · `/claims` 72, HTTP p95 `/home` 22→39ms · `/gaps` 16→35ms · `/claims` 12→27ms,
전체 시험 216초 대 320초, `resetDemo` 약 20ms.

**확인하지 못한 것**

- 실제 AWS 배포 전부 — `cdk bootstrap`·`deploy`, Beanstalk 이 번들을 인스턴스에서 빌드하는 것(플랫폼 판, 메모리, 걸리는 시간), `.platform` nginx 설정이 먹는지,
  환경변수·시크릿 연결, 리전 간 참조, WAF 의 실제 동작, CloudFront 뒤의 쿠키·같은 출처 검사, SSM tick, 로그 그룹 이름과 지표 필터, 비용(추정).
- **nori 분석기** — 플러그인 설치와 nori 색인·검색 품질. ops 는 nori 설정의 모양만 단위 시험했습니다. nori 이미지로 바꾸면 `search_setup --recreate` → `search_sync --full`.
- RDS 연결: `sslmode=verify-full` + RDS CA 묶음(이미지 빌드에서 그 주소를 받지 못해 `RDS_CA_URL=` 로 빼고 빌드했습니다), Secrets Manager, IAM, 실제 S3 의 지연·처리량.
- 여러 web 인스턴스가 같은 RDS 를 실제 부하로 쓸 때의 처리량·잠금 대기(자식 프로세스 2~3개로만 확인). RDS 왕복이 더해지면 `/home` p95 증가가 목표(≤20ms)를 넘을 가능성이 큽니다(재지 않음).
- Elasticsearch 보안 켜기(인증·TLS), 실제 한국어 자료에서의 검색 품질, 큰 규모의 색인(다섯 인물 217문서까지만).
- Next `output: 'standalone'`.

## 알려진 한계와 다음 단계

| 한계 | 지금 | 다음 단계 |
|---|---|---|
| 동기 DB 접근 | 질의마다 주 스레드가 멈추고(작업 스레드 + `Atomics.wait`), 프로세스 하나에 연결 하나. 쓰기 묶음은 스키마마다 인스턴스를 넘어 하나씩 | 도메인 계층의 비동기 전환, 행 단위 잠금, 연결 풀 |
| 마이그레이션 | 없음 — 표 구조 판이 다르면 앱이 시작을 거부하고 `DB_ALLOW_RESET=1 npm run db:reset`(시연 DB 라 새로 만든다) | 마이그레이션 도구와 배포 전 단계 |
| 판독 | web 인스턴스 안(인스턴스당 약 25장/분) | 대기 경보가 이어지면 작업자 환경·SQS 로 분리 |
| 검색 색인 | 앱 표에 '바뀐 때' 열이 없어 내용 지문으로 맞춤(범위 전체를 읽어 견줌), 쓰기 뒤·검색 직전에 맞추기 | 바뀐 행 표시(열 또는 변경 기록)로 증분, 큰 규모 측정 |
| 단일 지점 | RDS 단일 AZ, Elasticsearch 한 대(보안 꺼짐 — 보안 그룹만) | 다중 AZ, 3노드 또는 관리형 OpenSearch, 보안 켜기 |
| 배포 빌드 | Beanstalk 이 인스턴스에서 이미지를 빌드 | CI 에서 이미지를 빌드해 ECR 로, 번들은 `Dockerrun.aws.json` 만 |
| 본인확인·모의 | 기본 실행과 같음(README '한계') — 운영 구성이 실제 서비스가 되는 것은 아님 | |

infra 의 운영 전 보강 목록(HTTPS 인증서·도메인, ALB 직접 접근, WAF 셈 모드, 로그, 비밀값 교체 등)은 [infra/README.md](../infra/README.md) '알려진 한계와 운영 전 보강'에 있습니다.
