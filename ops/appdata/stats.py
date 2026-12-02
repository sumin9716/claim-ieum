"""
운영 통계 한 장 (운영 콘솔 /ops/admin/stats/ 와 /ops/api/stats/overview 가 같은 값을 쓴다). 앱이 저장한 값만 센다.

기준
  미청구      저장된 단계가 청구 대상(찾음·서류 읽는 중·확인 필요·준비됨)인 건. 금액은 '낸 돈' 합계 — 예상 보험금은 앱이 볼 때마다 계산하고
              저장하지 않으므로 여기 없다. 같은 진료로 보이는 짝 가운데 의심 쪽(ci_anomalies.inTotal 0)은 한 번만 센다(화면과 같게)
  기한 임박   청구 대상이거나 청구서에 담긴(보내기 전) 건 가운데 남은 날이 0~90일 (진료일, 입원은 퇴원일의 3년 뒤 같은 날 —
              src/lib/rules/deadline.ts 의 모의 규칙을 날짜 계산만 옮김). 의심 쪽은 뺀다. 기준일은 DEMO_TODAY(없으면 오늘)
  화면과 다를 수 있는 점: 서류로 0원이 확정된 건을 앱은 화면에서 '청구 대상 아님'으로 보이지만 저장된 단계는 '확인 필요'일 수 있다 — 여기서는 저장된 단계로 센다
"""
from __future__ import annotations

import calendar
import datetime as dt
from collections import Counter

from django.db.models import Count, Sum

from search.query import today

from . import models as m
from .labels import CLAIMABLE_STAGES, DEAD_SKIP

URGENT_DAYS = 90
LIMITATION_YEARS = 3


def deadline_of(kind: str, date: str, end_date: str | None) -> dt.date:
    src = (end_date or date) if kind == "inpatient" else date
    y, mo, d = (int(x) for x in src[:10].split("-"))
    y += LIMITATION_YEARS
    return dt.date(y, mo, min(d, calendar.monthrange(y, mo)[1]))


def overview() -> dict:
    now = today()
    suspects = set(m.Anomaly.objects.filter(in_total=0).values_list("case_id", flat=True))
    cases = list(m.Case.objects.values("id", "stage", "skip_reason", "route", "kind", "date", "end_date", "paid"))
    claimable = [c for c in cases if c["stage"] in CLAIMABLE_STAGES]
    counted = [c for c in claimable if c["id"] not in suspects]
    urgent = 0
    for c in cases:
        if (c["stage"] in CLAIMABLE_STAGES or c["stage"] == "drafted") and c["id"] not in suspects:
            left = (deadline_of(c["kind"], c["date"], c["end_date"]) - now).days
            if 0 <= left <= URGENT_DAYS:
                urgent += 1
    dead = {c["id"] for c in cases if c["stage"] == "skipped" and c["skip_reason"] in DEAD_SKIP}
    anomalies = [a for a in m.Anomaly.objects.values("case_id", "kind", "in_total") if a["case_id"] not in dead]
    last = None
    from search.models import SyncRun

    r = SyncRun.objects.order_by("-started_at").first()
    if r:
        last = {"at": r.started_at.isoformat(), "scope": r.scope, "full": r.full, "trigger": r.trigger, "indexed": r.indexed,
                "deleted": r.deleted, "tookMs": r.took_ms, "ok": r.ok, "error": r.error or None}
    return {
        "mock": True,
        "today": now.isoformat(),
        "users": {
            "seniors": m.User.objects.filter(role="senior").count(),
            "linked": m.User.objects.filter(role="senior", linked=1).count(),
            "family": m.User.objects.filter(role="family").count(),
            "activeDelegations": m.Delegation.objects.filter(status="active").count(),
        },
        "unclaimed": {
            "cases": len(counted),
            "paidSum": sum(c["paid"] or 0 for c in counted),
            "suspectNotCounted": len(claimable) - len(counted),
        },
        "urgent": {"cases": urgent, "days": URGENT_DAYS},
        "stages": dict(sorted(Counter(c["stage"] for c in cases).items())),
        "routes": dict(sorted(Counter(c["route"] for c in claimable).items())),
        "skipReasons": dict(sorted(Counter(c["skip_reason"] for c in cases if c["stage"] == "skipped" and c["skip_reason"]).items())),
        "claims": dict(sorted(m.Claim.objects.values("state").order_by().annotate(n=Count("id")).values_list("state", "n"))),
        "insurer": {
            "received": m.InsurerClaim.objects.count(),
            "reviewed": m.InsurerClaim.objects.exclude(review=None).count(),
            "staffConfirmed": m.InsurerClaim.objects.exclude(staff=None).count(),
        },
        "docs": {
            "status": dict(sorted(m.Doc.objects.values("status").order_by().annotate(n=Count("id")).values_list("status", "n"))),
            "readState": dict(sorted(m.Doc.objects.values("read_state").order_by().annotate(n=Count("id")).values_list("read_state", "n"))),
            "byType": dict(sorted(m.Doc.objects.exclude(status="rejected").values("doc_type").order_by().annotate(n=Count("id")).values_list("doc_type", "n"))),
        },
        "anomalies": {
            "total": len(anomalies),
            "byKind": dict(sorted(Counter(a["kind"] for a in anomalies).items())),
            "suspect": sum(1 for a in anomalies if not a["in_total"]),
        },
        "elsewhere": {
            "cases": sum(1 for c in cases if c["stage"] == "skipped" and c["skip_reason"] == "claimed_elsewhere"),
            "keptAfterRevoke": m.Elsewhere.objects.count(),
        },
        "silson24": {
            "transmissions": dict(sorted(m.S24Transmission.objects.values("status").order_by().annotate(n=Count("id")).values_list("status", "n"))),
            "inquiries": m.S24Inquiry.objects.count(),
            "docsPassed": m.S24TransmissionDoc.objects.count(),
            "bytesPassed": m.S24TransmissionDoc.objects.aggregate(s=Sum("bytes"))["s"] or 0,
        },
        "lastSync": last,
    }
