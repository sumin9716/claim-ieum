"""
앱(web) 표의 읽기 전용 모델 (managed = False). 표와 열 이름은 앱의 것 그대로(db_column) — 원본은 저장소의
src/lib/schema-core.ts 와 src/lib/*/schema.ts, PostgreSQL 로 옮긴 모양은 src/lib/db/schema.ts(INTEGER→BIGINT, TEXT→TEXT COLLATE "C",
BLOB→BYTEA, REAL→DOUBLE PRECISION, 모든 표에 숨은 rowid BIGINT IDENTITY).

- 기본 키가 여러 열이거나 없는 표는 숨은 rowid 를 기본 키로 쓴다(관리 화면이 여러 열 기본 키를 다루지 못한다).
- 0/1 로 저장하는 열은 Flag(BIGINT 그대로, 화면에서 예/아니오).
- JSON 을 글로 저장한 열(caseIds·parsed·issues …)은 TextField — 읽는 쪽이 푼다.
- 이 모델로는 쓰지 않는다: AppTable.save()/delete() 가 막고, 운영 DB 계정(claim_ops)은 앱 표에 SELECT 권한만 있다.
tests/test_models_schema.py 가 db:init 으로 만든 실제 열과 이 모델을 견준다.
"""
from django.db import models


class Flag(models.BigIntegerField):
    """0/1 로 저장된 참·거짓 (값은 그대로 0/1 — 관리 화면 거르기에 예/아니오)."""

    def __init__(self, *args, **kwargs):
        kwargs.setdefault("choices", ((1, "예"), (0, "아니오")))
        super().__init__(*args, **kwargs)


class ReadOnlyError(RuntimeError):
    pass


class AppTable(models.Model):
    """앱이 소유한 표 — 읽기만 한다."""

    class Meta:
        abstract = True
        managed = False
        default_permissions = ("view",)

    def save(self, *args, **kwargs):  # noqa: D401
        raise ReadOnlyError(f"{self._meta.db_table} 는 앱(web)의 표라 ops 에서 쓰지 않아요.")

    def delete(self, *args, **kwargs):
        raise ReadOnlyError(f"{self._meta.db_table} 는 앱(web)의 표라 ops 에서 지우지 않아요.")


class AuditRecord(AppTable):
    """감사 기록 — audit"""

    id = models.BigIntegerField(primary_key=True, db_column="id")
    at = models.TextField(db_column="at")
    actor_id = models.TextField(db_column="actorId")
    subject_id = models.TextField(db_column="subjectId")
    action = models.TextField(db_column="action")
    detail = models.TextField(db_column="detail")

    class Meta(AppTable.Meta):
        db_table = "audit"
        verbose_name = "감사 기록"
        verbose_name_plural = "감사 기록"


class Anomaly(AppTable):
    """이상 신호 — ci_anomalies"""

    case_id = models.TextField(primary_key=True, db_column="caseId")
    user_id = models.TextField(db_column="userId")
    kind = models.TextField(db_column="kind")
    why = models.TextField(db_column="why")
    mate_id = models.TextField(null=True, db_column="mateId")
    in_total = Flag(db_column="inTotal")
    at = models.TextField(db_column="at")

    class Meta(AppTable.Meta):
        db_table = "ci_anomalies"
        verbose_name = "이상 신호"
        verbose_name_plural = "이상 신호"


class Case(AppTable):
    """찾은 진료 건 — ci_cases"""

    id = models.TextField(primary_key=True, db_column="id")
    user_id = models.TextField(db_column="userId")
    visit_id = models.TextField(null=True, db_column="visitId")
    hospital_id = models.TextField(null=True, db_column="hospitalId")
    hospital_name = models.TextField(db_column="hospitalName")
    hospital_type = models.TextField(null=True, db_column="hospitalType")
    date = models.TextField(db_column="date")
    end_date = models.TextField(db_column="endDate")
    kind = models.TextField(db_column="kind")
    dept = models.TextField(null=True, db_column="dept")
    found_by = models.TextField(db_column="foundBy")
    route = models.TextField(db_column="route")
    blocked = models.TextField(null=True, db_column="blocked")
    stage = models.TextField(db_column="stage")
    skip_reason = models.TextField(null=True, db_column="skipReason")
    paid = models.BigIntegerField(db_column="paid")
    covered_self = models.BigIntegerField(null=True, db_column="coveredSelf")
    full_self = models.BigIntegerField(null=True, db_column="fullSelf")
    noncovered = models.BigIntegerField(null=True, db_column="noncovered")
    excluded = models.BigIntegerField(db_column="excluded")
    manual = models.BigIntegerField(db_column="manual")
    injection = models.BigIntegerField(db_column="injection")
    mri = models.BigIntegerField(db_column="mri")
    kcd = models.TextField(null=True, db_column="kcd")
    group_key = models.TextField(db_column="groupKey")
    created_at = models.TextField(db_column="createdAt")
    card_payment_id = models.TextField(null=True, db_column="cardPaymentId")
    s24_doc_types = models.TextField(null=True, db_column="s24DocTypes")
    rx_no = models.TextField(null=True, db_column="rxNo")
    receipt_no = models.TextField(null=True, db_column="receiptNo")
    note = models.TextField(null=True, db_column="note")
    confirmed = Flag(db_column="confirmed")
    excluded_why = models.TextField(db_column="excludedWhy")
    claim_id = models.TextField(null=True, db_column="claimId")
    found_paid = models.BigIntegerField(null=True, db_column="foundPaid")

    class Meta(AppTable.Meta):
        db_table = "ci_cases"
        verbose_name = "찾은 진료 건"
        verbose_name_plural = "찾은 진료 건"


class ClaimMeta(AppTable):
    """청구서 덧정보 — ci_claim_meta"""

    claim_id = models.TextField(primary_key=True, db_column="claimId")
    data = models.TextField(db_column="data")

    class Meta(AppTable.Meta):
        db_table = "ci_claim_meta"
        verbose_name = "청구서 덧정보"
        verbose_name_plural = "청구서 덧정보"


class Claim(AppTable):
    """청구서 — ci_claims"""

    id = models.TextField(primary_key=True, db_column="id")
    user_id = models.TextField(db_column="userId")
    policy_id = models.TextField(db_column="policyId")
    case_ids = models.TextField(db_column="caseIds")
    state = models.TextField(db_column="state")
    drafted_by = models.TextField(db_column="draftedBy")
    sent_by = models.TextField(null=True, db_column="sentBy")
    transmission_no = models.TextField(null=True, db_column="transmissionNo")
    receipt_no = models.TextField(null=True, db_column="receiptNo")
    est_amount = models.BigIntegerField(db_column="estAmount")
    account = models.TextField(db_column="account")
    created_at = models.TextField(db_column="createdAt")
    sent_at = models.TextField(null=True, db_column="sentAt")
    paid_notified = Flag(db_column="paidNotified")
    est_low = models.BigIntegerField(db_column="estLow")
    est_high = models.BigIntegerField(db_column="estHigh")
    est_exact = Flag(db_column="estExact")
    case_est = models.TextField(db_column="caseEst")
    review_state = models.TextField(db_column="reviewState")
    review_total = models.BigIntegerField(db_column="reviewTotal")
    review_done = models.BigIntegerField(db_column="reviewDone")
    review_error = models.TextField(null=True, db_column="reviewError")
    last_error = models.TextField(null=True, db_column="lastError")
    last_error_at = models.TextField(null=True, db_column="lastErrorAt")
    lease_owner = models.TextField(null=True, db_column="leaseOwner")
    lease_until = models.BigIntegerField(null=True, db_column="leaseUntil")

    class Meta(AppTable.Meta):
        db_table = "ci_claims"
        verbose_name = "청구서"
        verbose_name_plural = "청구서"


class Doc(AppTable):
    """서류 — ci_docs"""

    id = models.TextField(primary_key=True, db_column="id")
    case_id = models.TextField(null=True, db_column="caseId")
    user_id = models.TextField(db_column="userId")
    uploaded_by = models.TextField(db_column="uploadedBy")
    source = models.TextField(db_column="source")
    doc_type = models.TextField(db_column="docType")
    status = models.TextField(db_column="status")
    issues = models.TextField(db_column="issues")
    confidence = models.BigIntegerField(db_column="confidence")
    created_at = models.TextField(db_column="createdAt")
    image = models.BinaryField(editable=False, db_column="image")
    mime = models.TextField(db_column="mime")
    sha256 = models.TextField(db_column="sha256")
    parsed = models.TextField(null=True, db_column="parsed")
    review_fields = models.TextField(db_column="reviewFields")
    hospital_id = models.TextField(null=True, db_column="hospitalId")
    hospital_name = models.TextField(null=True, db_column="hospitalName")
    receipt_no = models.TextField(null=True, db_column="receiptNo")
    rx_no = models.TextField(null=True, db_column="rxNo")
    chart_no = models.TextField(null=True, db_column="chartNo")
    period_start = models.TextField(null=True, db_column="periodStart")
    period_end = models.TextField(null=True, db_column="periodEnd")
    claim_id = models.TextField(null=True, db_column="claimId")
    transfer_sha256 = models.TextField(null=True, db_column="transferSha256")
    read_state = models.TextField(db_column="readState")
    confirmed_by = models.TextField(null=True, db_column="confirmedBy")
    lease_owner = models.TextField(null=True, db_column="leaseOwner")
    lease_until = models.BigIntegerField(null=True, db_column="leaseUntil")
    ticket = models.TextField(null=True, db_column="ticket")

    class Meta(AppTable.Meta):
        db_table = "ci_docs"
        verbose_name = "서류"
        verbose_name_plural = "서류"


class Elsewhere(AppTable):
    """'다른 곳에서 청구' 표시(동의 거둔 뒤) — ci_elsewhere"""

    user_id = models.TextField(db_column="userId")
    visit_id = models.TextField(null=True, db_column="visitId")
    card_payment_id = models.TextField(null=True, db_column="cardPaymentId")
    at = models.TextField(db_column="at")
    rowid = models.BigIntegerField(primary_key=True, db_column="rowid", editable=False)

    class Meta(AppTable.Meta):
        db_table = "ci_elsewhere"
        verbose_name = "'다른 곳에서 청구' 표시(동의 거둔 뒤)"
        verbose_name_plural = "'다른 곳에서 청구' 표시(동의 거둔 뒤)"


class NoticeRecord(AppTable):
    """한 번만 보내는 알림 기록 — ci_notices"""

    key = models.TextField(primary_key=True, db_column="key")
    user_id = models.TextField(db_column="userId")
    kind = models.TextField(db_column="kind")
    ref_id = models.TextField(db_column="refId")
    day = models.TextField(db_column="day")
    at = models.TextField(db_column="at")

    class Meta(AppTable.Meta):
        db_table = "ci_notices"
        verbose_name = "한 번만 보내는 알림 기록"
        verbose_name_plural = "한 번만 보내는 알림 기록"


class Unreachable(AppTable):
    """조회하지 못한 병원 — ci_unreachable"""

    user_id = models.TextField(db_column="userId")
    hospital_id = models.TextField(db_column="hospitalId")
    hospital_name = models.TextField(db_column="hospitalName")
    reason = models.TextField(db_column="reason")
    message = models.TextField(db_column="message")
    at = models.TextField(db_column="at")
    rowid = models.BigIntegerField(primary_key=True, db_column="rowid", editable=False)

    class Meta(AppTable.Meta):
        db_table = "ci_unreachable"
        verbose_name = "조회하지 못한 병원"
        verbose_name_plural = "조회하지 못한 병원"


class Delegation(AppTable):
    """가족 연결 — delegations"""

    id = models.TextField(primary_key=True, db_column="id")
    senior_id = models.TextField(db_column="seniorId")
    delegate_id = models.TextField(db_column="delegateId")
    relation = models.TextField(db_column="relation")
    scope = models.TextField(db_column="scope")
    status = models.TextField(db_column="status")
    requested_at = models.TextField(db_column="requestedAt")
    decided_at = models.TextField(null=True, db_column="decidedAt")
    expires_at = models.TextField(null=True, db_column="expiresAt")

    class Meta(AppTable.Meta):
        db_table = "delegations"
        verbose_name = "가족 연결"
        verbose_name_plural = "가족 연결"


class HospitalDrug(AppTable):
    """가상 병원 처방 약 — hosp_drugs"""

    visit_id = models.TextField(db_column="visitId")
    seq = models.BigIntegerField(db_column="seq")
    name = models.TextField(db_column="name")
    dose = models.TextField(db_column="dose")
    per_day = models.BigIntegerField(db_column="perDay")
    days = models.BigIntegerField(db_column="days")
    usage = models.TextField(db_column="usage")
    rowid = models.BigIntegerField(primary_key=True, db_column="rowid", editable=False)

    class Meta(AppTable.Meta):
        db_table = "hosp_drugs"
        verbose_name = "가상 병원 처방 약"
        verbose_name_plural = "가상 병원 처방 약"


class Hospital(AppTable):
    """가상 병원·약국 — hosp_hospitals"""

    id = models.TextField(primary_key=True, db_column="id")
    name = models.TextField(db_column="name")
    type = models.TextField(db_column="type")
    dept = models.TextField(db_column="dept")
    biz_no = models.TextField(db_column="bizNo")
    ceo = models.TextField(db_column="ceo")
    phone = models.TextField(db_column="phone")
    address = models.TextField(db_column="address")
    emr_vendor = models.TextField(db_column="emrVendor")
    link_status = models.TextField(db_column="linkStatus")
    linked_since = models.TextField(null=True, db_column="linkedSince")
    receipt_form = models.TextField(db_column="receiptForm")
    has_app = Flag(db_column="hasApp")
    online = Flag(db_column="online")

    class Meta(AppTable.Meta):
        db_table = "hosp_hospitals"
        verbose_name = "가상 병원·약국"
        verbose_name_plural = "가상 병원·약국"


class HospitalItem(AppTable):
    """가상 병원 진료 항목 — hosp_items"""

    visit_id = models.TextField(db_column="visitId")
    seq = models.BigIntegerField(db_column="seq")
    date = models.TextField(db_column="date")
    category = models.TextField(db_column="category")
    code = models.TextField(db_column="code")
    name = models.TextField(db_column="name")
    unit_price = models.BigIntegerField(db_column="unitPrice")
    qty = models.BigIntegerField(db_column="qty")
    days = models.BigIntegerField(db_column="days")
    total = models.BigIntegerField(db_column="total")
    covered_self = models.BigIntegerField(db_column="coveredSelf")
    covered_insurer = models.BigIntegerField(db_column="coveredInsurer")
    full_self = models.BigIntegerField(db_column="fullSelf")
    noncovered = models.BigIntegerField(db_column="noncovered")
    tag = models.TextField(null=True, db_column="tag")
    rowid = models.BigIntegerField(primary_key=True, db_column="rowid", editable=False)

    class Meta(AppTable.Meta):
        db_table = "hosp_items"
        verbose_name = "가상 병원 진료 항목"
        verbose_name_plural = "가상 병원 진료 항목"


class HospitalPatient(AppTable):
    """가상 병원 환자 — hosp_patients"""

    hospital_id = models.TextField(db_column="hospitalId")
    name = models.TextField(db_column="name")
    birth = models.TextField(db_column="birth")
    chart_no = models.TextField(db_column="chartNo")
    rowid = models.BigIntegerField(primary_key=True, db_column="rowid", editable=False)

    class Meta(AppTable.Meta):
        db_table = "hosp_patients"
        verbose_name = "가상 병원 환자"
        verbose_name_plural = "가상 병원 환자"


class HospitalVisit(AppTable):
    """가상 병원 진료 기록 — hosp_visits"""

    id = models.TextField(primary_key=True, db_column="id")
    hospital_id = models.TextField(db_column="hospitalId")
    receipt_no = models.TextField(db_column="receiptNo")
    chart_no = models.TextField(db_column="chartNo")
    patient_name = models.TextField(db_column="patientName")
    patient_birth = models.TextField(db_column="patientBirth")
    date = models.TextField(db_column="date")
    end_date = models.TextField(db_column="endDate")
    kind = models.TextField(db_column="kind")
    dept = models.TextField(db_column="dept")
    doctor = models.TextField(db_column="doctor")
    kcd = models.TextField(db_column="kcd")
    diagnosis = models.TextField(db_column="diagnosis")
    covered_self = models.BigIntegerField(db_column="coveredSelf")
    covered_insurer = models.BigIntegerField(db_column="coveredInsurer")
    full_self = models.BigIntegerField(db_column="fullSelf")
    noncovered = models.BigIntegerField(db_column="noncovered")
    paid_by = models.TextField(db_column="paidBy")
    rx_no = models.TextField(null=True, db_column="rxNo")
    seed_claimed = Flag(db_column="seedClaimed")

    class Meta(AppTable.Meta):
        db_table = "hosp_visits"
        verbose_name = "가상 병원 진료 기록"
        verbose_name_plural = "가상 병원 진료 기록"


class InsurerClaim(AppTable):
    """우체국보험(가상) 접수 — ins_claims"""

    receipt_no = models.TextField(primary_key=True, db_column="receiptNo")
    received_at = models.TextField(db_column="receivedAt")
    clock_at = models.TextField(db_column="clockAt")
    claim_id = models.TextField(db_column="claimId")
    user_id = models.TextField(db_column="userId")
    insured_name = models.TextField(db_column="insuredName")
    policy_id = models.TextField(db_column="policyId")
    product = models.TextField(db_column="product")
    account = models.TextField(db_column="account")
    est_amount = models.BigIntegerField(null=True, db_column="estAmount")
    est_low = models.BigIntegerField(null=True, db_column="estLow")
    est_high = models.BigIntegerField(null=True, db_column="estHigh")
    transmission_no = models.TextField(null=True, db_column="transmissionNo")
    cases = models.TextField(db_column="cases")
    docs = models.TextField(db_column="docs")
    drafted_by_name = models.TextField(null=True, db_column="draftedByName")
    review = models.TextField(null=True, db_column="review")
    reviewed_at = models.TextField(null=True, db_column="reviewedAt")
    staff = models.TextField(null=True, db_column="staff")

    class Meta(AppTable.Meta):
        db_table = "ins_claims"
        verbose_name = "우체국보험(가상) 접수"
        verbose_name_plural = "우체국보험(가상) 접수"


class CardPayment(AppTable):
    """카드 결제내역(가상 마이데이터) — md_card_payments"""

    id = models.TextField(primary_key=True, db_column="id")
    user_id = models.TextField(db_column="userId")
    date = models.TextField(db_column="date")
    merchant = models.TextField(db_column="merchant")
    amount = models.BigIntegerField(db_column="amount")
    src_ref = models.TextField(null=True, db_column="srcRef")

    class Meta(AppTable.Meta):
        db_table = "md_card_payments"
        verbose_name = "카드 결제내역(가상 마이데이터)"
        verbose_name_plural = "카드 결제내역(가상 마이데이터)"


class ClaimHistory(AppTable):
    """청구·지급 이력(가상 신용정보원) — md_claim_history"""

    id = models.TextField(primary_key=True, db_column="id")
    user_id = models.TextField(db_column="userId")
    hospital_name = models.TextField(db_column="hospitalName")
    date = models.TextField(db_column="date")
    end_date = models.TextField(db_column="endDate")
    claimed_at = models.TextField(db_column="claimedAt")
    paid_amount = models.BigIntegerField(db_column="paidAmount")
    channel = models.TextField(db_column="channel")
    memo = models.TextField(null=True, db_column="memo")

    class Meta(AppTable.Meta):
        db_table = "md_claim_history"
        verbose_name = "청구·지급 이력(가상 신용정보원)"
        verbose_name_plural = "청구·지급 이력(가상 신용정보원)"


class Notification(AppTable):
    """알림 — notifications"""

    id = models.BigIntegerField(primary_key=True, db_column="id")
    user_id = models.TextField(db_column="userId")
    kind = models.TextField(db_column="kind")
    title = models.TextField(db_column="title")
    body = models.TextField(db_column="body")
    href = models.TextField(db_column="href")
    read = Flag(db_column="read")
    created_at = models.TextField(db_column="createdAt")

    class Meta(AppTable.Meta):
        db_table = "notifications"
        verbose_name = "알림"
        verbose_name_plural = "알림"


class Policy(AppTable):
    """계약 — policies"""

    id = models.TextField(primary_key=True, db_column="id")
    user_id = models.TextField(db_column="userId")
    insurer = models.TextField(db_column="insurer")
    product = models.TextField(db_column="product")
    plan = models.TextField(db_column="plan")
    variant = models.TextField(null=True, db_column="variant")
    rider_manual = Flag(db_column="riderManual")
    rider_injection = Flag(db_column="riderInjection")
    rider_mri = Flag(db_column="riderMri")
    start_date = models.TextField(db_column="startDate")
    status = models.TextField(db_column="status")
    end_date = models.TextField(null=True, db_column="endDate")

    class Meta(AppTable.Meta):
        db_table = "policies"
        verbose_name = "계약"
        verbose_name_plural = "계약"


class RateBucket(AppTable):
    """요청 수 셈 — rate_buckets"""

    k = models.TextField(primary_key=True, db_column="k")
    tokens = models.FloatField(db_column="tokens")
    at = models.BigIntegerField(db_column="at")

    class Meta(AppTable.Meta):
        db_table = "rate_buckets"
        verbose_name = "요청 수 셈"
        verbose_name_plural = "요청 수 셈"


class S24Inquiry(AppTable):
    """실손24(가상) 조회 기록 — s24_inquiries"""

    id = models.BigIntegerField(primary_key=True, db_column="id")
    at = models.TextField(db_column="at")
    requester_id = models.TextField(db_column="requesterId")
    requester_name = models.TextField(db_column="requesterName")
    patient_id = models.TextField(db_column="patientId")
    patient_name = models.TextField(db_column="patientName")
    hospitals = models.BigIntegerField(db_column="hospitals")
    offline = models.BigIntegerField(db_column="offline")
    visits = models.BigIntegerField(db_column="visits")

    class Meta(AppTable.Meta):
        db_table = "s24_inquiries"
        verbose_name = "실손24(가상) 조회 기록"
        verbose_name_plural = "실손24(가상) 조회 기록"


class S24TransmissionDoc(AppTable):
    """실손24(가상) 전송 봉투 — s24_transmission_docs"""

    transmission_id = models.TextField(db_column="transmissionId")
    seq = models.BigIntegerField(db_column="seq")
    visit_id = models.TextField(db_column="visitId")
    hospital_id = models.TextField(db_column="hospitalId")
    hospital_name = models.TextField(db_column="hospitalName")
    doc_type = models.TextField(db_column="docType")
    sha256 = models.TextField(db_column="sha256")
    bytes = models.BigIntegerField(db_column="bytes")
    rowid = models.BigIntegerField(primary_key=True, db_column="rowid", editable=False)

    class Meta(AppTable.Meta):
        db_table = "s24_transmission_docs"
        verbose_name = "실손24(가상) 전송 봉투"
        verbose_name_plural = "실손24(가상) 전송 봉투"


class S24Transmission(AppTable):
    """실손24(가상) 전송 기록 — s24_transmissions"""

    id = models.TextField(primary_key=True, db_column="id")
    at = models.TextField(db_column="at")
    patient_id = models.TextField(db_column="patientId")
    patient_name = models.TextField(db_column="patientName")
    requester_name = models.TextField(db_column="requesterName")
    drafted_by_name = models.TextField(null=True, db_column="draftedByName")
    channel = models.TextField(db_column="channel")
    insurer = models.TextField(db_column="insurer")
    status = models.TextField(db_column="status")
    failure_code = models.TextField(null=True, db_column="failureCode")
    failure_detail = models.TextField(null=True, db_column="failureDetail")
    blocked = models.TextField(db_column="blocked")
    requested = models.BigIntegerField(db_column="requested")

    class Meta(AppTable.Meta):
        db_table = "s24_transmissions"
        verbose_name = "실손24(가상) 전송 기록"
        verbose_name_plural = "실손24(가상) 전송 기록"


class User(AppTable):
    """사용자 — users"""

    id = models.TextField(primary_key=True, db_column="id")
    name = models.TextField(db_column="name")
    birth = models.TextField(db_column="birth")
    sex = models.TextField(db_column="sex")
    phone = models.TextField(db_column="phone")
    role = models.TextField(db_column="role")
    account = models.TextField(db_column="account")
    linked = Flag(db_column="linked")
    last_sync_at = models.TextField(null=True, db_column="lastSyncAt")
    designated_proxy_id = models.TextField(null=True, db_column="designatedProxyId")

    class Meta(AppTable.Meta):
        db_table = "users"
        verbose_name = "사용자"
        verbose_name_plural = "사용자"

