# 청구이음 운영 구성 — AWS CDK (Python)

> **실제 AWS 배포는 하지 않았다.** 이 폴더는 자격 증명 없이 `cdk synth` 로 템플릿을 만들고, 그 템플릿을 `pytest`(aws_cdk.assertions)와 `cfn-lint` 로 검사한 데까지 확인했다.
> 계정에 올려 본 적이 없으므로 아래 '배포로만 확인할 수 있는 것'은 모두 확인되지 않은 가정이다. 비용도 추정이다.

## 무엇을 만드나

```
[브라우저] ─ CloudFront (+ WAF, HSTS) ─┬─ /_next/static/*  길게 캐시
                                        └─ 그 밖            캐시 없음 → EB "web" 인터넷 ALB (출처: CloudFront 접두사 목록만)
EB "web" (Docker, Next.js, t3.medium × 2~4) ─┬─ RDS PostgreSQL 16 (격리 서브넷, 암호화, TLS 강제, PITR 7일)
                                              ├─ S3 서류 버킷 (비공개, SSE-S3, TLS 강제, 버전 관리)
                                              └─ EB "ops" 내부 ALB (출처: web 인스턴스만)
EB "ops" (Docker, Django, t3.small × 1~2) ─┬─ 같은 RDS (claim_ops: 앱 표 읽기 + public_ops 에 자기 표)
                                            └─ EC2 Elasticsearch 단일 노드 (Docker + nori, 9200: web·ops 인스턴스만, 데이터 EBS)
EventBridge Scheduler (1분) → SSM Run Command → web 인스턴스 안 127.0.0.1 → POST /api/internal/tick (+ 지표 → CloudWatch)
```

| 스택 | 리전 | 자원(합성 기준) |
|---|---|---|
| `ClaimIeumEdge` | us-east-1 (CloudFront WAF 는 여기에만) | 6 — WAF 웹 ACL, 정규식 집합, 리전 간 참조 쓰기(Lambda) |
| `ClaimIeum` | `region` 컨텍스트 (기본 ap-northeast-2) | 103 — VPC(2 AZ, NAT 없음), 보안 그룹 6, RDS, S3, 시크릿 11, ES EC2, EB 앱·버전 2·환경 2, CloudFront, 응답 머리 정책, SSM 문서, 스케줄, 로그 지표 3, 경보 10, SNS |

파일: `app.py`(스택 둘), `stacks/config.py`(컨텍스트 기본값·앱과 맞춘 상수), `stacks/edge_stack.py`(WAF), `stacks/main_stack.py`(나머지), `sql/roles.sql`(DB 계정), `placeholder/`(번들이 아직 없을 때만), `tests/`.

## 미리 필요한 것

- Python 3.12+ (여기서는 3.13), Node 22 (CDK CLI 를 `npx` 로)
- 가상환경: `cd infra && python3 -m venv .venv && . .venv/bin/activate && pip install -r requirements-dev.txt` (`.venv` 는 저장소에 넣지 않는다)
- 배포할 때만: AWS 자격 증명, 그리고 **PACK 의 번들** — `deploy/eb/web/`, `deploy/eb/ops/`(각 루트에 `Dockerfile`), `deploy/elasticsearch.Dockerfile`. 번들이 없으면 synth 는 경고와 함께 자리 표시 번들(일부러 빌드가 실패하는 Dockerfile)로 합성한다. `-c requireBundles=true` 면 오류로 멈춘다.

## 검사 (자격 증명 없이)

```bash
cd infra && . .venv/bin/activate
npx aws-cdk@2 synth --quiet          # cdk.out/ClaimIeum.template.json, ClaimIeumEdge.template.json
python -m pytest -q                  # 48개 — 합성·RDS·S3·보안 그룹·EB 환경변수·CloudFront·WAF·tick·경보·cfn-lint
INFRA_PG_URL=postgres://postgres@127.0.0.1:5432/postgres python -m pytest -q tests/test_roles_sql.py   # 4개 — 로컬 PostgreSQL 16(슈퍼유저 연결)에 roles.sql 1→2→3단계. 주소가 없으면 건너뛴다
cfn-lint cdk.out/ClaimIeum.template.json --regions ap-northeast-2
cfn-lint cdk.out/ClaimIeumEdge.template.json --regions us-east-1
```

`cfn-lint` 에서 무시하는 규칙은 `W3005` 하나다(`.cfnlintrc.yaml`): CDK 가 만드는 사용자 지정 자원 공급자(Lambda 역할 → 함수)의 `DependsOn` 이 `GetAtt` 와 겹친다는 경고로, aws-cdk-lib 내부 코드라 고칠 수 없고 동작에 영향이 없다.

시험 몇 개는 앱 원본과 값을 견준다 — 앱의 요청 수 제한 기본값(`src/lib/limits/config.ts` `RATE_DEFAULTS`), 가상 기관 경로(`routes.ts` `CONSOLE_PAGES`), 본문 한도(`JSON_MAX`·`UPLOAD_MAX`), 환경변수 이름이 코드에 실제로 있는지, tick 경로. 앱 값이 바뀌면 이 시험이 먼저 깨진다.

## 배포 순서

```bash
cd infra && . .venv/bin/activate
# 0) 플랫폼 이름 확인 — EB 의 Docker 플랫폼 이름은 판이 바뀌면 사라진다
aws elasticbeanstalk list-available-solution-stacks --query "SolutionStacks[?contains(@, 'Amazon Linux 2023') && contains(@, 'Docker')]"
aws rds describe-db-engine-versions --engine postgres --query "DBEngineVersions[?starts_with(EngineVersion,'16.')].EngineVersion"
# 1) 두 리전 모두 부트스트랩 (WAF 가 us-east-1, 리전 간 참조가 SSM 파라미터를 쓴다)
npx aws-cdk@2 bootstrap aws://<계정>/ap-northeast-2 aws://<계정>/us-east-1
# 2) 배포 (PACK 번들을 먼저 만든다)
npx aws-cdk@2 deploy --all -c requireBundles=true -c ebSolutionStack="<0에서 고른 이름>" -c alarmEmail=<받을 주소>
```

자주 바꾸는 컨텍스트(`cdk.json` 또는 `-c 키=값`): `region`, `account`(적으면 그 계정 전용 — 그때는 AZ 조회에 자격 증명이 필요하다), `webMinInstances`·`webMaxInstances`, `webInstanceType`, `dbInstanceType`, `dbMultiAz`, `dbDeletionProtection`, `demoAllowCidrs`(가상 기관 화면을 열 IP — 주면 `DEMO_CONSOLES=on` + WAF 가 그 IP 에서만 연다), `anthropicSecretArn`(있으면 `ANTHROPIC_API_KEY` 로 이음 — 문자열 하나짜리 시크릿을 미리 만들어 둔다), `waf=false`(Edge 스택 없이), `cloudFrontPrefixListId`(알면 조회 자원을 만들지 않는다).

## 처음 한 번 하는 일

1. **DB 스키마·시드** — 마스터 계정(`claim-ieum/db/admin`, DDL 은 이 계정만)으로 `npm run db:init`. RDS 는 격리 서브넷이라 운영자 PC 에서 web 인스턴스를 거쳐 포트를 넘긴다(인스턴스에 마스터 비밀번호를 두지 않는다):
   ```bash
   aws ssm start-session --target <web 인스턴스 id> --document-name AWS-StartPortForwardingSessionToRemoteHost \
     --parameters host=<RdsEndpoint 출력>,portNumber=5432,localPortNumber=15432
   # 다른 창에서 (RDS 는 TLS 강제 — RDS CA 묶음: https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem)
   DATABASE_URL="postgresql://claim_admin:<admin 비밀번호>@localhost:15432/claimieum?sslmode=require" npm run db:init
   ```
   (포트 포워딩이라 호스트 이름 검증(verify-full)은 맞지 않는다 — 이 한 번만 `sslmode=require`.)
2. **앱·운영 계정** — 같은 연결로 `psql … -v app_password=… -v ops_password=… -v schema=public -f infra/sql/roles.sql`. 비밀번호는 `claim-ieum/db/claim_app`·`claim-ieum/db/claim_ops` 시크릿의 `password`. `claim_app` 은 DML 만, `claim_ops` 는 앱 표 읽기만 하고 Django 자기 표는 이 파일이 만들어 두는 `public_ops` 스키마(`<schema>_ops` — ops 의 `OPS_DB_SCHEMA` 기본값과 같다; ops 에 `OPS_DB_SCHEMA` 를 따로 주면 `-v ops_schema=<같은 값>` 도 준다)에만 만든다. 앱 스키마(`public`)에는 `claim_ops` 의 CREATE 가 없다 — web 드라이버는 앱 스키마의 표를 모두 앱 표로 보고 `db:reset` 이 지운다. 스키마는 마스터가 만들고 `claim_ops` 에 USAGE·CREATE 를 준다(RDS 마스터는 슈퍼유저가 아니라 PostgreSQL 16 에서 `CREATE SCHEMA … AUTHORIZATION claim_ops` 가 'must be able to SET ROLE' 로 거부된다). 여러 번 돌려도 되고, 옛 판 roles.sql 이 주었던 앱 스키마 CREATE 도 거둔다. (로컬 PostgreSQL 16 에서 슈퍼유저가 아닌 마스터로 1→2→3단계를 그대로 돌려 확인했다 — `INFRA_PG_URL=… python -m pytest tests/test_roles_sql.py`: migrate 성공·운영자 계정 생성, 앱 계정 DDL·운영 스키마 접근 거부, 운영 계정 앱 표 쓰기·앱 스키마 표 만들기 거부.) **이 단계 전에는 web·ops 의 헬스 체크가 DB 를 열지 못해 환경이 Degraded 다.**
3. **Django** — 2단계 **뒤에** ops 인스턴스에서 `docker exec <컨테이너> python manage.py migrate`(`claim_ops` 로 붙는다 — 2단계가 만든 `public_ops` 에 auth·admin·세션·`ops_sync_run` 표를 만든다). PACK 의 이미지는 시작할 때 migrate 를 하지만 실패해도 로그만 남기고 뜨므로, 2단계 전에 환경이 먼저 떴다면 이 명령을 한 번 돌리고 `OK` 로 끝나는지 본다. 운영자 계정은 `OPS_ADMIN_USER`·`OPS_ADMIN_PASSWORD`(시크릿 `claim-ieum/ops/OPS_ADMIN_PASSWORD`)로 첫 실행 때 만들어진다.
4. **검색 색인** — ops 인스턴스에서 `python manage.py search_setup && python manage.py search_sync --full`. ES 는 EC2 user data 가 처음 부팅 때 이미지를 빌드해 띄운다(몇 분) — `curl http://<ElasticsearchPrivateUrl>/_cat/plugins` 에 `analysis-nori` 가 보이는지 SSM 세션으로 확인.
5. **운영 콘솔** — 인터넷에 열지 않는다. `aws ssm start-session --target <ops 인스턴스> --document-name AWS-StartPortForwardingSession --parameters portNumber=80,localPortNumber=8080` 뒤 `http://localhost:8080/ops/admin/`.

## 설계 결정과 이유

- **NAT 없음**: 인스턴스(EB·ES)는 공용 서브넷 + 공용 IP 로 밖(이미지·패키지·SSM·Secrets Manager)에 나간다. 들어오는 길은 보안 그룹이 막는다(web ALB ← CloudFront 접두사 목록, ops ALB ← web 인스턴스, ES 9200 ← web·ops 인스턴스, RDS 5432 ← web·ops 인스턴스). RDS 만 격리 서브넷. S3 는 게이트웨이 엔드포인트(무료). NAT 게이트웨이 2개(월 약 $90)를 아낀다.
- **`/ops/*` 는 CloudFront 로 보내지 않는다**: 검색 API(`/ops/api/*`)는 서비스 토큰 하나로 모든 사용자의 색인을 읽을 수 있어 인터넷에 둘 이유가 없다 — web 이 내부 ALB 로 부른다. 운영 콘솔(`/ops/admin/`)은 읽기 전용이어도 모든 사용자의 진료·청구 정보를 보여 주므로, 비밀번호 하나로 인터넷에서 닿게 하지 않고 SSM 포트 포워딩(IAM 인증·CloudTrail 기록)으로만 연다. 그래서 `/ops/static/*` 도 필요 없다.
- **tick (B01)**: EventBridge Scheduler(1분) → `ssm:SendCommand`(대상: 태그 `elasticbeanstalk:environment-name=claim-ieum-web`, 한 번에 한 대씩) → 인스턴스 호스트에서 `INTERNAL_TICK_TOKEN` 을 Secrets Manager 에서 읽어 `POST http://127.0.0.1/api/internal/tick`. Lambda 중계는 VPC 안에서 인터넷 ALB 에 닿으려면 NAT 가 필요하고, 내부 ALB 를 하나 더 두면 월 $16 이 더 든다 — SSM 은 추가 비용·추가 열린 길이 없다. `/api/internal/*` 는 WAF 가 막아 CloudFront 로는 닿지 않는다. 모든 web 인스턴스에서 차례로 부르지만 `settleDueClaims` 는 몇 번 불러도 같은 알림을 두 번 보내지 않고(앱 시험), 앱 안 30초 주기(`SETTLE_TICK_MS`)도 그대로 돈다 — 리스·알림 중복 막기 표가 DB 에 있어 여러 인스턴스에서 돌아도 안전하다는 것이 앱의 계약이다(PostgreSQL 에서의 같은 뜻은 DBPG 담당의 시험). 같은 명령이 `/api/health?detail=1`(토큰)의 판독 대기·검토 실패 수를 CloudWatch 지표로 올린다.
- **비밀값**: 값 하나짜리 Secrets Manager 시크릿 11개를 EB 의 `aws:elasticbeanstalk:application:environmentsecrets` 로 환경변수에 넣는다 — 템플릿·EB 콘솔에 값이 보이지 않는다. `DATABASE_URL` 은 비밀번호를 CloudFormation 동적 참조로 조립한 시크릿이다(`postgresql://claim_app:…@<rds>:5432/claimieum?sslmode=verify-full&sslrootcert=/etc/ssl/certs/rds-global-bundle.pem`). 인스턴스 역할은 자기 시크릿만 읽는다(마스터 계정 시크릿은 못 읽는다).
- **web 인스턴스 수 (B01·B07)**: 최소 2·최대 4, t3.medium(4GB), `NODE_OPTIONS=--max-old-space-size=2048`, `OCR_WORKERS=2`. 배포는 `RollingWithAdditionalBatch`(한 대씩, 추가 묶음) — 배포 중에는 옛·새 인스턴스가 함께 돈다. '한 대로 고정'은 안전장치가 아니다.
- **시간 제한 (B02)**: CloudFront 출처 응답 60초(기본 한도의 최대)·keep-alive 60초, ALB 유휴 120초(keep-alive 보다 길어야 502 가 나지 않는다). 서류 올리기는 202 로 바로 답하므로 60초는 10MB 본문을 받는 시간에 넉넉하다(본문 전송 시간은 출처 응답 시간에 들지 않는다). EB nginx 의 본문 한도(기본 1MB)는 번들의 `.platform` 설정으로 올린다(notes — PACK).
- **CSP 정본 (C03)**: CloudFront 응답 머리 정책은 **HSTS 만** 붙인다(앱은 CloudFront→ALB 가 HTTP 라 HTTPS 를 보지 못해 HSTS 를 안 붙인다). CSP·X-Frame-Options·nosniff·Referrer-Policy·Permissions-Policy 는 앱의 `src/lib/limits/headers.ts` 가 정본이다 — 두 곳에서 CSP 를 주면 브라우저가 둘 다 적용해 더 좁아진다.
- **WAF (B05)**: ① `/api/internal/*` 막기 ② 가상 기관·실험실·시연 경로(앱 `CONSOLE_PAGES` + `/api/{hospital,insurer,lab,demo}`) 막기 — 기본 `DEMO_CONSOLES=off` 와 두 겹, `demoAllowCidrs` 를 주면 그 IP 에서만 ③ 사진 경로가 아닌 곳의 본문 64KB 초과(앱 `JSON_MAX`; 본문 검사 한도를 64KB 로 올림)·머리 8KB 초과 ④ IP 마다 60초 요청 수: 올리기 60·도우미 30·찾기 16 — 앱 기본값(`RATE_DEFAULTS` 30/30·20/10·10/6)에서 60초 안에 앱이 한 사람에게 허용하는 최대(perMin + burst). WAF 는 사람을 모르고 IP 로 세므로 앱보다 좁게 잡으면 한 IP 뒤의 여러 사람(요양 시설 등)이 막힌다 — 그래서 앱의 상한과 같게 두고, 사람 단위 제한은 앱이 한다 ⑤ IP 마다 5분 3000(정적 파일 제외) ⑥ AWS 관리형(공통 — 8KB 본문 규칙은 ③이 대신해 셈만, 사진 경로는 본문 검사에서 뺌 / 알려진 나쁜 입력 / IP 평판). 사진 10MB 한도는 WAF 가 볼 수 없어(검사 한도 64KB) 앱(proxy·handler·route)이 지킨다.
- **로그·경보 (B06)**: EB 가 컨테이너 표준 출력을 CloudWatch 로그(`/aws/elasticbeanstalk/claim-ieum-web/var/log/eb-docker/containers/eb-current-app/stdouterr.log`, 30일)로 보낸다. 앱의 JSON 한 줄 로그(`{"ev":"req","route","status","ms"}` — 사람 번호는 `LOG_SALT` HMAC, 경로 번호는 `[id]`)에서 지표 필터 3개: 5xx, 요청 시간(p95 경보), 도우미 5xx. tick 이 올리는 `OcrWaiting`(판독 대기 — 공유 4코어 실측 약 25장/분이라 대기 4장 ≈ 10초, 5분 이어지면 경보 → docs/STACK.md B02 의 '판독 분리' 판단), `ReviewFailed`. EB 환경 건강(Degraded 이상 5분), RDS 남은 저장소·CPU, ES 상태 검사. 경보는 SNS 주제로(`alarmEmail`). `LOG_SALT` 를 모든 인스턴스가 같은 시크릿으로 받아 인스턴스가 달라도 같은 사람은 같은 해시가 된다.
- **백업 (B08)**: RDS 자동 백업 7일(PITR), 지울 때 스냅샷, 삭제 보호 켬. 서류 버킷 버전 관리 + 이전 판 30일 뒤 만료(지운 서류의 이미지가 30일 안에 완전히 사라진다 — B04), 버킷은 스택을 지워도 남는다. ES 색인은 DB 에서 다시 만들 수 있어(`search_sync --full`) 백업하지 않는다.

### 복원 연습 (문서 절차 — 해 보지 않았다)
1. RDS 콘솔/CLI `restore-db-instance-to-point-in-time` 으로 새 인스턴스(`<이름>-restore`)를 같은 서브넷 그룹·보안 그룹에 만든다.
2. 포트 포워딩으로 붙어 `SELECT count(*)` 로 주요 표(ci_users·ci_claims·ci_docs)의 수를 원본과 견준다.
3. 실제 전환이면 `claim-ieum/web/DATABASE_URL`·`…/ops/DATABASE_URL` 시크릿의 호스트를 바꾸고 두 EB 환경을 다시 시작(`restart-app-server`) → `search_sync --full`.
4. 서류 이미지: 지운 지 30일 안이면 S3 이전 판(`list-object-versions`)에서 되살린다.

## 되돌리기

```bash
# RDS 삭제 보호를 먼저 끈다 (기본 켜짐). 서류 버킷은 남는다(RETAIN) — 비우고 직접 지운다.
npx aws-cdk@2 deploy ClaimIeum -c dbDeletionProtection=false
npx aws-cdk@2 destroy --all
```
RDS 는 지울 때 마지막 스냅샷을 남긴다(요금이 계속 든다 — 필요 없으면 지운다). EB 가 만든 로그 그룹은 `DeleteOnTerminate=false` 라 남는다.

## 대략의 월 비용 (추정 — ap-northeast-2, 온디맨드, 시연 규모, 트래픽 적음)

배포해서 청구서로 확인한 값이 아니다. 단가는 이 문서를 쓴 때 알고 있던 서울 리전 공시 가격의 근삿값이고, 바뀌었을 수 있다 — 배포 전에 AWS Pricing Calculator 로 다시 잰다.

| 항목 | 근거 | 월 (USD) |
|---|---|---|
| web EC2 t3.medium × 2 | 약 $0.052/시간 × 730 | ~76 |
| ops EC2 t3.small × 1 | 약 $0.026/시간 | ~19 |
| ES EC2 t3.small × 1 + EBS gp3 16+20GB | $19 + 약 $0.091/GB | ~22 |
| EB 인스턴스 루트 EBS gp3 30GB × 3 | 약 $0.091/GB | ~8 |
| ALB × 2 (인터넷 1, 내부 1) | 약 $0.0225/시간 + LCU 조금 | ~36 |
| RDS db.t4g.micro + gp3 20GB + 백업 | 약 $0.025/시간 + 약 $0.13/GB | ~22 |
| 공용 IPv4 (인스턴스 4 + 인터넷 ALB 2) | $0.005/시간/개 | ~22 |
| WAF | 웹 ACL $5 + 규칙 약 10개 × $1 + 요청 $0.60/백만 (+64KB 본문 검사 몫) | ~16 |
| CloudFront | 적은 트래픽 (전송·요청 종량) | ~1–5 |
| Secrets Manager 11개 | $0.40/개 | ~4.4 |
| CloudWatch (경보 10, 사용자 지표 ~10, 로그 수 GB) | | ~6–10 |
| EventBridge Scheduler·SSM Run Command·EB | 무료 한도/무료 | 0 |
| **합계** | | **약 $230–245** |

줄이는 법: web 최소 1대(-$38, 대신 배포 중 용량이 준다), ops·ES 를 t3.small 하나에 함께(관리가 어려워짐), 예약 인스턴스·Savings Plans, WAF 끄기(`waf=false`, 권하지 않음).

## 알려진 한계와 운영 전 보강

| 항목 | 지금 | 운영 전에 |
|---|---|---|
| HTTPS 인증서·도메인 | CloudFront 기본 도메인(`*.cloudfront.net`, 최소 TLS 를 고를 수 없음), CloudFront→ALB 는 HTTP(AWS 안) | ACM 인증서(us-east-1)·Route 53 도메인, 최소 TLSv1.2_2021, ALB 에 인증서를 달아 출처도 HTTPS |
| ALB 직접 접근 | 보안 그룹이 CloudFront 대역만 받지만, **다른 고객의 CloudFront 배포도 같은 대역**이다 | CloudFront 가 비밀 머리를 붙이고 nginx(.platform)나 ALB 규칙이 확인, 또는 CloudFront VPC 출처(내부 ALB) |
| WAF | 관리형 규칙의 헛걸림을 실제 트래픽으로 보지 못함, WAF 로그 없음 | 먼저 셈(count)으로 며칠 돌려 보고 막기로, WAF 로그(개인정보 가리기) |
| 다중 AZ | RDS 단일 AZ, ES 단일 노드 | `dbMultiAz=true`, ES 3노드 또는 OpenSearch Service |
| Elasticsearch 보안 | `xpack.security.enabled=false` — 보안 그룹만으로 막음 | 보안 켜기(TLS·계정), 또는 관리형 OpenSearch(IAM·암호화) |
| ES 인스턴스 교체 | AMI 는 배포 때 최신 AL2023 을 고른다 → 새 AMI 가 나오면 다음 배포에서 인스턴스가 바뀌고 색인이 비워진다(DB 에서 다시 만들면 된다) | AMI 고정, 데이터 볼륨 분리·스냅샷 |
| 백업 | RDS 7일, S3 버전 관리 | 보존 기간·교차 리전 복사·AWS Backup, 복원 연습을 실제로 |
| 로그 | 앱 로그 30일, CloudFront·ALB·S3 접근 로그 없음, VPC 흐름 로그 없음 | 접근 로그(개인정보 검토 뒤), 흐름 로그 |
| 비밀값 교체 | 자동 교체 없음 | RDS 계정 교체(교체 Lambda + `DATABASE_URL` 다시 조립), 토큰 교체 절차 |
| DB 마이그레이션 | 스키마 판이 다르면 앱이 시작을 거부(DBPG 의 규칙) — 마이그레이션 도구 없음 | 마이그레이션 도구·배포 전 단계 |
| 판독 용량 | 인스턴스당 약 25장/분(공유 4코어 실측) | 판독 대기 경보가 이어지면 판독 작업자를 별도 EB 작업자 환경 또는 SQS 로 |
| 메일 알림 | 경보 SNS 만 — 구독 확인 메일을 눌러야 받는다 | 운영 채널(Slack 등) |

## 배포로만 확인할 수 있는 것 (확인하지 못함)

- EB `aws:elasticbeanstalk:application:environmentsecrets` 이름공간(2025년에 생긴 기능 — 플랫폼 판이 오래되면 없다), `ManagedSecurityGroup` 에 우리 보안 그룹을 주었을 때 EB 가 0.0.0.0/0 규칙을 더하지 않는지, `EndpointURL` 이 ALB 주소인지, `ebSolutionStack` 기본값의 판 이름, PostgreSQL `16.13` 이 그 리전에 있는지.
- EB Docker 로그 그룹 이름(`…/eb-current-app/stdouterr.log`)과 그 줄이 앱 JSON 그대로인지 → 지표 필터가 실제로 걸리는지. 로그 지표의 p95 경보.
- SSM 이 인스턴스에서 도는지(에이전트·역할), 스케줄러의 `aws-sdk:ssm:sendCommand` 입력, 호스트 nginx(80) → 컨테이너 경로. (tick 셸 자체는 가짜 `aws`·로컬 앱 서버로 돌려 보았다 — 보고 참고.)
- CloudFront 접두사 목록 조회 자원, 리전 간 참조(us-east-1 → ap-northeast-2), WAF 규칙의 실제 동작·헛걸림.
- ES user data(이미지 빌드·nori 설치·EBS 장치 이름 `/dev/sdf`)와 nori 분석기.
- 비용.
