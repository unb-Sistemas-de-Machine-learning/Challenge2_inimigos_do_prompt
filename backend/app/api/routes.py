"""Rotas iniciais da API REST do ErgoAI (esqueleto conforme SPEC.md)."""

import os
from pathlib import Path

from fastapi import APIRouter, HTTPException, status

from app.rag.retriever import HybridRetriever
from app.schemas.contracts import (
    ChatRequest,
    FeedbackRequest,
    KnowledgeStatusResponse,
    PostureEvent,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_CHROMA_DIR = REPO_ROOT / "backend" / "data" / "chroma"
DEFAULT_CORPUS_CHUNKS = REPO_ROOT / "knowledge_base" / "corpus" / "chunks.jsonl"
DEFAULT_MANIFEST = REPO_ROOT / "knowledge_base" / "processed" / "manifest.json"

router = APIRouter(prefix="/api/v1", tags=["ergoai"])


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


@router.get("/knowledge/status", response_model=KnowledgeStatusResponse)
def knowledge_status() -> KnowledgeStatusResponse:
    """Consulta o estado real da base de conhecimento do RAG (ChromaDB, corpus, schema e embedder)."""
    return KnowledgeStatusResponse(**_get_knowledge_retriever().status())


@router.post("/recommendations", status_code=status.HTTP_501_NOT_IMPLEMENTED)
def create_recommendation(event: PostureEvent) -> dict[str, str]:
    """Gera recomendações fundamentadas via RAG a partir de um PostureEvent."""
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Pipeline RAG + LLM ainda não implementado.",
    )


@router.post("/chat", status_code=status.HTTP_501_NOT_IMPLEMENTED)
def chat_ergonomics(payload: ChatRequest) -> dict[str, str]:
    """Responde dúvidas sobre ergonomia e pausas com citações rastreáveis."""
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Endpoint de chat RAG ainda não implementado.",
    )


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
