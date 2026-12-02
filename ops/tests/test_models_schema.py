"""모델 ↔ 앱 스키마: `npm run db:init`(앱의 드라이버)이 만든 실제 열과 managed=False 모델의 필드를 견준다."""
import pytest
from django.apps import apps
from django.conf import settings
from django.db import connection, models

from appdata.models import AppTable, ReadOnlyError

#: PostgreSQL 열 타입 → 허용하는 모델 필드
TYPES = {
    "text": (models.TextField,),
    "bigint": (models.BigIntegerField,),
    "double precision": (models.FloatField,),
    "bytea": (models.BinaryField,),
}
#: 앱 표가 아닌 것 (드라이버의 판 표·시드 사본)
NOT_APP = ("schema_version",)


def app_columns() -> dict[str, dict[str, tuple[str, bool]]]:
    with connection.cursor() as cur:
        cur.execute(
            "SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = %s",
            [settings.APP_SCHEMA],
        )
        out: dict[str, dict[str, tuple[str, bool]]] = {}
        for t, c, dt, nul in cur.fetchall():
            if t in NOT_APP or t.startswith("seed__"):
                continue
            out.setdefault(t, {})[c] = (dt, nul == "YES")
    return out


def app_models():
    return [m for m in apps.get_app_config("appdata").get_models() if issubclass(m, AppTable)]


@pytest.mark.django_db
def test_every_app_table_has_a_model_and_columns_match():
    cols = app_columns()
    assert len(cols) >= 25, cols.keys()
    by_table = {m._meta.db_table: m for m in app_models()}
    assert set(by_table) == set(cols), f"모델 없는 표: {set(cols) - set(by_table)} · 표 없는 모델: {set(by_table) - set(cols)}"
    problems = []
    for table, model in by_table.items():
        real = dict(cols[table])
        fields = {f.column: f for f in model._meta.fields}
        # 숨은 rowid(드라이버가 모든 표에 둔다)는 기본 키로 쓸 때만 모델에 둔다
        assert "rowid" in real, f"{table} 에 숨은 rowid 가 없다"
        if "rowid" not in fields:
            real.pop("rowid")
        if set(fields) != set(real):
            problems.append(f"{table}: 모델에만 {set(fields) - set(real)} · 표에만 {set(real) - set(fields)}")
            continue
        for col, f in fields.items():
            dt, nullable = real[col]
            if not isinstance(f, TYPES.get(dt, ())):
                problems.append(f"{table}.{col}: 표 {dt} ↔ 모델 {type(f).__name__}")
            if not f.primary_key and f.null != nullable:
                problems.append(f"{table}.{col}: 표 NULL {nullable} ↔ 모델 null={f.null}")
    assert not problems, "\n".join(problems)


@pytest.mark.django_db
def test_models_are_unmanaged_and_read_only():
    for model in app_models():
        assert model._meta.managed is False, model
    from appdata.models import User

    u = User.objects.get(id="u_kim")
    assert u.name == "김영자"
    with pytest.raises(ReadOnlyError):
        u.save()
    with pytest.raises(ReadOnlyError):
        u.delete()


@pytest.mark.django_db
def test_django_tables_live_in_ops_schema_not_app_schema():
    with connection.cursor() as cur:
        cur.execute(
            "SELECT table_schema FROM information_schema.tables WHERE table_name IN ('auth_user', 'ops_sync_run', 'django_migrations')"
            " AND table_schema IN (%s, %s)", [settings.APP_SCHEMA, settings.OPS_SCHEMA],
        )
        schemas = {r[0] for r in cur.fetchall()}
        cur.execute("SELECT count(*) FROM information_schema.tables WHERE table_schema = %s AND (table_name LIKE 'auth\\_%%' OR table_name LIKE 'django\\_%%' OR table_name LIKE 'ops\\_%%')", [settings.APP_SCHEMA])
        in_app = cur.fetchone()[0]
    assert schemas == {settings.OPS_SCHEMA}
    assert in_app == 0
