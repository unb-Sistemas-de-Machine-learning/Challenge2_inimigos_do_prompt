"""Rotas da API REST do ErgoAI conectadas ao pipeline RAG/LLM e ao guardrail clínico."""

from __future__ import annotations

import os
import re
import unicodedata
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, status

from app.llm.client import GeminiClient
from app.rag.pipeline import RagPipeline
from app.rag.retriever import HybridRetriever
from app.schemas.contracts import (
    ChatRequest,
    ChatResponse,
    FeedbackRequest,
    KnowledgeStatusResponse,
    PostureEvent,
    RecommendationResponse,
    SafetyDecision,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_CHROMA_DIR = REPO_ROOT / "backend" / "data" / "chroma"
DEFAULT_CORPUS_CHUNKS = REPO_ROOT / "knowledge_base" / "corpus" / "chunks.jsonl"
DEFAULT_MANIFEST = REPO_ROOT / "knowledge_base" / "processed" / "manifest.json"

router = APIRouter(prefix="/api/v1", tags=["ergoai"])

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
    chroma_env = os.getenv("CHROMA_PERSIST_DIR")
    if chroma_env:
        chroma_path = Path(chroma_env)
        if not chroma_path.is_absolute():
            chroma_path = (REPO_ROOT / "backend" / chroma_path).resolve()
    else:
        chroma_path = DEFAULT_CHROMA_DIR
    return HybridRetriever(
        chroma_persist_dir=chroma_path,
        corpus_chunks_path=DEFAULT_CORPUS_CHUNKS,
        kb_manifest_path=DEFAULT_MANIFEST,
    )


_DEFAULT_KNOWLEDGE_RETRIEVER_FN = _get_knowledge_retriever


def build_rag_pipeline(retriever: HybridRetriever | None = None) -> RagPipeline:
    """Instancia o RagPipeline com o GeminiClient configurado por variáveis de ambiente."""
    resolved_retriever = retriever or _get_knowledge_retriever()
    llm_client = GeminiClient(
        api_key=os.getenv("GEMINI_API_KEY", ""),
        model=os.getenv("GEMINI_MODEL", "gemini-2.5-flash"),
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


@router.post("/setup/analyze", status_code=status.HTTP_501_NOT_IMPLEMENTED)
def analyze_setup() -> dict[str, str]:
    """Analisa imagem do posto de trabalho (sem persistir imagens)."""
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Análise multimodal de setup ainda não implementada.",
    )


@router.post("/feedback")
def register_feedback(payload: FeedbackRequest) -> dict[str, str]:
    """Registra feedback do usuário sobre alertas posturais."""
    return {"status": "received", "event_id": str(payload.event_id)}
