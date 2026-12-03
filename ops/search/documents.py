"""
앱 DB 의 행 → 색인 문서. **앱이 저장한 값만** 옮긴다(도메인 규칙을 다시 구현하지 않는다).

옮기지 않는 것 (앱이 볼 때마다 계산하고 저장하지 않는 값)
  - 예상 보험금(건별 어림·확정 금액), '받지 못할 수도 있어요'(mayNotPay), 남은 날수·기한 임박, 다음 할 일, 청구공백 점수
옮기는 것 가운데 앱의 작은 판단을 그대로 따라 한 것 (저장된 값으로만, 원본 위치를 적는다)
  - nameEdited: 등록 기관이 정해지지 않은 건(hospitalId 없음)에 붙은 서류(거절·지움 아님)의 병원 이름 칸을 사람이 고쳤다
                (src/lib/claims/view.ts nameEditedOf — 판독 결과 parsed.fields.hospitalName.origin == 'user')
  - 색인에서 빼는 건: 다시 살아나지 않는 건너뜀(board.ts DEAD — 이미 청구함·기한 지남·계약 없음·5세대). 단 '이미 다른 곳에서 청구했어요'
                     표시는 본인이 되돌릴 수 있어 남기고 claimedElsewhere 로 표시한다 (B10)
  - 색인에서 빼는 서류: status 'rejected'(본인·가족이 지운 서류와 거절된 서류 — 이미지·판독 결과를 지운 것)
  - 병명: 건에 붙은 확인된 서류(status ok, 판독 끝)의 병명 칸 — 건 화면(gaps/[id]/page.tsx)이 보여 주는 값
"""
from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from typing import Iterable

from appdata import models as m
from appdata.labels import (
    ANOMALY_LABEL, CLAIM_STATE_LABEL, DEAD_SKIP, DOC_LABEL, DOC_STATUS_LABEL, KIND_LABEL, LINK_LABEL, ROUTE_LABEL, STAGE_LABEL, TYPE_LABEL,
    label, shown_name,
)

Doc = dict


# ───────────────────────── 작은 도구 ─────────────────────────

def _json(s: str | None, default):
    if not s:
        return default
    try:
        return json.loads(s)
    except (TypeError, ValueError):
        return default


def day(s: str | None) -> str | None:
    """'2026-04-16' 또는 '2026-04-16T…' → '2026-04-16'."""
    if not s or len(s) < 10 or s[4] != "-" or s[7] != "-":
        return None
    return s[:10]


def ko_date(d: str | None) -> str:
    if not d:
        return ""
    y, mo, dd = d.split("-")
    return f"{int(y)}년 {int(mo)}월 {int(dd)}일"


def won(n: int | None) -> str:
    return f"{int(n):,}원" if n is not None else ""


def date_keys(dates: Iterable[str | None]) -> dict:
    """날짜 질의용 열쇠: y '2026' · m '04' · ym '2026-04' · md '04-16' · ymd '2026-04-16' (여러 날짜면 배열)."""
    keys: dict[str, set] = {"y": set(), "m": set(), "ym": set(), "md": set(), "ymd": set()}
    for d in dates:
        d = day(d)
        if not d:
            continue
        y, mo, dd = d.split("-")
        keys["y"].add(y)
        keys["m"].add(mo)
        keys["ym"].add(f"{y}-{mo}")
        keys["md"].add(f"{mo}-{dd}")
        keys["ymd"].add(d)
    return {k: sorted(v) for k, v in keys.items()}


def finish(body: Doc) -> Doc:
    body["digest"] = hashlib.sha1(json.dumps(body, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return body


def _field(parsed: dict | None, key: str):
    f = ((parsed or {}).get("fields") or {}).get(key) or {}
    return f.get("value"), f.get("origin")


def _str(v) -> str | None:
    return v.strip() if isinstance(v, str) and v.strip() else None


def _edited_doc(doc: dict, parsed: dict | None) -> bool:
    _, origin = _field(parsed, "hospitalName")
    return origin == "user"


def is_dead(stage: str, skip: str | None) -> bool:
    return stage == "skipped" and bool(skip) and skip in DEAD_SKIP


def indexed_case(stage: str, skip: str | None) -> bool:
    """색인에 두는 건인가 — 되살아나지 않는 건너뜀은 빼되 '다른 곳에서 청구' 표시는 둔다."""
    return not is_dead(stage, skip) or skip == "claimed_elsewhere"


DOC_COLS = ("id", "case_id", "user_id", "uploaded_by", "source", "doc_type", "status", "confidence", "created_at", "parsed",
            "hospital_id", "hospital_name", "receipt_no", "rx_no", "period_start", "period_end", "claim_id", "read_state")


def _docs_by_case(user_id: str | None) -> tuple[dict[str, list[dict]], list[dict]]:
    qs = m.Doc.objects.exclude(status="rejected")
    if user_id:
        qs = qs.filter(user_id=user_id)
    rows = list(qs.order_by("created_at", "id").values(*DOC_COLS))
    by_case: dict[str, list[dict]] = defaultdict(list)
    for r in rows:
        r["parsed_obj"] = _json(r["parsed"], None)
        if r["case_id"]:
            by_case[r["case_id"]].append(r)
    return by_case, rows


def _names(user_ids: Iterable[str]) -> dict[str, str]:
    ids = {u for u in user_ids if u}
    return dict(m.User.objects.filter(id__in=ids).values_list("id", "name")) if ids else {}


# ───────────────────────── 찾은 진료 건 ─────────────────────────

def case_docs(user_id: str | None = None) -> dict[str, Doc]:
    qs = m.Case.objects.all()
    if user_id:
        qs = qs.filter(user_id=user_id)
    cases = list(qs.order_by("id").values())
    anomalies = {a["case_id"]: a for a in (m.Anomaly.objects.filter(user_id=user_id) if user_id else m.Anomaly.objects.all()).values()}
    docs_by_case, _ = _docs_by_case(user_id)
    out: dict[str, Doc] = {}
    for c in cases:
        if not indexed_case(c["stage"], c["skip_reason"]):
            continue
        cdocs = docs_by_case.get(c["id"], [])
        edited = not c["hospital_id"] and any(_edited_doc(d, d["parsed_obj"]) for d in cdocs)
        ok_docs = [d for d in cdocs if d["status"] == "ok" and d["read_state"] == "done" and d["doc_type"] != "unknown"]
        diagnosis = next((v for v in (_str(_field(d["parsed_obj"], "diagnosis")[0]) for d in ok_docs) if v), None)
        kcd = c["kcd"] or next((v for v in (_str(_field(d["parsed_obj"], "kcd")[0]) for d in ok_docs) if v), None)
        a = anomalies.get(c["id"])
        in_total = bool(a["in_total"]) if a else True
        elsewhere = c["stage"] == "skipped" and c["skip_reason"] == "claimed_elsewhere"
        name_label = shown_name(c["hospital_name"], edited)
        d0, d1 = day(c["date"]), day(c["end_date"])
        when = ko_date(d0) + (f" ~ {ko_date(d1)}" if d1 and d1 != d0 else "")
        summary = " · ".join(x for x in [
            name_label, when, label(KIND_LABEL, c["kind"]), c["dept"] or "",
            f"{diagnosis} ({kcd})" if diagnosis and kcd else (diagnosis or (f"질병분류기호 {kcd}" if kcd else "")),
            f"낸 돈 {won(c['paid'])}", label(STAGE_LABEL, c["stage"]),
            "이미 다른 곳에서 청구했다고 표시함" if elsewhere else "",
            label(ANOMALY_LABEL, a["kind"]) if a else "",
        ] if x)
        out[c["id"]] = finish({
            "userId": c["user_id"], "caseId": c["id"],
            "hospitalId": c["hospital_id"], "hospitalName": c["hospital_name"], "hospitalLabel": name_label, "nameEdited": edited,
            "hospitalType": c["hospital_type"], "date": d0, "endDate": d1, **date_keys([d0, d1]),
            "kind": c["kind"], "dept": c["dept"], "kcd": kcd, "diagnosis": diagnosis, "paid": c["paid"],
            "stage": c["stage"], "route": c["route"], "foundBy": c["found_by"], "skipReason": c["skip_reason"],
            "claimedElsewhere": elsewhere,
            "anomalyKind": a["kind"] if a else None, "inTotal": in_total, "suspect": bool(a) and not in_total,
            "claimId": c["claim_id"], "receiptNo": c["receipt_no"], "createdAt": c["created_at"],
            "summary": summary,
            "search_text": " ".join(x for x in [
                summary, label(ROUTE_LABEL, c["route"]), label(TYPE_LABEL, c["hospital_type"]), kcd or "", c["receipt_no"] or "",
                c["rx_no"] or "", d0 or "", d1 or "",
            ] if x),
        })
    return out


# ───────────────────────── 청구서 ─────────────────────────

def claim_docs(user_id: str | None = None) -> dict[str, Doc]:
    qs = m.Claim.objects.all()
    if user_id:
        qs = qs.filter(user_id=user_id)
    claims = list(qs.order_by("id").values())
    if not claims:
        return {}
    metas = dict(m.ClaimMeta.objects.filter(claim_id__in=[c["id"] for c in claims]).values_list("claim_id", "data"))
    case_ids = {cid for c in claims for cid in _json(c["case_ids"], [])}
    cases = {c["id"]: c for c in m.Case.objects.filter(id__in=case_ids).values("id", "hospital_id", "hospital_name", "date")}
    docs_by_case, _ = _docs_by_case(user_id)
    edited = {cid: not c["hospital_id"] and any(_edited_doc(d, d["parsed_obj"]) for d in docs_by_case.get(cid, [])) for cid, c in cases.items()}
    meta = {k: _json(v, {}) for k, v in metas.items()}
    names = _names([c["drafted_by"] for c in claims] + [c["sent_by"] for c in claims] + [mt.get("revisedBy") for mt in meta.values()])
    out: dict[str, Doc] = {}
    for c in claims:
        ids = [i for i in _json(c["case_ids"], []) if isinstance(i, str)]
        mine = [cases[i] for i in ids if i in cases]
        hospitals: list[str] = []
        labels: list[str] = []
        for x in mine:
            if x["hospital_name"] not in hospitals:
                hospitals.append(x["hospital_name"])
                labels.append(shown_name(x["hospital_name"], edited.get(x["id"], False)))
        revised = meta.get(c["id"], {}).get("revisedBy")
        prepared = revised or c["drafted_by"]
        sent_day, made_day = day(c["sent_at"]), day(c["created_at"])
        visit_days = sorted({day(x["date"]) for x in mine if day(x["date"])})
        summary = " · ".join(x for x in [
            f"청구서 {label(CLAIM_STATE_LABEL, c['state'])}",
            f"접수번호 {c['receipt_no']}" if c["receipt_no"] else "",
            ", ".join(labels),
            f"보낸 날 {ko_date(sent_day)}" if sent_day else f"만든 날 {ko_date(made_day)}",
            f"준비한 사람 {names.get(prepared, prepared)}" if c["state"] != "sent" and prepared else "",
        ] if x)
        out[c["id"]] = finish({
            "userId": c["user_id"], "claimId": c["id"], "state": c["state"],
            "receiptNo": c["receipt_no"], "transmissionNo": c["transmission_no"],
            "sentAt": c["sent_at"], "createdAt": c["created_at"], "date": sent_day or made_day,
            **date_keys(visit_days + [sent_day]),
            "estAmount": c["est_amount"], "estLow": c["est_low"], "estHigh": c["est_high"],
            "hospitalNames": hospitals, "hospitalLabels": labels, "nameEdited": any(edited.get(i, False) for i in ids),
            "caseIds": ids, "visitDates": visit_days,
            "draftedBy": c["drafted_by"], "draftedByName": names.get(c["drafted_by"]),
            "revisedBy": revised, "revisedByName": names.get(revised) if revised else None,
            "preparedBy": prepared, "preparedByName": names.get(prepared) if prepared else None,
            "sentBy": c["sent_by"], "reviewState": c["review_state"],
            "summary": summary,
            "search_text": " ".join(x for x in [summary, c["transmission_no"] or "", *visit_days, *[ko_date(v) for v in visit_days]] if x),
        })
    return out


# ───────────────────────── 서류 ─────────────────────────

def doc_docs(user_id: str | None = None) -> dict[str, Doc]:
    _, rows = _docs_by_case(user_id)
    out: dict[str, Doc] = {}
    for d in rows:
        p = d["parsed_obj"] or {}
        edited = not d["hospital_id"] and _edited_doc(d, p)
        name = d["hospital_name"] or _str(_field(p, "hospitalName")[0])
        name_label = shown_name(name, edited) if name else ""
        diagnosis = _str(_field(p, "diagnosis")[0])
        kcd = _str(_field(p, "kcd")[0])
        dept = _str(_field(p, "dept")[0])
        items = [r.get("name") for r in (p.get("rows") or []) if isinstance(r, dict) and _str(r.get("name"))]
        items += [x.get("name") for x in (p.get("drugs") or []) if isinstance(x, dict) and _str(x.get("name"))]
        s0, s1 = day(d["period_start"]), day(d["period_end"])
        status = "reading" if d["read_state"] == "pending" else d["status"]
        status_label = "읽는 중" if status == "reading" else label(DOC_STATUS_LABEL, d["status"])
        doc_label = label(DOC_LABEL, d["doc_type"])
        summary = " · ".join(x for x in [
            doc_label, name_label, ko_date(s0) + (f" ~ {ko_date(s1)}" if s1 and s1 != s0 else ""), status_label,
            f"{diagnosis} ({kcd})" if diagnosis and kcd else (diagnosis or ""),
        ] if x)
        out[d["id"]] = finish({
            "userId": d["user_id"], "docId": d["id"], "caseId": d["case_id"], "claimId": d["claim_id"],
            "docType": d["doc_type"], "docLabel": doc_label, "status": status, "readState": d["read_state"], "source": d["source"],
            "hospitalName": name, "hospitalLabel": name_label or None, "nameEdited": edited,
            "date": s0 or day(d["created_at"]), "periodStart": s0, "periodEnd": s1, **date_keys([s0, s1]),
            "diagnosis": diagnosis, "kcd": kcd, "dept": dept, "items": " ".join(dict.fromkeys(items)),
            "receiptNo": d["receipt_no"], "confidence": d["confidence"], "uploadedBy": d["uploaded_by"], "createdAt": d["created_at"],
            "summary": summary,
            "search_text": " ".join(x for x in [summary, dept or "", kcd or "", d["receipt_no"] or "", d["rx_no"] or "", " ".join(items), s0 or ""] if x),
        })
    return out


# ───────────────────────── 가상 병원·약국 ─────────────────────────

def hospital_docs() -> dict[str, Doc]:
    out: dict[str, Doc] = {}
    for h in m.Hospital.objects.order_by("id").values():
        summary = " · ".join(x for x in [h["name"], label(TYPE_LABEL, h["type"]), h["dept"], f"실손24 {label(LINK_LABEL, h['link_status'])}"] if x)
        out[h["id"]] = finish({
            "hospitalId": h["id"], "name": h["name"], "type": h["type"], "typeLabel": label(TYPE_LABEL, h["type"]),
            "dept": h["dept"], "linkStatus": h["link_status"], "linkLabel": label(LINK_LABEL, h["link_status"]),
            "hasApp": bool(h["has_app"]), "online": bool(h["online"]),
            "summary": summary, "search_text": summary,
        })
    return out


BUILDERS = {"cases": case_docs, "claims": claim_docs, "docs": doc_docs}
