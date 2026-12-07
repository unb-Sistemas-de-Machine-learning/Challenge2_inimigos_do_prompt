"""Contratos de dados (Pydantic) alinhados ao SPEC.md e ao frontend."""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field


class PostureFeatures(BaseModel):
    head_forward_offset: float
    trunk_inclination: float
    shoulder_asymmetry: float
    apparent_face_scale: float


class PostureClassification(BaseModel):
    label: str
    confidence: float = Field(ge=0.0, le=1.0)


class PostureEvent(BaseModel):
    event_id: UUID
    timestamp: datetime
    camera_mode: Literal["frontal", "lateral"] = "frontal"
    landmarks_confidence: float = Field(ge=0.0, le=1.0)
    duration_minutes: float = Field(default=0.0, ge=0.0)
    features: PostureFeatures
    classification: PostureClassification
    user_context: str | None = None


class EvidenceItem(BaseModel):
    document_id: str
    source: str
    section: str | None = None
    page: int | None = None
    url: str | None = None
    exact_quote: str


class GroundedRecommendation(BaseModel):
    recommendation_id: UUID
    recommendation: str
    category: str
    confidence: float = Field(ge=0.0, le=1.0)
    evidence: list[EvidenceItem] = Field(default_factory=list)


class SafetyDecision(BaseModel):
    approved: bool
    scope: str
    evidence_verified: bool
    requires_professional: bool
    reason: str


class SetupObservation(BaseModel):
    category: str
    status: Literal["adequado", "inadequado"] = "adequado"
    description: str
    confidence: float = Field(ge=0.0, le=1.0)
    requires_confirmation: bool = True


class SetupAnalysis(BaseModel):
    analysis_id: UUID
    observations: list[SetupObservation] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)


class ChatRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    top_k: int = Field(default=3, ge=1, le=10)


class ChatResponse(BaseModel):
    answer: str
    grounded: bool
    confidence: float = Field(ge=0.0, le=1.0)
    mode: Literal["rag_llm", "rag_extractive", "insufficient_evidence", "refused_out_of_scope"]
    evidence: list[EvidenceItem] = Field(default_factory=list)
    safety: SafetyDecision | None = None


class KnowledgeStatusResponse(BaseModel):
    status: Literal["indexed", "not_indexed"]
    detail: str
    chroma_chunks: int = 0
    corpus_chunks: int = 0
    retrieval_mode: Literal["hybrid_chroma_bm25", "bm25_only", "bm25_corpus", "unavailable"]
    metadata_schema: str | None = None
    embedder: str | None = None
    embedder_kind: Literal["semantic", "hash", "none"] = "none"
    embedder_loaded: bool = False
    degraded_reason: str | None = None


class RecommendationResponse(GroundedRecommendation):
    safety: SafetyDecision
    mode: Literal["rag_llm", "rag_extractive", "insufficient_evidence"]
    local_alerts_independent: bool = True


class FeedbackRequest(BaseModel):
    event_id: UUID
    feedback_type: Literal["helpful", "false_alert"]


# ============================================================================
# Contratos da Arquitetura Multiagente (Issue #9)
# ============================================================================


class UserRoutineContext(BaseModel):
    work_hours_per_day: float = Field(default=8.0, ge=1.0, le=16.0)
    break_interval_minutes: int = Field(default=45, ge=15, le=120)
    equipment_type: Literal["notebook", "external_monitor", "dual_monitor"] = "notebook"
    dominant_deviations: list[str] = Field(default_factory=list)
    user_notes: str | None = Field(default=None, max_length=1000)


class SetupAnalyzeRequest(BaseModel):
    image_base64: str | None = Field(default=None, max_length=8_000_000)
    image_mime_type: Literal["image/jpeg", "image/png", "image/webp"] = "image/jpeg"
    routine: UserRoutineContext = Field(default_factory=UserRoutineContext)
    manual_cues: list[str] = Field(default_factory=list)


class PlanActionItem(BaseModel):
    priority: Literal["alta", "media", "baixa"]
    category: str
    action: str
    rationale: str
    requires_confirmation: bool = False


class BreakSchedule(BaseModel):
    interval_minutes: int = Field(ge=15, le=120)
    break_duration_minutes: int = Field(ge=2, le=10)
    daily_breaks_target: int = Field(ge=1, le=20)
    guidance: str


class AgentTraceStep(BaseModel):
    agent: Literal["vision", "rag", "planner", "safety_critic"]
    status: Literal["ok", "fallback", "blocked"]
    latency_ms: float = Field(ge=0.0)
    summary: str


class ErgonomicPlanRequest(BaseModel):
    routine: UserRoutineContext = Field(default_factory=UserRoutineContext)
    question: str | None = Field(default=None, max_length=1500)
    observations: list[SetupObservation] = Field(default_factory=list)
    top_k: int = Field(default=3, ge=1, le=10)


class ErgonomicPlanResponse(BaseModel):
    plan_id: UUID
    mode: Literal["multiagent_grounded", "multiagent_fallback", "refused_out_of_scope"]
    actions: list[PlanActionItem] = Field(default_factory=list)
    break_schedule: BreakSchedule | None = None
    evidence: list[EvidenceItem] = Field(default_factory=list)
    safety: SafetyDecision
    agent_trace: list[AgentTraceStep] = Field(default_factory=list)


class SetupAnalyzeResponse(BaseModel):
    analysis: SetupAnalysis
    plan: ErgonomicPlanResponse
    evidence: list[EvidenceItem] = Field(default_factory=list)
    safety: SafetyDecision
    agent_trace: list[AgentTraceStep] = Field(default_factory=list)
    image_retained: bool = False
