-- 청구이음 운영 DB 계정 (처음 한 번 — infra/README.md '처음 한 번 하는 일' 2단계)
--
-- 마스터 계정(claim_admin — db:init 의 DDL 전용)으로 `npm run db:init` 을 먼저 돌린 뒤, 같은 계정으로:
--   psql "$ADMIN_URL" -v app_password="$APP_PW" -v ops_password="$OPS_PW" -v schema=public -f infra/sql/roles.sql
-- 그다음 ops 에서 claim_ops 로 `python manage.py migrate` (3단계). ops 가 OPS_DB_SCHEMA 를 따로 주면 -v ops_schema=<같은 값> 도 준다
-- (기본 '<schema>_ops' — ops/config/env.py 의 기본값과 같다).
-- APP_PW·OPS_PW 는 Secrets Manager 의 claim-ieum/db/claim_app · claim-ieum/db/claim_ops 의 password 값(CDK 가 만든다).
-- 여러 번 돌려도 된다(있으면 비밀번호만 맞춘다). db:init 으로 표가 늘면 다시 돌린다(기본 권한도 걸어 둔다).
--
--   claim_app  web(Next.js) — 앱 표 읽기·쓰기만(DML). DDL 없음 (명세 B03)
--   claim_ops  ops(Django)  — 앱 표는 읽기만. Django 자기 표(auth·admin·세션·ops_*)는 따로 둔 '<schema>_ops' 스키마에만 만든다
--              (앱 스키마에는 CREATE 가 없다 — web 의 PostgreSQL 드라이버는 앱 스키마의 표를 모두 앱 표로 보고 db:reset 이 지운다)
-- 마스터는 슈퍼유저가 아니다(RDS). PostgreSQL 16 에서 CREATE SCHEMA … AUTHORIZATION claim_ops 는 마스터가 claim_ops 로
-- SET ROLE 할 수 있어야 해서 실패한다 — 그래서 스키마는 마스터가 만들고 claim_ops 에 USAGE·CREATE 를 준다(표의 주인은 claim_ops).
\set ON_ERROR_STOP on
\if :{?ops_schema}
\else
\set ops_schema :schema _ops
\endif

SELECT format('CREATE ROLE claim_app LOGIN PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'claim_app') \gexec
SELECT format('CREATE ROLE claim_ops LOGIN PASSWORD %L', :'ops_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'claim_ops') \gexec
ALTER ROLE claim_app PASSWORD :'app_password';
ALTER ROLE claim_ops PASSWORD :'ops_password';

SELECT format('GRANT CONNECT ON DATABASE %I TO claim_app, claim_ops', current_database()) \gexec
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA :"schema" TO claim_app, claim_ops;

-- web: DML 만
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA :"schema" TO claim_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA :"schema" TO claim_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA :"schema" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO claim_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA :"schema" GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO claim_app;

-- ops: 앱 표 읽기만 (앱 스키마에 표를 만들 수 없다 — 옛 roles.sql 이 준 CREATE 도 거둔다)
GRANT SELECT ON ALL TABLES IN SCHEMA :"schema" TO claim_ops;
ALTER DEFAULT PRIVILEGES IN SCHEMA :"schema" GRANT SELECT ON TABLES TO claim_ops;
REVOKE CREATE ON SCHEMA :"schema" FROM claim_ops;

-- ops: Django 자기 표 스키마 — migrate 는 이 스키마가 있으면 만들지 않고 그 안에 표를 만든다(표의 주인 = claim_ops).
-- claim_app 은 이 스키마를 쓰지 못한다
CREATE SCHEMA IF NOT EXISTS :"ops_schema";
REVOKE ALL ON SCHEMA :"ops_schema" FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA :"ops_schema" TO claim_ops;
