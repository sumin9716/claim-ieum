"""
migrate 앞에 Django 자기 표의 스키마(OPS_DB_SCHEMA, 기본 '<앱 스키마>_ops')를 만든다.
search_path 의 첫 스키마가 없으면 PostgreSQL 은 표를 다음 스키마(= 앱 스키마)에 만들어 버리므로, 만든 뒤 current_schema() 를 확인하고 다르면 멈춘다.
앱 표는 만들지 않는다 — 앱 표는 web 의 `npm run db:init` 이 만든다(먼저 해야 한다).
"""
from django.conf import settings
from django.core.management.base import CommandError
from django.core.management.commands.migrate import Command as MigrateCommand
from django.db import connections


class Command(MigrateCommand):
    def handle(self, *args, **options):
        conn = connections[options.get("database") or "default"]
        with conn.cursor() as cur:
            cur.execute("SELECT 1 FROM pg_namespace WHERE nspname = %s", [settings.OPS_SCHEMA])
            if cur.fetchone() is None:
                cur.execute(f'CREATE SCHEMA "{settings.OPS_SCHEMA}"')
            cur.execute("SELECT current_schema()")
            current = cur.fetchone()[0]
            if current != settings.OPS_SCHEMA:
                raise CommandError(f"Django 표를 둘 스키마가 {settings.OPS_SCHEMA!r} 가 아니라 {current!r} 예요 — search_path 를 확인하세요.")
            cur.execute(
                "SELECT 1 FROM information_schema.tables WHERE table_schema = %s AND table_name = 'schema_version'", [settings.APP_SCHEMA]
            )
            if cur.fetchone() is None:
                self.stderr.write(
                    f"경고: 앱 스키마 {settings.APP_SCHEMA!r} 에 앱 표가 없어요 — web 의 `npm run db:init` 을 먼저 하세요(ops 는 앱 표를 읽기만 해요)."
                )
        return super().handle(*args, **options)
