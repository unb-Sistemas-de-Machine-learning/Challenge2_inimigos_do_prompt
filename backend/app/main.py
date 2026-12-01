"""Aplicação FastAPI principal do ErgoAI."""

from __future__ import annotations

import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api import routes
from app.api.audit_routes import router as audit_router
from app.observability.middleware import ObservabilityMiddleware


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    """Inicializa o retriever híbrido e o pipeline RAG no ciclo de vida da API."""
    retriever = routes._get_knowledge_retriever()
    application.state.retriever = retriever
    application.state.rag_pipeline = routes.build_rag_pipeline(retriever)
    try:
        yield
    finally:
        application.state.retriever = None
        application.state.rag_pipeline = None


app = FastAPI(
    title="ErgoAI API",
    version="0.1.0",
    description="API de RAG, recomendações ergonômicas e análise de setup do ErgoAI.",
    lifespan=lifespan,
)

allowed_origins = os.getenv(
    "ALLOWED_ORIGINS", "http://localhost:5173,http://localhost:8000"
).split(",")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in allowed_origins if origin.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.add_middleware(ObservabilityMiddleware)
app.include_router(routes.router)
app.include_router(audit_router)


@app.get("/health", tags=["health"])
def health_check() -> dict[str, str]:
    """Verifica a disponibilidade da API."""
    return {"status": "ok"}
