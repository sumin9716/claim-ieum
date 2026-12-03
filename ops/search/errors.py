"""API 오류의 한 모양: {"error": {"code": "...", "message": "..."}} (+ 상태 코드)."""
from __future__ import annotations

import logging

from rest_framework import exceptions as drf_exc
from rest_framework.response import Response
from rest_framework.views import exception_handler as drf_handler

from .es import SearchUnavailable

log = logging.getLogger("ops.api")


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def body(code: str, message: str) -> dict:
    return {"error": {"code": code, "message": message}}


def exception_handler(exc, context):
    if isinstance(exc, ApiError):
        return Response(body(exc.code, exc.message), status=exc.status)
    if isinstance(exc, SearchUnavailable):
        return Response(body(exc.code, exc.reason), status=503)
    if isinstance(exc, drf_exc.ParseError):
        return Response(body("bad_request", "본문이 JSON 이 아니에요."), status=400)
    if isinstance(exc, drf_exc.MethodNotAllowed):
        return Response(body("method_not_allowed", "이 주소는 그 방법으로 부를 수 없어요."), status=405)
    if isinstance(exc, drf_exc.UnsupportedMediaType):
        return Response(body("unsupported_media_type", "Content-Type: application/json 으로 보내 주세요."), status=415)
    r = drf_handler(exc, context)
    if r is not None:
        return Response(body("error", str(getattr(exc, "detail", exc))), status=r.status_code)
    log.exception("API 오류")
    return Response(body("internal", "서버 오류가 났어요."), status=500)
