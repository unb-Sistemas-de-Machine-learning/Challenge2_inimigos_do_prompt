"""Middleware ASGI de observabilidade sem PII para o ErgoAI."""

from __future__ import annotations

import json
import logging
import time
from datetime import UTC, datetime
from uuid import uuid4

from pydantic import ValidationError
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response

from app.observability.audit import (
    begin_request_llm_capture,
    end_request_llm_capture,
    get_audit_store,
    get_captured_llm_calls,
)
from app.schemas.audit import AuditEvent
from app.schemas.contracts import EvidenceItem, SafetyDecision

logger = logging.getLogger(__name__)
_RAG_AUDIT_PATHS = frozenset(
    {"/api/v1/recommendations", "/api/v1/chat", "/api/v1/setup/analyze", "/api/v1/plan"}
)


def _resolve_event_type(path: str, status_code: int) -> str:
    if status_code >= 400:
        return "error"
    if path == "/api/v1/recommendations":
        return "recommendation"
    if path == "/api/v1/chat":
        return "chat"
    if path == "/api/v1/feedback":
        return "feedback"
    return "http_request"


def _extract_rag_audit_fields(raw_body: bytes) -> dict[str, object]:
    """Extrai apenas evidências e decisões de segurança (sem textos livres do usuário)."""
    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return {}
    if not isinstance(payload, dict):
        return {}

    evidence: list[EvidenceItem] = []
    raw_evidence = payload.get("evidence")
    if isinstance(raw_evidence, list):
        for item in raw_evidence:
            if isinstance(item, dict):
                try:
                    evidence.append(EvidenceItem.model_validate(item))
                except ValidationError as exc:
                    logger.debug("Item de evidência ignorado na auditoria: %s", exc)

    safety: SafetyDecision | None = None
    raw_safety = payload.get("safety")
    if isinstance(raw_safety, dict):
        try:
            safety = SafetyDecision.model_validate(raw_safety)
        except ValidationError as exc:
            logger.debug("Decisão de segurança ignorada na auditoria: %s", exc)
            safety = None

    raw_conf = payload.get("confidence")
    confidence = float(raw_conf) if isinstance(raw_conf, (int, float)) else None

    return {
        "mode": payload.get("mode") if isinstance(payload.get("mode"), str) else None,
        "category": payload.get("category") if isinstance(payload.get("category"), str) else None,
        "grounded": payload.get("grounded") if isinstance(payload.get("grounded"), bool) else None,
        "confidence": confidence,
        "evidence": evidence,
        "safety": safety,
    }


class ObservabilityMiddleware(BaseHTTPMiddleware):
    """Registra latência, erros, chamadas LLM, evidências do RAG e decisões de segurança."""

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        path = request.url.path
        if path.startswith("/api/v1/audit"):
            return await call_next(request)

        token = begin_request_llm_capture()
        started = time.perf_counter()
        try:
            response = await call_next(request)
        except Exception as exc:
            latency_ms = round((time.perf_counter() - started) * 1000, 3)
            captured = get_captured_llm_calls()
            get_audit_store().record_event(
                AuditEvent(
                    audit_id=uuid4(),
                    timestamp=datetime.now(UTC),
                    event_type="error",
                    endpoint=path,
                    method=request.method,
                    status_code=500,
                    latency_ms=latency_ms,
                    model_call=captured[-1] if captured else None,
                    error_type=type(exc).__name__,
                )
            )
            raise
        else:
            latency_ms = round((time.perf_counter() - started) * 1000, 3)
            captured = get_captured_llm_calls()
            model_call = captured[-1] if captured else None
            audit_fields: dict[str, object] = {}

            content_type = response.headers.get("content-type", "")
            if (
                response.status_code == 200
                and path in _RAG_AUDIT_PATHS
                and "application/json" in content_type
            ):
                body_chunks = [chunk async for chunk in response.body_iterator]
                raw_body = b"".join(body_chunks)
                audit_fields = _extract_rag_audit_fields(raw_body)
                response = Response(
                    content=raw_body,
                    status_code=response.status_code,
                    headers=dict(response.headers),
                    media_type=response.media_type,
                )

            event_type = _resolve_event_type(path, response.status_code)
            error_type = f"HTTP_{response.status_code}" if response.status_code >= 400 else None
            get_audit_store().record_event(
                AuditEvent(
                    audit_id=uuid4(),
                    timestamp=datetime.now(UTC),
                    event_type=event_type,  # type: ignore[arg-type]
                    endpoint=path,
                    method=request.method,
                    status_code=response.status_code,
                    latency_ms=latency_ms,
                    mode=audit_fields.get("mode"),  # type: ignore[arg-type]
                    category=audit_fields.get("category"),  # type: ignore[arg-type]
                    grounded=audit_fields.get("grounded"),  # type: ignore[arg-type]
                    confidence=audit_fields.get("confidence"),  # type: ignore[arg-type]
                    evidence=audit_fields.get("evidence", []),  # type: ignore[arg-type]
                    safety=audit_fields.get("safety"),  # type: ignore[arg-type]
                    model_call=model_call,
                    error_type=error_type,
                )
            )
            return response
        finally:
            end_request_llm_capture(token)
