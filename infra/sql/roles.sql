-- 청구이음 운영 DB 계정 (처음 한 번 — infra/README.md '처음 한 번 하는 일' 3단계)
--
-- 마스터 계정(claim_admin — db:init 의 DDL 전용)으로 `npm run db:init` 을 먼저 돌린 뒤, 같은 계정으로:
--   psql "$ADMIN_URL" -v app_password="$APP_PW" -v ops_password="$OPS_PW" -v schema=public -f infra/sql/roles.sql
-- APP_PW·OPS_PW 는 Secrets Manager 의 claim-ieum/db/claim_app · claim-ieum/db/claim_ops 의 password 값(CDK 가 만든다).
-- 여러 번 돌려도 된다(있으면 비밀번호만 맞춘다). db:init 으로 표가 늘면 다시 돌린다(기본 권한도 걸어 둔다).
--
--   claim_app  web(Next.js) — 앱 표 읽기·쓰기만(DML). DDL 없음 (명세 B03)
--   claim_ops  ops(Django)  — 앱 표는 읽기만, Django 자기 표(auth·admin·세션·ops_*)를 만들 권한
\set ON_ERROR_STOP on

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

-- ops: 앱 표 읽기 + 자기 표 만들기 (자기가 만든 표의 주인이 된다 — 앱 표는 바꿀 수 없다)
GRANT SELECT ON ALL TABLES IN SCHEMA :"schema" TO claim_ops;
ALTER DEFAULT PRIVILEGES IN SCHEMA :"schema" GRANT SELECT ON TABLES TO claim_ops;
GRANT CREATE ON SCHEMA :"schema" TO claim_ops;
