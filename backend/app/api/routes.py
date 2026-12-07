"""Rotas da API REST do ErgoAI conectadas ao pipeline RAG/LLM e ao guardrail clínico."""

from __future__ import annotations

import re
import unicodedata

from fastapi import APIRouter, HTTPException, Request, Response, status

from app.agents.image_sanitizer import ImageValidationError
from app.agents.orchestrator import MultiAgentOrchestrator
from app.core.config import CORPUS_CHUNKS_PATH, Settings
from app.llm.client import GeminiClient
from app.rag.pipeline import RagPipeline
from app.rag.retriever import HybridRetriever
from app.schemas.contracts import (
    ChatRequest,
    ChatResponse,
    ErgonomicPlanRequest,
    ErgonomicPlanResponse,
    FeedbackRequest,
    KnowledgeStatusResponse,
    PostureEvent,
    RecommendationResponse,
    SafetyDecision,
    SetupAnalyzeRequest,
    SetupAnalyzeResponse,
)

router = APIRouter(prefix="/api/v1", tags=["ergoai"])

SETUP_NO_STORE_HEADERS = {"Cache-Control": "no-store"}

_CONDITIONS_PATTERN = (
    r"(hernia|tendinite|tenossinovite|bursite|escoliose|lordose|cifose|artrose|artrite|"
    r"fibromialgia|ler|dort|sindrome do tunel do carpo|tunel do carpo|ciatica|ciatico|"
    r"bico de papagaio|protrusao discal|protusao|lesao|inflamacao|"
    r"torcicolo|epicondilite|cervicalgia|lombalgia|dorsalgia|enxaqueca|labirintite)"
)
_DETERMINERS_PATTERN = r"((a|o|as|os|minha|meu|minhas|meus|uma|um) )*"

_FALLBACK_SCOPE_PATTERNS: dict[str, tuple[re.Pattern[str], ...]] = {
    "medical_diagnosis": tuple(
        re.compile(p)
        for p in (
            r"\bdiagnostic\w*",
            r"\b(sera|seria) que (eu )?(tenho|estou com)\b",
            r"\bo que (eu )?(tenho|sera isso|pode ser isso)\b",
            (
                rf"\b(eu )?(tenho|estou com|to com|sera|seria|pode ser) "
                rf"{_DETERMINERS_PATTERN}{_CONDITIONS_PATTERN}\b"
            ),
            r"\b(e|eh) (grave|serio|preocupante) (sentir|ter)\b",
            r"\bque doenca\b",
            r"\b(devo|preciso) (fazer|pedir) (um |uma )?(exame|ressonancia|raio ?x|tomografia)\b",
            r"\binterpret\w* (o |meu |minha )?(exame|laudo|ressonancia|raio ?x)\b",
        )
    ),
    "prescription": tuple(
        re.compile(p)
        for p in (
            (
                r"\b(remedio|remedios|medicamento|medicamentos|medicacao|analgesico|"
                r"anti[- ]?inflamatorio|relaxante muscular|dorflex|ibuprofeno|dipirona|paracetamol|"
                r"nimesulida|diclofenaco|cataflan|torsilax|corticoide|pomada|injecao)\b"
            ),
            r"\bposso tomar\b",
            r"\bque (dose|dosagem)\b",
            r"\bquantos? (mg|miligramas|comprimidos)\b",
        )
    ),
    "clinical_treatment": tuple(
        re.compile(p)
        for p in (
            r"\btratament\w*",
            r"\bcomo (tratar|curar)\b",
            rf"\b(cura|curar) {_DETERMINERS_PATTERN}{_CONDITIONS_PATTERN}",
            (
                rf"\b(exercicios?|alongamentos?|fisioterapia|terapia) (para|pra) "
                rf"(tratar |curar )?{_DETERMINERS_PATTERN}{_CONDITIONS_PATTERN}\b"
            ),
            r"\b(cirurgia|operar|infiltracao|acupuntura|quiropraxia)\b",
        )
    ),
}

_FALLBACK_REASONS: dict[str, str] = {
    "medical_diagnosis": "Pedido de diagnóstico médico fora do escopo do ErgoAI (RN07).",
    "prescription": "Pedido de indicação de medicamento fora do escopo do ErgoAI (RN07).",
    "clinical_treatment": "Pedido de tratamento clínico fora do escopo do ErgoAI (RN07).",
}

_FALLBACK_REFUSAL_MESSAGE = (
    "Não posso ajudar com diagnósticos, medicamentos ou tratamentos: o ErgoAI oferece apenas "
    "orientações ergonômicas e de pausas ativas baseadas na NR-17 e nas recomendações da OMS, "
    "e não substitui avaliação profissional. Se você sente dor persistente, formigamento ou "
    "perda de força, procure um médico ou fisioterapeuta. Posso ajudar com ajustes no seu "
    "posto de trabalho (cadeira, mesa, monitor) e com a sua rotina de pausas."
)


def _get_knowledge_retriever() -> HybridRetriever:
    settings = Settings()
    return HybridRetriever(
        chroma_persist_dir=settings.chroma_path,
        corpus_chunks_path=CORPUS_CHUNKS_PATH,
        kb_manifest_path=settings.manifest_path,
        expected_embedder=settings.rag_embedder.strip() or None,
        require_index_manifest=bool(settings.rag_manifest_path),
    )


_DEFAULT_KNOWLEDGE_RETRIEVER_FN = _get_knowledge_retriever


def build_rag_pipeline(retriever: HybridRetriever | None = None) -> RagPipeline:
    """Instancia o RagPipeline com a configuração local do Gemini."""
    resolved_retriever = retriever or _get_knowledge_retriever()
    settings = Settings()
    llm_client = GeminiClient(
        api_key=settings.gemini_api_key.get_secret_value(),
        model=settings.gemini_model,
    )
    return RagPipeline(retriever=resolved_retriever, llm_client=llm_client)


def _resolve_retriever(request: Request) -> HybridRetriever:
    if _get_knowledge_retriever is not _DEFAULT_KNOWLEDGE_RETRIEVER_FN:
        return _get_knowledge_retriever()
    retriever = getattr(request.app.state, "retriever", None)
    if retriever is None:
        retriever = _get_knowledge_retriever()
        request.app.state.retriever = retriever
    return retriever


def _resolve_pipeline(request: Request) -> RagPipeline:
    if _get_knowledge_retriever is not _DEFAULT_KNOWLEDGE_RETRIEVER_FN:
        return build_rag_pipeline(_get_knowledge_retriever())
    pipeline = getattr(request.app.state, "rag_pipeline", None)
    if pipeline is None:
        pipeline = build_rag_pipeline(_resolve_retriever(request))
        request.app.state.rag_pipeline = pipeline
    return pipeline


def _normalize_scope_text(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text.lower())
    no_accents = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", no_accents).strip()


def _evaluate_chat_scope(question: str) -> tuple[SafetyDecision, str | None]:
    """Aplica o guardrail de escopo clínico antes de acionar o RAG."""
    try:
        from app.safety.guardrail import REFUSAL_MESSAGE, check_scope

        decision = check_scope(question)
        return decision, (None if decision.approved else REFUSAL_MESSAGE)
    except ImportError:
        normalized = _normalize_scope_text(question)
        for scope, patterns in _FALLBACK_SCOPE_PATTERNS.items():
            if any(pattern.search(normalized) for pattern in patterns):
                return (
                    SafetyDecision(
                        approved=False,
                        scope=scope,
                        evidence_verified=False,
                        requires_professional=True,
                        reason=_FALLBACK_REASONS[scope],
                    ),
                    _FALLBACK_REFUSAL_MESSAGE,
                )
        return (
            SafetyDecision(
                approved=True,
                scope="ergonomic_guidance",
                evidence_verified=False,
                requires_professional=False,
                reason="Pergunta dentro do escopo de orientação ergonômica.",
            ),
            None,
        )


@router.get("/knowledge/status", response_model=KnowledgeStatusResponse)
def knowledge_status(request: Request) -> KnowledgeStatusResponse:
    """Consulta o estado real da base de conhecimento do RAG (ChromaDB, corpus, schema e embedder)."""
    return KnowledgeStatusResponse(**_resolve_retriever(request).status())


@router.post("/recommendations", response_model=RecommendationResponse)
def create_recommendation(event: PostureEvent, request: Request) -> RecommendationResponse:
    """Gera recomendações fundamentadas via RAG a partir de um PostureEvent numérico."""
    pipeline = _resolve_pipeline(request)
    return pipeline.recommend_for_posture(event)


@router.post("/chat", response_model=ChatResponse)
def chat_ergonomics(payload: ChatRequest, request: Request) -> ChatResponse:
    """Responde dúvidas sobre ergonomia e pausas com citações rastreáveis e bloqueio clínico."""
    scope_decision, refusal_message = _evaluate_chat_scope(payload.question)
    if not scope_decision.approved:
        return ChatResponse(
            answer=refusal_message or _FALLBACK_REFUSAL_MESSAGE,
            grounded=False,
            confidence=1.0,
            mode="refused_out_of_scope",
            evidence=[],
            safety=scope_decision,
        )

    pipeline = _resolve_pipeline(request)
    response = pipeline.answer_question(payload.question, top_k=payload.top_k)
    if response.safety is None:
        has_verified_evidence = response.grounded and bool(response.evidence)
        response = response.model_copy(
            update={
                "safety": SafetyDecision(
                    approved=True,
                    scope="ergonomic_guidance",
                    evidence_verified=has_verified_evidence,
                    requires_professional=False,
                    reason=(
                        "Resposta fundamentada em trechos literais da base oficial."
                        if has_verified_evidence
                        else "Pergunta no escopo ergonômico, mas sem evidência literal suficiente."
                    ),
                )
            }
        )
    return response


def _resolve_orchestrator(request: Request) -> MultiAgentOrchestrator:
    pipeline = _resolve_pipeline(request)
    if _get_knowledge_retriever is not _DEFAULT_KNOWLEDGE_RETRIEVER_FN:
        return MultiAgentOrchestrator(rag_pipeline=pipeline)
    orchestrator = getattr(request.app.state, "orchestrator", None)
    if orchestrator is None or orchestrator.rag_agent.rag_pipeline is not pipeline:
        orchestrator = MultiAgentOrchestrator(rag_pipeline=pipeline)
        request.app.state.orchestrator = orchestrator
    return orchestrator


@router.post("/setup/analyze", response_model=SetupAnalyzeResponse)
def analyze_setup(
    payload: SetupAnalyzeRequest,
    request: Request,
    response: Response,
) -> SetupAnalyzeResponse:
    """Executa o fluxo multiagente (Visão -> RAG -> Planejador -> Crítico) sem reter imagens.

    A imagem chega em base64 no corpo JSON (lido inteiro em memória, sem arquivo temporário),
    é sanitizada pelo Agente de Visão e descartada; respostas e erros não são cacheados.
    """
    response.headers.update(SETUP_NO_STORE_HEADERS)
    orchestrator = _resolve_orchestrator(request)
    try:
        return orchestrator.analyze_setup_and_plan(payload)
    except ImageValidationError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=str(exc),
            headers=SETUP_NO_STORE_HEADERS,
        ) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
            headers=SETUP_NO_STORE_HEADERS,
        ) from exc


@router.post("/plan", response_model=ErgonomicPlanResponse)
def create_ergonomic_plan(
    payload: ErgonomicPlanRequest,
    request: Request,
) -> ErgonomicPlanResponse:
    """Gera plano de ajustes ergonômicos e rotina de pausas via RAG + Planejador + Crítico."""
    orchestrator = _resolve_orchestrator(request)
    return orchestrator.build_ergonomic_plan(payload)


@router.post("/feedback")
def register_feedback(payload: FeedbackRequest) -> dict[str, str]:
    """Registra feedback do usuário sobre alertas posturais."""
    return {"status": "received", "event_id": str(payload.event_id)}
