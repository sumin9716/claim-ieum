"""ops 자기 표 (ops_*) — Django 가 마이그레이션한다(OPS_DB_SCHEMA 스키마)."""
from django.db import models


class SyncRun(models.Model):
    """색인 맞추기 한 번의 기록 (운영 콘솔에서 본다)."""

    started_at = models.DateTimeField(auto_now_add=True)
    scope = models.TextField(help_text="all 또는 사용자 id")
    full = models.BooleanField(default=False)
    trigger = models.TextField(help_text="api · command · loop")
    indexed = models.IntegerField(default=0)
    deleted = models.IntegerField(default=0)
    took_ms = models.IntegerField(default=0)
    ok = models.BooleanField(default=True)
    error = models.TextField(blank=True, default="")

    class Meta:
        db_table = "ops_sync_run"
        ordering = ["-started_at"]
        verbose_name = "색인 맞추기 기록"
        verbose_name_plural = "색인 맞추기 기록"
