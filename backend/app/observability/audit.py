"""Armazenamento e sanitização de eventos de auditoria e logs estruturados sem PII."""

from __future__ import annotations

import json
import logging
import math
import re
import threading
from collections import deque
from contextvars import ContextVar, Token
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from app.schemas.audit import (
    AuditEvent,
    AuditSummaryResponse,
    ExperimentSummary,
    ModelCallAudit,
    TokenUsage,
)

audit_logger = logging.getLogger("ergoai.observability")

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_EXPERIMENTS_DIR = REPO_ROOT / "evals" / "results"

_FORBIDDEN_LOG_KEYS = frozenset(
    {
        "image",
        "images",
        "frame",
        "frames",
        "photo",
        "file",
        "video",
        "webcam",
        "base64",
        "email",
        "cpf",
        "phone",
        "ip",
        "client_ip",
        "user_name",
        "authorization",
        "cookie",
        "api_key",
        "question",
        "raw_text",
        "image_path",
        "photo_path",
    }
)

_RE_DATA_IMAGE = re.compile(r"data:image/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+")
_RE_EMAIL = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_RE_CPF = re.compile(r"\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b")
_RE_LONG_BASE64 = re.compile(r"\b[A-Za-z0-9+/]{80,}={0,2}\b")

_AGGREGATED_METRIC_KEYS = (
    "retrieval_metrics",
    "comparison_summary",
    "macro_metrics",
    "latency_rnf01",
    "global_metrics",
    "macro_averages",
    "confidence_calibration",
    "summary",
    "scenario_accuracy",
    "total_scenarios",
    "total_questions",
    "total_photos",
    "total_evaluated_items",
)

_current_request_model_calls: ContextVar[list[ModelCallAudit] | None] = ContextVar(
    "ergoai_request_model_calls",
    default=None,
)


def begin_request_llm_capture() -> Token[list[ModelCallAudit] | None]:
    """Inicia a captura de chamadas LLM associadas à requisição HTTP atual."""
    return _current_request_model_calls.set([])


def get_captured_llm_calls() -> list[ModelCallAudit]:
    """Retorna uma cópia das chamadas LLM capturadas na requisição atual."""
    calls = _current_request_model_calls.get()
    return list(calls) if calls else []


def end_request_llm_capture(token: Token[list[ModelCallAudit] | None]) -> None:
    """Restaura o contexto após o término da requisição HTTP."""
    _current_request_model_calls.reset(token)


def sanitize_for_log(value: Any) -> Any:
    """Remove ou redige recursivamente imagens, base64, credenciais e PII."""
    if isinstance(value, dict):
        sanitized: dict[str, Any] = {}
        for key, item in value.items():
            key_str = str(key)
            if key_str.lower() in _FORBIDDEN_LOG_KEYS:
                sanitized[key_str] = "[REDACTED]"
            else:
                sanitized[key_str] = sanitize_for_log(item)
        return sanitized
    if isinstance(value, list):
        return [sanitize_for_log(item) for item in value]
    if isinstance(value, tuple):
        return [sanitize_for_log(item) for item in value]
    if isinstance(value, str):
        cleaned = _RE_DATA_IMAGE.sub("[REDACTED]", value)
        cleaned = _RE_EMAIL.sub("[REDACTED]", cleaned)
        cleaned = _RE_CPF.sub("[REDACTED]", cleaned)
        cleaned = _RE_LONG_BASE64.sub("[REDACTED]", cleaned)
        return cleaned
    return value


def load_experiment_results(results_dir: Path | None = None) -> list[ExperimentSummary]:
    """Lê resumos agregados reais dos relatórios em `evals/results/` sem inventar métricas."""
    target_dir = results_dir or DEFAULT_EXPERIMENTS_DIR
    if not target_dir.exists() or not target_dir.is_dir():
        return []

    summaries: list[ExperimentSummary] = []
    for json_path in sorted(target_dir.glob("*.json")):
        try:
            raw = json.loads(json_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if not isinstance(raw, dict):
            continue

        metrics = {
            key: sanitize_for_log(raw[key])
            for key in _AGGREGATED_METRIC_KEYS
            if key in raw
        }
        version = raw.get("version") or raw.get("engine_version")
        summaries.append(
            ExperimentSummary(
                experiment_id=str(raw.get("experiment_id", json_path.stem)),
                file_name=json_path.name,
                version=str(version) if version is not None else None,
                summary_metrics=metrics,
            )
        )
    return summaries


class AuditStore:
    """Repositório thread-safe em memória para eventos de auditoria e métricas sem PII."""

    def __init__(self, maxlen: int = 500) -> None:
        self._lock = threading.Lock()
        self._events: deque[AuditEvent] = deque(maxlen=maxlen)

    def record_event(self, event: AuditEvent) -> AuditEvent:
        """Armazena o evento e registra uma entrada JSON sanitizada no logger estruturado."""
        with self._lock:
            self._events.append(event)

        log_payload = sanitize_for_log(
            {
                "audit_id": str(event.audit_id),
                "timestamp": event.timestamp.isoformat(),
                "event_type": event.event_type,
                "endpoint": event.endpoint,
                "method": event.method,
                "status_code": event.status_code,
                "latency_ms": event.latency_ms,
                "mode": event.mode,
                "category": event.category,
                "grounded": event.grounded,
                "evidence_count": len(event.evidence),
                "safety": event.safety.model_dump() if event.safety else None,
                "model_call": event.model_call.model_dump() if event.model_call else None,
                "error_type": event.error_type,
            }
        )
        audit_logger.info(json.dumps(log_payload, ensure_ascii=False))
        return event

    def record_llm_call(
        self,
        *,
        model: str,
        latency_ms: float,
        success: bool,
        prompt_tokens: int = 0,
        completion_tokens: int = 0,
        total_tokens: int = 0,
        error_type: str | None = None,
    ) -> ModelCallAudit:
        """Registra chamada do modelo LLM com latência e consumo de tokens."""
        call = ModelCallAudit(
            model=model,
            provider="google_genai",
            latency_ms=round(max(0.0, latency_ms), 3),
            success=success,
            error_type=error_type,
            token_usage=TokenUsage(
                prompt_tokens=max(0, prompt_tokens),
                completion_tokens=max(0, completion_tokens),
                total_tokens=max(0, total_tokens),
            ),
        )
        ctx_calls = _current_request_model_calls.get()
        if ctx_calls is not None:
            ctx_calls.append(call)
        else:
            self.record_event(
                AuditEvent(
                    audit_id=uuid4(),
                    timestamp=datetime.now(UTC),
                    event_type="llm_call" if success else "error",
                    endpoint="llm_client",
                    method="INTERNAL",
                    status_code=200 if success else 502,
                    latency_ms=call.latency_ms,
                    model_call=call,
                    error_type=error_type,
                )
            )
        return call

    def list_events(
        self,
        *,
        limit: int = 50,
        event_type: str | None = None,
        only_with_evidence: bool = False,
    ) -> list[AuditEvent]:
        """Lista eventos do mais recente para o mais antigo com filtros opcionais."""
        with self._lock:
            items = list(reversed(self._events))

        if event_type:
            items = [e for e in items if e.event_type == event_type]
        if only_with_evidence:
            items = [e for e in items if len(e.evidence) > 0]
        return items[:limit]

    def summarize(self, experiments_dir: Path | None = None) -> AuditSummaryResponse:
        """Agrega métricas operacionais, decisões de segurança, tokens e experimentos."""
        with self._lock:
            events = list(self._events)

        request_events = [e for e in events if e.event_type != "llm_call"]
        total_requests = len(request_events)
        total_errors = sum(
            1 for e in events if e.status_code >= 400 or e.event_type == "error"
        )
        error_rate = round(total_errors / total_requests, 4) if total_requests > 0 else 0.0

        latencies = sorted(e.latency_ms for e in request_events)
        latency_avg = round(sum(latencies) / len(latencies), 3) if latencies else 0.0
        if latencies:
            p95_idx = min(len(latencies) - 1, max(0, math.ceil(0.95 * len(latencies)) - 1))
            latency_p95 = round(latencies[p95_idx], 3)
        else:
            latency_p95 = 0.0

        model_calls = [e.model_call for e in events if e.model_call is not None]
        total_prompt = sum(c.token_usage.prompt_tokens for c in model_calls)
        total_completion = sum(c.token_usage.completion_tokens for c in model_calls)
        total_tokens = sum(c.token_usage.total_tokens for c in model_calls)

        safety_approved = sum(1 for e in events if e.safety is not None and e.safety.approved)
        safety_refused = sum(
            1 for e in events if e.safety is not None and not e.safety.approved
        )
        rag_evidence_count = sum(1 for e in events if len(e.evidence) > 0)

        return AuditSummaryResponse(
            total_requests=total_requests,
            total_errors=total_errors,
            error_rate=error_rate,
            latency_ms_avg=latency_avg,
            latency_ms_p95=latency_p95,
            total_model_calls=len(model_calls),
            total_prompt_tokens=total_prompt,
            total_completion_tokens=total_completion,
            total_tokens=total_tokens,
            safety_approved_count=safety_approved,
            safety_refused_count=safety_refused,
            rag_evidence_events_count=rag_evidence_count,
            experiments=load_experiment_results(experiments_dir),
            pii_policy=(
                "Logs e auditoria sem imagens, frames de webcam ou dados pessoais "
                "(RNF02, RNF09, RNF14)."
            ),
        )

    def clear(self) -> int:
        """Remove todos os eventos armazenados em memória e retorna a quantidade removida."""
        with self._lock:
            count = len(self._events)
            self._events.clear()
        return count


_DEFAULT_AUDIT_STORE = AuditStore()


def get_audit_store() -> AuditStore:
    """Obtém a instância compartilhada do AuditStore."""
    return _DEFAULT_AUDIT_STORE


def reset_audit_store() -> None:
    """Limpa o AuditStore compartilhado (útil para isolamento de testes)."""
    _DEFAULT_AUDIT_STORE.clear()
