"""Contratos de dados para observabilidade e auditoria sem PII (Issue #11)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.schemas.contracts import EvidenceItem, SafetyDecision


class TokenUsage(BaseModel):
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0


class ModelCallAudit(BaseModel):
    model: str
    provider: str = "google_genai"
    latency_ms: float = Field(ge=0.0)
    success: bool
    error_type: str | None = None
    token_usage: TokenUsage = Field(default_factory=TokenUsage)


class AuditEvent(BaseModel):
    audit_id: UUID
    timestamp: datetime
    event_type: Literal[
        "http_request",
        "recommendation",
        "chat",
        "feedback",
        "llm_call",
        "error",
    ]
    endpoint: str
    method: str
    status_code: int
    latency_ms: float = Field(ge=0.0)
    mode: str | None = None
    category: str | None = None
    grounded: bool | None = None
    confidence: float | None = None
    evidence: list[EvidenceItem] = Field(default_factory=list)
    safety: SafetyDecision | None = None
    model_call: ModelCallAudit | None = None
    error_type: str | None = None


class ExperimentSummary(BaseModel):
    experiment_id: str
    file_name: str
    version: str | None = None
    summary_metrics: dict[str, Any] = Field(default_factory=dict)


class AuditEventsResponse(BaseModel):
    total: int
    items: list[AuditEvent] = Field(default_factory=list)


class AuditSummaryResponse(BaseModel):
    total_requests: int
    total_errors: int
    error_rate: float
    latency_ms_avg: float
    latency_ms_p95: float
    total_model_calls: int
    total_prompt_tokens: int
    total_completion_tokens: int
    total_tokens: int
    safety_approved_count: int
    safety_refused_count: int
    rag_evidence_events_count: int
    experiments: list[ExperimentSummary] = Field(default_factory=list)
    pii_policy: str
