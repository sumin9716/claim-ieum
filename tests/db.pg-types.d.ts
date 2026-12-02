// node-postgres 의 형 선언(@types/pg)을 들이지 않는다 — 시험이 임시 스키마를 지울 때만 쓴다(앱은 작업 스레드 pg-worker.cjs 에서만 쓴다)
declare module "pg";
