"""
운영 콘솔 (Django Admin, 읽기 전용). 앱 표는 추가·수정·삭제를 열지 않는다 — 도메인 규칙(보내기는 본인만, 지급은 보험사 등)을
운영 화면이 건너뛰지 못하게. 서류 이미지는 보여 주지 않는다(판독 결과와 판정만).
Django 인증 사용자·그룹(auth) 화면도 내린다 — 콘솔에서 운영자 계정을 만들거나 지우지 못하게. 운영자 계정은 명령줄로만
(OPS_ADMIN_USER·OPS_ADMIN_PASSWORD 로 migrate 때 한 번, 그 밖은 manage.py createsuperuser·changepassword).
"""
from __future__ import annotations

import json

from django.contrib import admin
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.utils.html import format_html

from search.models import SyncRun

from . import models as m
from .labels import ANOMALY_LABEL, CLAIM_STATE_LABEL, DOC_LABEL, DOC_STATUS_LABEL, KIND_LABEL, ROUTE_LABEL, STAGE_LABEL, label

admin.site.site_header = "청구이음 운영 콘솔 (모의)"
admin.site.site_title = "청구이음 운영 콘솔 (모의)"
admin.site.index_title = "가상 자료 — 읽기 전용"
admin.site.site_url = None

for _auth_model in (get_user_model(), Group):
    if admin.site.is_registered(_auth_model):
        admin.site.unregister(_auth_model)


class ReadOnlyAdmin(admin.ModelAdmin):
    list_per_page = 50
    show_full_result_count = True

    def has_add_permission(self, request, obj=None):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False

    def get_actions(self, request):
        return {}

    def get_readonly_fields(self, request, obj=None):
        return [f.name for f in self.model._meta.fields if f.name not in getattr(self, "hidden_fields", ())] + list(self.readonly_extra)

    readonly_extra: tuple = ()


def pretty(raw: str | None):
    if not raw:
        return "—"
    try:
        text = json.dumps(json.loads(raw), ensure_ascii=False, indent=2)
    except (TypeError, ValueError):
        text = raw
    return format_html('<pre style="white-space:pre-wrap;max-width:60em">{}</pre>', text)


@admin.register(m.User)
class UserAdmin(ReadOnlyAdmin):
    list_display = ("id", "name", "role", "linked", "last_sync_at", "designated_proxy_id")
    list_filter = ("role", "linked")
    search_fields = ("id", "name")


@admin.register(m.Policy)
class PolicyAdmin(ReadOnlyAdmin):
    list_display = ("id", "user_id", "product", "plan", "status", "start_date")
    list_filter = ("plan", "status")
    search_fields = ("id", "user_id")


@admin.register(m.Delegation)
class DelegationAdmin(ReadOnlyAdmin):
    list_display = ("id", "senior_id", "delegate_id", "relation", "scope", "status", "requested_at", "expires_at")
    list_filter = ("status", "scope")
    search_fields = ("senior_id", "delegate_id")


@admin.register(m.Case)
class CaseAdmin(ReadOnlyAdmin):
    list_display = ("id", "user_id", "hospital_name", "date", "kind_ko", "dept", "paid", "stage_ko", "route_ko", "skip_reason", "claim_id")
    list_filter = ("stage", "route", "kind", "found_by", "skip_reason")
    search_fields = ("id", "user_id", "hospital_name", "dept", "kcd", "receipt_no")
    ordering = ("user_id", "date")

    @admin.display(description="구분", ordering="kind")
    def kind_ko(self, o):
        return label(KIND_LABEL, o.kind)

    @admin.display(description="단계", ordering="stage")
    def stage_ko(self, o):
        return label(STAGE_LABEL, o.stage)

    @admin.display(description="경로", ordering="route")
    def route_ko(self, o):
        return label(ROUTE_LABEL, o.route)


@admin.register(m.Doc)
class DocAdmin(ReadOnlyAdmin):
    list_display = ("id", "user_id", "type_ko", "status_ko", "read_state", "hospital_name", "period_start", "confidence", "source", "created_at")
    list_filter = ("status", "doc_type", "read_state", "source")
    search_fields = ("id", "user_id", "hospital_name", "receipt_no", "case_id", "claim_id")
    hidden_fields = ("image", "parsed", "issues", "review_fields")
    readonly_extra = ("issues_view", "review_fields_view", "parsed_view")
    exclude = ("image",)

    def get_queryset(self, request):
        return super().get_queryset(request).defer("image")

    @admin.display(description="종류", ordering="doc_type")
    def type_ko(self, o):
        return label(DOC_LABEL, o.doc_type)

    @admin.display(description="판정", ordering="status")
    def status_ko(self, o):
        return label(DOC_STATUS_LABEL, o.status)

    @admin.display(description="거절·확인 사유")
    def issues_view(self, o):
        return pretty(o.issues)

    @admin.display(description="사람이 확인할 칸")
    def review_fields_view(self, o):
        return pretty(o.review_fields)

    @admin.display(description="판독 결과")
    def parsed_view(self, o):
        return pretty(o.parsed)


@admin.register(m.Claim)
class ClaimAdmin(ReadOnlyAdmin):
    list_display = ("id", "user_id", "state_ko", "receipt_no", "drafted_by", "sent_by", "est_amount", "review_state", "created_at", "sent_at")
    list_filter = ("state", "review_state")
    search_fields = ("id", "user_id", "receipt_no", "transmission_no")

    @admin.display(description="상태", ordering="state")
    def state_ko(self, o):
        return label(CLAIM_STATE_LABEL, o.state)


@admin.register(m.Anomaly)
class AnomalyAdmin(ReadOnlyAdmin):
    list_display = ("case_id", "user_id", "kind_ko", "in_total", "mate_id", "at")
    list_filter = ("kind", "in_total")
    search_fields = ("case_id", "user_id")

    @admin.display(description="신호", ordering="kind")
    def kind_ko(self, o):
        return label(ANOMALY_LABEL, o.kind)


@admin.register(m.Elsewhere)
class ElsewhereAdmin(ReadOnlyAdmin):
    list_display = ("rowid", "user_id", "visit_id", "card_payment_id", "at")
    search_fields = ("user_id",)


@admin.register(m.Notification)
class NotificationAdmin(ReadOnlyAdmin):
    list_display = ("id", "user_id", "kind", "title", "read", "created_at")
    list_filter = ("kind", "read")
    search_fields = ("user_id", "title")


@admin.register(m.AuditRecord)
class AuditAdmin(ReadOnlyAdmin):
    list_display = ("id", "at", "actor_id", "subject_id", "action", "detail")
    list_filter = ("action",)
    search_fields = ("actor_id", "subject_id", "action")


@admin.register(m.InsurerClaim)
class InsurerClaimAdmin(ReadOnlyAdmin):
    list_display = ("receipt_no", "received_at", "user_id", "insured_name", "product", "est_amount", "est_low", "est_high", "reviewed", "staffed")
    search_fields = ("receipt_no", "user_id", "claim_id")
    hidden_fields = ("cases", "docs", "review", "staff")
    readonly_extra = ("cases_view", "docs_view", "review_view", "staff_view")

    @admin.display(description="검토 결과", boolean=True)
    def reviewed(self, o):
        return o.review is not None

    @admin.display(description="담당자 확인(모의)", boolean=True)
    def staffed(self, o):
        return o.staff is not None

    @admin.display(description="청구한 진료")
    def cases_view(self, o):
        return pretty(o.cases)

    @admin.display(description="낸 서류")
    def docs_view(self, o):
        return pretty(o.docs)

    @admin.display(description="서류 검토 결과")
    def review_view(self, o):
        return pretty(o.review)

    @admin.display(description="담당자 확인(모의)")
    def staff_view(self, o):
        return pretty(o.staff)


@admin.register(m.S24Transmission)
class S24TransmissionAdmin(ReadOnlyAdmin):
    list_display = ("id", "at", "patient_id", "requester_name", "drafted_by_name", "channel", "status", "failure_code", "requested")
    list_filter = ("status", "channel")
    search_fields = ("id", "patient_id")


@admin.register(m.S24TransmissionDoc)
class S24TransmissionDocAdmin(ReadOnlyAdmin):
    list_display = ("transmission_id", "seq", "hospital_name", "doc_type", "bytes", "sha256")
    search_fields = ("transmission_id",)


@admin.register(m.Hospital)
class HospitalAdmin(ReadOnlyAdmin):
    list_display = ("id", "name", "type", "dept", "link_status", "linked_since", "has_app", "online")
    list_filter = ("type", "link_status")
    search_fields = ("id", "name")


@admin.register(SyncRun)
class SyncRunAdmin(ReadOnlyAdmin):
    list_display = ("started_at", "scope", "full", "trigger", "indexed", "deleted", "took_ms", "ok")
    list_filter = ("ok", "trigger", "full")
