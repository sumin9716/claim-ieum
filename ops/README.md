# 청구이음 ops (Django)

web(Next.js)와 **같은 PostgreSQL** 을 읽어 검색 색인(Elasticsearch)·검색 API·운영 콘솔(읽기 전용)·통계를 내는 서비스입니다.
도메인 규칙(찾기·서류·청구서·산식)을 다시 구현하지 않습니다 — 앱이 저장한 값을 읽어 색인·조회·집계만 합니다.

> 모든 인물·기관·금액은 가상입니다. 운영 콘솔 머리말에도 '(모의)'를 밝힙니다.

## 구성

| 주소 | 무엇 | 인증 |
|---|---|---|
| `GET /ops/healthz` | `{ok, service, db:{ok}, search:{engine, ok, analyzer}}`. DB 를 읽지 못하면 503, 검색이 꺼져도 200 (쓰기 없음) | 없음 |
| `/ops/admin/` | 운영 콘솔 (Django Admin, 읽기 전용 — 추가·수정·삭제 없음) | Django 운영자 계정 |
| `/ops/admin/stats/` | 통계 한 장 (API 와 같은 값) | 운영자 계정 |
| `GET /ops/api/search` | 검색 | `Authorization: Bearer <OPS_SERVICE_TOKEN>` |
| `GET /ops/api/suggest` | 병원 이름·병명 자동완성 | 같음 |
| `POST /ops/api/index/sync` | 그 사람의(또는 전체) 색인을 지금 맞춤 | 같음 |
| `GET /ops/api/stats/overview` | 통계 | 같음 |

검색 API 는 web 서버만 부릅니다(인터넷에 열지 않습니다 — CloudFront 에서 `/ops/api/*` 를 막는 것은 infra 몫).

```
ops/
  config/       settings.py(환경변수) · env.py(DATABASE_URL 풀기·스키마) · urls.py · test_settings.py
  appdata/      앱 표의 managed=False 모델 25개 · 읽기 전용 admin · 통계(stats.py) · healthz · 화면 말(labels.py)
  search/       색인 설정(analysis.py) · 문서 만들기(documents.py) · 맞추기(indexer.py) · 질의(query.py) · API(views.py)
                명령 search_setup · search_sync, 자기 표 ops_sync_run(색인 맞추기 기록)
  templates/    운영 콘솔 머리말 '(모의)' · 통계 화면
  tests/        pytest (실제 PostgreSQL·Elasticsearch) — fixtures/scenario.mts 가 앱의 함수로 자료를 만든다
```

## 실행 (로컬)

미리: Python 3.12 이상, Node 22(앱 스키마를 만들 때), PostgreSQL 16, Elasticsearch 8.x.

```bash
cd ops
python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt

export DATABASE_URL=postgres://postgres@127.0.0.1:5432/claimieum   # web 과 같은 DB
export DATABASE_SCHEMA=public                                       # web 과 같은 스키마
export ELASTICSEARCH_URL=http://127.0.0.1:9200
export OPS_SERVICE_TOKEN=$(openssl rand -hex 24)                    # web 의 SEARCH_API_TOKEN 과 같은 값
export DJANGO_SECRET_KEY=$(openssl rand -hex 32)
export DEMO_TODAY=2026-11-27                                        # web 과 같은 기준일 (통계·'작년' 같은 날짜 질의)

(cd .. && npm run db:init)          # 1) 앱 표와 시연 자료 — web 쪽 명령. ops 는 앱 표를 만들지 않는다
.venv/bin/python manage.py migrate  # 2) Django 자기 표 (스키마 '<DATABASE_SCHEMA>_ops' 를 만들고 그 안에)
.venv/bin/python manage.py search_setup            # 3) 색인 4개 (nori 가 있으면 nori)
.venv/bin/python manage.py search_sync --full      # 4) 전체 넣기
.venv/bin/python manage.py collectstatic --noinput # 운영(DJANGO_DEBUG=0)에서 관리 화면 정적 파일
.venv/bin/gunicorn config.wsgi:application -b 0.0.0.0:8000 -w 2
```

운영자 계정: `OPS_ADMIN_USER`·`OPS_ADMIN_PASSWORD` 를 주고 `migrate` 하면 한 번 만듭니다(있으면 그대로 — 비밀번호를 덮어쓰지 않음).
또는 `python manage.py createsuperuser`. `DJANGO_DEBUG=0`(기본)이면 세션·CSRF 쿠키가 Secure 라 **HTTPS 로만 로그인**됩니다 —
로컬 http 에서 콘솔을 보려면 `DJANGO_DEBUG=1`.

색인을 늘 맞춰 두려면 `python manage.py search_sync --loop --interval 5` 를 따로 띄웁니다(바뀐 것만 넣음, SIGTERM 으로 멈춤).
web 은 쓰기 뒤에 `POST /ops/api/index/sync {"subject": …}` 를 부릅니다 — 둘 다 써도 됩니다.

## 환경변수

| 이름 | 기본 | 뜻 |
|---|---|---|
| `DATABASE_URL` | (필수) | `postgres://사용자:비밀번호@호스트:포트/DB`. `?sslmode=verify-full&sslrootcert=…` 같은 libpq 값은 그대로 넘어갑니다 |
| `DATABASE_SCHEMA` | `public` | 앱 표가 있는 스키마 — **web 과 같은 값** |
| `OPS_DB_SCHEMA` | `<DATABASE_SCHEMA>_ops` | Django 자기 표(auth·admin·세션·`ops_sync_run`)의 스키마. 아래 '스키마를 나눈 까닭' |
| `ELASTICSEARCH_URL` | 없음 | 없으면 검색 API 가 503 `not_configured` (web 은 내장 검색으로 대신) |
| `SEARCH_INDEX_PREFIX` | `ci` | 색인 이름 `<접두사>-cases`·`-claims`·`-docs`·`-hospitals` |
| `OPS_SERVICE_TOKEN` | 없음 | 검색 API 의 Bearer 토큰 (= web 의 `SEARCH_API_TOKEN`). 없으면 API 가 503 `not_configured` |
| `DJANGO_SECRET_KEY` | (필수, DEBUG 면 실행마다 새로) | |
| `DJANGO_ALLOWED_HOSTS` | `localhost,127.0.0.1` | 쉼표로. 로드 밸런서 헬스 체크가 쓰는 Host 도 넣어야 합니다 |
| `DJANGO_CSRF_TRUSTED_ORIGINS` | 없음 | 콘솔을 CloudFront 도메인으로 열면 `https://…` |
| `DJANGO_DEBUG` | `0` | |
| `OPS_ADMIN_USER`·`OPS_ADMIN_PASSWORD` | 없음 | 있으면 `migrate` 때 운영자 계정을 한 번 만듭니다 |
| `DEMO_TODAY` | 오늘 | 통계의 기한 임박·'올해/작년' 질의의 기준일 (web 과 같은 값) |
| `LOG_LEVEL` | `INFO` | |

**스키마를 나눈 까닭.** web 의 PostgreSQL 드라이버는 앱 스키마의 **모든 표를 앱 표로 봅니다** — `db:reset` 이 스키마의 표를 모두 지우고,
판 표(`schema_version`) 없이 다른 표가 있는 스키마는 시작을 거부합니다. 그래서 Django 표는 `search_path = <ops 스키마>, <앱 스키마>` 로
다른 스키마에 둡니다. `migrate` 는 ops 스키마가 없으면 만들고(`CREATE SCHEMA`), 표가 앱 스키마로 새지 않았는지 `current_schema()` 로 확인합니다.
DB 계정은 **앱 스키마 SELECT + ops 스키마의 주인**이면 됩니다(앱 표에 쓸 수 없음 — 이 조합으로 migrate·색인·검색이 되는 것을 확인했습니다).

## 검색

### 색인

| 색인 | 문서 하나 | 주요 필드 |
|---|---|---|
| `…-cases` | 찾은 진료 건 (`ci_cases`) | userId, hospitalName·hospitalLabel·nameEdited, date·endDate, kind, dept, kcd, diagnosis, paid(낸 돈), stage, route, skipReason, claimedElsewhere, anomalyKind·inTotal·suspect, claimId |
| `…-claims` | 청구서 (`ci_claims` + `ci_claim_meta`) | userId, state, receiptNo, sentAt·createdAt, estAmount·estLow·estHigh(청구서에 저장된 값), hospitalNames·hospitalLabels, caseIds, visitDates, draftedBy·revisedBy·preparedBy(+Name), reviewState |
| `…-docs` | 서류 (`ci_docs`, 이미지는 넣지 않음) | userId, docType·docLabel, status, hospitalName·nameEdited, periodStart·periodEnd, diagnosis, kcd, dept, items(항목·약 이름), receiptNo |
| `…-hospitals` | 가상 병원·약국 (`hosp_hospitals`, 사람 구분 없음) | name, type, dept, linkStatus, hasApp, online |

**저장된 값만** 넣습니다. 앱이 볼 때마다 계산하는 값 — 예상 보험금(건별 어림·확정), '받지 못할 수도 있어요'(mayNotPay), 남은 날수·기한 임박,
다음 할 일, 청구공백 점수 — 은 색인하지 않습니다. 저장된 값으로 앱의 작은 판단을 따라 한 곳(원본 위치):
- `nameEdited` — 등록 기관이 정해지지 않은 건에 붙은 서류의 병원 이름 칸을 사람이 고쳤다(`claims/view.ts nameEditedOf`). 제목·요약에
  `○○ (직접 고친 이름 — 확인 전)` (화면 `shownName` 과 같은 모양)
- 색인에서 빼는 건: 다시 살아나지 않는 건너뜀(`claims/board.ts DEAD` — 이미 청구함·기한 지남·계약 없음·5세대). 단 '이미 다른 곳에서 청구했어요'는
  본인이 되돌릴 수 있어 남기고 `claimedElsewhere` 로 표시합니다. 지운·거절된 서류(`status 'rejected'`)도 뺍니다
- 건의 병명: 그 건에 붙은 확인된 서류(status ok)의 병명 칸 — 건 화면이 보여 주는 값
- `suspect` = 같은 진료로 보이는 짝 가운데 합계에서 뺀 쪽(`ci_anomalies.inTotal = 0`)

`tests/test_labels.py` 가 옮긴 말·목록이 앱 원본과 같은지 봅니다.

### 한국어 분석 (nori)

`search_setup` 이 `_cat/plugins` 로 모든 노드에 `analysis-nori` 가 있는지 보고 색인을 만듭니다(색인의 `_meta.analyzer`, `/ops/healthz` 의 `search.analyzer`).

| | 본문 필드 | 부분 일치 `.ngram` | 자동완성 `.ac` | 한 글자 `.kw` |
|---|---|---|---|---|
| nori 있음 | nori_tokenizer(decompound mixed) + lowercase | 2~3-gram | edge n-gram 1~20 | keyword(소문자) 와일드카드 |
| nori 없음 | standard + lowercase | 같음 | 같음 | 같음 |

**nori 경로는 살아 있는 클러스터로 확인하지 못했습니다** — 이 작업 환경의 Elasticsearch 에는 플러그인이 없고 내려받을 수 없었습니다.
nori 설정의 모양은 단위 시험(`tests/test_analysis.py`)으로, 실제 검색 시험은 모두 대체 분석기(standard + 2~3-gram)로 했습니다.
부분 일치('정형외과' → '수성튼튼정형외과의원')는 두 경우 모두 `.ngram` 이 맡으므로 nori 가 없어도 됩니다.
nori 를 켠 클러스터(`deploy/elasticsearch.Dockerfile`)로 바꾸면 `search_setup --recreate` 뒤 `search_sync --full`.

### 질의

- 사람별 색인(cases·claims·docs)은 언제나 `bool.filter: term userId = subject` 로 거릅니다. 사용자의 글은 `query_string` 같은 연산자 문법에
  넣지 않고 match·이스케이프한 wildcard·term 으로만 씁니다 — `userId:u_kim`·`*`·`OR` 를 넣어도 다른 사람의 것이 나오지 않습니다(시험 20가지).
- 날짜: `2026년 4월 16일`·`2026-04-16`·`2026.4.16`·`2026년 4월`·`4월 16일`·`4/16`·`4월`·`2026년`·`올해`·`작년`·`재작년` → 문서의 날짜 열쇠
  (y·m·ym·md·ymd — 건은 진료일·퇴원일, 서류는 진료 기간, 청구서는 담긴 진료일·보낸 날)에 맞아야 합니다. 날짜 질의면 병원 목록은 나오지 않습니다.
- 낱말: 띄어 쓴 낱말마다 어느 필드에든 맞아야 합니다(AND). 낱말 끝 조사('에서'·'으로'·'을' …)를 뗀 꼴도 함께 봅니다. 접수번호·질병분류기호는 정확히 맞으면 크게 올립니다.
- 같은 점수면 지금 청구할 수 있는 건(저장된 단계 found·reading·review·ready)이 위, 그다음 날짜가 최근인 것.

### API

```
GET /ops/api/search?q=정형외과&subject=u_kim&types=cases,claims,docs,hospitals&limit=20
→ 200 {"engine":"elasticsearch","took":25,"total":4,"counts":{"cases":2,"claims":0,"docs":1,"hospitals":1},
       "hits":[{"type":"cases","id":"gc_00011","title":"수성튼튼정형외과의원",
                "snippet":"수성튼튼<em>정형외과</em>의원 · 2024년 1월 12일 · 외래 · <em>정형외과</em> · 상세불명의 무릎관절증 (M17.9) · 낸 돈 97,200원 · 찾음",
                "date":"2024-01-12","score":69.72,"fields":{…}} …]}
```
- `limit` 은 **종류마다**(기본 20, 최대 50). `counts` 는 종류별 전체 수, `total` 은 그 합.
- `snippet` 은 HTML 이스케이프한 글에 `<em>…</em>` 만 들어 있습니다 — 그대로 innerHTML 에 넣어도 되는 모양이지만, 화면에서는 `<em>` 만 살리는 편이 안전합니다.
- `subject` 는 cases·claims·docs 를 찾을 때 반드시 있어야 합니다(없으면 400). `types=hospitals` 만이면 없어도 됩니다.

```
GET /ops/api/suggest?q=수성&subject=u_kim
→ 200 {"engine":"elasticsearch","took":2,"suggestions":[
        {"text":"수성튼튼정형외과의원","kind":"hospital","source":"cases","nameEdited":false,"label":"수성튼튼정형외과의원"},
        {"text":"수성맑은빛안과의원","kind":"hospital","source":"hospitals","nameEdited":false,"label":"수성맑은빛안과의원"}]}
POST /ops/api/index/sync {"subject":"u_kim"}   → 200 {"indexed":0,"deleted":0,"took":54}
POST /ops/api/index/sync {"full":true}         → 200 {"indexed":217,"deleted":0,"took":899}
GET  /ops/api/stats/overview                   → 200 {"mock":true,"today":"2026-11-27","unclaimed":{…},"urgent":{…},"stages":{…},…}
```

오류는 모두 `{"error":{"code","message"}}`:

| 상태 | code | 언제 |
|---|---|---|
| 400 | `bad_request` | q 없음·100자 넘음, subject 없음(사람별 종류)·모양 이상, 모르는 types, JSON 아님 |
| 401 | `unauthorized` | 토큰 없음·틀림 (`WWW-Authenticate: Bearer`) |
| 405 | `method_not_allowed` | |
| 503 | `not_configured` | 서버에 `OPS_SERVICE_TOKEN` 또는 `ELASTICSEARCH_URL` 이 없음 |
| 503 | `search_unavailable` | Elasticsearch 에 닿지 않음 (message 에 주소) |
| 503 | `index_missing` | 색인이 없음 — `search_setup` · `search_sync --full` |
| 503 | `search_error` | Elasticsearch 가 오류를 돌려줌 |

색인 맞추기는 앱 표에 '바뀐 때' 열이 없어 **내용 지문**으로 합니다: 범위(한 사람 또는 전체)의 문서를 지금 DB 로 만들고, 색인에 있는 같은 범위의
지문과 견주어 다른 것만 넣고 DB 에 없는 것은 지웁니다. 이 환경(로컬, 다섯 인물 217문서)에서 한 사람 맞추기 20~40ms(바뀐 것 없음)·35~120ms(한 건 바뀜),
전체 다시 넣기 약 0.9초. 넣은 뒤 바로 refresh 하므로 응답이 오면 검색에 보입니다.

## 운영 콘솔

사용자·계약·가족 연결, 찾은 진료 건, 서류(판독 결과·판정 — 이미지는 내보내지 않음), 청구서, 이상 신호, '다른 곳에서 청구' 표시, 알림, 감사 기록,
우체국보험(가상) 접수, 실손24(가상) 전송 기록·봉투, 가상 병원·약국, 색인 맞추기 기록. 목록 거르기·검색이 있고 **추가·수정·삭제는 없습니다**
(모델의 save/delete 도 막고, 운영 DB 계정은 앱 표에 SELECT 권한만). Django 인증 사용자·그룹 화면도 콘솔에 올리지 않습니다 —
콘솔에서 운영자 계정을 만들거나 바꾸거나 지울 수 없고, 운영자 계정은 명령줄로만 관리합니다(`OPS_ADMIN_USER`·`OPS_ADMIN_PASSWORD` 로 `migrate` 때 한 번,
그 밖은 `manage.py createsuperuser`·`changepassword`). 예외는 Django 기본 '내 비밀번호 바꾸기'(`/ops/admin/password_change/`, 로그인한 자기 계정만)뿐입니다. 통계 한 장(`/ops/admin/stats/`): 미청구 건수·낸 돈 합계(예상 보험금은 저장되지 않아 없음),
기한 임박(90일 — 모의 규칙), 단계별·경로별 건수, 청구서 상태, 서류 판정 분포, 이상 신호 수, 다른 곳에서 청구 수, 마지막 색인 맞추기.

## 시험

```bash
cd ops
DATABASE_URL=postgres://postgres@127.0.0.1:5432/claimieum ELASTICSEARCH_URL=http://127.0.0.1:9200 .venv/bin/python -m pytest -q
```

- 앱 스키마는 늘 새 임시 스키마 `opst_<pid>`(+`opst_<pid>_ops`), 색인 접두사 `opstest`(`OPS_TEST_INDEX_PREFIX`) — 끝나면 지웁니다.
  `DATABASE_SCHEMA` 가 가리키는 스키마는 건드리지 않습니다.
- 준비: `tests/fixtures/scenario.mts` 가 node 로 **앱의 도메인 함수**를 불러 자료를 만듭니다 — 다섯 인물 찾기, 김영자의 실손24 청구 보내기(접수번호·받은 서류 검토),
  통원확인서 올리기(병명), 식별 칸을 지운 영수증을 올려 병원 이름을 고치기(고친 이름 — 확인 전, 같은 진료 의심), 이순돌의 딸이 청구서 준비, 정만복의 '다른 곳에서 청구'.
  판독(Tesseract)만 앱 시험과 같은 대역(`ocr-standin*.m?s` — 병원이 그린 서류의 정답을 그대로 읽은 결과)을 씁니다.
- 보는 것: 모델 ↔ 실제 열(이름·타입·NULL), 읽기 전용 콘솔, 검색 품질(정형외과·달구벌·병명·4월·날짜 꼴·접수번호·한 글자·조사), 색인 필드 = 앱 화면 값
  (nameEdited·suspect·anomalyKind·claimedElsewhere), 사용자 구분(연산자·와일드카드·남의 번호 20가지), 증분·지움(서류 지우기·표시 되돌리기·동의 거두기),
  토큰·오류 모양, Elasticsearch 가 없을 때 503, 통계 = 화면 수치(기한 임박·미청구 건수), nori 설정(단위).
