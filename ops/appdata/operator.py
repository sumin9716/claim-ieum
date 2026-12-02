"""OPS_ADMIN_USER·OPS_ADMIN_PASSWORD 가 있으면 migrate 뒤 운영자 계정을 한 번 만든다 (있으면 그대로 둔다 — 비밀번호를 덮어쓰지 않는다)."""
from __future__ import annotations

import logging

from django.conf import settings

log = logging.getLogger("ops.operator")


def ensure_operator(sender=None, **kwargs) -> None:
    user, password = settings.OPS_ADMIN_USER, settings.OPS_ADMIN_PASSWORD
    if not user or not password:
        return
    from django.contrib.auth import get_user_model

    User = get_user_model()
    db = kwargs.get("using") or "default"
    if User.objects.using(db).filter(username=user).exists():
        return
    User.objects.db_manager(db).create_superuser(username=user, email="", password=password)
    log.info("운영자 계정을 만들었어요: %s", user)
