from django.apps import AppConfig


class AppdataConfig(AppConfig):
    name = "appdata"
    verbose_name = "청구이음 자료 (읽기 전용)"
    default_auto_field = "django.db.models.BigAutoField"

    def ready(self) -> None:
        from django.db.models.signals import post_migrate

        from .operator import ensure_operator

        post_migrate.connect(ensure_operator, sender=self)
