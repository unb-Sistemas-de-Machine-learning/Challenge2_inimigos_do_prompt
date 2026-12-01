"""Endpoints de auditoria completa e observabilidade do ErgoAI (RF19, RNF09, RNF14)."""

from __future__ import annotations

from fastapi import APIRouter, Query

from app.observability.audit import get_audit_store
from app.schemas.audit import AuditEventsResponse, AuditSummaryResponse

router = APIRouter(prefix="/api/v1/audit", tags=["audit"])


@router.get("", response_model=AuditEventsResponse)
def list_audit_events(
    limit: int = Query(default=50, ge=1, le=200),
    event_type: str | None = Query(default=None),
    only_with_evidence: bool = Query(default=False),
) -> AuditEventsResponse:
    """Expõe eventos auditados (latência, erros, evidências do RAG e decisões de segurança)."""
    items = get_audit_store().list_events(
        limit=limit,
        event_type=event_type,
        only_with_evidence=only_with_evidence,
    )
    return AuditEventsResponse(total=len(items), items=items)


@router.get("/summary", response_model=AuditSummaryResponse)
def audit_summary() -> AuditSummaryResponse:
    """Retorna métricas consolidadas de latência, tokens, segurança e resultados de experimentos."""
    return get_audit_store().summarize()


@router.delete("")
def clear_audit_events() -> dict[str, str | int]:
    """Limpa o histórico de auditoria em memória (RNF09)."""
    removed = get_audit_store().clear()
    return {"status": "cleared", "removed": removed}
